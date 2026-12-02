import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBulkStatusWithCompletionOrder,
  applyTaskUpdateWithCompletionOrder,
  isTerminalFailureCode,
  isTerminalTaskFailure,
  normalizeCreationTaskSortMode,
  normalizeSignupFailureCode,
  pickNextRotatedProxy,
  retryCooldownForFailure,
  shouldRotateProxyForFailure,
  sortCreationTasks,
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
test('a rejected retry keeps the same proxy for captcha, otp and sms failures', () => {
  assert.equal(shouldRotateProxyForFailure('captcha'), false);
  assert.equal(shouldRotateProxyForFailure('otp'), false);
  assert.equal(shouldRotateProxyForFailure('sms'), false);
  assert.equal(shouldRotateProxyForFailure('timeout'), false);
  assert.equal(shouldRotateProxyForFailure('proxy'), true);
  assert.equal(shouldRotateProxyForFailure(undefined), true);
  assert.equal(shouldRotateProxyForFailure('unexpected-value'), true);
});

test('existing-account and closed-browser failure codes stop the retry loop', () => {
  assert.equal(isTerminalFailureCode('exists'), true);
  assert.equal(isTerminalFailureCode('closed'), true);
  assert.equal(isTerminalFailureCode('captcha'), false);
  assert.equal(isTerminalFailureCode(null), false);
});

test('captcha retries wait longer than generic failures and grow with the attempt number', () => {
  assert.equal(normalizeSignupFailureCode(' CAPTCHA '), 'captcha');
  assert.equal(normalizeSignupFailureCode(''), 'unknown');
  assert.equal(retryCooldownForFailure('captcha', 1), 15000);
  assert.equal(retryCooldownForFailure('captcha', 2), 30000);
  assert.equal(retryCooldownForFailure('captcha', 9), 45000);
  assert.equal(retryCooldownForFailure('otp', 1), 8000);
  assert.equal(retryCooldownForFailure('proxy', 1, 3000), 3000);
  assert.equal(retryCooldownForFailure(undefined, 1, 3000), 3000);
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
    '198.51.100.10:8001:user:pass',
    '198.51.100.20:8002:user:pass',
    '198.51.101.30:8003:user:pass',
    '203.0.113.5:8004:user:pass'
  ];

  // Prefers different /16 first
  assert.equal(
    pickNextRotatedProxy(pool, ['198.51.100.10:8001:user:pass'], '198.51.100.10:8001:user:pass'),
    '203.0.113.5:8004:user:pass'
  );

  // Once 203.0 is also tried, prefers different /24 within 198.51
  assert.equal(
    pickNextRotatedProxy(pool, ['198.51.100.10:8001:user:pass', '203.0.113.5:8004:user:pass'], '203.0.113.5:8004:user:pass'),
    '198.51.101.30:8003:user:pass'
  );

  // Finally uses remaining untried proxy
  assert.equal(
    pickNextRotatedProxy(
      pool,
      ['198.51.100.10:8001:user:pass', '203.0.113.5:8004:user:pass', '198.51.101.30:8003:user:pass'],
      '198.51.101.30:8003:user:pass'
    ),
    '198.51.100.20:8002:user:pass'
  );
});

test('isTerminalTaskFailure identifies non-retryable account/session errors', () => {
  assert.equal(isTerminalTaskFailure('RuntimeError: Target account already exists for test@outlook.com.'), true);
  assert.equal(isTerminalTaskFailure('Browser window was closed.'), true);
  assert.equal(isTerminalTaskFailure('Task was stopped by user.'), true);
  assert.equal(isTerminalTaskFailure('Target soft block: Something went wrong on our end.'), false);
});
