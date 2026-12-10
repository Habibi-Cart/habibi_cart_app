import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ICLOUD_HME_MAX_PER_HOUR,
  ICLOUD_HME_MIN_INTERVAL_MS,
  ICLOUD_HME_WINDOW_MS,
  computeNextHmeDelayMs,
  formatHmeCountdown,
  pruneHourlyTimestamps
} from '../src/utils/icloudHmeStorage';

test('iCloud Hide My Email rate-limit math enforces 5 per rolling hour (12 min spacing)', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(ICLOUD_HME_MAX_PER_HOUR, 5);
  assert.equal(ICLOUD_HME_MIN_INTERVAL_MS, 12 * 60 * 1000);

  // Empty history -> ready immediately
  assert.equal(computeNextHmeDelayMs([], t0), 0);

  // Immediately after 1st creation -> wait 12 minutes
  assert.equal(computeNextHmeDelayMs([t0], t0), 12 * 60 * 1000);

  // 7 minutes after 1st creation -> 5 minutes left
  assert.equal(computeNextHmeDelayMs([t0], t0 + 7 * 60 * 1000), 5 * 60 * 1000);

  // 12 minutes after 1st creation -> ready immediately
  assert.equal(computeNextHmeDelayMs([t0], t0 + 12 * 60 * 1000), 0);

  // 5 burst creations within 10 minutes -> must wait until oldest ages past 60 minutes
  const burst = [
    t0,
    t0 + 2 * 60 * 1000,
    t0 + 4 * 60 * 1000,
    t0 + 6 * 60 * 1000,
    t0 + 8 * 60 * 1000
  ];
  const checkAt = t0 + 25 * 60 * 1000;
  assert.equal(computeNextHmeDelayMs(burst, checkAt), 35 * 60 * 1000);

  // Once oldest ages out (> 60 min), only 4 remain in window -> ready now
  const afterWindow = t0 + ICLOUD_HME_WINDOW_MS + 1000;
  assert.equal(pruneHourlyTimestamps(burst, afterWindow).length, 4);
  assert.equal(computeNextHmeDelayMs(burst, afterWindow), 0);
});

test('formatHmeCountdown formats remaining time cleanly', () => {
  assert.equal(formatHmeCountdown(0), 'Ready now');
  assert.equal(formatHmeCountdown(45_000), '45s');
  assert.equal(formatHmeCountdown(12 * 60 * 1000), '12m 00s');
  assert.equal(formatHmeCountdown(11 * 60 * 1000 + 5_000), '11m 05s');
});
