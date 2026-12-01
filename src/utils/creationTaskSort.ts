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
