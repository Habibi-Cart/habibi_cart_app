import { isManualActionStage } from './creationTaskStatus';

/**
 * Every integration (Outlook, iCloud, Target, Walmart, Topps, Riot, P-Bandai, Pokémon Center, etc.)
 * gets its own independent 2-slot browser pool with no shared global cap.
 */
export const MAX_INTEGRATION_SLOTS = 2;
export const MAX_CREATION_SLOTS = MAX_INTEGRATION_SLOTS;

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

export interface ScheduledStartEntry {
  taskId: string;
  slotIndex: number;
  startAt: number;
  scope: string;
}

export interface IntegrationLiveCount {
  id: string;
  label: string;
  kind: 'email' | 'account';
  runningCount: number;
  queuedCount: number;
  maxSlots: number;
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

export function normalizeIntegrationScope(scope?: string | null): string {
  const clean = String(scope || '').trim().toLowerCase();
  if (!clean || clean === 'email') return 'outlook';
  if (clean === 'icloud-hme' || clean === 'apple') return 'icloud';
  return clean;
}

function entryMatchesScope(entry: { scope?: string } | undefined, scope?: string): boolean {
  if (!entry) return false;
  if (scope === undefined) return true;
  return normalizeIntegrationScope(entry.scope) === normalizeIntegrationScope(scope);
}

export function slotLimitForScope(_scope?: string): number {
  return MAX_INTEGRATION_SLOTS;
}

export function occupiedSlotIndices(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  scope?: string,
  reservedSlotIndices?: ReadonlySet<number>
): Set<number> {
  const used = new Set<number>();
  if (reservedSlotIndices) {
    for (const idx of reservedSlotIndices) used.add(idx);
  }
  for (const entry of Object.values(activeSlots)) {
    if (entryMatchesScope(entry, scope)) used.add(entry.slotIndex);
  }
  for (const entry of Object.values(retryingTasks)) {
    if (entryMatchesScope(entry, scope)) used.add(entry.slotIndex);
  }
  return used;
}

export function countOccupiedSlots(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  scope?: string
): number {
  const taskIds = new Set<string>();
  for (const entry of Object.values(activeSlots)) {
    if (entryMatchesScope(entry, scope)) taskIds.add(entry.taskId);
  }
  for (const entry of Object.values(retryingTasks)) {
    if (entryMatchesScope(entry, scope)) taskIds.add(entry.taskId);
  }
  return taskIds.size;
}

export function countOccupiedSlotsForScope(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  scope: string
): number {
  return countOccupiedSlots(activeSlots, retryingTasks, scope);
}

export function countFreeSlots(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  maxSlots = MAX_INTEGRATION_SLOTS,
  scope?: string,
  reserved: number | ReadonlySet<number> = 0
): number {
  const reservedCount = typeof reserved === 'number' ? reserved : reserved.size;
  return Math.max(0, maxSlots - countOccupiedSlots(activeSlots, retryingTasks, scope) - Math.max(0, reservedCount));
}

export function allocateFreeSlotIndex(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>,
  preferredSlotIndex?: number,
  maxSlots = MAX_INTEGRATION_SLOTS,
  scope?: string,
  reservedSlotIndices?: ReadonlySet<number>
): number | null {
  if (countOccupiedSlots(activeSlots, retryingTasks, scope) + (reservedSlotIndices?.size ?? 0) >= maxSlots) {
    return null;
  }
  const used = occupiedSlotIndices(activeSlots, retryingTasks, scope, reservedSlotIndices);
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
  excludeTaskId?: string,
  scope?: string
): Set<string> {
  const proxies = new Set<string>();
  for (const entry of Object.values(activeSlots)) {
    if (excludeTaskId && entry.taskId === excludeTaskId) continue;
    if (!entryMatchesScope(entry, scope)) continue;
    const clean = normalizeSlotProxy(entry.proxy);
    if (clean) proxies.add(clean);
  }
  for (const entry of Object.values(retryingTasks)) {
    if (excludeTaskId && entry.taskId === excludeTaskId) continue;
    if (!entryMatchesScope(entry, scope)) continue;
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

export function countActionRequiredForScope(
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>,
  taskStatusStages: Readonly<Record<string, string>>,
  scope?: string
): number {
  let count = 0;
  for (const entry of Object.values(activeSlots)) {
    if (!entryMatchesScope(entry, scope)) continue;
    if (isManualActionStage(taskStatusStages[entry.taskId])) count += 1;
  }
  return count;
}

export function buildSlotViewModels<TTask extends { id: string; email: string }>(params: {
  allTasks: readonly TTask[];
  activeSlots: Readonly<Record<string, ActiveSlotEntry>>;
  retryingTasks: Readonly<Record<string, RetryingSlotEntry>>;
  taskStatusStages: Readonly<Record<string, string>>;
  taskStatusMessages: Readonly<Record<string, string>>;
  maxSlots?: number;
  scope?: string;
}): SlotViewModel<TTask>[] {
  const {
    allTasks,
    activeSlots,
    retryingTasks,
    taskStatusStages,
    taskStatusMessages,
    maxSlots = MAX_INTEGRATION_SLOTS,
    scope
  } = params;
  const byId = new Map(allTasks.map(t => [t.id, t]));
  const models: SlotViewModel<TTask>[] = [];

  for (let slotIndex = 0; slotIndex < maxSlots; slotIndex++) {
    const activeEntry =
      Object.values(activeSlots).find(e => entryMatchesScope(e, scope) && e.slotIndex === slotIndex) ?? null;
    const retryingEntry = activeEntry
      ? null
      : Object.values(retryingTasks).find(e => entryMatchesScope(e, scope) && e.slotIndex === slotIndex) ?? null;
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
