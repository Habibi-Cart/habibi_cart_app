export type CreationTaskSortMode =
  | 'completed-first'
  | 'newest-added'
  | 'oldest-added'
  | 'email-asc'
  | 'email-desc';

export interface SortableCreationTask {
  id: string;
  email: string;
  status: string;
  addedAt: number;
  completedAt?: number;
}

export const CREATION_TASK_SORT_OPTIONS: ReadonlyArray<{ value: CreationTaskSortMode; label: string }> = [
  { value: 'completed-first', label: 'Sort: Completed first' },
  { value: 'newest-added', label: 'Sort: Newest added' },
  { value: 'oldest-added', label: 'Sort: Oldest added' },
  { value: 'email-asc', label: 'Sort: Email (A-Z)' },
  { value: 'email-desc', label: 'Sort: Email (Z-A)' }
];

const validSortModes = new Set<CreationTaskSortMode>(CREATION_TASK_SORT_OPTIONS.map(opt => opt.value));
const emailCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export function normalizeCreationTaskSortMode(value: unknown): CreationTaskSortMode {
  return typeof value === 'string' && validSortModes.has(value as CreationTaskSortMode)
    ? (value as CreationTaskSortMode)
    : 'completed-first';
}

export function readInitialCreationTaskSort(storageKey: string): CreationTaskSortMode {
  try {
    return normalizeCreationTaskSortMode(localStorage.getItem(storageKey));
  } catch {
    return 'completed-first';
  }
}

export function saveCreationTaskSort(storageKey: string, mode: CreationTaskSortMode): void {
  try {
    localStorage.setItem(storageKey, normalizeCreationTaskSortMode(mode));
  } catch {
    // ignore storage errors
  }
}

export function sortCreationTasks<T extends SortableCreationTask>(
  tasks: readonly T[],
  mode: CreationTaskSortMode = 'completed-first'
): T[] {
  const normalizedMode = normalizeCreationTaskSortMode(mode);
  const indexed = tasks.map((task, index) => ({ task, index }));

  indexed.sort((left, right) => {
    const a = left.task;
    const b = right.task;

    if (normalizedMode === 'completed-first') {
      const aCompleted = a.status === 'completed';
      const bCompleted = b.status === 'completed';
      if (aCompleted !== bCompleted) return aCompleted ? -1 : 1;

      if (aCompleted && bCompleted) {
        const aHasCompletedAt = typeof a.completedAt === 'number' && Number.isFinite(a.completedAt);
        const bHasCompletedAt = typeof b.completedAt === 'number' && Number.isFinite(b.completedAt);
        if (aHasCompletedAt !== bHasCompletedAt) return aHasCompletedAt ? -1 : 1;

        const aTime = aHasCompletedAt ? a.completedAt! : a.addedAt;
        const bTime = bHasCompletedAt ? b.completedAt! : b.addedAt;
        if (bTime !== aTime) return bTime - aTime;
      }

      if (b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
      return left.index - right.index;
    }

    if (normalizedMode === 'newest-added') {
      if (b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
      const aDone = typeof a.completedAt === 'number' ? a.completedAt : 0;
      const bDone = typeof b.completedAt === 'number' ? b.completedAt : 0;
      if (bDone !== aDone) return bDone - aDone;
      return left.index - right.index;
    }

    if (normalizedMode === 'oldest-added') {
      if (a.addedAt !== b.addedAt) return a.addedAt - b.addedAt;
      return left.index - right.index;
    }

    const emailDiff = emailCollator.compare(a.email, b.email);
    if (emailDiff !== 0) {
      return normalizedMode === 'email-desc' ? -emailDiff : emailDiff;
    }
    if (b.addedAt !== a.addedAt) return b.addedAt - a.addedAt;
    return left.index - right.index;
  });

  return indexed.map(entry => entry.task);
}

/**
 * Updates a single task in a queue list and moves it to index 0 whenever it
 * newly completes (or receives a newer completion timestamp).
 */
export function applyTaskUpdateWithCompletionOrder<T extends SortableCreationTask>(
  tasks: readonly T[],
  taskId: string,
  updater: (task: T) => T
): T[] {
  let promoted: T | null = null;
  const remaining: T[] = [];

  for (const task of tasks) {
    if (task.id !== taskId) {
      remaining.push(task);
      continue;
    }
    const updated = updater(task);
    const becameCompleted = task.status !== 'completed' && updated.status === 'completed';
    const refreshedCompletion =
      updated.status === 'completed' &&
      typeof updated.completedAt === 'number' &&
      (typeof task.completedAt !== 'number' || updated.completedAt > task.completedAt);

    if (becameCompleted || refreshedCompletion) {
      promoted = updated;
    } else {
      remaining.push(updated);
    }
  }

  return promoted ? [promoted, ...remaining] : remaining;
}

/**
 * Updates status for multiple selected tasks and moves newly completed tasks
 * to the front of the list while preserving their relative order.
 */
export function applyBulkStatusWithCompletionOrder<T extends SortableCreationTask>(
  tasks: readonly T[],
  selectedIds: ReadonlySet<string>,
  nextStatus: T['status'],
  now = Date.now()
): T[] {
  const promoted: T[] = [];
  const rest: T[] = [];

  for (const task of tasks) {
    if (!selectedIds.has(task.id)) {
      rest.push(task);
      continue;
    }
    const wasCompleted = task.status === 'completed';
    const updated: T = {
      ...task,
      status: nextStatus,
      completedAt: nextStatus === 'completed' ? (wasCompleted ? (task.completedAt ?? now) : now) : undefined
    };
    if (nextStatus === 'completed' && !wasCompleted) {
      promoted.push(updated);
    } else {
      rest.push(updated);
    }
  }

  return promoted.length > 0 ? [...promoted, ...rest] : rest;
}

function extractProxyHost(proxyLine: string): string {
  const clean = proxyLine.trim().replace(/^[a-z0-9]+:\/\//i, '');
  const withoutAuth = clean.includes('@') ? clean.slice(clean.lastIndexOf('@') + 1) : clean;
  return (withoutAuth.split(':')[0] || '').toLowerCase();
}

function ipv4Subnets(host: string): { slash16: string; slash24: string } | null {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
  return { slash16: `${parts[0]}.${parts[1]}`, slash24: `${parts[0]}.${parts[1]}.${parts[2]}` };
}

/**
 * Picks the next proxy from `pool` on retry, preferring an untried proxy from a
 * different /16 subnet, then a different /24 subnet, then any untried proxy.
 * When `recentlyUsed` is supplied (ordered oldest -> newest across tasks), fresh
 * proxies not in `recentlyUsed` are preferred first, and otherwise the least-recently
 * used untried proxy is chosen so retries spread across the pool instead of hammering
 * index 0 on every task.
 */
export function pickNextRotatedProxy(
  pool: readonly string[],
  tried: readonly string[],
  currentProxy?: string,
  recentlyUsed: readonly string[] = []
): string {
  const normalizedPool = pool.map(p => p.trim()).filter(Boolean);
  if (normalizedPool.length === 0) return currentProxy ?? '';

  const triedSet = new Set(tried.map(p => p.trim()).filter(Boolean));
  const triedSlash16 = new Set<string>();
  const triedSlash24 = new Set<string>();
  for (const used of triedSet) {
    const subnets = ipv4Subnets(extractProxyHost(used));
    if (subnets) {
      triedSlash16.add(subnets.slash16);
      triedSlash24.add(subnets.slash24);
    }
  }

  const recentLastIndex = new Map<string, number>();
  recentlyUsed.forEach((raw, idx) => {
    const clean = raw.trim();
    if (clean) recentLastIndex.set(clean, idx);
  });

  const pickBest = (candidates: string[]): string | undefined => {
    if (candidates.length === 0) return undefined;
    if (recentLastIndex.size === 0) return candidates[0];
    const fresh = candidates.find(line => !recentLastIndex.has(line));
    if (fresh) return fresh;
    let best = candidates[0];
    let bestOrder = recentLastIndex.get(best) ?? -1;
    for (let i = 1; i < candidates.length; i++) {
      const order = recentLastIndex.get(candidates[i]) ?? -1;
      if (order < bestOrder) {
        best = candidates[i];
        bestOrder = order;
      }
    }
    return best;
  };

  const untried = normalizedPool.filter(line => !triedSet.has(line));
  if (untried.length > 0) {
    const diff16 = untried.filter(line => {
      const subnets = ipv4Subnets(extractProxyHost(line));
      return !subnets || !triedSlash16.has(subnets.slash16);
    });
    const picked16 = pickBest(diff16);
    if (picked16) return picked16;

    const diff24 = untried.filter(line => {
      const subnets = ipv4Subnets(extractProxyHost(line));
      return !subnets || !triedSlash24.has(subnets.slash24);
    });
    const picked24 = pickBest(diff24);
    if (picked24) return picked24;

    return pickBest(untried) ?? untried[0];
  }

  if (normalizedPool.length > 1) {
    const currentIdx = currentProxy ? normalizedPool.findIndex(line => line === currentProxy.trim()) : -1;
    return normalizedPool[(currentIdx + 1) % normalizedPool.length];
  }
  return normalizedPool[0];
}

export function isTerminalTaskFailure(reason: string): boolean {
  return /already exists|already registered|browser window was closed|stopped by user|requires both email and password/i.test(reason || '');
}

/**
 * Failure codes emitted by the Python signup workers (`RESULT: {"code":"..."}`).
 * They let the queue pick a sane retry strategy instead of rotating the proxy every time.
 */
export type SignupFailureCode =
  | 'captcha'
  | 'proxy'
  | 'otp'
  | 'sms'
  | 'exists'
  | 'closed'
  | 'timeout'
  | 'auth_denied'
  | 'unknown';

/**
 * Terminal codes end the retry loop immediately: the account already exists, or the user closed
 * the browser. Everything else gets the full three attempts, each on a freshly rotated exit IP —
 * in the earlier stress logs three accounts (`#2`, `#6`, `#10`) only ever succeeded on attempt 2/3.
 */
const TERMINAL_FAILURE_CODES = new Set<SignupFailureCode>(['exists', 'closed']);

export function normalizeSignupFailureCode(code?: string | null): SignupFailureCode {
  const value = String(code || '').trim().toLowerCase();
  switch (value) {
    case 'captcha':
    case 'proxy':
    case 'otp':
    case 'sms':
    case 'exists':
    case 'closed':
    case 'timeout':
    case 'auth_denied':
      return value;
    default:
      return 'unknown';
  }
}

/**
 * Every retryable failure rotates the exit IP: the browser was closed anyway, so the next attempt
 * is a brand-new session and a fresh IP is the only new variable we control. Terminal codes
 * (`exists`, `closed`) never reach here.
 */
export function shouldRotateProxyForFailure(code?: string | null): boolean {
  const normalized = normalizeSignupFailureCode(code);
  return !TERMINAL_FAILURE_CODES.has(normalized);
}

export function isTerminalFailureCode(code?: string | null): boolean {
  return TERMINAL_FAILURE_CODES.has(normalizeSignupFailureCode(code));
}

/**
 * Failures where the browser never reached the retailer at all: the proxy refused the tunnel, the
 * humanised launcher could not resolve its egress, or the worker process itself could not start.
 *
 * These are infrastructure, not the address. The queue refunds them — the same try number runs
 * again on a fresh proxy — otherwise the one dead endpoint in a pool burns an address that never
 * had a chance to succeed. Matched on the failure text because `classify_failure` reports a 429
 * soft block and a refused tunnel under the same `proxy` code, and only the latter is refundable.
 */
const INFRASTRUCTURE_FAILURE_RE = new RegExp(
  [
    'proxy launch failed',
    'could not discover the egress ip',
    'refused to open the tunnel',
    'geo\\s?timezone\\s?error',
    'err_tunnel_connection_failed',
    'err_proxy_connection_failed',
    'err_http2_protocol_error',
    'err_connection_closed',
    'err_connection_reset',
    'ns_error_proxy_forbidden',
    'failed to launch (?:target|walmart) worker'
  ].join('|'),
  'i'
);

export function isInfrastructureFailure(reason?: string | null): boolean {
  return INFRASTRUCTURE_FAILURE_RE.test(String(reason || ''));
}

/**
 * How many times one task may have a try refunded before the failure is finally counted. Keeps a
 * pool made entirely of dead endpoints from looping forever while still never burning a good
 * address for bad infrastructure.
 */
export const maxInfrastructureRefunds = 2;

// Retry pacing per failure code. A gateway denial gets its own (shorter) table because the next
// attempt runs on a rotated IP, so it is a genuinely new session rather than a repeat.
const PROXY_BACKOFF_MS = [45_000, 90_000, 90_000] as const;
const UNKNOWN_BACKOFF_MS = [30_000, 60_000, 60_000] as const;
const AUTH_DENIED_BACKOFF_MS = [60_000, 90_000, 90_000] as const;

export function retryCooldownForFailure(
  code: string | null | undefined,
  attempt: number,
  fallbackMs = 3000
): number {
  const normalized = normalizeSignupFailureCode(code);
  const index = Math.max(0, Math.min(2, (attempt || 1) - 1));
  if (normalized === 'auth_denied') return AUTH_DENIED_BACKOFF_MS[index];
  // A soft block/429 is the remote server asking us to slow down. Retrying it after 3s keeps the
  // limiter hot, so proxy failures back off in minutes, not seconds.
  if (normalized === 'proxy') return PROXY_BACKOFF_MS[index];
  if (normalized === 'unknown') return UNKNOWN_BACKOFF_MS[index];
  const baseMs =
    normalized === 'captcha'
      ? 15000
      : normalized === 'otp' || normalized === 'sms'
        ? 8000
        : normalized === 'timeout'
          ? 6000
          : fallbackMs;
  return baseMs * Math.max(1, Math.min(3, attempt || 1));
}

/**
 * Spreads a cooldown by +/- `ratio` so a queue never retries on a perfectly periodic beat.
 * `random` is injectable so tests stay deterministic.
 */
export function withCooldownJitter(ms: number, ratio = 0.25, random: () => number = Math.random): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  const spread = Math.round(ms * Math.max(0, ratio));
  const jittered = ms + Math.round((random() * 2 - 1) * spread);
  return Math.max(1000, jittered);
}

/**
 * Failure messages can carry a whole JSON error body (Target's `_ERR_AUTH_DENIED` payload is ~400
 * characters) and were repeated in full twice — once as the terminal status, once as the queue's
 * "stopped without retrying" note. Collapse whitespace and cap the echo so the task log stays readable.
 */
export function condenseFailureMessage(reason: string | null | undefined, limit = 160): string {
  const text = String(reason || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'Signup failed';
  const max = Math.max(20, limit);
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
