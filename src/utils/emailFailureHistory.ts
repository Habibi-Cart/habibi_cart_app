/**
 * Cumulative per-address failure history, kept across runs.
 *
 * Two addresses have now failed ~10 launches each across four separate runs and a dozen exit IPs,
 * at both `v2/accounts` and `username_validations`. That is not bad luck — it looks like a flagged
 * or partially-created address — and rediscovering it costs three attempts every batch. After
 * `maxEmailFailuresBeforeParking` cumulative failures an address is skipped by automatic batches
 * until the user retries that row by hand (which clears the record).
 */
export const emailFailureHistoryStorageKey = 'habibi-account-failure-history';
/**
 * Counts **failed batches**, not attempts — each batch already spends up to three attempts on the
 * address, each on a fresh exit IP with a fresh browser profile.
 *
 * The policy is burn-and-move-on: one failed batch (all three tries) is enough. Addresses are the
 * cheap resource; a queue that keeps revisiting a refused address is the expensive one. A run that
 * never reached the retailer (dead proxy / refused tunnel) is *not* counted — see
 * `isInfrastructureFailure` — so infrastructure can never burn an address that never had a chance.
 */
export const maxEmailFailuresBeforeParking = 1;

/** Old records expire so a bad week does not blacklist an address forever. */
const historyMaxAgeMs = 30 * 24 * 60 * 60 * 1000;
const maxTrackedEmails = 500;

export interface EmailFailureRecord {
  count: number;
  lastAt: number;
  lastCode?: string;
}

export interface EmailFailureHistory {
  version: 1;
  entries: Record<string, EmailFailureRecord>;
}

/** Minimal slice of the Storage API so tests can pass an in-memory stub. */
export interface FailureHistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeFailureEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

export function normalizeFailureScope(scope?: string | null): string {
  return String(scope || '').trim().toLowerCase();
}

function scopedFailureKey(email: string | null | undefined, scope?: string | null): string {
  const normalizedEmail = normalizeFailureEmail(email);
  if (!normalizedEmail) return '';
  const normalizedScope = normalizeFailureScope(scope);
  return normalizedScope ? `${normalizedScope}::${normalizedEmail}` : normalizedEmail;
}

export function emptyEmailFailureHistory(): EmailFailureHistory {
  return { version: 1, entries: {} };
}

function resolveStorage(storage?: FailureHistoryStorage): FailureHistoryStorage | null {
  if (storage) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : (localStorage as FailureHistoryStorage);
  } catch {
    return null;
  }
}

function pruneEntries(entries: Record<string, EmailFailureRecord>, now: number): Record<string, EmailFailureRecord> {
  const fresh = Object.entries(entries).filter(([, record]) => {
    if (!record || typeof record.count !== 'number' || !Number.isFinite(record.count)) return false;
    return now - Number(record.lastAt || 0) <= historyMaxAgeMs;
  });
  if (fresh.length <= maxTrackedEmails) return Object.fromEntries(fresh);
  fresh.sort((left, right) => Number(right[1].lastAt || 0) - Number(left[1].lastAt || 0));
  return Object.fromEntries(fresh.slice(0, maxTrackedEmails));
}

export function readEmailFailureHistory(
  storage?: FailureHistoryStorage,
  now = Date.now()
): EmailFailureHistory {
  const target = resolveStorage(storage);
  if (!target) return emptyEmailFailureHistory();
  try {
    const raw = target.getItem(emailFailureHistoryStorageKey);
    if (!raw) return emptyEmailFailureHistory();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || !parsed.entries) {
      return emptyEmailFailureHistory();
    }
    return { version: 1, entries: pruneEntries(parsed.entries, now) };
  } catch {
    return emptyEmailFailureHistory();
  }
}

export function writeEmailFailureHistory(
  history: EmailFailureHistory,
  storage?: FailureHistoryStorage
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(emailFailureHistoryStorageKey, JSON.stringify({ version: 1, entries: history.entries }));
  } catch {
    // ignore quota / privacy-mode errors: parking is an optimisation, never a blocker
  }
}

export function emailFailureCount(
  email: string | null | undefined,
  storage?: FailureHistoryStorage,
  scope?: string | null
): number {
  const key = scopedFailureKey(email, scope);
  if (!key) return 0;
  return Number(readEmailFailureHistory(storage).entries[key]?.count || 0);
}

/** An address is parked once it has failed this many times across runs (scoped per retailer/provider when supplied). */
export function isEmailParkedForBatches(
  email: string | null | undefined,
  storage?: FailureHistoryStorage,
  scope?: string | null
): boolean {
  return emailFailureCount(email, storage, scope) >= maxEmailFailuresBeforeParking;
}

/** Record one more failed attempt for an address; returns the new cumulative count. */
export function recordEmailFailure(
  email: string | null | undefined,
  code?: string | null,
  storage?: FailureHistoryStorage,
  scope?: string | null
): number {
  const key = scopedFailureKey(email, scope);
  if (!key) return 0;
  const now = Date.now();
  const history = readEmailFailureHistory(storage, now);
  const previous = history.entries[key];
  const nextCount = Number(previous?.count || 0) + 1;
  history.entries[key] = {
    count: nextCount,
    lastAt: now,
    ...(code ? { lastCode: String(code) } : {})
  };
  writeEmailFailureHistory(history, storage);
  return nextCount;
}

/** Forget an address — used on a successful creation and when the user retries a row by hand. */
export function clearEmailFailure(
  email: string | null | undefined,
  storage?: FailureHistoryStorage,
  scope?: string | null
): void {
  const key = scopedFailureKey(email, scope);
  if (!key) return;
  const history = readEmailFailureHistory(storage);
  if (!history.entries[key]) return;
  delete history.entries[key];
  writeEmailFailureHistory(history, storage);
}
