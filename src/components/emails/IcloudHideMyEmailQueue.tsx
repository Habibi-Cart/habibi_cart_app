import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  BookmarkPlus,
  Check,
  Clock,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  FileText,
  Folder,
  KeyRound,
  Mail,
  Pencil,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { useContextMenu } from '../common/ContextMenu';
import { EmailDialog } from './EmailAccountEditor';
import { useProfileStore } from '../../store/useProfileStore';
import {
  ICLOUD_HME_LABEL,
  ICLOUD_HME_MAX_PER_HOUR,
  computeNextHmeDelayMs,
  createPlaceholderIcloudGroup,
  formatHmeCountdown,
  pruneHourlyTimestamps,
  saveIcloudHmeQueue,
  type IcloudConnectedAccount,
  type IcloudCreatedEmail,
  type IcloudHmeGroup,
  type IcloudHmeQueueState
} from '../../utils/icloudHmeStorage';
import {
  CreationQueueSummaryBar,
  SaveToSavedEmailsDialog,
  SharedTaskLogsDialog,
  hideBrowserStorageKey,
  loadProxyPoolForGroup,
  maxStoredTaskLogs,
  proxyGroupDisplay,
  readInitialHideBrowser,
  readInitialStaggerSeconds,
  staggerOptions,
  staggerStorageKey,
  taskDateFormat,
  type SharedLogEntry
} from './creationQueueShared';
import {
  MAX_INTEGRATION_SLOTS,
  type IntegrationLiveCount,
  type ScheduledStartEntry
} from '../../utils/creationSlotScheduler';
import type { ProxySettings } from '../../types/desktop';
import { logCreatorEvent } from '../../utils/creatorTestLogger';

type IcloudPaneView = 'accounts' | 'completed';

interface TwoFaPromptState {
  accountId: string;
  email: string;
  message: string;
}

export function IcloudHideMyEmailQueue({
  queue,
  onQueueChange,
  addingTask,
  onCloseTask,
  proxies,
  onActiveStateChange,
  integrationCounts,
  onSelectIntegration
}: {
  queue: IcloudHmeQueueState;
  onQueueChange: (queue: IcloudHmeQueueState) => void;
  addingTask: boolean;
  onCloseTask: () => void;
  proxies?: ProxySettings;
  onActiveStateChange?: (state: { runningCount: number; queuedCount: number }) => void;
  integrationCounts?: readonly IntegrationLiveCount[];
  onSelectIntegration?: (id: string) => void;
}) {
  const [selectedGroupId, setSelectedGroupId] = useState(() => queue.groups[0]?.id ?? '');
  const [activeView, setActiveView] = useState<IcloudPaneView>('accounts');
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [renamingGroupId, setRenamingGroupId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [searchText, setSearchText] = useState('');
  const [error, setError] = useState('');

  // Add / Edit Apple Account form state
  const [editingAccount, setEditingAccount] = useState<IcloudConnectedAccount | null>(null);
  const [formEmail, setFormEmail] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [showFormPassword, setShowFormPassword] = useState(false);
  const [formProxyGroupId, setFormProxyGroupId] = useState('');
  const [formBusy, setFormBusy] = useState(false);

  // Runtime state for running & queued iCloud tasks (2 slots shared across all iCloud groups)
  const [runningAccountIds, setRunningAccountIds] = useState<Set<string>>(() => new Set());
  const runningAccountIdsRef = useRef<Set<string>>(runningAccountIds);
  runningAccountIdsRef.current = runningAccountIds;
  const [runningSlotById, setRunningSlotById] = useState<Record<string, number>>({});
  const runningSlotByIdRef = useRef<Record<string, number>>({});
  runningSlotByIdRef.current = runningSlotById;
  const [queuedAccountIds, setQueuedAccountIds] = useState<string[]>([]);
  const queuedAccountIdsRef = useRef<string[]>(queuedAccountIds);
  queuedAccountIdsRef.current = queuedAccountIds;
  const [scheduledStarts, setScheduledStarts] = useState<Record<string, ScheduledStartEntry>>({});
  const scheduledStartsRef = useRef<Record<string, ScheduledStartEntry>>(scheduledStarts);
  scheduledStartsRef.current = scheduledStarts;
  const staggerTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const nextLaunchAllowedAtRef = useRef<number>(0);
  const [isQueueActive, setIsQueueActive] = useState(false);
  const isQueueActiveRef = useRef(isQueueActive);
  isQueueActiveRef.current = isQueueActive;
  const [staggerSeconds, setStaggerSeconds] = useState<number>(readInitialStaggerSeconds);
  const staggerSecondsRef = useRef(staggerSeconds);
  staggerSecondsRef.current = staggerSeconds;
  const [hideBrowser, setHideBrowser] = useState<boolean>(readInitialHideBrowser);
  const hideBrowserRef = useRef(hideBrowser);
  hideBrowserRef.current = hideBrowser;
  const [selectedAccountIds, setSelectedAccountIds] = useState<Set<string>>(() => new Set());
  const [statusMessages, setStatusMessages] = useState<Record<string, string>>({});
  const [statusStages, setStatusStages] = useState<Record<string, string>>({});
  const [taskLogs, setTaskLogs] = useState<Record<string, SharedLogEntry[]>>({});
  const [viewingLogsAccountId, setViewingLogsAccountId] = useState('');

  // Per-account queued 2FA verification prompts so two concurrent Apple sessions never overwrite each other
  const [pendingTwoFaQueue, setPendingTwoFaQueue] = useState<TwoFaPromptState[]>([]);
  const twoFaPrompt = pendingTwoFaQueue[0] ?? null;
  const [twoFaCode, setTwoFaCode] = useState('');
  const [twoFaSubmitting, setTwoFaSubmitting] = useState(false);
  const [twoFaError, setTwoFaError] = useState('');

  function enqueueTwoFaPrompt(nextPrompt: TwoFaPromptState) {
    setPendingTwoFaQueue(prev => {
      const idx = prev.findIndex(item => item.accountId === nextPrompt.accountId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = nextPrompt;
        return copy;
      }
      return [...prev, nextPrompt];
    });
  }

  function dismissTwoFaPrompt(accountId: string) {
    setPendingTwoFaQueue(prev => prev.filter(item => item.accountId !== accountId));
  }

  // Completed emails selection & copy / save dialogs
  const [selectedCompletedIds, setSelectedCompletedIds] = useState<Set<string>>(() => new Set());
  const [copiedId, setCopiedId] = useState('');
  const [saveToLibraryEmails, setSaveToLibraryEmails] = useState<{ email: string }[] | null>(null);

  // 1-second ticker so hourly rate-limit countdowns update smoothly
  const [clockNow, setClockNow] = useState(() => Date.now());

  const showToast = useProfileStore(s => s.showToast);
  const menu = useContextMenu();

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const onQueueChangeRef = useRef(onQueueChange);
  onQueueChangeRef.current = onQueueChange;
  const taskLogsRef = useRef(taskLogs);
  taskLogsRef.current = taskLogs;
  const onActiveStateChangeRef = useRef(onActiveStateChange);
  onActiveStateChangeRef.current = onActiveStateChange;

  const scheduledEntries = Object.values(scheduledStarts).sort((a, b) => a.startAt - b.startAt);
  const totalQueuedCount = queuedAccountIds.length + scheduledEntries.length;
  const earliestScheduled = scheduledEntries[0] ?? null;
  const staggerCountdown = earliestScheduled ? Math.max(1, Math.ceil((earliestScheduled.startAt - clockNow) / 1000)) : 0;

  useEffect(() => {
    onActiveStateChangeRef.current?.({ runningCount: runningAccountIds.size, queuedCount: totalQueuedCount });
  }, [runningAccountIds.size, totalQueuedCount]);

  useEffect(() => () => {
    for (const timer of Object.values(staggerTimersRef.current)) {
      clearTimeout(timer);
    }
    staggerTimersRef.current = {};
    onActiveStateChangeRef.current?.({ runningCount: 0, queuedCount: 0 });
  }, []);

  useEffect(() => {
    const intervalMs = Object.keys(scheduledStarts).length > 0 ? 500 : 1000;
    const timer = window.setInterval(() => setClockNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [scheduledStarts]);

  const group = queue.groups.find(g => g.id === selectedGroupId) ?? queue.groups[0];

  useEffect(() => {
    if (!group && queue.groups[0]) {
      setSelectedGroupId(queue.groups[0].id);
    }
  }, [group, queue.groups]);

  function save(nextGroups: IcloudHmeGroup[]): boolean {
    if (saveIcloudHmeQueue(nextGroups)) {
      queueRef.current = { groups: nextGroups, error: '' };
      onQueueChangeRef.current({ groups: nextGroups, error: '' });
      setError('');
      return true;
    }
    setError('Could not save Apple Hide My Email groups on this computer.');
    return false;
  }

  function appendLog(accountId: string, entry: SharedLogEntry): SharedLogEntry[] {
    const prev = taskLogsRef.current[accountId] ?? [];
    const next = [...prev, entry].slice(-maxStoredTaskLogs);
    taskLogsRef.current = { ...taskLogsRef.current, [accountId]: next };
    setTaskLogs(current => ({ ...current, [accountId]: next }));
    return next;
  }

  // Subscribe to progress events from desktop/outlook.cjs -> icloud-hme-task.cjs
  useEffect(() => {
    const unsub = window.desktopApp?.outlook?.onSignupProgress?.(progress => {
      const accountId = progress.taskId;
      if (!accountId) return;

      const currentGroups = queueRef.current.groups;
      const owningGroup = currentGroups.find(g => g.accounts.some(a => a.id === accountId));
      if (!owningGroup) return;
      const acct = owningGroup.accounts.find(a => a.id === accountId);
      if (!acct) return;

      const ts = progress.timestamp || new Date().toISOString();
      const updatedLogs = appendLog(accountId, {
        timestamp: ts,
        stage: progress.stage || 'info',
        message: progress.message || ''
      });

      setStatusStages(prev => ({ ...prev, [accountId]: progress.stage || 'info' }));
      setStatusMessages(prev => ({ ...prev, [accountId]: progress.message || '' }));

      if (progress.stage === '2fa_required') {
        setTwoFaError('');
        setTwoFaCode('');
        enqueueTwoFaPrompt({
          accountId,
          email: acct.email,
          message: progress.message || 'Enter the 6-digit Apple verification code.'
        });
        return;
      }

      if (progress.stage === '2fa_submitting' || progress.stage === 'trusting' || progress.stage === 'session_connected') {
        dismissTwoFaPrompt(accountId);
      }

      if (progress.stage === 'session_connected') {
        const now = Date.now();
        const nextGroups = queueRef.current.groups.map(g =>
          g.id === owningGroup.id
            ? {
                ...g,
                accounts: g.accounts.map(a =>
                  a.id === accountId
                    ? { ...a, sessionConnected: true, lastConnectedAt: now, lastStatusMessage: progress.message, lastLogs: updatedLogs }
                    : a
                )
              }
            : g
        );
        save(nextGroups);
        return;
      }

      if (progress.createdEmail?.email) {
        const created = progress.createdEmail;
        const createdAt = Number(created.createdAt) || Date.now();
        const newEntry: IcloudCreatedEmail = {
          id: created.id || crypto.randomUUID(),
          email: created.email,
          label: created.label || ICLOUD_HME_LABEL,
          sourceAccountId: accountId,
          sourceAccountEmail: acct.email,
          createdAt
        };
        const nextGroups = queueRef.current.groups.map(g => {
          if (g.id !== owningGroup.id) return g;
          const alreadyHas = g.completedEmails.some(e => e.email.toLowerCase() === newEntry.email.toLowerCase());
          return {
            ...g,
            accounts: g.accounts.map(a =>
              a.id === accountId
                ? {
                    ...a,
                    sessionConnected: true,
                    lastConnectedAt: a.lastConnectedAt ?? createdAt,
                    createdTimestamps: [...pruneHourlyTimestamps(a.createdTimestamps, createdAt), createdAt],
                    lastStatusMessage: `Created ${newEntry.email}`,
                    lastLogs: updatedLogs
                  }
                : a
            ),
            completedEmails: alreadyHas ? g.completedEmails : [newEntry, ...g.completedEmails]
          };
        });
        save(nextGroups);
        showToast(`Created Hide My Email: ${newEntry.email}`);
        return;
      }

      if (progress.status === 'stopped' || progress.status === 'failed' || progress.status === 'completed') {
        const nextRunning = new Set(runningAccountIdsRef.current);
        nextRunning.delete(accountId);
        runningAccountIdsRef.current = nextRunning;
        setRunningAccountIds(nextRunning);

        const nextSlots = { ...runningSlotByIdRef.current };
        delete nextSlots[accountId];
        runningSlotByIdRef.current = nextSlots;
        setRunningSlotById(nextSlots);

        dismissTwoFaPrompt(accountId);
        const msgLower = (progress.message || '').toLowerCase();
        const clearSession =
          progress.status === 'failed' &&
          (msgLower.includes('sign-in') ||
            msgLower.includes('sign in') ||
            msgLower.includes('signed out') ||
            msgLower.includes('could not open icloud+ hide my email'));
        const nextGroups = queueRef.current.groups.map(g =>
          g.id === owningGroup.id
            ? {
                ...g,
                accounts: g.accounts.map(a =>
                  a.id === accountId
                    ? {
                        ...a,
                        sessionConnected: clearSession ? false : a.sessionConnected,
                        lastStatusMessage: progress.message,
                        lastLogs: updatedLogs
                      }
                    : a
                )
              }
            : g
        );
        save(nextGroups);
        if (progress.status !== 'stopped') {
          notifySlotFreedAndPumpRef.current();
        }
      }
    });
    return () => unsub?.();
  }, [showToast]);

  // Reset Add form whenever modal opens
  useEffect(() => {
    if (addingTask) {
      setEditingAccount(null);
      setFormEmail('');
      setFormPassword('');
      setShowFormPassword(false);
      setFormProxyGroupId('');
      setError('');
    }
  }, [addingTask]);

  function openEditAccount(account: IcloudConnectedAccount) {
    setEditingAccount(account);
    setFormEmail(account.email);
    setFormPassword(account.password);
    setShowFormPassword(false);
    setFormProxyGroupId(account.proxyGroupId ?? '');
    setError('');
  }

  function closeAccountModal() {
    setError('');
    setEditingAccount(null);
    onCloseTask();
  }

  async function handleSaveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!group) return;
    const cleanEmail = formEmail.trim().toLowerCase();
    const cleanPassword = formPassword.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Enter a valid Apple ID email address.');
      return;
    }
    if (!cleanPassword) {
      setError('Enter the Apple ID password.');
      return;
    }

    const duplicate = group.accounts.some(
      a => a.email.toLowerCase() === cleanEmail && a.id !== editingAccount?.id
    );
    if (duplicate) {
      setError('That Apple ID is already added to this group.');
      return;
    }

    setFormBusy(true);
    try {
      let resolvedProxy: string | undefined;
      if (formProxyGroupId) {
        const pool = await loadProxyPoolForGroup(formProxyGroupId, proxies);
        if (pool.length > 0) {
          resolvedProxy = pool[Math.floor(Math.random() * pool.length)];
        }
      }

      if (editingAccount) {
        const nextGroups = queue.groups.map(g =>
          g.id === group.id
            ? {
                ...g,
                accounts: g.accounts.map(a =>
                  a.id === editingAccount.id
                    ? {
                        ...a,
                        email: cleanEmail,
                        password: cleanPassword,
                        proxyGroupId: formProxyGroupId || undefined,
                        proxy: formProxyGroupId ? (resolvedProxy ?? a.proxy) : undefined
                      }
                    : a
                )
              }
            : g
        );
        if (save(nextGroups)) {
          showToast(`Updated Apple account ${cleanEmail}.`);
          closeAccountModal();
        }
      } else {
        const created: IcloudConnectedAccount = {
          id: crypto.randomUUID(),
          email: cleanEmail,
          password: cleanPassword,
          proxyGroupId: formProxyGroupId || undefined,
          proxy: resolvedProxy,
          sessionConnected: false,
          addedAt: Date.now(),
          createdTimestamps: []
        };
        const nextGroups = queue.groups.map(g =>
          g.id === group.id ? { ...g, accounts: [created, ...g.accounts] } : g
        );
        if (save(nextGroups)) {
          setActiveView('accounts');
          showToast(`Added Apple account ${cleanEmail}.`);
          closeAccountModal();
        }
      }
    } finally {
      setFormBusy(false);
    }
  }

  function updateStaggerSeconds(nextSec: number) {
    const clamped = Math.max(0, Math.min(300, Math.round(nextSec)));
    setStaggerSeconds(clamped);
    staggerSecondsRef.current = clamped;
    try {
      localStorage.setItem(staggerStorageKey, String(clamped));
    } catch {
      // ignore
    }
  }

  function setScheduledStartEntry(accountId: string, entry: ScheduledStartEntry | null) {
    const next = { ...scheduledStartsRef.current };
    if (entry) next[accountId] = entry;
    else delete next[accountId];
    scheduledStartsRef.current = next;
    setScheduledStarts(next);
  }

  function clearScheduledStartFor(accountId: string) {
    const timer = staggerTimersRef.current[accountId];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete staggerTimersRef.current[accountId];
    }
    if (scheduledStartsRef.current[accountId]) {
      setScheduledStartEntry(accountId, null);
    }
  }

  function clearAllScheduledStarts() {
    for (const [accountId, timer] of Object.entries(staggerTimersRef.current)) {
      clearTimeout(timer);
      delete staggerTimersRef.current[accountId];
    }
    nextLaunchAllowedAtRef.current = 0;
    if (Object.keys(scheduledStartsRef.current).length > 0) {
      scheduledStartsRef.current = {};
      setScheduledStarts({});
    }
  }

  function allocateFreeIcloudSlot(preferredSlot?: number): number | null {
    const used = new Set<number>([
      ...Object.values(runningSlotByIdRef.current),
      ...Object.values(scheduledStartsRef.current).map(s => s.slotIndex)
    ]);
    if (
      typeof preferredSlot === 'number' &&
      preferredSlot >= 0 &&
      preferredSlot < MAX_INTEGRATION_SLOTS &&
      !used.has(preferredSlot)
    ) {
      return preferredSlot;
    }
    for (let i = 0; i < MAX_INTEGRATION_SLOTS; i++) {
      if (!used.has(i)) return i;
    }
    return null;
  }

  async function launchSingleAccount(account: IcloudConnectedAccount, preferredSlot?: number) {
    if (runningAccountIdsRef.current.has(account.id)) return;
    if (!window.desktopApp?.outlook?.startSignupTask) {
      showToast('Apple Hide My Email tasks require the desktop app.');
      return;
    }

    const usedWithoutSelf = new Set<number>([
      ...Object.values(runningSlotByIdRef.current),
      ...Object.values(scheduledStartsRef.current)
        .filter(s => s.taskId !== account.id)
        .map(s => s.slotIndex)
    ]);
    let slotIndex: number | null = null;
    if (
      typeof preferredSlot === 'number' &&
      preferredSlot >= 0 &&
      preferredSlot < MAX_INTEGRATION_SLOTS &&
      !usedWithoutSelf.has(preferredSlot)
    ) {
      slotIndex = preferredSlot;
    } else {
      for (let i = 0; i < MAX_INTEGRATION_SLOTS; i++) {
        if (!usedWithoutSelf.has(i)) {
          slotIndex = i;
          break;
        }
      }
    }
    if (slotIndex === null) {
      showToast(`Both iCloud browser slots (${MAX_INTEGRATION_SLOTS}) are busy.`);
      return;
    }

    // Reserve the slot synchronously before async proxy lookup
    const nextRunning = new Set(runningAccountIdsRef.current);
    nextRunning.add(account.id);
    runningAccountIdsRef.current = nextRunning;
    setRunningAccountIds(nextRunning);
    const nextSlots = { ...runningSlotByIdRef.current, [account.id]: slotIndex };
    runningSlotByIdRef.current = nextSlots;
    setRunningSlotById(nextSlots);

    const activeProxySet = new Set(
      queueRef.current.groups
        .flatMap(g => g.accounts)
        .filter(a => a.id !== account.id && runningAccountIdsRef.current.has(a.id) && a.proxy?.trim())
        .map(a => a.proxy!.trim())
    );
    let launchProxy = account.proxy?.trim() || undefined;
    const proxyCollides = Boolean(launchProxy && activeProxySet.has(launchProxy));
    if (account.proxyGroupId && (!launchProxy || proxyCollides)) {
      const pool = await loadProxyPoolForGroup(account.proxyGroupId, proxies, { excludeActive: true, scope: 'icloud' });
      const available = pool.filter(line => !activeProxySet.has(line.trim()));
      const candidates = available.length > 0 ? available : pool;
      if (candidates.length > 0) {
        launchProxy = candidates[Math.floor(Math.random() * candidates.length)];
      }
    }

    const recentTimestamps = pruneHourlyTimestamps(account.createdTimestamps);
    setTaskLogs(prev => ({ ...prev, [account.id]: [] }));
    taskLogsRef.current = { ...taskLogsRef.current, [account.id]: [] };
    setStatusStages(prev => ({ ...prev, [account.id]: 'starting' }));
    setStatusMessages(prev => ({ ...prev, [account.id]: 'Launching Apple Hide My Email browser...' }));
    logCreatorEvent('queue.launch_task', {
      headless: hideBrowserRef.current,
      proxyGroupId: account.proxyGroupId || null,
      hasProxy: Boolean(launchProxy)
    }, { source: 'queue', taskId: account.id, slotIndex, retailer: 'icloud-hme', email: account.email });

    const res = await window.desktopApp.outlook.startSignupTask({
      task: {
        id: account.id,
        accountId: account.id,
        provider: 'icloud-hme',
        email: account.email,
        password: account.password,
        proxy: launchProxy,
        proxyGroupId: account.proxyGroupId,
        slotIndex,
        label: ICLOUD_HME_LABEL,
        existingTimestamps: recentTimestamps,
        headless: hideBrowserRef.current
      }
    });

    if (res?.error || !res?.value?.started) {
      const cleanedRunning = new Set(runningAccountIdsRef.current);
      cleanedRunning.delete(account.id);
      runningAccountIdsRef.current = cleanedRunning;
      setRunningAccountIds(cleanedRunning);
      const cleanedSlots = { ...runningSlotByIdRef.current };
      delete cleanedSlots[account.id];
      runningSlotByIdRef.current = cleanedSlots;
      setRunningSlotById(cleanedSlots);

      const msg = res?.error || 'Could not start Apple Hide My Email task.';
      setStatusStages(prev => ({ ...prev, [account.id]: 'failed' }));
      setStatusMessages(prev => ({ ...prev, [account.id]: msg }));
      showToast(msg);
      if (isQueueActiveRef.current) {
        scheduleNextInQueue();
      }
    } else if (typeof res.value?.slotIndex === 'number' && res.value.slotIndex !== slotIndex) {
      const updatedSlots = { ...runningSlotByIdRef.current, [account.id]: res.value!.slotIndex! };
      runningSlotByIdRef.current = updatedSlots;
      setRunningSlotById(updatedSlots);
    }
  }

  function scheduleNextInQueue() {
    if (!isQueueActiveRef.current) return;
    const allAccounts = new Map(queueRef.current.groups.flatMap(g => g.accounts).map(a => [a.id, a]));
    const activeOrScheduled = new Set<string>([
      ...runningAccountIdsRef.current,
      ...Object.keys(scheduledStartsRef.current)
    ]);
    let remainingIds = queuedAccountIdsRef.current.filter(id => !activeOrScheduled.has(id) && allAccounts.has(id));
    if (remainingIds.length !== queuedAccountIdsRef.current.length) {
      queuedAccountIdsRef.current = remainingIds;
      setQueuedAccountIds(remainingIds);
    }

    while (remainingIds.length > 0) {
      const freeSlot = allocateFreeIcloudSlot();
      if (freeSlot === null) break;

      const [nextId, ...restIds] = remainingIds;
      remainingIds = restIds;
      queuedAccountIdsRef.current = restIds;
      setQueuedAccountIds(restIds);

      const nextAccount = allAccounts.get(nextId);
      if (!nextAccount) continue;

      const delay = staggerSecondsRef.current;
      const now = Date.now();
      const waitMs = delay > 0 ? Math.max(0, nextLaunchAllowedAtRef.current - now) : 0;
      if (waitMs <= 0) {
        if (delay > 0) {
          nextLaunchAllowedAtRef.current = now + delay * 1000;
        }
        void launchSingleAccount(nextAccount, freeSlot);
        continue;
      }

      const startAt = now + waitMs;
      nextLaunchAllowedAtRef.current = startAt + delay * 1000;
      setScheduledStartEntry(nextId, {
        taskId: nextId,
        slotIndex: freeSlot,
        startAt,
        scope: 'icloud'
      });
      setClockNow(now);
      staggerTimersRef.current[nextId] = setTimeout(() => {
        delete staggerTimersRef.current[nextId];
        setScheduledStartEntry(nextId, null);
        if (!isQueueActiveRef.current) return;
        const latestAccount = queueRef.current.groups.flatMap(g => g.accounts).find(a => a.id === nextId);
        if (latestAccount) {
          void launchSingleAccount(latestAccount, freeSlot);
        }
        if (isQueueActiveRef.current) {
          scheduleNextInQueue();
        }
      }, waitMs);
    }

    if (
      queuedAccountIdsRef.current.length === 0 &&
      Object.keys(scheduledStartsRef.current).length === 0 &&
      runningAccountIdsRef.current.size === 0
    ) {
      nextLaunchAllowedAtRef.current = 0;
      isQueueActiveRef.current = false;
      setIsQueueActive(false);
    }
  }

  function notifySlotFreedAndPump() {
    if (!isQueueActiveRef.current) return;
    if (queuedAccountIdsRef.current.length > 0 && staggerSecondsRef.current > 0) {
      nextLaunchAllowedAtRef.current = Math.max(
        nextLaunchAllowedAtRef.current,
        Date.now() + staggerSecondsRef.current * 1000
      );
    }
    scheduleNextInQueue();
  }
  const notifySlotFreedAndPumpRef = useRef(notifySlotFreedAndPump);
  notifySlotFreedAndPumpRef.current = notifySlotFreedAndPump;

  function skipStaggerWait() {
    const entries = Object.values(scheduledStartsRef.current).sort((a, b) => a.startAt - b.startAt);
    const earliest = entries[0];
    if (!earliest || !isQueueActiveRef.current) return;
    clearScheduledStartFor(earliest.taskId);
    if (staggerSecondsRef.current > 0) {
      nextLaunchAllowedAtRef.current = Date.now() + staggerSecondsRef.current * 1000;
    }
    const latestAccount = queueRef.current.groups.flatMap(g => g.accounts).find(a => a.id === earliest.taskId);
    if (latestAccount) {
      void launchSingleAccount(latestAccount, earliest.slotIndex);
    }
    if (isQueueActiveRef.current) {
      scheduleNextInQueue();
    }
  }

  function removeAccountFromQueue(accountId: string) {
    if (scheduledStartsRef.current[accountId]) {
      clearScheduledStartFor(accountId);
      if (isQueueActiveRef.current) scheduleNextInQueue();
      return;
    }
    const nextQueue = queuedAccountIdsRef.current.filter(id => id !== accountId);
    queuedAccountIdsRef.current = nextQueue;
    setQueuedAccountIds(nextQueue);
    if (
      nextQueue.length === 0 &&
      Object.keys(scheduledStartsRef.current).length === 0 &&
      runningAccountIdsRef.current.size === 0
    ) {
      isQueueActiveRef.current = false;
      setIsQueueActive(false);
    }
  }

  function startBatchAccounts(accountsToRun: IcloudConnectedAccount[]) {
    if (!accountsToRun.length) return;
    if (!window.desktopApp?.outlook?.startSignupTask) {
      showToast('Apple Hide My Email tasks require the desktop app.');
      return;
    }
    isQueueActiveRef.current = true;
    setIsQueueActive(true);
    const existing = new Set<string>([
      ...runningAccountIdsRef.current,
      ...Object.keys(scheduledStartsRef.current),
      ...queuedAccountIdsRef.current
    ]);
    const additions = accountsToRun.map(a => a.id).filter(id => !existing.has(id));
    if (additions.length > 0) {
      const nextQueue = [...queuedAccountIdsRef.current, ...additions];
      queuedAccountIdsRef.current = nextQueue;
      setQueuedAccountIds(nextQueue);
    }
    scheduleNextInQueue();
  }

  function handleStopQueue() {
    const runningCount = runningAccountIdsRef.current.size;
    isQueueActiveRef.current = false;
    setIsQueueActive(false);
    queuedAccountIdsRef.current = [];
    setQueuedAccountIds([]);
    clearAllScheduledStarts();
    if (runningCount === 0) {
      showToast('iCloud queue stopped.');
    } else {
      showToast(
        runningCount === 1
          ? 'iCloud queue stopped. 1 running task will finish.'
          : `iCloud queue stopped. ${runningCount} running tasks will finish.`
      );
    }
  }

  async function handleStartAccount(account: IcloudConnectedAccount) {
    if (runningAccountIdsRef.current.has(account.id)) {
      await handleStopAccount(account.id);
      return;
    }
    if (scheduledStartsRef.current[account.id] || queuedAccountIdsRef.current.includes(account.id)) {
      removeAccountFromQueue(account.id);
      return;
    }
    if (!window.desktopApp?.outlook?.startSignupTask) {
      showToast('Apple Hide My Email tasks require the desktop app.');
      return;
    }
    isQueueActiveRef.current = true;
    setIsQueueActive(true);
    if (allocateFreeIcloudSlot() === null) {
      if (!queuedAccountIdsRef.current.includes(account.id)) {
        const nextQueue = [...queuedAccountIdsRef.current, account.id];
        queuedAccountIdsRef.current = nextQueue;
        setQueuedAccountIds(nextQueue);
      }
      scheduleNextInQueue();
      return;
    }
    if (staggerSecondsRef.current > 0) {
      nextLaunchAllowedAtRef.current = Math.max(
        nextLaunchAllowedAtRef.current,
        Date.now() + staggerSecondsRef.current * 1000
      );
    }
    await launchSingleAccount(account);
  }

  async function handleStopAccount(accountId: string) {
    logCreatorEvent('queue.stop_task', { wasLive: true }, { source: 'queue', taskId: accountId, slotIndex: runningSlotByIdRef.current[accountId], retailer: 'icloud-hme' });
    try {
      await window.desktopApp?.outlook?.stopSignupTask?.({ taskId: accountId });
    } finally {
      const nextRunning = new Set(runningAccountIdsRef.current);
      nextRunning.delete(accountId);
      runningAccountIdsRef.current = nextRunning;
      setRunningAccountIds(nextRunning);

      const nextSlots = { ...runningSlotByIdRef.current };
      delete nextSlots[accountId];
      runningSlotByIdRef.current = nextSlots;
      setRunningSlotById(nextSlots);
      dismissTwoFaPrompt(accountId);

      if (isQueueActiveRef.current && queuedAccountIdsRef.current.length > 0) {
        notifySlotFreedAndPump();
      } else if (
        runningAccountIdsRef.current.size === 0 &&
        queuedAccountIdsRef.current.length === 0 &&
        Object.keys(scheduledStartsRef.current).length === 0
      ) {
        isQueueActiveRef.current = false;
        setIsQueueActive(false);
      }
    }
  }

  async function handleShowBrowser(accountId: string) {
    const res = await window.desktopApp?.outlook?.showSignupBrowser?.({ taskId: accountId });
    logCreatorEvent('queue.show_browser', { shown: Boolean(res?.value?.shown) }, { source: 'queue', taskId: accountId, retailer: 'icloud-hme' });
    if (res?.value?.shown) {
      showToast('Opened Apple browser window on screen.');
    } else {
      showToast('Browser window is already visible or not active.');
    }
  }

  async function handleClearCookies(account: IcloudConnectedAccount) {
    if (runningAccountIds.has(account.id)) {
      showToast('Stop this Apple account task before clearing cookies.');
      return;
    }
    const res = await window.desktopApp?.outlook?.clearIcloudCookies?.({ accountId: account.id });
    if (res?.error) {
      showToast(res.error);
      return;
    }
    const nextGroups = queue.groups.map(g => ({
      ...g,
      accounts: g.accounts.map(a =>
        a.id === account.id
          ? { ...a, sessionConnected: false, lastStatusMessage: 'Cookies cleared — sign-in required on next run.' }
          : a
      )
    }));
    save(nextGroups);
    showToast(`Cleared saved cookies for ${account.email}. You will sign in again next run.`);
  }

  async function handleSubmitTwoFa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!twoFaPrompt) return;
    const digits = twoFaCode.replace(/\D+/g, '');
    if (digits.length !== 6) {
      setTwoFaError('Enter all 6 digits of your Apple verification code.');
      return;
    }
    setTwoFaSubmitting(true);
    setTwoFaError('');
    try {
      const res = await window.desktopApp?.outlook?.submitSignupCode?.({
        taskId: twoFaPrompt.accountId,
        code: digits
      });
      logCreatorEvent('icloud.2fa_submit', {
        submitted: Boolean(res?.value?.submitted),
        error: res?.error || null
      }, { source: 'queue', taskId: twoFaPrompt.accountId, retailer: 'icloud-hme', email: twoFaPrompt.email });
      if (res?.error || !res?.value?.submitted) {
        setTwoFaError(res?.error || 'Could not send code to the running Apple session.');
        return;
      }
      showToast('Verification code sent — signing into iCloud...');
      setTwoFaCode('');
      dismissTwoFaPrompt(twoFaPrompt.accountId);
    } finally {
      setTwoFaSubmitting(false);
    }
  }

  function handleDeleteAccount(account: IcloudConnectedAccount) {
    if (!group) return;
    if (runningAccountIds.has(account.id)) {
      void handleStopAccount(account.id);
    }
    void window.desktopApp?.outlook?.clearIcloudCookies?.({ accountId: account.id }).catch(() => {});
    const nextGroups = queue.groups.map(g =>
      g.id === group.id ? { ...g, accounts: g.accounts.filter(a => a.id !== account.id) } : g
    );
    if (save(nextGroups)) {
      showToast(`Removed Apple account ${account.email}. Completed Hide My Emails were kept.`);
    }
  }

  function handleDeleteCompleted(ids: ReadonlySet<string>) {
    if (!group || ids.size === 0) return;
    const nextGroups = queue.groups.map(g =>
      g.id === group.id
        ? { ...g, completedEmails: g.completedEmails.filter(e => !ids.has(e.id)) }
        : g
    );
    if (save(nextGroups)) {
      setSelectedCompletedIds(new Set());
      showToast(`Deleted ${ids.size} Hide My ${ids.size === 1 ? 'Email' : 'Emails'}.`);
    }
  }

  async function copyEmails(emails: string[], idForTick?: string) {
    if (!emails.length) return;
    try {
      await navigator.clipboard.writeText(emails.join('\n'));
      if (idForTick) {
        setCopiedId(idForTick);
        window.setTimeout(() => setCopiedId(cur => (cur === idForTick ? '' : cur)), 1600);
      }
      showToast(
        emails.length === 1
          ? `Copied ${emails[0]}`
          : `Copied ${emails.length} Hide My Emails to clipboard.`
      );
    } catch {
      showToast('Could not copy to clipboard.');
    }
  }

  function handleCreateGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name || queue.groups.some(g => g.name.toLowerCase() === name.toLowerCase())) {
      setError('Enter a unique group name.');
      return;
    }
    const created: IcloudHmeGroup = {
      id: crypto.randomUUID(),
      name,
      accounts: [],
      completedEmails: []
    };
    if (save([created, ...queue.groups])) {
      setSelectedGroupId(created.id);
      setActiveView('accounts');
      setNewGroupOpen(false);
    }
  }

  function commitRenameGroup(groupId: string) {
    const clean = renameDraft.trim();
    if (!clean) {
      setError('Group name cannot be empty.');
      return;
    }
    if (queue.groups.some(g => g.id !== groupId && g.name.toLowerCase() === clean.toLowerCase())) {
      setError('Enter a unique group name.');
      return;
    }
    if (save(queue.groups.map(g => (g.id === groupId ? { ...g, name: clean } : g)))) {
      setRenamingGroupId('');
      setRenameDraft('');
      showToast(`Renamed group to "${clean}".`);
    }
  }

  function handleDeleteGroup(groupId: string) {
    const target = queue.groups.find(g => g.id === groupId);
    if (!target) return;
    const totalItems = target.accounts.length + target.completedEmails.length;
    const msg = totalItems > 0
      ? `Delete Apple group "${target.name}" (${target.accounts.length} accounts, ${target.completedEmails.length} Hide My Emails)?`
      : `Delete Apple group "${target.name}"?`;
    if (!window.confirm(msg)) return;
    const remaining = queue.groups.filter(g => g.id !== groupId);
    const nextGroups = remaining.length > 0 ? remaining : [createPlaceholderIcloudGroup()];
    if (save(nextGroups) && selectedGroupId === groupId) {
      setSelectedGroupId(nextGroups[0]?.id ?? '');
      setSelectedCompletedIds(new Set());
    }
  }

  function openAccountContextMenu(event: MouseEvent, account: IcloudConnectedAccount) {
    const isRunning = runningAccountIds.has(account.id);
    const isQueued = Boolean(scheduledStarts[account.id]) || queuedAccountIds.includes(account.id);
    const allSlotsFull = runningAccountIds.size + scheduledEntries.length >= MAX_INTEGRATION_SLOTS;
    const needs2fa = isRunning && statusStages[account.id] === '2fa_required';
    menu.open(event, [
      {
        label: isRunning
          ? 'Stop Task'
          : isQueued
            ? 'Remove from Queue'
            : allSlotsFull
              ? 'Add to Queue'
              : 'Start Hide My Email',
        onSelect: () => void handleStartAccount(account)
      },
      ...(needs2fa
        ? [{
            label: 'Enter 2FA Verification Code',
            onSelect: () => {
              setTwoFaError('');
              setTwoFaCode('');
              enqueueTwoFaPrompt({
                accountId: account.id,
                email: account.email,
                message: statusMessages[account.id] || 'Enter the 6-digit Apple verification code.'
              });
            }
          }]
        : []),
      ...(isRunning
        ? [{ label: 'Show Browser', onSelect: () => void handleShowBrowser(account.id) }]
        : []),
      {
        label: 'Clear Cookies',
        disabled: isRunning,
        onSelect: () => void handleClearCookies(account)
      },
      {
        label: 'Edit Account / Proxy',
        disabled: isRunning,
        onSelect: () => openEditAccount(account)
      },
      {
        label: 'View Logs',
        onSelect: () => setViewingLogsAccountId(account.id)
      },
      {
        label: 'Copy Apple ID Email',
        onSelect: () => void copyEmails([account.email])
      },
      {
        label: 'Delete Account',
        onSelect: () => handleDeleteAccount(account)
      }
    ]);
  }

  function openCompletedContextMenu(event: MouseEvent, item: IcloudCreatedEmail) {
    const targets = selectedCompletedIds.has(item.id)
      ? (group?.completedEmails.filter(e => selectedCompletedIds.has(e.id)) ?? [item])
      : [item];
    menu.open(event, [
      {
        label: targets.length > 1 ? `Copy ${targets.length} Hide My Emails` : 'Copy Hide My Email',
        onSelect: () => void copyEmails(targets.map(t => t.email), targets.length === 1 ? item.id : undefined)
      },
      {
        label: targets.length > 1 ? `Add ${targets.length} to Saved Emails` : 'Add to Saved Emails',
        onSelect: () => setSaveToLibraryEmails(targets.map(t => ({ email: t.email })))
      },
      {
        label: targets.length > 1 ? `Delete ${targets.length} Selected` : 'Delete',
        onSelect: () => handleDeleteCompleted(new Set(targets.map(t => t.id)))
      }
    ]);
  }

  const query = searchText.trim().toLowerCase();
  const visibleAccounts = (group?.accounts ?? []).filter(
    a => !query || a.email.toLowerCase().includes(query)
  );
  const visibleCompleted = (group?.completedEmails ?? []).filter(
    e => !query || e.email.toLowerCase().includes(query) || e.sourceAccountEmail.toLowerCase().includes(query)
  );

  const allIcloudAccounts = queue.groups.flatMap(g => g.accounts);
  const nextQueuedAccount = earliestScheduled
    ? allIcloudAccounts.find(a => a.id === earliestScheduled.taskId) ?? null
    : null;
  const busyOrQueuedAccountIds = new Set<string>([
    ...runningAccountIds,
    ...Object.keys(scheduledStarts),
    ...queuedAccountIds
  ]);
  const runnableAccountsInGroup = (group?.accounts ?? []).filter(a => !busyOrQueuedAccountIds.has(a.id));
  const selectedRunnableAccounts = visibleAccounts.filter(
    a => selectedAccountIds.has(a.id) && !busyOrQueuedAccountIds.has(a.id)
  );

  const viewingLogsAccount = allIcloudAccounts.find(a => a.id === viewingLogsAccountId);

  const visibleGroups = queue.groups.filter(item => {
    const q = groupSearch.trim().toLowerCase();
    return !q || item.name.toLowerCase().includes(q);
  });

  return (
    <>
      <div className="email-creation-layout account-creation-layout">
        <section className="email-panel account-group-panel" aria-label="Apple Hide My Email groups">
          <div className="email-panel-heading">
            <div>
              <h2>Groups</h2>
              <p className="email-muted">
                {queue.groups.length.toLocaleString()} {queue.groups.length === 1 ? 'group' : 'groups'}
              </p>
            </div>
            <button
              type="button"
              className="email-control email-icon-control"
              aria-label="Add Apple group"
              title="Add Apple Hide My Email group"
              onClick={() => { setError(''); setNewGroupOpen(true); }}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <label className="email-search account-group-search">
            <Search size={15} aria-hidden="true" />
            <input
              className="email-field"
              type="search"
              aria-label="Search Apple groups"
              placeholder="Search groups"
              value={groupSearch}
              onChange={event => setGroupSearch(event.target.value)}
            />
          </label>

          {queue.error ? (
            <p className="email-notice email-error" role="alert">{queue.error}</p>
          ) : visibleGroups.length ? (
            <ul className="email-creation-groups">
              {visibleGroups.map(item => {
                const isSelectedGroup = group?.id === item.id;
                return (
                  <li key={item.id} className="email-creation-group group/item" data-current={isSelectedGroup}>
                    {renamingGroupId === item.id ? (
                      <form
                        className="flex items-center gap-1 w-full"
                        onSubmit={e => {
                          e.preventDefault();
                          commitRenameGroup(item.id);
                        }}
                      >
                        <input
                          aria-label={`Rename Apple group ${item.name}`}
                          className="email-field flex-1 min-w-0 py-1 px-2 text-xs min-h-[28px]"
                          value={renameDraft}
                          onChange={e => setRenameDraft(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenamingGroupId('');
                              setRenameDraft('');
                            }
                          }}
                          maxLength={60}
                          autoFocus
                        />
                        <button
                          type="submit"
                          className="p-1.5 rounded-md hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex-none"
                          title="Save group name"
                        >
                          <Check size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 flex-none"
                          title="Cancel rename"
                          onClick={() => { setRenamingGroupId(''); setRenameDraft(''); }}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center justify-between gap-1 w-full">
                        <button
                          type="button"
                          className="email-creation-group-name flex-1 min-w-0"
                          onClick={() => { setSelectedGroupId(item.id); setSelectedCompletedIds(new Set()); }}
                          onDoubleClick={() => { setRenamingGroupId(item.id); setRenameDraft(item.name); }}
                          aria-current={isSelectedGroup ? 'true' : undefined}
                          title="Click to select · Double-click to rename"
                        >
                          <Folder size={16} aria-hidden="true" />
                          <span>
                            <strong className="truncate">{item.name}</strong>
                            <small>
                              {item.completedEmails.length} Hide My {item.completedEmails.length === 1 ? 'Email' : 'Emails'}
                            </small>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="p-1.5 rounded-md opacity-0 group-hover/item:opacity-100 focus:opacity-100 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-opacity flex-none"
                          title={`Rename group "${item.name}"`}
                          onClick={e => {
                            e.stopPropagation();
                            setRenamingGroupId(item.id);
                            setRenameDraft(item.name);
                          }}
                        >
                          <Pencil size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="p-1.5 rounded-md opacity-0 group-hover/item:opacity-100 focus:opacity-100 hover:bg-red-50 dark:hover:bg-red-950/40 text-slate-400 hover:text-red-600 transition-opacity flex-none"
                          title={`Delete group "${item.name}"`}
                          onClick={e => {
                            e.stopPropagation();
                            handleDeleteGroup(item.id);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    <div className="email-creation-counts" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
                      <button
                        type="button"
                        className="email-creation-count"
                        data-tone="active"
                        aria-pressed={isSelectedGroup && activeView === 'accounts'}
                        onClick={() => {
                          setSelectedGroupId(item.id);
                          setActiveView('accounts');
                          setSelectedCompletedIds(new Set());
                        }}
                      >
                        <strong>{item.accounts.length}</strong>
                        <span className="inline-flex items-center justify-center gap-1">
                          <Mail size={11} aria-hidden="true" />
                          Accounts
                        </span>
                      </button>
                      <button
                        type="button"
                        className="email-creation-count"
                        data-tone="positive"
                        aria-pressed={isSelectedGroup && activeView === 'completed'}
                        onClick={() => {
                          setSelectedGroupId(item.id);
                          setActiveView('completed');
                          setSelectedCompletedIds(new Set());
                        }}
                      >
                        <strong>{item.completedEmails.length}</strong>
                        <span>Completed</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="email-empty">No matching groups.</p>
          )}
        </section>

        <section className="email-panel flex flex-col min-w-0" aria-label="Apple Hide My Email workspace">
          <div className="email-panel-heading flex-wrap gap-2">
            <div className="min-w-0">
              <h2 className="truncate">
                {group?.name || 'Apple Hide My Email'} · {activeView === 'accounts' ? 'Connected Accounts' : 'Completed Hide My Emails'}
              </h2>
              <p className="email-muted text-xs">
                {activeView === 'accounts'
                  ? `Saves up to ${ICLOUD_HME_MAX_PER_HOUR} Hide My Emails/hr (1 every 12m) under "${ICLOUD_HME_LABEL}". Right-click an account to Clear Cookies.`
                  : `${group?.completedEmails.length ?? 0} created under "${ICLOUD_HME_LABEL}" · Click any row to copy`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                  checked={hideBrowser}
                  onChange={e => {
                    const next = e.target.checked;
                    setHideBrowser(next);
                    hideBrowserRef.current = next;
                    try { localStorage.setItem(hideBrowserStorageKey, String(next)); } catch { /* ignore */ }
                  }}
                />
                <span>Hide Browser</span>
              </label>

              {activeView === 'accounts' && (
                <>
                  <label
                    className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300"
                    title="Delay between finishing one task and starting the next"
                  >
                    <span>Stagger:</span>
                    <select
                      aria-label="Stagger delay between iCloud tasks"
                      className="email-field py-1 px-2 text-xs min-h-[30px] w-auto"
                      value={staggerSeconds}
                      onChange={e => updateStaggerSeconds(Number(e.target.value))}
                    >
                      {staggerOptions.map(sec => (
                        <option key={sec} value={sec}>
                          {sec === 0 ? 'None (0s)' : `${sec}s`}
                        </option>
                      ))}
                    </select>
                  </label>
                  {totalQueuedCount > 0 && (
                    <button
                      type="button"
                      title="Cancel pending queued iCloud tasks and let running iCloud tasks finish"
                      className="email-control text-xs text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 flex items-center gap-1.5"
                      onClick={handleStopQueue}
                    >
                      <Square size={12} aria-hidden="true" />
                      <span>Stop Queue</span>
                    </button>
                  )}
                  {selectedRunnableAccounts.length > 0 ? (
                    <button
                      type="button"
                      className="email-control email-primary text-xs flex items-center gap-1.5"
                      onClick={() => {
                        startBatchAccounts(selectedRunnableAccounts);
                        setSelectedAccountIds(new Set());
                      }}
                    >
                      <Play size={13} aria-hidden="true" />
                      <span>Run Selected ({selectedRunnableAccounts.length})</span>
                    </button>
                  ) : runnableAccountsInGroup.length > 0 ? (
                    <button
                      type="button"
                      className="email-control email-primary text-xs flex items-center gap-1.5"
                      onClick={() => startBatchAccounts(runnableAccountsInGroup)}
                    >
                      <Play size={13} aria-hidden="true" />
                      <span>Run All ({runnableAccountsInGroup.length})</span>
                    </button>
                  ) : null}
                </>
              )}

              {activeView === 'completed' && visibleCompleted.length > 0 && (
                <>
                  <button
                    type="button"
                    className="email-control text-xs"
                    onClick={() => {
                      const targets = selectedCompletedIds.size > 0
                        ? visibleCompleted.filter(e => selectedCompletedIds.has(e.id))
                        : visibleCompleted;
                      void copyEmails(targets.map(t => t.email));
                    }}
                  >
                    <Copy size={13} aria-hidden="true" />
                    {selectedCompletedIds.size > 0 ? `Copy Selected (${selectedCompletedIds.size})` : 'Copy All'}
                  </button>
                  <button
                    type="button"
                    className="email-control text-xs"
                    onClick={() => {
                      const targets = selectedCompletedIds.size > 0
                        ? visibleCompleted.filter(e => selectedCompletedIds.has(e.id))
                        : visibleCompleted;
                      setSaveToLibraryEmails(targets.map(t => ({ email: t.email })));
                    }}
                  >
                    <BookmarkPlus size={13} aria-hidden="true" />
                    Save to Library
                  </button>
                  {selectedCompletedIds.size > 0 && (
                    <button
                      type="button"
                      className="email-control text-xs text-red-600 dark:text-red-400"
                      onClick={() => handleDeleteCompleted(selectedCompletedIds)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      Delete ({selectedCompletedIds.size})
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {group && (
            <CreationQueueSummaryBar
              runningCount={runningAccountIds.size}
              maxSlots={MAX_INTEGRATION_SLOTS}
              queuedCount={totalQueuedCount}
              actionRequiredCount={pendingTwoFaQueue.length}
              staggerCountdown={staggerCountdown}
              nextQueuedEmail={nextQueuedAccount?.email}
              integrationCounts={integrationCounts}
              currentIntegrationId="icloud"
              onSelectIntegration={onSelectIntegration}
              onSkipStagger={skipStaggerWait}
            />
          )}

          <div className="px-3 pt-2 pb-2">
            <label className="email-search">
              <Search size={15} aria-hidden="true" />
              <input
                className="email-field"
                type="search"
                aria-label={activeView === 'accounts' ? 'Search connected Apple accounts' : 'Search created Hide My Emails'}
                placeholder={activeView === 'accounts' ? 'Search connected Apple accounts' : 'Search created Hide My Emails'}
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
              />
            </label>
          </div>

          <div className="flex-1 overflow-auto px-3 pb-3">
            {activeView === 'accounts' ? (
              visibleAccounts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
                  <Mail size={26} className="mx-auto text-slate-400" aria-hidden="true" />
                  {searchText.trim() ? (
                    <>
                      <p className="font-medium text-sm">No matching Apple accounts</p>
                      <p className="email-muted text-xs max-w-md mx-auto">
                        Try a different search term or clear the search box.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-medium text-sm">No Apple accounts connected in {group?.name ?? 'this group'} yet</p>
                      <p className="email-muted text-xs max-w-md mx-auto">
                        Click <strong>Add Task</strong> in the top-right to add your Apple ID email, password, and proxy. Once you verify the 6-digit Apple code, your session stays saved until you right-click → Clear Cookies.
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <ul className="space-y-2">
                  {visibleAccounts.map(account => {
                    const isRunning = runningAccountIds.has(account.id);
                    const scheduledEntry = scheduledStarts[account.id];
                    const isNextInQueue = Boolean(scheduledEntry);
                    const rowStaggerSec = scheduledEntry ? Math.max(1, Math.ceil((scheduledEntry.startAt - clockNow) / 1000)) : 0;
                    const isQueued = queuedAccountIds.includes(account.id) || isNextInQueue;
                    const stage = statusStages[account.id] || '';
                    const liveMsg = statusMessages[account.id] || account.lastStatusMessage || '';
                    const recentCount = pruneHourlyTimestamps(account.createdTimestamps, clockNow).length;
                    const nextDelayMs = computeNextHmeDelayMs(account.createdTimestamps, clockNow);
                    const proxyLabel = proxyGroupDisplay(account, proxies);
                    const needs2fa = isRunning && stage === '2fa_required';

                    return (
                      <li
                        key={account.id}
                        onContextMenu={e => openAccountContextMenu(e, account)}
                        className="rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/60 p-3 flex flex-col gap-2 hover:border-violet-400/60 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              aria-label={`Select ${account.email}`}
                              checked={selectedAccountIds.has(account.id)}
                              onChange={() => {
                                setSelectedAccountIds(prev => {
                                  const next = new Set(prev);
                                  if (next.has(account.id)) next.delete(account.id);
                                  else next.add(account.id);
                                  return next;
                                });
                              }}
                              className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer flex-none"
                            />
                            <span
                              className={`inline-flex items-center justify-center w-8 h-8 rounded-lg flex-none ${
                                isRunning
                                  ? 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'
                                  : isQueued
                                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                    : account.sessionConnected
                                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              {account.sessionConnected ? <ShieldCheck size={16} aria-hidden="true" /> : <Mail size={16} aria-hidden="true" />}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <strong className="text-sm truncate">{account.email}</strong>
                                <span
                                  className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                                    needs2fa
                                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                      : isRunning
                                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'
                                        : isQueued
                                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                          : account.sessionConnected
                                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                  }`}
                                >
                                  {needs2fa
                                    ? 'Action Needed'
                                    : isRunning
                                      ? 'Running'
                                      : isNextInQueue
                                        ? `Queued (${rowStaggerSec}s)`
                                        : isQueued
                                          ? 'Queued'
                                          : account.sessionConnected
                                            ? 'Session saved'
                                            : 'Pending'}
                                </span>
                                <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium inline-flex items-center gap-1">
                                  <Clock size={11} aria-hidden="true" />
                                  {recentCount}/{ICLOUD_HME_MAX_PER_HOUR} this hr
                                  {nextDelayMs > 0 ? ` · next ${formatHmeCountdown(nextDelayMs)}` : ' · ready'}
                                </span>
                                {proxyLabel && (
                                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300">
                                    {proxyLabel}
                                  </span>
                                )}
                              </div>
                              {liveMsg && (
                                <p className="text-xs email-muted mt-0.5 truncate" title={liveMsg}>
                                  {liveMsg}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 flex-none">
                            {needs2fa && (
                              <button
                                type="button"
                                className="email-control email-primary text-xs"
                                onClick={() => {
                                  setTwoFaError('');
                                  setTwoFaCode('');
                                  enqueueTwoFaPrompt({
                                    accountId: account.id,
                                    email: account.email,
                                    message: liveMsg || 'Enter the 6-digit Apple verification code.'
                                  });
                                }}
                              >
                                <KeyRound size={13} aria-hidden="true" />
                                Enter Code
                              </button>
                            )}
                            {isRunning && (
                              <button
                                type="button"
                                className="email-control text-xs"
                                title="Show browser window"
                                onClick={() => void handleShowBrowser(account.id)}
                              >
                                <Eye size={13} aria-hidden="true" />
                                Show Browser
                              </button>
                            )}
                            <button
                              type="button"
                              className={`email-control text-xs ${isRunning ? 'text-red-600 dark:text-red-400' : isQueued ? 'text-amber-700 dark:text-amber-300' : 'email-primary'}`}
                              onClick={() => void handleStartAccount(account)}
                            >
                              {isRunning ? <Square size={13} aria-hidden="true" /> : isQueued ? <Clock size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                              {isRunning ? 'Stop Task' : isQueued ? 'Queued' : 'Start'}
                            </button>
                            <button
                              type="button"
                              className="email-control email-icon-control"
                              title="View logs"
                              aria-label="View logs"
                              onClick={() => setViewingLogsAccountId(account.id)}
                            >
                              <FileText size={14} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="email-control email-icon-control"
                              title="Account actions"
                              aria-label="Account actions"
                              onClick={e => openAccountContextMenu(e, account)}
                            >
                              <Ellipsis size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : visibleCompleted.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
                <Check size={26} className="mx-auto text-emerald-500" aria-hidden="true" />
                {searchText.trim() ? (
                  <>
                    <p className="font-medium text-sm">No matching Hide My Emails</p>
                    <p className="email-muted text-xs">
                      Try a different search term or clear the search box.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-medium text-sm">No Hide My Emails created in {group?.name ?? 'this group'} yet</p>
                    <p className="email-muted text-xs">
                      Start one of your connected Apple accounts to automatically generate up to 5 Hide My Emails per hour under &ldquo;{ICLOUD_HME_LABEL}&rdquo;.
                    </p>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-2 py-1 text-xs email-muted">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                      checked={visibleCompleted.length > 0 && visibleCompleted.every(e => selectedCompletedIds.has(e.id))}
                      onChange={e => {
                        if (e.target.checked) {
                          setSelectedCompletedIds(new Set(visibleCompleted.map(item => item.id)));
                        } else {
                          setSelectedCompletedIds(new Set());
                        }
                      }}
                    />
                    <span>Select all ({visibleCompleted.length})</span>
                  </label>
                  <span>Label: {ICLOUD_HME_LABEL}</span>
                </div>

                <ul className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-700/80 overflow-hidden bg-white dark:bg-slate-900/60">
                  {visibleCompleted.map(item => {
                    const isChecked = selectedCompletedIds.has(item.id);
                    return (
                      <li
                        key={item.id}
                        onContextMenu={e => openCompletedContextMenu(e, item)}
                        className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                            checked={isChecked}
                            onChange={() => {
                              setSelectedCompletedIds(prev => {
                                const next = new Set(prev);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                return next;
                              });
                            }}
                          />
                          <div className="min-w-0">
                            <button
                              type="button"
                              className="font-mono text-sm font-semibold text-left hover:text-violet-600 dark:hover:text-violet-400 break-all"
                              title="Click to copy Hide My Email"
                              onClick={() => void copyEmails([item.email], item.id)}
                            >
                              {item.email}
                            </button>
                            <div className="text-[11px] email-muted truncate">
                              {taskDateFormat.format(item.createdAt)}
                              {item.sourceAccountEmail ? ` · via ${item.sourceAccountEmail}` : ''}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 flex-none">
                          <button
                            type="button"
                            className="email-control text-xs"
                            title="Copy Hide My Email"
                            onClick={() => void copyEmails([item.email], item.id)}
                          >
                            {copiedId === item.id ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
                            {copiedId === item.id ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            className="email-control email-icon-control text-slate-400 hover:text-red-600"
                            title="Delete Hide My Email"
                            onClick={() => handleDeleteCompleted(new Set([item.id]))}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Add / Edit Apple Account Dialog */}
      {(addingTask || editingAccount) && group && (
        <EmailDialog
          title={editingAccount ? 'Edit Apple iCloud Account' : `Add Apple Account to ${group.name}`}
          onClose={closeAccountModal}
        >
          <form className="space-y-3" onSubmit={e => void handleSaveAccount(e)}>
            <label className="email-form-field">
              Apple ID Email
              <input
                className="email-field"
                type="email"
                required
                autoFocus
                placeholder="you@icloud.com or you@gmail.com"
                value={formEmail}
                onChange={e => { setError(''); setFormEmail(e.target.value); }}
              />
            </label>
            <label className="email-form-field">
              Apple ID Password
              <div className="relative flex items-center">
                <input
                  className="email-field font-mono text-xs pr-9 w-full"
                  type={showFormPassword ? 'text' : 'password'}
                  required
                  placeholder="Enter Apple ID password"
                  value={formPassword}
                  onChange={e => { setError(''); setFormPassword(e.target.value); }}
                />
                <button
                  type="button"
                  className="absolute right-2 p-1 text-slate-400 hover:text-slate-600"
                  aria-label={showFormPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowFormPassword(v => !v)}
                >
                  {showFormPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>
            <label className="email-form-field">
              Proxy Group
              <select
                className="email-field"
                value={formProxyGroupId}
                onChange={e => setFormProxyGroupId(e.target.value)}
              >
                <option value="">Direct (no proxy)</option>
                {proxies?.groups?.map(pg => (
                  <option key={pg.id} value={pg.id}>
                    {pg.name} ({pg.count})
                  </option>
                ))}
              </select>
            </label>
            <p className="email-muted text-xs leading-relaxed">
              Creates up to <strong>{ICLOUD_HME_MAX_PER_HOUR} Hide My Emails per hour</strong> (1 every 12 minutes) under the label <strong>{ICLOUD_HME_LABEL}</strong>. Session cookies stay saved locally so you won&apos;t need to re-verify unless you right-click → Clear Cookies.
            </p>
            {error && <p role="alert" className="email-error">{error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className="email-control" onClick={closeAccountModal}>Cancel</button>
              <button type="submit" className="email-control email-primary" disabled={formBusy}>
                {editingAccount ? 'Save Changes' : 'Add Apple Account'}
              </button>
            </div>
          </form>
        </EmailDialog>
      )}

      {/* Compact Apple 2FA Verification Code Popup */}
      {twoFaPrompt && (
        <EmailDialog
          title={
            pendingTwoFaQueue.length > 1
              ? `Apple Verification Code (1 of ${pendingTwoFaQueue.length})`
              : 'Apple Verification Code'
          }
          onClose={() => dismissTwoFaPrompt(twoFaPrompt.accountId)}
          className="w-[min(24rem,calc(100%-2rem))]"
        >
          <form className="space-y-3" onSubmit={e => void handleSubmitTwoFa(e)}>
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 break-all">
                {twoFaPrompt.email}
              </p>
              <p className="text-xs email-muted">{twoFaPrompt.message}</p>
            </div>

            <label className="email-form-field">
              6-Digit Code
              <input
                className="email-field font-mono text-center text-lg tracking-[0.35em]"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                autoFocus
                value={twoFaCode}
                onChange={e => {
                  setTwoFaError('');
                  setTwoFaCode(e.target.value.replace(/\D+/g, '').slice(0, 6));
                }}
              />
            </label>

            {twoFaError && <p role="alert" className="email-error">{twoFaError}</p>}

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                className="email-control text-xs"
                onClick={() => void handleShowBrowser(twoFaPrompt.accountId)}
              >
                <Eye size={13} aria-hidden="true" />
                Show Browser
              </button>
              <div className="flex items-center gap-2">
                <button type="button" className="email-control" onClick={() => dismissTwoFaPrompt(twoFaPrompt.accountId)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="email-control email-primary"
                  disabled={twoFaSubmitting || twoFaCode.replace(/\D+/g, '').length !== 6}
                >
                  {twoFaSubmitting ? 'Verifying...' : 'Verify & Sign In'}
                </button>
              </div>
            </div>
          </form>
        </EmailDialog>
      )}

      {/* New Apple Group Dialog */}
      {newGroupOpen && (
        <EmailDialog title="New Apple Hide My Email group" onClose={() => { setError(''); setNewGroupOpen(false); }}>
          <form className="space-y-3" onSubmit={handleCreateGroup}>
            <label className="email-form-field">
              Group name
              <input className="email-field" name="name" placeholder="iCloud Hide My Email" maxLength={60} required autoFocus />
            </label>
            {error && <p role="alert" className="email-error">{error}</p>}
            <button type="submit" className="email-control email-primary">Create group</button>
          </form>
        </EmailDialog>
      )}

      {/* Logs Dialog */}
      {viewingLogsAccount && (
        <SharedTaskLogsDialog
          headerLabel="Apple Hide My Email Logs"
          task={{
            id: viewingLogsAccount.id,
            email: viewingLogsAccount.email,
            proxy: viewingLogsAccount.proxy,
            proxyGroupId: viewingLogsAccount.proxyGroupId,
            status:
              statusStages[viewingLogsAccount.id] === 'failed' ||
              viewingLogsAccount.lastLogs?.[viewingLogsAccount.lastLogs.length - 1]?.stage === 'failed'
                ? 'failed'
                : viewingLogsAccount.sessionConnected
                  ? 'completed'
                  : 'pending',
            lastStatusMessage: viewingLogsAccount.lastStatusMessage,
            lastLogs: viewingLogsAccount.lastLogs
          }}
          proxies={proxies}
          liveLogs={taskLogs[viewingLogsAccount.id]}
          isRunning={runningAccountIds.has(viewingLogsAccount.id)}
          onClose={() => setViewingLogsAccountId('')}
        />
      )}

      {/* Save Completed Hide My Emails to Saved Library */}
      {saveToLibraryEmails && saveToLibraryEmails.length > 0 && (
        <SaveToSavedEmailsDialog
          selectedTasks={saveToLibraryEmails}
          defaultGroupName={group?.name ? `${group.name} (Hide My Email)` : 'Apple Hide My Email'}
          onClose={() => setSaveToLibraryEmails(null)}
          onSaved={() => {
            setSaveToLibraryEmails(null);
            setSelectedCompletedIds(new Set());
          }}
        />
      )}

      {menu.menu}
    </>
  );
}
