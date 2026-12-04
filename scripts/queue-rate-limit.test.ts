import test from 'node:test';
import assert from 'node:assert/strict';
import {
  queuePauseMsForFailure,
  queuePauseSecondsRemaining,
  shouldPauseQueueForFailure
} from '../src/utils/queueRateLimit';

test('a blocked or unknown failure pauses the whole queue', () => {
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

test('queue pauses stay inside the 36-108 second band and grow with the attempt', () => {
  const low = queuePauseMsForFailure('proxy', 1, () => 0);
  const mid = queuePauseMsForFailure('proxy', 1, () => 0.5);
  const high = queuePauseMsForFailure('proxy', 1, () => 1);
  assert.equal(mid, 45000);
  assert.equal(low, 36000);
  assert.equal(high, 54000);
  assert.ok(low >= 36000 && high <= 108000);

  assert.equal(queuePauseMsForFailure('proxy', 2, () => 0.5), 90000);
  assert.equal(queuePauseMsForFailure(undefined, 1, () => 0.5), 30000);
  assert.equal(queuePauseMsForFailure(undefined, 2, () => 0.5), 60000);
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
