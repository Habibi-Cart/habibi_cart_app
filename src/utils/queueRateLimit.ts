import {
  normalizeSignupFailureCode,
  retryCooldownForFailure,
  withCooldownJitter
} from './creationTaskSort';

/**
 * Target (and other retailer) auth endpoints answer a burst of signups with 429s, waiting rooms
 * and generic "something went wrong" pages. Retrying one task on a short timer keeps that limiter
 * hot for every task, so the queue pauses globally after a block instead of pushing straight on.
 */
export function shouldPauseQueueForFailure(code?: string | null): boolean {
  const normalized = normalizeSignupFailureCode(code);
  return normalized === 'proxy' || normalized === 'unknown';
}

/** How long the whole queue should sit still after a block, with +/- 20% spread. */
export function queuePauseMsForFailure(
  code: string | null | undefined,
  attempt: number,
  random: () => number = Math.random
): number {
  if (!shouldPauseQueueForFailure(code)) return 0;
  return withCooldownJitter(retryCooldownForFailure(code, attempt, 30_000), 0.2, random);
}

/** Whole seconds left on a pause deadline, for the status banner. */
export function queuePauseSecondsRemaining(untilMs: number, now = Date.now()): number {
  if (!Number.isFinite(untilMs)) return 0;
  const remaining = untilMs - now;
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}
