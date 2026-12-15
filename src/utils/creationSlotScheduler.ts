import { isManualActionStage } from './creationTaskStatus';

export const MAX_CREATION_SLOTS = 2;

export interface ActiveSlotEntry {
  taskId: string;
  slotIndex: number;
  startedAt: number;
  proxy?: string;
  scope?: string;
}

export interface RetryingSlotEntry {
  taskId: string;
  slotIndex: number;
  attempt: number;
  reason?: string;
  proxy?: string;
  retryAt: number;
  scope?: string;
}

export interface SlotViewModel<TTask extends { id: string; email: string }> {
  slotIndex: number;
  label: string;
  state: 'idle' | 'running' | 'retrying' | 'action_required';
  task: TTask | null;
  activeEntry: ActiveSlotEntry | null;
  retryingEntry: RetryingSlotEntry | null;
  stage: string;
  statusMessage: string;
}

export function normalizeSlotProxy(proxy?: string | null): string {
  return String(proxy || '').trim();
}

export function occupiedSlotIndices(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>
): Set<number> {
  const used = new Set<number>();
  for (const entry of Object.values(activeSlots)) {
    used.add(entry.slotIndex);
  }
  for (const entry of Object.values(retryingTasks)) {
    used.add(entry.slotIndex);
  }
  return used;
}

export function countOccupiedSlots(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>
): number {
  const taskIds = new Set<string>([
    ...Object.keys(activeSlots),
    ...Object.keys(retryingTasks)
  ]);
  return taskIds.size;
}

export function countFreeSlots(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  maxSlots = MAX_CREATION_SLOTS
): number {
  return Math.max(0, maxSlots - countOccupiedSlots(activeSlots, retryingTasks));
}

export function allocateFreeSlotIndex(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  preferredSlotIndex?: number,
  maxSlots = MAX_CREATION_SLOTS
): number | null {
  const used = occupiedSlotIndices(activeSlots, retryingTasks);
  if (
    typeof preferredSlotIndex === 'number' &&
    preferredSlotIndex >= 0 &&
    preferredSlotIndex < maxSlots &&
    !used.has(preferredSlotIndex)
  ) {
    return preferredSlotIndex;
  }
  for (let i = 0; i < maxSlots; i++) {
    if (!used.has(i)) return i;
  }
  return null;
}

export function collectActiveProxies(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  excludeTaskId?: string
): Set<string> {
  const proxies = new Set<string>();
  for (const entry of Object.values(activeSlots)) {
    if (excludeTaskId && entry.taskId === excludeTaskId) continue;
    const clean = normalizeSlotProxy(entry.proxy);
    if (clean) proxies.add(clean);
  }
  for (const entry of Object.values(retryingTasks)) {
    if (excludeTaskId && entry.taskId === excludeTaskId) continue;
    const clean = normalizeSlotProxy(entry.proxy);
    if (clean) proxies.add(clean);
  }
  return proxies;
}

export function isTaskInActiveOrRetrying(
  taskId: string,
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>
): boolean {
  return Boolean(activeSlots[taskId] || retryingTasks[taskId]);
}

export function slotIndexForTask(
  taskId: string,
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>
): number | null {
  if (activeSlots[taskId]) return activeSlots[taskId].slotIndex;
  if (retryingTasks[taskId]) return retryingTasks[taskId].slotIndex;
  return null;
}

export function buildSlotViewModels<TTask extends { id: string; email: string }>(params: {
  allTasks: readonly TTask[];
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>;
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>;
  taskStatusStages: Readonly<Record<string, string>>;
  taskStatusMessages: Readonly<Record<string, string>>;
  maxSlots?: number;
}): SlotViewModel<TTask>[] {
  const {
    allTasks,
    activeSlots,
    retryingTasks,
    taskStatusStages,
    taskStatusMessages,
    maxSlots = MAX_CREATION_SLOTS
  } = params;
  const byId = new Map(allTasks.map(t => [t.id, t]));
  const models: SlotViewModel<TTask>[] = [];

  for (let slotIndex = 0; slotIndex < maxSlots; slotIndex++) {
    const activeEntry = Object.values(activeSlots).find(e => e.slotIndex === slotIndex) ?? null;
    const retryingEntry = activeEntry
      ? null
      : Object.values(retryingTasks).find(e => e.slotIndex === slotIndex) ?? null;
    const taskId = activeEntry?.taskId ?? retryingEntry?.taskId ?? '';
    const task = taskId ? byId.get(taskId) ?? null : null;
    const stage = taskId ? taskStatusStages[taskId] ?? '' : '';
    const statusMessage = taskId ? taskStatusMessages[taskId] ?? '' : '';
    const state: SlotViewModel<TTask>['state'] = activeEntry
      ? isManualActionStage(stage)
        ? 'action_required'
        : 'running'
      : retryingEntry
        ? 'retrying'
        : 'idle';

    models.push({
      slotIndex,
      label: `Slot ${slotIndex + 1}`,
      state,
      task,
      activeEntry,
      retryingEntry,
      stage,
      statusMessage
    });
  }
  return models;
}

export function countActionRequiredSlots<TTask extends { id: string; email: string }>(
  slots: readonly SlotViewModel<TTask>[]
): number {
  return slots.filter(slot => slot.state === 'action_required').length;
}
