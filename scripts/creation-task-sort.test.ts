import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCKED_RISK_QUEUE_PAUSE_MS,
  BLOCKED_RISK_STRICT_RETRY_FLOOR_MS,
  INFRASTRUCTURE_RETRY_COOLDOWN_MS,
  RETRY_BACKOFF_MS,
  applyBulkStatusWithCompletionOrder,
  applyTaskUpdateWithCompletionOrder,
  condenseFailureMessage,
  isInfrastructureFailure,
  isTerminalFailureCode,
  isTerminalTaskFailure,
  maxInfrastructureRefunds,
  normalizeCreationTaskSortMode,
  normalizeSessionIsolation,
  normalizeSignupFailureCode,
  pickNextRotatedProxy,
  retryCooldownForFailure,
  shouldRotateProxyForFailure,
  sortCreationTasks,
  withCooldownJitter,
  type SortableCreationTask
} from '../src/utils/creationTaskSort';

const task = (
  id: string,
  email: string,
  status: string,
  addedAt: number,
  completedAt?: number
): SortableCreationTask => ({
  id,
  email,
  status,
  addedAt,
  ...(completedAt !== undefined ? { completedAt } : {})
});
test('every retryable failure rotates the exit IP before the next attempt', () => {
  // The browser is closed between attempts, so each retry is a new session; a fresh IP is the
  // one variable we control. Terminal codes are handled separately below.
  assert.equal(shouldRotateProxyForFailure('captcha'), true);
  assert.equal(shouldRotateProxyForFailure('otp'), true);
  assert.equal(shouldRotateProxyForFailure('sms'), true);
  assert.equal(shouldRotateProxyForFailure('timeout'), true);
  assert.equal(shouldRotateProxyForFailure('proxy'), true);
  assert.equal(shouldRotateProxyForFailure('auth_denied'), true);
  assert.equal(shouldRotateProxyForFailure(undefined), true);
  assert.equal(shouldRotateProxyForFailure('unexpected-value'), true);
  assert.equal(shouldRotateProxyForFailure('exists'), false);
  assert.equal(shouldRotateProxyForFailure('closed'), false);
});

test('existing-account and closed-browser failure codes stop the retry loop', () => {
  assert.equal(isTerminalFailureCode('exists'), true);
  assert.equal(isTerminalFailureCode('closed'), true);
  assert.equal(isTerminalFailureCode('captcha'), false);
  assert.equal(isTerminalFailureCode(null), false);
});

test('a fraud-gateway denial is retried with 10s then 15s cooldown on rotated IPs', () => {
  assert.equal(normalizeSignupFailureCode('AUTH_DENIED'), 'auth_denied');
  assert.equal(normalizeSignupFailureCode(' auth_denied '), 'auth_denied');
  assert.equal(isTerminalFailureCode('auth_denied'), false);
  assert.equal(shouldRotateProxyForFailure('auth_denied'), true);
  assert.equal(retryCooldownForFailure('auth_denied', 1), 10000);
  assert.equal(retryCooldownForFailure('auth_denied', 2), 15000);
  assert.equal(retryCooldownForFailure('auth_denied', 9), 15000);
});

test('all retryable failures wait 10s before attempt 2 and 15s before attempt 3', () => {
  assert.deepEqual([...RETRY_BACKOFF_MS], [10000, 15000, 15000]);
  assert.equal(INFRASTRUCTURE_RETRY_COOLDOWN_MS, 2000);
  assert.equal(BLOCKED_RISK_QUEUE_PAUSE_MS, 15 * 60_000);

  assert.equal(normalizeSignupFailureCode(' CAPTCHA '), 'captcha');
  assert.equal(normalizeSignupFailureCode(''), 'unknown');
  // `blocked_risk` is deliberately absent: under strict isolation it has its own floor below.
  for (const code of ['captcha', 'otp', 'sms', 'timeout', 'proxy', 'auth_denied', 'unknown', undefined] as const) {
    assert.equal(retryCooldownForFailure(code, 1, 3000), 10000, `${String(code)} attempt 1 -> 2 should wait 10s`);
    assert.equal(retryCooldownForFailure(code, 2, 3000), 15000, `${String(code)} attempt 2 -> 3 should wait 15s`);
    assert.equal(retryCooldownForFailure(code, 3, 3000), 15000, `${String(code)} attempt 3 should cap at 15s`);
  }
});

test('a risk block under strict isolation rotates the exit and waits 90s before retrying', () => {
  assert.equal(normalizeSignupFailureCode('BLOCKED_RISK'), 'blocked_risk');
  assert.equal(normalizeSignupFailureCode(' blocked_risk '), 'blocked_risk');
  assert.equal(isTerminalFailureCode('blocked_risk'), false);
  assert.equal(BLOCKED_RISK_STRICT_RETRY_FLOOR_MS, 90_000);

  // Strict is the worker default, so an unspecified isolation is strict.
  assert.equal(normalizeSessionIsolation(undefined), 'strict');
  assert.equal(normalizeSessionIsolation('STRICT'), 'strict');
  assert.equal(normalizeSessionIsolation('persistent'), 'persistent');
  assert.equal(normalizeSessionIsolation('profile'), 'persistent');
  assert.equal(normalizeSessionIsolation('legacy'), 'persistent');

  // No warm profile survives the attempt, so the retry is a new device on a new exit.
  assert.equal(shouldRotateProxyForFailure('blocked_risk'), true);
  assert.equal(shouldRotateProxyForFailure('blocked_risk', { isolation: 'strict' }), true);
  assert.equal(retryCooldownForFailure('blocked_risk', 1), 90000);
  assert.equal(retryCooldownForFailure('blocked_risk', 2), 90000);
  assert.equal(retryCooldownForFailure('blocked_risk', 9, 3000, { isolation: 'strict' }), 90000);
});

test('a risk block with a warm profile keeps the exit and the short cooldown', () => {
  // The legacy persistent profile IS the same machine coming back, so hopping exits behind it
  // only feeds "many IPs, one behaviour" to the verdict.
  assert.equal(shouldRotateProxyForFailure('blocked_risk', { isolation: 'persistent' }), false);
  assert.equal(retryCooldownForFailure('blocked_risk', 1, 3000, { isolation: 'persistent' }), 10000);
  assert.equal(retryCooldownForFailure('blocked_risk', 2, 3000, { isolation: 'persistent' }), 15000);
});

test('a non-US exit is a rotated infrastructure failure, not a Microsoft verdict', () => {
  // `exit_region` is the worker's own precondition: the session clock (derived from the egress
  // IP) was not a US clock and the worker refused before its first request. Nothing was sent,
  // so the attempt is refunded as infrastructure - and the exit IS the defect, so it rotates
  // under the warm-profile mode too, unlike `blocked_risk`.
  assert.equal(normalizeSignupFailureCode(' EXIT_REGION '), 'exit_region');
  assert.equal(isTerminalFailureCode('exit_region'), false);
  assert.equal(shouldRotateProxyForFailure('exit_region'), true);
  assert.equal(shouldRotateProxyForFailure('exit_region', { isolation: 'strict' }), true);
  assert.equal(shouldRotateProxyForFailure('exit_region', { isolation: 'persistent' }), true);
  // No 90s risk floor: Microsoft never saw the session, so there is nothing to cool down.
  assert.equal(retryCooldownForFailure('exit_region', 1, 3000), 10000);
});

test('retry cooldowns get a bounded jitter so retries never form a fixed beat', () => {
  assert.equal(withCooldownJitter(90000, 0.25, () => 0), 67500);
  assert.equal(withCooldownJitter(90000, 0.25, () => 0.5), 90000);
  assert.equal(withCooldownJitter(90000, 0.25, () => 1), 112500);
  assert.equal(withCooldownJitter(100, 0.25, () => 0), 1000, 'never below one second');
  assert.equal(withCooldownJitter(0, 0.25, () => 0.5), 0);
  assert.equal(withCooldownJitter(Number.NaN, 0.25, () => 0.5), 0);
});

test('an echoed failure reason is collapsed and capped so the task log stays readable', () => {
  const authDenied =
    'RuntimeError: Target soft block (Step 4/8 (After Email Continue)): HTTP 401 ' +
    'https://gsp.target.com/gsp/authentications/v1/username_validations: {   "errorCode": ' +
    '"T83072242",   "errorKey": "_ERR_AUTH_DENIED",   "errorMessage": "Error Code T83072242.",   ' +
    '"errorParameters": "",   "errorRefresh": "false" }';
  const condensed = condenseFailureMessage(authDenied);
  assert.ok(condensed.length <= 160, `expected <=160 chars, got ${condensed.length}`);
  assert.ok(condensed.endsWith('…'));
  assert.match(condensed, /_ERR_AUTH_DENIED|gsp\.target\.com/, 'the useful part survives');
  assert.doesNotMatch(condensed, /\s{2,}/, 'runs of whitespace are collapsed');

  assert.equal(condenseFailureMessage('Already exists'), 'Already exists');
  assert.equal(condenseFailureMessage(''), 'Signup failed');
  assert.equal(condenseFailureMessage(null), 'Signup failed');
  assert.ok(condenseFailureMessage('x'.repeat(400), 40).length <= 41);
});



const ids = (list: readonly SortableCreationTask[]) => list.map(item => item.id);

test('completed-first sort places most recently completed task first in the list', () => {
  const sample = [
    task('p1', 'pending1@outlook.com', 'pending', 3000),
    task('c1', 'done1@outlook.com', 'completed', 1000, 4000),
    task('f1', 'failed1@outlook.com', 'failed', 2500),
    task('c2', 'done2@outlook.com', 'completed', 1500, 5000),
    task('c_legacy', 'legacy@outlook.com', 'completed', 2000)
  ];

  const before = structuredClone(sample);
  const sorted = sortCreationTasks(sample, 'completed-first');

  assert.deepEqual(ids(sorted), ['c2', 'c1', 'c_legacy', 'p1', 'f1']);
  assert.deepEqual(sample, before);
});

test('when a task completes, applyTaskUpdateWithCompletionOrder moves it to index 0 and sort keeps it first', () => {
  const initial = [
    task('t1', 'a@outlook.com', 'completed', 1000, 2000),
    task('t2', 'b@outlook.com', 'pending', 1000),
    task('t3', 'c@outlook.com', 'pending', 1000)
  ];

  const afterComplete = applyTaskUpdateWithCompletionOrder(initial, 't3', t => ({
    ...t,
    status: 'completed',
    completedAt: 2000
  }));

  // Even on a same-millisecond timestamp tie, the newly completed task is first
  assert.deepEqual(ids(afterComplete), ['t3', 't1', 't2']);
  assert.deepEqual(ids(sortCreationTasks(afterComplete, 'completed-first')), ['t3', 't1', 't2']);

  // Editing an already-completed older task does NOT bump it ahead of a newer completion
  const afterEdit = applyTaskUpdateWithCompletionOrder(afterComplete, 't1', t => ({
    ...t,
    email: 'a-updated@outlook.com'
  }));
  assert.deepEqual(ids(afterEdit), ['t3', 't1', 't2']);
});

test('bulk marking tasks completed promotes newly completed tasks to the front', () => {
  const initial = [
    task('t1', 'first@outlook.com', 'completed', 1000, 1500),
    task('t2', 'second@outlook.com', 'pending', 1000),
    task('t3', 'third@outlook.com', 'failed', 1000)
  ];

  const updated = applyBulkStatusWithCompletionOrder(initial, new Set(['t2', 't3']), 'completed', 3000);
  assert.deepEqual(ids(updated), ['t2', 't3', 't1']);
  assert.equal(updated[0].completedAt, 3000);
  assert.equal(updated[1].completedAt, 3000);
  assert.equal(updated[2].completedAt, 1500);
  assert.deepEqual(ids(sortCreationTasks(updated, 'completed-first')), ['t2', 't3', 't1']);
});

test('newest-added, oldest-added, and natural email sorting work as expected', () => {
  const sample = [
    task('a', 'user10@outlook.com', 'pending', 200),
    task('b', 'User2@outlook.com', 'completed', 100, 500),
    task('c', 'alpha@outlook.com', 'failed', 300)
  ];

  assert.deepEqual(ids(sortCreationTasks(sample, 'newest-added')), ['c', 'a', 'b']);
  assert.deepEqual(ids(sortCreationTasks(sample, 'oldest-added')), ['b', 'a', 'c']);
  assert.deepEqual(ids(sortCreationTasks(sample, 'email-asc')), ['c', 'b', 'a']);
  assert.deepEqual(ids(sortCreationTasks(sample, 'email-desc')), ['a', 'b', 'c']);
});

test('normalizeCreationTaskSortMode falls back safely to completed-first', () => {
  assert.equal(normalizeCreationTaskSortMode('email-asc'), 'email-asc');
  assert.equal(normalizeCreationTaskSortMode('invalid-mode'), 'completed-first');
  assert.equal(normalizeCreationTaskSortMode(null), 'completed-first');
  assert.equal(normalizeCreationTaskSortMode(undefined), 'completed-first');
});

test('pickNextRotatedProxy prefers a different /16 or /24 subnet before reusing the same subnet', () => {
  const pool = [
    '10.10.10.10:8001:user:pass',
    '10.10.10.11:8002:user:pass',
    '10.10.11.12:8003:user:pass',
    '10.11.12.13:8004:user:pass'
  ];

  // Prefers different /16 first
  assert.equal(
    pickNextRotatedProxy(pool, ['10.10.10.10:8001:user:pass'], '10.10.10.10:8001:user:pass'),
    '10.11.12.13:8004:user:pass'
  );

  // Once 203.0 is also tried, prefers different /24 within 198.51
  assert.equal(
    pickNextRotatedProxy(pool, ['10.10.10.10:8001:user:pass', '10.11.12.13:8004:user:pass'], '10.11.12.13:8004:user:pass'),
    '10.10.11.12:8003:user:pass'
  );

  // Finally uses remaining untried proxy
  assert.equal(
    pickNextRotatedProxy(
      pool,
      ['10.10.10.10:8001:user:pass', '10.11.12.13:8004:user:pass', '10.10.11.12:8003:user:pass'],
      '10.10.11.12:8003:user:pass'
    ),
    '10.10.10.11:8002:user:pass'
  );
});

test('pickNextRotatedProxy avoids recently used proxies across tasks so retries spread across the pool', () => {
  const pool = [
    '10.12.13.14:8001:user:pass',
    '10.13.14.15:6898:user:pass',
    '10.14.15.16:6899:user:pass',
    '10.15.16.17:3120:user:pass'
  ];  // Task 1 starts on one synthetic subnet and rotates to the first different /16.
  const task1Retry = pickNextRotatedProxy(pool, ['10.12.13.14:8001:user:pass'], '10.12.13.14:8001:user:pass', []);
  assert.equal(task1Retry, '10.13.14.15:6898:user:pass');  // Task 2 starts on another synthetic IP and avoids the recently used proxy.
  const task2Retry = pickNextRotatedProxy(
    pool,
    ['10.12.13.14:8001:user:pass'],
    '10.12.13.14:8001:user:pass',
    ['10.12.13.14:8001:user:pass', task1Retry]
  );
  assert.equal(task2Retry, '10.14.15.16:6899:user:pass');  // Once all different-/16 proxies were used, choose the least-recently-used synthetic proxy.
  const task4Retry = pickNextRotatedProxy(
    pool,
    ['10.12.13.14:8001:user:pass'],
    '10.12.13.14:8001:user:pass',
    ['10.13.14.15:6898:user:pass', '10.14.15.16:6899:user:pass', '10.15.16.17:3120:user:pass']
  );
  assert.equal(task4Retry, '10.13.14.15:6898:user:pass');
});

test('isTerminalTaskFailure identifies non-retryable account/session errors', () => {
  assert.equal(isTerminalTaskFailure('RuntimeError: Target account already exists for test@outlook.com.'), true);
  assert.equal(isTerminalTaskFailure('Browser window was closed.'), true);
  assert.equal(isTerminalTaskFailure('Task was stopped by user.'), true);
  assert.equal(isTerminalTaskFailure('Target soft block: Something went wrong on our end.'), false);
});

test('a proxy that never opened a tunnel is infrastructure, not the address', () => {
  // These are the shapes the Target worker actually emits when the exit refuses the CONNECT.
  assert.equal(
    isInfrastructureFailure(
      'RuntimeError: Target proxy launch failed for http://10.10.10.18:8022: GeoTimezoneError: ' +
        'could not discover the egress IP through the proxy: the proxy answered but refused to open the tunnel'
    ),
    true
  );
  assert.equal(isInfrastructureFailure('RuntimeError: Target proxy launch failed for http://10.16.17.19:80: timeout'), true);
  assert.equal(isInfrastructureFailure('RuntimeError: Proxy initial site load failed (http://10.16.17.19:80): TimeoutError: Page.goto: Timeout 45000ms exceeded'), true);
  assert.equal(isInfrastructureFailure('Page.goto: NS_ERROR_PROXY_FORBIDDEN'), true);
  assert.equal(isInfrastructureFailure('Page.goto: NS_ERROR_PROXY_CONNECTION_REFUSED'), true);
  assert.equal(isInfrastructureFailure('Page.goto: NS_ERROR_PROXY_BAD_GATEWAY'), true);
  assert.equal(isInfrastructureFailure('Page.goto: NS_ERROR_NET_TIMEOUT'), true);
  assert.equal(isInfrastructureFailure('net::ERR_TUNNEL_CONNECTION_FAILED'), true);
  assert.equal(isInfrastructureFailure('net::ERR_CONNECTION_TIMED_OUT'), true);
  assert.equal(isInfrastructureFailure('HTTP 407 Proxy Authentication Required'), true);
});

test('a retailer refusal stays the address\'s problem so it can still be burned', () => {
  // A soft block and an auth denial both reached Target, so they must NOT be refunded.
  assert.equal(isInfrastructureFailure('Target soft block: 429 Too Many Requests'), false);
  assert.equal(
    isInfrastructureFailure(
      'Target soft block (Step 4/8 (After Email Continue)): HTTP 401 ' +
        'https://gsp.target.com/gsp/authentications/v1/username_validations: ' +
        '{"errorCode":"T83072242","errorKey":"_ERR_AUTH_DENIED"}'
    ),
    false
  );
  assert.equal(isInfrastructureFailure(''), false);
  assert.equal(isInfrastructureFailure(undefined), false);
  assert.equal(maxInfrastructureRefunds, 2);
});
