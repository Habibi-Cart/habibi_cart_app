/**
 * Which exit IPs have already been refused by a retailer today.
 *
 * A refused session is a statement about that exit IP's reputation and the browser it presented,
 * so reusing it for the next account walks straight into the same answer. The rotation helper
 * already de-prioritises lines used earlier in the session (`recentlyUsed`); this keeps the same
 * knowledge across app restarts and, more importantly, records the *denials* rather than just the
 * usage — a line that never produced an account is worse than one that did.
 *
 * Records are kept by the full proxy line as it appears in the queue/pool, which is what the
 * rotation compares against. The same IP on a different port is treated separately on purpose:
 * providers rotate ports per session and those sessions have their own reputation.
 */
export const proxyReputationStorageKey = 'habibi-proxy-reputation';
/** Old denials stop influencing rotation after this window. */
const reputationMaxAgeMs = 12 * 60 * 60 * 1000;
const maxTrackedProxies = 500;

export interface ProxyDenialRecord {
  deniedAt: number;
  count: number;
}

export interface ProxyReputation {
  version: 1;
  entries: Record<string, ProxyDenialRecord>;
}

/** Minimal slice of the Storage API so tests can pass an in-memory stub. */
export interface ReputationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeProxyKey(line: string | null | undefined): string {
  return String(line || '').trim();
}

export function normalizeProxyScope(scope?: string | null): string {
  return String(scope || '').trim().toLowerCase();
}

function scopedProxyKey(line: string | null | undefined, scope?: string | null): string {
  const normalizedLine = normalizeProxyKey(line);
  if (!normalizedLine) return '';
  const normalizedScope = normalizeProxyScope(scope);
  return normalizedScope ? `${normalizedScope}::${normalizedLine}` : normalizedLine;
}

export function readProxyReputation(storage?: ReputationStorage, now = Date.now()): ProxyReputation {
  const target = resolveStorage(storage);
  if (!target) return { version: 1, entries: {} };
  try {
    const raw = target.getItem(proxyReputationStorageKey);
    if (!raw) return { version: 1, entries: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.entries !== 'object' || !parsed.entries) {
      return { version: 1, entries: {} };
    }
    const fresh = Object.entries(parsed.entries as Record<string, ProxyDenialRecord>).filter(([, record]) => {
      if (!record || !Number.isFinite(Number(record.deniedAt))) return false;
      return now - Number(record.deniedAt) <= reputationMaxAgeMs;
    });
    const bounded = fresh.length <= maxTrackedProxies
      ? fresh
      : fresh.sort((left, right) => Number(right[1].deniedAt) - Number(left[1].deniedAt)).slice(0, maxTrackedProxies);
    return { version: 1, entries: Object.fromEntries(bounded) };
  } catch {
    return { version: 1, entries: {} };
  }
}

function writeProxyReputation(reputation: ProxyReputation, storage?: ReputationStorage): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(proxyReputationStorageKey, JSON.stringify({ version: 1, entries: reputation.entries }));
  } catch {
    // Rotation quality is an optimisation; a storage failure must never block a run.
  }
}

/** Record that `line` produced a refused session; returns its cumulative denial count. */
export function recordProxyDenial(
  line: string | null | undefined,
  storage?: ReputationStorage,
  scope?: string | null
): number {
  const key = scopedProxyKey(line, scope);
  if (!key) return 0;
  const now = Date.now();
  const reputation = readProxyReputation(storage, now);
  const previous = reputation.entries[key];
  const count = Number(previous?.count || 0) + 1;
  reputation.entries[key] = { deniedAt: now, count };
  writeProxyReputation(reputation, storage);
  return count;
}

export function isProxyDeniedToday(
  line: string | null | undefined,
  storage?: ReputationStorage,
  scope?: string | null
): boolean {
  const key = scopedProxyKey(line, scope);
  if (!key) return false;
  return Boolean(readProxyReputation(storage).entries[key]);
}

/**
 * Denied lines, oldest first, ready to be appended to `recentlyUsed` so the rotation helper picks
 * something else before it comes back to an exit that already failed. When `scope` is provided
 * (e.g. `'target'`, `'walmart'`, `'outlook'`), only denials for that provider are returned so
 * reputation stays isolated per retailer.
 */
export function recentlyDeniedProxies(
  storage?: ReputationStorage,
  now = Date.now(),
  scope?: string | null
): string[] {
  const normalizedScope = normalizeProxyScope(scope);
  const prefix = normalizedScope ? `${normalizedScope}::` : '';
  const entries = Object.entries(readProxyReputation(storage, now).entries).filter(([key]) =>
    prefix ? key.startsWith(prefix) : !key.includes('::')
  );
  return entries
    .sort((left, right) => Number(left[1].deniedAt) - Number(right[1].deniedAt))
    .map(([key]) => (prefix ? key.slice(prefix.length) : key));
}

export function clearProxyDenial(
  line: string | null | undefined,
  storage?: ReputationStorage,
  scope?: string | null
): void {
  const key = scopedProxyKey(line, scope);
  if (!key) return;
  const reputation = readProxyReputation(storage);
  if (!reputation.entries[key]) return;
  delete reputation.entries[key];
  writeProxyReputation(reputation, storage);
}

function resolveStorage(storage?: ReputationStorage): ReputationStorage | null {
  if (storage) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : (localStorage as ReputationStorage);
  } catch {
    return null;
  }
}
