import {
  BLOCKED_RISK_QUEUE_PAUSE_MS,
  normalizeSignupFailureCode,
  retryCooldownForFailure,
  withCooldownJitter
} from './creationTaskSort';

/**
 * Target (and other retailer) auth endpoints answer a burst of signups with 429s, waiting rooms
 * and generic "something went wrong" pages, while account-creation risk blocks (`blocked_risk`)
 * require a 15-minute cooldown after all 3 attempts fail before moving on to the next queued task.
 */
export function shouldPauseQueueForFailure(code?: string | null): boolean {
  const normalized = normalizeSignupFailureCode(code);
  return normalized === 'blocked_risk' || normalized === 'proxy' || normalized === 'unknown';
}

/**
 * How long the queue cools down after a task exhausts all attempts:
 * - `blocked_risk`: 15 minutes (exact)
 * - `proxy` / `unknown`: short pause with +/- 20% spread
 */
export function queuePauseMsForFailure(
  code: string | null | undefined,
  attempt: number,
  random: () => number = Math.random
): number {
  const normalized = normalizeSignupFailureCode(code);
  if (!shouldPauseQueueForFailure(normalized)) return 0;
  if (normalized === 'blocked_risk') {
    return BLOCKED_RISK_QUEUE_PAUSE_MS;
  }
  return withCooldownJitter(retryCooldownForFailure(normalized, attempt, 10_000), 0.2, random);
}

/** Whole seconds left on a pause deadline, for the status banner. */
export function queuePauseSecondsRemaining(untilMs: number, now = Date.now()): number {
  if (!Number.isFinite(untilMs)) return 0;
  const remaining = untilMs - now;
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

/** Format a countdown duration in seconds cleanly for banners (e.g. `45s`, `15m 00s`). */
export function formatCountdownDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0;
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}
