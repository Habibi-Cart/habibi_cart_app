import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCountdownDuration,
  queuePauseMsForFailure,
  queuePauseSecondsRemaining,
  shouldPauseQueueForFailure
} from '../src/utils/queueRateLimit';

test('a blocked_risk, proxy, or unknown failure pauses the queue', () => {
  assert.equal(shouldPauseQueueForFailure('blocked_risk'), true);
  assert.equal(shouldPauseQueueForFailure('proxy'), true);
  assert.equal(shouldPauseQueueForFailure('unknown'), true);
  assert.equal(shouldPauseQueueForFailure(undefined), true);
});

test('failures that are not rate limits never pause the queue', () => {
  assert.equal(shouldPauseQueueForFailure('captcha'), false);
  assert.equal(shouldPauseQueueForFailure('otp'), false);
  assert.equal(shouldPauseQueueForFailure('sms'), false);
  assert.equal(shouldPauseQueueForFailure('timeout'), false);
  assert.equal(shouldPauseQueueForFailure('exists'), false);
  assert.equal(shouldPauseQueueForFailure('closed'), false);
});

test('blocked_risk pauses the queue for an exact 15 minutes after the 3rd attempt fails', () => {
  assert.equal(queuePauseMsForFailure('blocked_risk', 3, () => 0), 15 * 60_000);
  assert.equal(queuePauseMsForFailure('blocked_risk', 3, () => 0.5), 15 * 60_000);
  assert.equal(queuePauseMsForFailure('blocked_risk', 3, () => 1), 15 * 60_000);
});

test('proxy and unknown queue pauses stay inside the 8-18 second band following 10s/15s backoff', () => {
  const low = queuePauseMsForFailure('proxy', 1, () => 0);
  const mid = queuePauseMsForFailure('proxy', 1, () => 0.5);
  const high = queuePauseMsForFailure('proxy', 1, () => 1);
  assert.equal(mid, 10000);
  assert.equal(low, 8000);
  assert.equal(high, 12000);
  assert.ok(low >= 8000 && high <= 18000);

  assert.equal(queuePauseMsForFailure('proxy', 2, () => 0.5), 15000);
  assert.equal(queuePauseMsForFailure('proxy', 3, () => 0.5), 15000);
  assert.equal(queuePauseMsForFailure(undefined, 1, () => 0.5), 10000);
  assert.equal(queuePauseMsForFailure(undefined, 2, () => 0.5), 15000);
});

test('non rate-limit failures never produce a pause', () => {
  for (const code of ['captcha', 'otp', 'sms', 'timeout', 'exists', 'closed', 'auth_denied']) {
    assert.equal(queuePauseMsForFailure(code, 1, () => 0.5), 0);
  }
});

test('a fraud-gateway denial does not pause the queue', () => {
  // The deny is per session/email, not a throttle: pausing every other email buys nothing.
  assert.equal(shouldPauseQueueForFailure('auth_denied'), false);
});

test('the pause countdown rounds up and never goes negative', () => {
  assert.equal(queuePauseSecondsRemaining(1000 + 45000, 1000), 45);
  assert.equal(queuePauseSecondsRemaining(1000 + 1, 1000), 1);
  assert.equal(queuePauseSecondsRemaining(1000, 1000), 0);
  assert.equal(queuePauseSecondsRemaining(500, 1000), 0);
  assert.equal(queuePauseSecondsRemaining(Number.NaN, 1000), 0);
});

test('formatCountdownDuration renders sub-minute seconds and mm:ss for minute-long pauses', () => {
  assert.equal(formatCountdownDuration(0), '0s');
  assert.equal(formatCountdownDuration(45), '45s');
  assert.equal(formatCountdownDuration(60), '1m 00s');
  assert.equal(formatCountdownDuration(65), '1m 05s');
  assert.equal(formatCountdownDuration(900), '15m 00s');
  assert.equal(formatCountdownDuration(-5), '0s');
});
