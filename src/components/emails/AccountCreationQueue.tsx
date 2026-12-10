import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Ellipsis,
  Eye,
  FileText,
  Folder,
  Hourglass,
  ListChecks,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  SkipForward,
  Square,
  Trash2,
  X
} from 'lucide-react';
import { useContextMenu } from '../common/ContextMenu';
import { EmailDialog } from './EmailAccountEditor';
import { useProfileStore } from '../../store/useProfileStore';
import {
  buildBatchAccountEntries,
  formatProxyLine,
  generateBirthdate,
  generateStandardPassword,
  parseBatchAccountEmailLines
} from '../../utils/batchProfileGenerator';
import { generateRandomFirstName, generateRandomLastName } from '../../data/sampleData';
import type { IcloudHmeQueueState } from '../../utils/icloudHmeStorage';
import {
  CREATION_TASK_SORT_OPTIONS,
  applyTaskUpdateWithCompletionOrder,
  condenseFailureMessage,
  isInfrastructureFailure,
  isTerminalFailureCode,
  isTerminalTaskFailure,
  maxInfrastructureRefunds,
  readInitialCreationTaskSort,
  retryCooldownForFailure,
  saveCreationTaskSort,
  shouldRotateProxyForFailure,
  sortCreationTasks,
  withCooldownJitter,
  type CreationTaskSortMode
} from '../../utils/creationTaskSort';
import {
  queuePauseMsForFailure,
  queuePauseSecondsRemaining,
  shouldPauseQueueForFailure
} from '../../utils/queueRateLimit';
import {
  clearEmailFailure,
  emailFailureCount,
  isEmailParkedForBatches,
  maxEmailFailuresBeforeParking,
  recordEmailFailure
} from '../../utils/emailFailureHistory';
import {
  isProxyDeniedToday,
  recordProxyDenial,
  recentlyDeniedProxies
} from '../../utils/proxyReputation';
import {
  formatLiveTaskStage,
  formatRetryTaskStatus,
  formatSavedTaskStatus,
  formatTaskOutcomeStatus,
  isManualActionStage
} from '../../utils/creationTaskStatus';
import {
  RETAILERS,
  createPlaceholderAccountGroup,
  saveAccountCreationQueue,
  type AccountCreationGroup,
  type AccountCreationQueueState,
  type AccountTask,
  type AccountTaskLogEntry,
  type AccountTaskStatus,
  type RetailerId
} from '../../utils/accountCreationStorage';
import type { CreationQueue, Task as EmailCreationTask } from './EmailCreationQueue';
import {
  MoveTasksToGroupDialog,
  RetailerBrandIcon,
  assignProxyGroupToTasks,
  hideBrowserStorageKey,
  loadProxyPoolForGroup,
  maxStoredTaskLogs,
  maxTaskAttempts,
  moveTasksBetweenGroups,
  proxyGroupDisplay,
  readInitialHideBrowser,
  readInitialStaggerSeconds,
  redactProxyForLogs,
  resolvePreservedProxyFields,
  resolveRotatedProxy,
  resolveTaskProxyGroupId,
  retryCooldownMs,
  SaveToSavedEmailsDialog,
  SharedTaskLogsDialog,
  staggerOptions,
  staggerStorageKey,
  taskDateFormat
} from './creationQueueShared';
import type { EmailAccount, ProxySettings, SmsProviderId, SmsSettingsState } from '../../types/desktop';

const smsProviderLabels: Record<SmsProviderId, string> = {
  '5sim': '5sim',
  smspool: 'SMSPool',
  wealthsms: 'Wealth SMS',
  textverified: 'TextVerified',
  gearsms: 'GearSMS'
};

const accountStatuses = [
  { value: 'completed', label: 'Completed', tone: 'positive' },
  { value: 'failed', label: 'Failed', tone: 'danger' },
  { value: 'pending', label: 'Pending', tone: 'warning' }
] as const;
type AccountTaskFilter = AccountTaskStatus | 'all';

function retailerDisplayName(retailer: RetailerId): string {
  return RETAILERS.find(r => r.id === retailer)?.name ?? retailer;
}

function retailerDomainLabel(retailer: RetailerId): string {
  if (retailer === 'topps') return 'Topps.com';
  if (retailer === 'target') return 'Target.com';
  if (retailer === 'riot') return 'merch.riotgames.com';
  if (retailer === 'pbandai') return 'p-bandai.com/us';
  if (retailer === 'pokemoncenter') return 'pokemoncenter.com';
  if (retailer === 'walmart') return 'walmart.com';
  return retailerDisplayName(retailer);
}

function AccountTaskDetailsDialog({
  task,
  proxies,
  onClose
}: {
  task: AccountTask;
  proxies?: ProxySettings;
  onClose: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState('');
  const proxyGroup = proxyGroupDisplay(task, proxies);
  const rName = retailerDisplayName(task.retailer);

  async function copyValue(key: string, val?: string) {
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <EmailDialog title={`${rName} Account Task Details`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <span className="email-muted text-xs block">Retailer</span>
            <strong>{rName}</strong>
          </div>
          <div>
            <span className="email-muted text-xs block">Full Name</span>
            <strong>{task.firstName || task.lastName ? `${task.firstName ?? ''} ${task.lastName ?? ''}`.trim() : '—'}</strong>
          </div>
          <div>
            <span className="email-muted text-xs block">Email</span>
            <div className="flex items-center gap-1 font-semibold">
              <span className="break-all">{task.email}</span>
              <button
                type="button"
                className="email-quiet p-1"
                title="Copy email"
                onClick={() => void copyValue('email', task.email)}
              >
                {copiedKey === 'email' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
              </button>
            </div>
          </div>
          <div>
            <span className="email-muted text-xs block">Password</span>
            <div className="flex items-center gap-1 font-mono text-xs">
              <span>{task.password ?? '—'}</span>
              {task.password && (
                <button
                  type="button"
                  className="email-quiet p-1"
                  title="Copy password"
                  onClick={() => void copyValue('password', task.password)}
                >
                  {copiedKey === 'password' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              )}
            </div>
          </div>
          {(task.retailer === 'target' || task.retailer === 'riot' || task.retailer === 'pbandai' || task.retailer === 'pokemoncenter') && (
            <div>
              <span className="email-muted text-xs block">
                {task.retailer === 'target' ? 'Birthday (Target Circle)' : 'Birthdate'}
              </span>
              <span>
                {task.birthdate
                  ? `${String(task.birthdate.month).padStart(2, '0')}/${String(task.birthdate.day).padStart(2, '0')}/${task.birthdate.year}`
                  : '—'}
              </span>
            </div>
          )}
          {task.retailer !== 'target' && task.retailer !== 'pokemoncenter' && (
            <div>
              <span className="email-muted text-xs block">Verification Inbox</span>
              <span className="text-xs break-all">{task.imapEmail || 'Auto-match email / manual'}</span>
            </div>
          )}
          {task.username && (
            <div>
              <span className="email-muted text-xs block">Username</span>
              <div className="flex items-center gap-1 font-mono text-xs font-semibold">
                <span className="break-all">{task.username}</span>
                <button
                  type="button"
                  className="email-quiet p-1"
                  title="Copy username"
                  onClick={() => void copyValue('username', task.username)}
                >
                  {copiedKey === 'username' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              </div>
            </div>
          )}
          {task.phone && (
            <div>
              <span className="email-muted text-xs block">Verified Phone</span>
              <div className="flex items-center gap-1 font-mono text-xs font-semibold">
                <span className="break-all">{task.phone}</span>
                <button
                  type="button"
                  className="email-quiet p-1"
                  title="Copy phone"
                  onClick={() => void copyValue('phone', task.phone)}
                >
                  {copiedKey === 'phone' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              </div>
            </div>
          )}
          {task.retailer === 'pbandai' && (
            <div>
              <span className="email-muted text-xs block">SMS Provider</span>
              <span className="text-xs">{task.smsProvider ? smsProviderLabels[task.smsProvider] : 'Default (Settings)'}</span>
            </div>
          )}
          <div>
            <span className="email-muted text-xs block">Status</span>
            <span className="email-badge capitalize">{task.status}</span>
          </div>
          <div>
            <span className="email-muted text-xs block">Proxy Group</span>
            <span className="text-xs">{proxyGroup || 'Direct connection'}</span>
          </div>
          <div>
            <span className="email-muted text-xs block">Post-Signup Warmup</span>
            <span className="text-xs">{task.warmupEnabled !== false ? 'Enabled' : 'Disabled'}</span>
          </div>
          <div className={task.completedAt ? undefined : 'col-span-2'}>
            <span className="email-muted text-xs block">Added At</span>
            <span>{taskDateFormat.format(task.addedAt)}</span>
          </div>
          {task.completedAt && (
            <div>
              <span className="email-muted text-xs block">Completed At</span>
              <span>{taskDateFormat.format(task.completedAt)}</span>
            </div>
          )}
        </div>

        <div className="flex justify-end pt-2">
          <button type="button" className="email-control" onClick={onClose}>Close</button>
        </div>
      </div>
    </EmailDialog>
  );
}

function AccountTaskEditDialog({
  task,
  proxies,
  accounts,
  smsSettings,
  onSave,
  onClose
}: {
  task: AccountTask;
  proxies?: ProxySettings;
  accounts?: EmailAccount[];
  smsSettings?: SmsSettingsState | null;
  onSave: (updated: AccountTask) => void;
  onClose: () => void;
}) {
  const rName = retailerDisplayName(task.retailer);
  const [email, setEmail] = useState(task.email);
  const [firstName, setFirstName] = useState(task.firstName ?? '');
  const [lastName, setLastName] = useState(task.lastName ?? '');
  const [password, setPassword] = useState(task.password ?? '');
  const [month, setMonth] = useState(String(task.birthdate?.month ?? 6));
  const [day, setDay] = useState(String(task.birthdate?.day ?? 15));
  const [year, setYear] = useState(String(task.birthdate?.year ?? 1995));
  const [imapAccountId, setImapAccountId] = useState(task.imapAccountId ?? '');
  const [smsProvider, setSmsProvider] = useState<SmsProviderId | ''>(task.smsProvider ?? '');
  const [proxyGroupId, setProxyGroupId] = useState(() => resolveTaskProxyGroupId(task, proxies) ?? '');
  const [warmupEnabled, setWarmupEnabled] = useState(task.warmupEnabled !== false);
  const [status, setStatus] = useState<AccountTaskStatus>(task.status);
  const [error, setError] = useState('');
  const connectedImapAccounts = (accounts ?? []).filter(a => a.provider !== 'outlook' && a.connected);
  const defaultSmsLabel = smsSettings?.defaultProvider ? smsProviderLabels[smsSettings.defaultProvider] : 'Not configured';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    const m = Math.max(1, Math.min(12, parseInt(month, 10) || 6));
    const d = Math.max(1, Math.min(31, parseInt(day, 10) || 15));
    const y = Math.max(1940, Math.min(2007, parseInt(year, 10) || 1995));

    let nextProxy = task.proxy;
    if (proxyGroupId !== (task.proxyGroupId ?? '')) {
      if (!proxyGroupId) {
        nextProxy = undefined;
      } else {
        let assigned: string | undefined;
        if (window.desktopApp?.outlook?.getGroupProxyLines) {
          try {
            const res = await window.desktopApp.outlook.getGroupProxyLines(proxyGroupId);
            if (res?.value?.length) assigned = res.value[0];
          } catch {
            // fallback below
          }
        }
        if (!assigned) {
          const pool = proxies?.proxies?.filter(p => p.groupId === proxyGroupId).map(formatProxyLine) ?? [];
          assigned = pool[0];
        }
        nextProxy = assigned;
      }
    }

    const chosenImap = connectedImapAccounts.find(a => a.id === imapAccountId);

    onSave({
      ...task,
      email: cleanEmail,
      firstName: firstName.trim() || undefined,
      lastName: lastName.trim() || undefined,
      password: password.trim() || undefined,
      birthdate: { month: m, day: d, year: y },
      imapAccountId: chosenImap?.id,
      imapEmail: chosenImap?.email,
      smsProvider: smsProvider || undefined,
      proxyGroupId: proxyGroupId || undefined,
      proxy: nextProxy,
      warmupEnabled,
      status,
      completedAt: status === 'completed' ? (task.completedAt ?? Date.now()) : undefined
    });
  }

  return (
    <EmailDialog title={`Edit ${rName} Account Task`} onClose={onClose}>
      <form className="space-y-3" onSubmit={e => void handleSubmit(e)}>
        <div className="grid grid-cols-2 gap-3">
          <label className="email-form-field">
            First Name
            <input className="email-field" type="text" value={firstName} onChange={e => setFirstName(e.target.value)} />
          </label>
          <label className="email-form-field">
            Last Name
            <input className="email-field" type="text" value={lastName} onChange={e => setLastName(e.target.value)} />
          </label>
        </div>

        <label className="email-form-field">
          Email Address
          <input className="email-field" type="email" value={email} onChange={e => setEmail(e.target.value)} required />
        </label>

        <label className="email-form-field">
          Password
          <input className="email-field font-mono text-xs" type="text" value={password} onChange={e => setPassword(e.target.value)} />
        </label>

        {(task.retailer === 'target' || task.retailer === 'riot' || task.retailer === 'pbandai' || task.retailer === 'pokemoncenter') && (
          <div className="grid grid-cols-3 gap-2">
            <label className="email-form-field">
              Birth Month
              <input className="email-field" type="number" min={1} max={12} value={month} onChange={e => setMonth(e.target.value)} />
            </label>
            <label className="email-form-field">
              Birth Day
              <input className="email-field" type="number" min={1} max={31} value={day} onChange={e => setDay(e.target.value)} />
            </label>
            <label className="email-form-field">
              Birth Year
              <input className="email-field" type="number" min={1940} max={2007} value={year} onChange={e => setYear(e.target.value)} />
            </label>
          </div>
        )}
        {task.retailer !== 'target' && task.retailer !== 'pokemoncenter' && (
          <label className="email-form-field">
            Verification IMAP Inbox (optional — auto-matches connected Outlook/IMAP email)
            <select className="email-field" value={imapAccountId} onChange={e => setImapAccountId(e.target.value)}>
              <option value="">Auto-match email address (or manual)</option>
              {connectedImapAccounts.map(acc => (
                <option key={acc.id} value={acc.id}>{acc.email} ({acc.provider})</option>
              ))}
            </select>
          </label>
        )}
        {task.retailer === 'pbandai' && (
          <label className="email-form-field">
            SMS Provider
            <select
              className="email-field"
              value={smsProvider}
              onChange={e => setSmsProvider(e.target.value as SmsProviderId | '')}
            >
              <option value="">Use Default ({defaultSmsLabel})</option>
              {(Object.keys(smsProviderLabels) as SmsProviderId[]).map(id => {
                const info = smsSettings?.providers.find(p => p.id === id);
                return (
                  <option key={id} value={id}>
                    {smsProviderLabels[id]}{info?.configured ? (info.lastBalance ? ` (${info.lastBalance})` : ' (Connected)') : ' (Not connected)'}
                  </option>
                );
              })}
            </select>
          </label>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="email-form-field">
            Proxy Group
            <select className="email-field" value={proxyGroupId} onChange={e => setProxyGroupId(e.target.value)}>
              <option value="">Direct (no proxy)</option>
              {proxies?.groups?.map(g => (
                <option key={g.id} value={g.id}>{g.name} ({g.count})</option>
              ))}
            </select>
          </label>
          <label className="email-form-field">
            Status
            <select className="email-field" value={status} onChange={e => setStatus(e.target.value as AccountTaskStatus)}>
              {accountStatuses.map(s => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
            checked={warmupEnabled}
            onChange={e => setWarmupEnabled(e.target.checked)}
          />
          <span>Run post-signup browsing warmup</span>
        </label>

        {error && <p role="alert" className="email-error text-xs">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="submit" className="email-control email-primary">Save Changes</button>
        </div>
      </form>
    </EmailDialog>
  );
}

const accountSortStorageKey = 'habibi-account-creation-sort';

export function AccountCreationQueue({
  queue,
  onQueueChange,
  emailQueue,
  icloudQueue,
  addingTask,
  onCloseTask,
  proxies,
  accounts,
  focusGroupId,
  onClearFocusGroup,
  externalRunRequest,
  onClearExternalRun,
  onActiveStateChange
}: {
  queue: AccountCreationQueueState;
  onQueueChange: (queue: AccountCreationQueueState) => void;
  emailQueue?: CreationQueue;
  icloudQueue?: IcloudHmeQueueState;
  addingTask: boolean;
  onCloseTask: () => void;
  proxies?: ProxySettings;
  accounts?: EmailAccount[];
  focusGroupId?: string;
  onClearFocusGroup?: () => void;
  externalRunRequest?: { taskId: string; nonce: number } | null;
  onClearExternalRun?: () => void;
  onActiveStateChange?: (state: { runningCount: number; queuedCount: number }) => void;
}) {
  const [selectedRetailer, setSelectedRetailer] = useState<RetailerId>('target');
  const [selectedId, setSelectedId] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<AccountTaskFilter>('all');
  const [groupSearch, setGroupSearch] = useState('');
  const [taskSearch, setTaskSearch] = useState('');
  const [sortMode, setSortMode] = useState<CreationTaskSortMode>(() => readInitialCreationTaskSort(accountSortStorageKey));
  const [newGroup, setNewGroup] = useState(false);
  const [renamingGroupId, setRenamingGroupId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [addMode, setAddMode] = useState<'from-emails' | 'batch' | 'single'>('from-emails');
  const [importEmailGroupId, setImportEmailGroupId] = useState('');
  const [importSelectedIds, setImportSelectedIds] = useState<Set<string>>(new Set());
  const [importProxyGroupId, setImportProxyGroupId] = useState('');
  const [batchText, setBatchText] = useState('');
  const [batchUseSharedPassword, setBatchUseSharedPassword] = useState(false);
  const [batchSharedPassword, setBatchSharedPassword] = useState('');
  const [batchProxyGroupId, setBatchProxyGroupId] = useState('');
  const [batchImapAccountId, setBatchImapAccountId] = useState('');
  const [singleProxyGroupId, setSingleProxyGroupId] = useState('');
  const [singleImapAccountId, setSingleImapAccountId] = useState('');
  const [singleWarmup, setSingleWarmup] = useState(true);
  const [error, setError] = useState('');
  const [viewingTask, setViewingTask] = useState<AccountTask | null>(null);
  const [viewingLogsTaskId, setViewingLogsTaskId] = useState('');
  const [editingTask, setEditingTask] = useState<AccountTask | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
  const [saveToLibraryTasks, setSaveToLibraryTasks] = useState<AccountTask[] | null>(null);
  const [movingTasks, setMovingTasks] = useState<AccountTask[] | null>(null);
  const [runningTaskId, setRunningTaskId] = useState('');
  const [retryingTaskId, setRetryingTaskId] = useState('');
  const [queuedTaskIds, setQueuedTaskIds] = useState<string[]>([]);
  const [isQueueActive, setIsQueueActive] = useState(false);
  const [staggerSeconds, setStaggerSeconds] = useState<number>(readInitialStaggerSeconds);
  const [hideBrowser, setHideBrowser] = useState<boolean>(readInitialHideBrowser);
  const [staggerCountdown, setStaggerCountdown] = useState(0);
  const [nextQueuedTaskId, setNextQueuedTaskId] = useState('');
  const [queuePauseCountdown, setQueuePauseCountdown] = useState(0);
  const [queuePauseReason, setQueuePauseReason] = useState('');
  const [taskStatusMessages, setTaskStatusMessages] = useState<Record<string, string>>({});
  const [taskStatusStages, setTaskStatusStages] = useState<Record<string, string>>({});
  const [taskLogs, setTaskLogs] = useState<Record<string, AccountTaskLogEntry[]>>({});
  const [smsSettings, setSmsSettings] = useState<SmsSettingsState | null>(null);
  const [singleSmsProvider, setSingleSmsProvider] = useState<SmsProviderId | ''>('');
  const showToast = useProfileStore(s => s.showToast);
  const menu = useContextMenu();
  const onActiveStateChangeRef = useRef(onActiveStateChange);
  onActiveStateChangeRef.current = onActiveStateChange;
  const onClearFocusGroupRef = useRef(onClearFocusGroup);
  onClearFocusGroupRef.current = onClearFocusGroup;
  const recentRotatedProxiesRef = useRef<string[]>([]);
  const queuePauseUntilRef = useRef(0);
  const queuePauseTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queuePauseReasonRef = useRef('');

  function rememberRotatedProxy(proxy?: string) {
    const clean = proxy?.trim();
    if (!clean) return;
    recentRotatedProxiesRef.current = [...recentRotatedProxiesRef.current.filter(p => p !== clean), clean].slice(-200);
  }

  useEffect(() => {
    const runningCount = runningTaskId || retryingTaskId ? 1 : 0;
    const queuedCount = queuedTaskIds.length + (nextQueuedTaskId ? 1 : 0);
    onActiveStateChangeRef.current?.({ runningCount, queuedCount });
  }, [runningTaskId, retryingTaskId, queuedTaskIds.length, nextQueuedTaskId, isQueueActive, staggerCountdown]);

  useEffect(() => () => {
    onActiveStateChangeRef.current?.({ runningCount: 0, queuedCount: 0 });
  }, []);

  useEffect(() => {
    let active = true;
    window.desktopApp?.sms?.list().then(res => {
      if (active && res?.value) setSmsSettings(res.value);
    }).catch(() => {});
    return () => { active = false; };
  }, [addingTask, editingTask]);

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const onQueueChangeRef = useRef(onQueueChange);
  onQueueChangeRef.current = onQueueChange;
  const proxiesRef = useRef(proxies);
  proxiesRef.current = proxies;
  const taskLogsRef = useRef(taskLogs);
  taskLogsRef.current = taskLogs;
  const runningTaskIdRef = useRef(runningTaskId);
  runningTaskIdRef.current = runningTaskId;
  const retryingTaskIdRef = useRef(retryingTaskId);
  retryingTaskIdRef.current = retryingTaskId;
  const queuedTaskIdsRef = useRef<string[]>(queuedTaskIds);
  queuedTaskIdsRef.current = queuedTaskIds;
  const isQueueActiveRef = useRef(isQueueActive);
  isQueueActiveRef.current = isQueueActive;
  const staggerSecondsRef = useRef(staggerSeconds);
  staggerSecondsRef.current = staggerSeconds;
  const hideBrowserRef = useRef(hideBrowser);
  hideBrowserRef.current = hideBrowser;
  const nextQueuedTaskIdRef = useRef(nextQueuedTaskId);
  nextQueuedTaskIdRef.current = nextQueuedTaskId;
  const staggerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptCountRef = useRef<Record<string, number>>({});
  const triedProxiesRef = useRef<Record<string, string[]>>({});
  // How many infrastructure refunds a task has already used (see isInfrastructureFailure).
  const infraRefundCountRef = useRef<Record<string, number>>({});
  const stopRequestedRef = useRef(false);

  const retailerName = retailerDisplayName(selectedRetailer);
  const retailerDomain = retailerDomainLabel(selectedRetailer);
  const retailerGroups = queue.groups.filter(g => g.retailer === selectedRetailer);
  const visibleRetailerGroups = retailerGroups.filter(item => item.name.toLowerCase().includes(groupSearch.trim().toLowerCase()));
  const group = retailerGroups.find(item => item.id === selectedId) ?? retailerGroups[0];
  const status = selectedStatus === 'all'
    ? { value: 'all' as const, label: 'All', tone: 'neutral' as const }
    : accountStatuses.find(item => item.value === selectedStatus)!;
  const activePinnedId = runningTaskId || retryingTaskId;
  const sortedFilteredTasks = sortCreationTasks(
    (group?.tasks.filter(task => selectedStatus === 'all' || task.status === selectedStatus) ?? []).filter(task => {
      const query = taskSearch.trim().toLowerCase();
      if (!query) return true;
      return [task.email, task.firstName, task.lastName, task.imapEmail].some(value => value?.toLowerCase().includes(query));
    }),
    sortMode
  );
  const tasks = activePinnedId
    ? [
        ...sortedFilteredTasks.filter(t => t.id === activePinnedId),
        ...sortedFilteredTasks.filter(t => t.id !== activePinnedId)
      ]
    : sortedFilteredTasks;
  const allTasks = queue.groups.flatMap(g => g.tasks);
  const runningTask = runningTaskId ? allTasks.find(t => t.id === runningTaskId) ?? null : null;
  const nextQueuedTask = nextQueuedTaskId ? allTasks.find(t => t.id === nextQueuedTaskId) ?? null : null;
  const pendingTasksInGroup = sortCreationTasks(group?.tasks.filter(task => task.status === 'pending') ?? [], sortMode);
  const failedTasksInGroup = sortCreationTasks(group?.tasks.filter(task => task.status === 'failed') ?? [], sortMode);
  const viewingLogsTask = viewingLogsTaskId ? allTasks.find(t => t.id === viewingLogsTaskId) ?? null : null;
  const connectedImapAccounts = (accounts ?? []).filter(a => a.provider !== 'outlook' && a.connected);

  const date = new Date();
  const defaultGroupName = `${retailerName} ${date.getMonth() + 1}/${date.getDate()}`;

  useEffect(() => {
    if (!focusGroupId) return;
    const focused = queue.groups.find(g => g.id === focusGroupId);
    if (focused) {
      setSelectedRetailer(focused.retailer);
      setSelectedId(focused.id);
      setSelectedStatus('all');
      setSelectedTaskIds(new Set());
      onClearFocusGroupRef.current?.();
    }
  }, [focusGroupId, queue.groups]);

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

  function clearStaggerTimer() {
    if (staggerIntervalRef.current !== null) {
      clearInterval(staggerIntervalRef.current);
      staggerIntervalRef.current = null;
    }
    setStaggerCountdown(0);
    setNextQueuedTaskId('');
    nextQueuedTaskIdRef.current = '';
  }

  function clearRetryTimer() {
    if (retryTimeoutRef.current !== null) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
    setRetryingTaskId('');
    retryingTaskIdRef.current = '';
  }

  function clearQueuePause() {
    if (queuePauseTimerRef.current !== null) {
      clearInterval(queuePauseTimerRef.current);
      queuePauseTimerRef.current = null;
    }
    queuePauseUntilRef.current = 0;
    setQueuePauseCountdown(0);
    setQueuePauseReason('');
  }

  /**
   * Holds the whole queue still after a rate-limit/soft-block failure. Every queue advance goes
   * through scheduleNextInQueue(), so arming the timer here covers stagger, retries and the
   * normal "next task" path with one guard.
   */
  function armQueuePause(remainingMs: number): boolean {
    if (remainingMs <= 0) return false;
    queuePauseUntilRef.current = Date.now() + remainingMs;
    setQueuePauseCountdown(queuePauseSecondsRemaining(queuePauseUntilRef.current));
    setQueuePauseReason(queuePauseReasonRef.current);
    if (queuePauseTimerRef.current !== null) return true;
    queuePauseTimerRef.current = setInterval(() => {
      const remaining = queuePauseSecondsRemaining(queuePauseUntilRef.current);
      if (remaining <= 0) {
        clearQueuePause();
        if (
          isQueueActiveRef.current &&
          !stopRequestedRef.current &&
          !runningTaskIdRef.current &&
          !retryingTaskIdRef.current
        ) {
          scheduleNextInQueueRef.current();
        }
        return;
      }
      setQueuePauseCountdown(remaining);
    }, 1000);
    return true;
  }

  function pauseQueueForRateLimit(failureCode: string | undefined, attempt: number, reason: string) {
    if (!shouldPauseQueueForFailure(failureCode)) return;
    const pauseMs = queuePauseMsForFailure(failureCode, attempt);
    if (pauseMs <= 0) return;
    queuePauseReasonRef.current = reason || 'Target rate limit';
    armQueuePause(pauseMs);
  }

  useEffect(() => {
    return () => {
      if (staggerIntervalRef.current !== null) clearInterval(staggerIntervalRef.current);
      if (retryTimeoutRef.current !== null) clearTimeout(retryTimeoutRef.current);
      if (queuePauseTimerRef.current !== null) clearInterval(queuePauseTimerRef.current);
    };
  }, []);

  function updateTaskInQueue(taskId: string, updater: (task: AccountTask) => AccountTask) {
    const currentQueue = queueRef.current;
    if (currentQueue.error) return;
    let changed = false;
    const nextGroups = currentQueue.groups.map(item => {
      if (!item.tasks.some(t => t.id === taskId)) return item;
      changed = true;
      return {
        ...item,
        tasks: applyTaskUpdateWithCompletionOrder(item.tasks, taskId, updater)
      };
    });
    if (!changed) return;
    if (saveAccountCreationQueue(nextGroups)) {
      queueRef.current = { groups: nextGroups, error: '' };
      onQueueChangeRef.current({ groups: nextGroups, error: '' });
    }
  }

  function appendTaskLog(taskId: string, entry: AccountTaskLogEntry) {
    const prevLogs = taskLogsRef.current[taskId] ?? [];
    const nextLogs = [...prevLogs, entry].slice(-maxStoredTaskLogs);
    taskLogsRef.current = { ...taskLogsRef.current, [taskId]: nextLogs };
    setTaskLogs(prev => ({ ...prev, [taskId]: nextLogs }));
    return nextLogs;
  }

  async function launchSingleTask(
    targetTask: AccountTask,
    options?: { isRetry?: boolean; attempt?: number; force?: boolean }
  ) {
    if (runningTaskIdRef.current === targetTask.id) return;
    if (runningTaskIdRef.current) {
      setError('Another automation task is already running. Only one task can run at a time.');
      return;
    }

    // An address that has failed maxEmailFailuresBeforeParking times across runs is skipped by
    // automatic batches; an explicit row retry (`force`) still runs it and clears the record.
    if (!options?.force && !options?.isRetry && isEmailParkedForBatches(targetTask.email)) {
      const failures = emailFailureCount(targetTask.email);
      appendTaskLog(targetTask.id, {
        timestamp: new Date().toISOString(),
        stage: 'parked',
        message: `Skipped: ${targetTask.email} has ${failures} failed runs. Use the row's play button to try it again.`
      });
      setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Skipped · Parked' }));
      if (queueRef.current && isQueueActiveRef.current && !stopRequestedRef.current) {
        scheduleNextInQueue();
      }
      return;
    }

    const attempt = options?.attempt ?? 1;
    const isRetry = Boolean(options?.isRetry);
    if (!isRetry) {
      attemptCountRef.current[targetTask.id] = 1;
      triedProxiesRef.current[targetTask.id] = targetTask.proxy ? [targetTask.proxy] : [];
      // A fresh batch starts with a full set of infrastructure refunds.
      infraRefundCountRef.current[targetTask.id] = 0;
    } else {
      attemptCountRef.current[targetTask.id] = attempt;
    }

    stopRequestedRef.current = false;
    clearQueuePause();
    runningTaskIdRef.current = targetTask.id;
    setRunningTaskId(targetTask.id);
    const taskRetailer = targetTask.retailer || selectedRetailer;
    const taskRetailerLabel = retailerDisplayName(taskRetailer);
    const startEntry: AccountTaskLogEntry = {
      timestamp: new Date().toISOString(),
      stage: 'init',
      message: isRetry
        ? `Attempt ${attempt}/${maxTaskAttempts}: Launching ${taskRetailerLabel} automation for ${targetTask.email}...`
        : `Launching ${taskRetailerLabel} automation for ${targetTask.email} (Attempt ${attempt}/${maxTaskAttempts})...`
    };
    if (isRetry) {
      appendTaskLog(targetTask.id, startEntry);
    } else {
      taskLogsRef.current = { ...taskLogsRef.current, [targetTask.id]: [startEntry] };
      setTaskLogs(prev => ({ ...prev, [targetTask.id]: [startEntry] }));
    }
    setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Opening Browser' }));
    setError('');

    // Surface a known-bad exit before the run instead of after three identical refusals —
    // and when another exit exists, rotate to it BEFORE launching so the first try is not
    // spent on a proxy that already refused an account today.
    if (targetTask.proxy && isProxyDeniedToday(targetTask.proxy)) {
      const tried = [targetTask.proxy];
      const { nextProxy, resolvedGroupId, rotated } = await resolveRotatedProxy(
        targetTask, tried, proxiesRef.current, [...recentRotatedProxiesRef.current, ...recentlyDeniedProxies()]
      );
      if (rotated && nextProxy && nextProxy.trim() !== targetTask.proxy.trim()) {
        rememberRotatedProxy(nextProxy);
        triedProxiesRef.current[targetTask.id] = [...tried, nextProxy];
        targetTask = {
          ...targetTask,
          proxy: nextProxy,
          ...(resolvedGroupId && !targetTask.proxyGroupId ? { proxyGroupId: resolvedGroupId } : {})
        };
        updateTaskInQueue(targetTask.id, t => ({
          ...t,
          proxy: nextProxy,
          ...(resolvedGroupId && !t.proxyGroupId ? { proxyGroupId: resolvedGroupId } : {})
        }));
        appendTaskLog(targetTask.id, {
          timestamp: new Date().toISOString(),
          stage: 'proxy_reputation',
          message: `${redactProxyForLogs(tried[0])} already refused an account today — rotated to ${redactProxyForLogs(nextProxy)} before launching.`
        });
      } else {
        appendTaskLog(targetTask.id, {
          timestamp: new Date().toISOString(),
          stage: 'proxy_reputation',
          message: `${redactProxyForLogs(targetTask.proxy)} already refused an account today, but no alternative proxy is available — running on it anyway.`
        });
      }
    }

    if (!window.desktopApp?.outlook?.startSignupTask) {
      setTimeout(() => {
        setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Failed · Setup Required' }));
        runningTaskIdRef.current = '';
        setRunningTaskId('');
        if (isQueueActiveRef.current && !stopRequestedRef.current) {
          scheduleNextInQueue();
        }
      }, 1500);
      return;
    }

    try {
      const res = await window.desktopApp.outlook.startSignupTask({
        task: {
          ...targetTask,
          retailer: taskRetailer,
          headless: hideBrowserRef.current,
          // Reported so the stress log shows the real attempt number, not a launch counter.
          attempt,
          maxAttempts: maxTaskAttempts
        }
      });
      if (res.error) {
        const failLogs = appendTaskLog(targetTask.id, {
          timestamp: new Date().toISOString(),
          stage: 'failed',
          message: res.error
        });
        const highLevelError = formatTaskOutcomeStatus({ status: 'failed', reason: res.error, kind: 'account' });
        setError(res.error);
        setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: highLevelError }));
        runningTaskIdRef.current = '';
        setRunningTaskId('');
        const isConfigError = /SMS provider|not configured|unavailable/i.test(res.error);
        if (isConfigError) {
          isQueueActiveRef.current = false;
          setIsQueueActive(false);
          queuedTaskIdsRef.current = [];
          setQueuedTaskIds([]);
          clearStaggerTimer();
          updateTaskInQueue(targetTask.id, t => ({
            ...t,
            lastStatusMessage: highLevelError,
            lastLogs: failLogs
          }));
        } else if (isQueueActiveRef.current && !stopRequestedRef.current) {
          scheduleNextInQueue();
        }
      }
    } catch (err: any) {
      setError(err?.message || `Could not launch ${taskRetailerLabel} automation.`);
      runningTaskIdRef.current = '';
      setRunningTaskId('');
      if (isQueueActiveRef.current && !stopRequestedRef.current) {
        scheduleNextInQueue();
      }
    }
  }

  function scheduleNextInQueue() {
    clearStaggerTimer();
    if (
      !isQueueActiveRef.current ||
      stopRequestedRef.current ||
      runningTaskIdRef.current ||
      retryingTaskIdRef.current
    ) {
      return;
    }

    // Rate-limit pause: hold every queue advance, not just retries.
    const pauseRemaining = queuePauseUntilRef.current - Date.now();
    if (pauseRemaining > 0) {
      armQueuePause(pauseRemaining);
      return;
    }

    const existingTasksById = new Map(queueRef.current.groups.flatMap(g => g.tasks).map(t => [t.id, t]));
    const remainingIds = queuedTaskIdsRef.current.filter(id => {
      const t = existingTasksById.get(id);
      return Boolean(t && t.status !== 'completed' && !isEmailParkedForBatches(t.email));
    });

    if (remainingIds.length === 0) {
      queuedTaskIdsRef.current = [];
      setQueuedTaskIds([]);
      isQueueActiveRef.current = false;
      setIsQueueActive(false);
      return;
    }

    const [nextId, ...restIds] = remainingIds;
    queuedTaskIdsRef.current = restIds;
    setQueuedTaskIds(restIds);

    const nextTask = existingTasksById.get(nextId);
    if (!nextTask) {
      scheduleNextInQueue();
      return;
    }

    const delay = staggerSecondsRef.current;
    if (delay <= 0) {
      void launchSingleTask(nextTask);
      return;
    }

    nextQueuedTaskIdRef.current = nextId;
    setNextQueuedTaskId(nextId);
    setStaggerCountdown(delay);

    let remaining = delay;
    staggerIntervalRef.current = setInterval(() => {
      if (!isQueueActiveRef.current || stopRequestedRef.current) {
        clearStaggerTimer();
        return;
      }
      remaining -= 1;
      if (remaining <= 0) {
        clearStaggerTimer();
        const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === nextId);
        if (latestTask && latestTask.status !== 'completed') {
          void launchSingleTask(latestTask);
        } else {
          scheduleNextInQueue();
        }
      } else {
        setStaggerCountdown(remaining);
      }
    }, 1000);
  }

  const scheduleNextInQueueRef = useRef(scheduleNextInQueue);
  scheduleNextInQueueRef.current = scheduleNextInQueue;

  function skipStaggerWait() {
    const targetId = nextQueuedTaskIdRef.current;
    clearStaggerTimer();
    if (!targetId || !isQueueActiveRef.current || stopRequestedRef.current) return;
    const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === targetId);
    if (latestTask && latestTask.status !== 'completed') {
      void launchSingleTask(latestTask);
    } else {
      scheduleNextInQueue();
    }
  }

  function startBatchQueue(tasksToRun: AccountTask[]) {
    const parked = tasksToRun.filter(t => t.status !== 'completed' && isEmailParkedForBatches(t.email));
    const runnable = tasksToRun.filter(t => t.status !== 'completed' && !isEmailParkedForBatches(t.email));
    if (parked.length > 0) {
      showToast(
        `Skipped ${parked.length} parked ${parked.length === 1 ? 'account' : 'accounts'} with repeated failures — press play on a row to try it again.`
      );
    }
    if (!runnable.length) return;

    clearQueuePause();
    stopRequestedRef.current = false;
    isQueueActiveRef.current = true;
    setIsQueueActive(true);
    setError('');

    if (runningTaskIdRef.current || nextQueuedTaskIdRef.current) {
      const existing = new Set([
        ...(runningTaskIdRef.current ? [runningTaskIdRef.current] : []),
        ...(nextQueuedTaskIdRef.current ? [nextQueuedTaskIdRef.current] : []),
        ...queuedTaskIdsRef.current
      ]);
      const additions = runnable.map(t => t.id).filter(id => !existing.has(id));
      if (additions.length) {
        const nextQueue = [...queuedTaskIdsRef.current, ...additions];
        queuedTaskIdsRef.current = nextQueue;
        setQueuedTaskIds(nextQueue);
      }
      return;
    }

    const [firstTask, ...restTasks] = runnable;
    const restIds = restTasks.map(t => t.id);
    queuedTaskIdsRef.current = restIds;
    setQueuedTaskIds(restIds);
    void launchSingleTask(firstTask);
  }

  async function handleTaskFailureOrRetry(taskId: string, reason: string, failureCode?: string) {
    if (stopRequestedRef.current) {
      if (runningTaskIdRef.current === taskId) runningTaskIdRef.current = '';
      setRunningTaskId(curr => (curr === taskId ? '' : curr));
      return;
    }

    const currentAttempt = attemptCountRef.current[taskId] ?? 1;
    const task = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId);
    const terminal = isTerminalTaskFailure(reason) || isTerminalFailureCode(failureCode);

    // A run the retailer never saw says nothing about the address. Refund it: the same try number
    // runs again on a different exit, up to maxInfrastructureRefunds times, so one dead endpoint in
    // the pool can neither burn the account nor eat one of its three tries.
    const infraFailure = isInfrastructureFailure(reason);
    const refundsUsed = infraRefundCountRef.current[taskId] ?? 0;
    const refund = infraFailure && refundsUsed < maxInfrastructureRefunds;
    const nextAttempt = refund ? currentAttempt : currentAttempt + 1;
    const triesLeft = refund || currentAttempt < maxTaskAttempts;

    // Remember the exit that failed so later tasks rotate away from it before it comes round
    // again. A bot challenge that was not cleared is also a statement about the exit IP's
    // reputation (Walmart serves challenges by IP/ASN risk), so it earns the same penalty.
    if (task?.proxy && (infraFailure || failureCode === 'auth_denied' || failureCode === 'captcha')) {
      recordProxyDenial(task.proxy);
    }

    if (task && !terminal && triesLeft) {
      if (refund) infraRefundCountRef.current[taskId] = refundsUsed + 1;
      attemptCountRef.current[taskId] = nextAttempt;
      retryingTaskIdRef.current = taskId;
      setRetryingTaskId(taskId);
      const cooldownMs = withCooldownJitter(retryCooldownForFailure(failureCode, currentAttempt, retryCooldownMs));
      // Every non-terminal failure code rotates (see shouldRotateProxyForFailure): the
      // browser is closed between attempts, so the next try is a brand-new session and a
      // fresh exit IP is the only variable we control — including after a CAPTCHA failure.
      const rotateProxy = shouldRotateProxyForFailure(failureCode) || infraFailure;

      const tried = triedProxiesRef.current[taskId] ?? (task.proxy ? [task.proxy] : []);
      if (task.proxy) rememberRotatedProxy(task.proxy);
      // Exits that already refused an account today go to the back of the rotation queue.
      const recentlyUsed = [...recentRotatedProxiesRef.current, ...recentlyDeniedProxies()];
      const { nextProxy, resolvedGroupId, rotated } = rotateProxy
        ? await resolveRotatedProxy(task, tried, proxiesRef.current, recentlyUsed)
        : { nextProxy: undefined as string | undefined, resolvedGroupId: '', rotated: false };
      if (nextProxy) rememberRotatedProxy(nextProxy);

      if (stopRequestedRef.current) {
        clearRetryTimer();
        if (runningTaskIdRef.current === taskId) runningTaskIdRef.current = '';
        setRunningTaskId(curr => (curr === taskId ? '' : curr));
        return;
      }

      if (nextProxy) {
        triedProxiesRef.current[taskId] = [...tried, nextProxy];
      }

      const updatedTask: AccountTask = {
        ...task,
        ...(nextProxy !== undefined && { proxy: nextProxy }),
        ...(resolvedGroupId && !task.proxyGroupId && { proxyGroupId: resolvedGroupId })
      };

      updateTaskInQueue(taskId, t => ({
        ...t,
        ...(nextProxy !== undefined && { proxy: nextProxy }),
        ...(resolvedGroupId && !t.proxyGroupId && { proxyGroupId: resolvedGroupId })
      }));

      const proxyNote = !rotateProxy
        ? ' & kept the same proxy'
        : rotated
          ? ` & rotated proxy (${redactProxyForLogs(nextProxy)})`
          : nextProxy
            ? ' & reconnecting proxy'
            : '';
      const attemptLabel = refund
        ? `Try ${currentAttempt}/${maxTaskAttempts} repeated — infrastructure failure, try refunded`
        : `Attempt ${currentAttempt}/${maxTaskAttempts} failed`;
      appendTaskLog(taskId, {
        timestamp: new Date().toISOString(),
        stage: 'retry',
        message: `${attemptLabel} (${condenseFailureMessage(reason)}). Closed browser${proxyNote}. Retrying in ${Math.round(cooldownMs / 1000)}s as Try ${nextAttempt}/${maxTaskAttempts}...`
      });
      setTaskStatusMessages(prev => ({
        ...prev,
        [taskId]: formatRetryTaskStatus({
          nextAttempt,
          maxAttempts: maxTaskAttempts,
          rotateProxy,
          refunded: refund
        })
      }));

      retryTimeoutRef.current = setTimeout(() => {
        retryTimeoutRef.current = null;
        setRetryingTaskId('');
        retryingTaskIdRef.current = '';
        if (stopRequestedRef.current) {
          if (runningTaskIdRef.current === taskId) runningTaskIdRef.current = '';
          setRunningTaskId(curr => (curr === taskId ? '' : curr));
          return;
        }
        const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId) ?? updatedTask;
        runningTaskIdRef.current = '';
        void launchSingleTask(latestTask, { isRetry: true, attempt: nextAttempt });
      }, cooldownMs);
      return;
    }

    delete attemptCountRef.current[taskId];
    delete triedProxiesRef.current[taskId];
    delete infraRefundCountRef.current[taskId];
    clearRetryTimer();

    // Track the address across runs: a dead email otherwise costs three attempts every batch.
    // `exists` means the address is fine (it already has an account) and `closed` is a user action,
    // so neither counts towards parking. Infrastructure failures never count either — the retailer
    // never saw that address, so burning it would only throw away a good account.
    const failedEmail = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId)?.email;
    const countsTowardParking = failureCode !== 'exists' && failureCode !== 'closed' && !infraFailure;
    const failuresSoFar = countsTowardParking
      ? recordEmailFailure(failedEmail, failureCode)
      : emailFailureCount(failedEmail);
    const justParked = countsTowardParking && failuresSoFar >= maxEmailFailuresBeforeParking;

    const finalLogs = appendTaskLog(taskId, {
      timestamp: new Date().toISOString(),
      stage: 'failed',
      message: terminal
        ? `Stopped without retrying: ${condenseFailureMessage(reason)}`
        : infraFailure
          ? `Failed after ${maxTaskAttempts} tries. Last error: ${condenseFailureMessage(reason)}. Not parked — this was an infrastructure failure, so the address is still usable.`
          : `All ${maxTaskAttempts} attempts failed. Last error: ${condenseFailureMessage(reason)}`
    });
    const logsWithParking = justParked
      ? appendTaskLog(taskId, {
          timestamp: new Date().toISOString(),
          stage: 'parked',
          message: `Parked: ${failedEmail} has now failed ${failuresSoFar} runs across batches — automatic batches will skip it until you press play on this row.`
        })
      : finalLogs;

    if (runningTaskIdRef.current === taskId) runningTaskIdRef.current = '';
    setRunningTaskId(curr => (curr === taskId ? '' : curr));
    updateTaskInQueue(taskId, t => ({
      ...t,
      status: 'failed',
      lastStatusMessage: formatTaskOutcomeStatus({
        status: 'failed',
        reason,
        code: failureCode,
        kind: 'account',
        parked: justParked
      }),
      lastLogs: logsWithParking
    }));
    // Even when a task gives up, the next task must not walk straight into the same limiter.
    pauseQueueForRateLimit(failureCode, currentAttempt, reason);
    if (isQueueActiveRef.current && !stopRequestedRef.current) {
      scheduleNextInQueueRef.current();
    }
  }

  const handleTaskFailureOrRetryRef = useRef(handleTaskFailureOrRetry);
  handleTaskFailureOrRetryRef.current = handleTaskFailureOrRetry;

  async function handleStopQueue() {
    stopRequestedRef.current = true;
    isQueueActiveRef.current = false;
    setIsQueueActive(false);
    queuedTaskIdsRef.current = [];
    setQueuedTaskIds([]);
    clearStaggerTimer();
    clearRetryTimer();
    clearQueuePause();

    const activeId = runningTaskIdRef.current;
    if (activeId) {
      delete attemptCountRef.current[activeId];
      delete triedProxiesRef.current[activeId];
      try {
        await window.desktopApp?.outlook?.stopSignupTask?.({ taskId: activeId });
      } catch {
        // ignore
      }
      runningTaskIdRef.current = '';
      setRunningTaskId('');
    }
  }

  async function handleShowBrowser(taskId: string) {
    try {
      const res = await window.desktopApp?.outlook?.showSignupBrowser?.({ taskId });
      if (res?.value?.shown) {
        showToast('Opened the signup browser window.');
      }
    } catch {
      // ignore
    }
  }

  function removeTaskFromQueue(taskId: string) {
    if (nextQueuedTaskIdRef.current === taskId) {
      clearStaggerTimer();
      if (isQueueActiveRef.current && !stopRequestedRef.current) {
        scheduleNextInQueue();
      }
      return;
    }
    const nextQueue = queuedTaskIdsRef.current.filter(id => id !== taskId);
    queuedTaskIdsRef.current = nextQueue;
    setQueuedTaskIds(nextQueue);
    if (nextQueue.length === 0 && !runningTaskIdRef.current && !nextQueuedTaskIdRef.current) {
      isQueueActiveRef.current = false;
      setIsQueueActive(false);
    }
  }

  // Handle external run requests from Create Emails ("Assign & Run Now" or "Run Target Account")
  useEffect(() => {
    if (!externalRunRequest?.taskId) return;
    const targetTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === externalRunRequest.taskId);
    onClearExternalRun?.();
    if (!targetTask) return;
    // An explicit "Run now" from Create Emails must not be blocked by parking.
    clearEmailFailure(targetTask.email);
    if (runningTaskIdRef.current || nextQueuedTaskIdRef.current) {
      startBatchQueue([targetTask]);
    } else {
      void launchSingleTask(targetTask, { force: true });
    }
  }, [externalRunRequest]);

  // Listen for progress updates belonging to Target account tasks
  useEffect(() => {
    const unsub = window.desktopApp?.outlook?.onSignupProgress?.(progress => {
      if (!progress?.taskId) return;
      const belongsHere = queueRef.current.groups.some(g => g.tasks.some(t => t.id === progress.taskId));
      if (!belongsHere) return;

      const entry: AccountTaskLogEntry = {
        timestamp: progress.timestamp || new Date().toISOString(),
        stage: progress.stage || 'info',
        message: progress.message || ''
      };
      const nextLogs = appendTaskLog(progress.taskId, entry);

      if (progress.credentials) {
        const { password, phone, username } = progress.credentials;
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          ...(password ? { password } : {}),
          ...(phone ? { phone } : {}),
          ...(username ? { username } : {})
        }));
      }

      if (progress.status === 'completed') {
        delete attemptCountRef.current[progress.taskId];
        delete triedProxiesRef.current[progress.taskId];
        delete infraRefundCountRef.current[progress.taskId];
        clearRetryTimer();
        // A success proves the address is fine again, so drop any parked failure history.
        clearEmailFailure(queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === progress.taskId)?.email);
        if (runningTaskIdRef.current === progress.taskId) runningTaskIdRef.current = '';
        setRunningTaskId(curr => (curr === progress.taskId ? '' : curr));
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          status: 'completed',
          completedAt: Date.now(),
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'completed', kind: 'account' }),
          lastLogs: nextLogs
        }));
        if (isQueueActiveRef.current && !stopRequestedRef.current) {
          scheduleNextInQueueRef.current();
        }
      } else if (progress.status === 'failed') {
        void handleTaskFailureOrRetryRef.current(progress.taskId, progress.message, progress.code);
      } else if (progress.status === 'stopped' || progress.stage === 'stopped') {
        delete attemptCountRef.current[progress.taskId];
        delete triedProxiesRef.current[progress.taskId];
        delete infraRefundCountRef.current[progress.taskId];
        clearRetryTimer();
        if (runningTaskIdRef.current === progress.taskId) runningTaskIdRef.current = '';
        setRunningTaskId(curr => (curr === progress.taskId ? '' : curr));
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'stopped', kind: 'account' }),
          lastLogs: nextLogs
        }));
      } else {
        const liveLabel = formatLiveTaskStage(progress.stage, progress.message, 'account');
        if (liveLabel) {
          setTaskStatusMessages(prev => ({ ...prev, [progress.taskId]: liveLabel }));
          setTaskStatusStages(prev => ({ ...prev, [progress.taskId]: progress.stage || 'info' }));
        }
      }
    });
    return () => unsub?.();
  }, []);

  function save(groups: AccountCreationGroup[]) {
    if (queue.error) {
      setError(queue.error);
      return false;
    }
    if (saveAccountCreationQueue(groups)) {
      queueRef.current = { groups, error: '' };
      onQueueChange({ groups, error: '' });
      setError('');
      return true;
    }
    setError('Could not save the account creation queue on this computer.');
    return false;
  }

  function closeForm() {
    setError('');
    setBatchText('');
    setBatchSharedPassword('');
    if (newGroup) setNewGroup(false);
    else onCloseTask();
  }

  function pickGroup(id: string, nextStatus: AccountTaskFilter = 'all') {
    setSelectedId(id);
    setSelectedStatus(nextStatus);
    setTaskSearch('');
    setSelectedTaskIds(new Set());
    setError('');
  }

  function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name || retailerGroups.some(item => item.name.toLowerCase() === name.toLowerCase())) {
      setError(`Enter a unique ${retailerName} group name.`);
      return;
    }
    const id = crypto.randomUUID();
    if (save([{ id, retailer: selectedRetailer, name, tasks: [] }, ...queue.groups])) {
      pickGroup(id);
      closeForm();
    }
  }

  function startRenameGroup(target: AccountCreationGroup) {
    setError('');
    setRenamingGroupId(target.id);
    setRenameDraft(target.name);
  }

  function cancelRenameGroup() {
    setRenamingGroupId('');
    setRenameDraft('');
  }

  function commitRenameGroup(groupId: string) {
    const cleanName = renameDraft.trim();
    if (!cleanName) {
      setError('Group name cannot be empty.');
      return;
    }
    if (retailerGroups.some(item => item.id !== groupId && item.name.toLowerCase() === cleanName.toLowerCase())) {
      setError(`Enter a unique ${retailerName} group name.`);
      return;
    }
    if (save(queue.groups.map(item => (item.id === groupId ? { ...item, name: cleanName } : item)))) {
      cancelRenameGroup();
      showToast(`Renamed group to "${cleanName}".`);
    }
  }

  function handleDeleteGroup(groupId: string) {
    const target = queue.groups.find(item => item.id === groupId);
    if (!target) return;
    const count = target.tasks.length;
    const targetRetailerLabel = retailerDisplayName(target.retailer);
    const msg = count > 0
      ? `Delete ${targetRetailerLabel} group "${target.name}" and all ${count} tasks in it? This cannot be undone.`
      : `Delete ${targetRetailerLabel} group "${target.name}"?`;
    if (!window.confirm(msg)) return;
    const remaining = queue.groups.filter(item => item.id !== groupId);
    const hasRetailerGroup = remaining.some(item => item.retailer === selectedRetailer);
    const nextGroups = hasRetailerGroup ? remaining : [createPlaceholderAccountGroup(selectedRetailer), ...remaining];
    if (save(nextGroups)) {
      if (renamingGroupId === groupId) cancelRenameGroup();
      if (selectedId === groupId) {
        const nextForRetailer = nextGroups.find(item => item.retailer === selectedRetailer);
        setSelectedId(nextForRetailer?.id ?? '');
        setSelectedTaskIds(new Set());
      }
    }
  }

  function appendTasks(newTasks: AccountTask[], nextStatus: AccountTaskStatus = 'pending') {
    if (!group) return;
    if (save(queue.groups.map(item => (item.id === group.id ? { ...item, tasks: [...newTasks, ...item.tasks] } : item)))) {
      pickGroup(group.id, nextStatus);
      closeForm();
    }
  }

  async function addSingleTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!group) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim().toLowerCase();
    const password = String(form.get('password') ?? '').trim();
    const firstName = String(form.get('firstName') ?? '').trim();
    const lastName = String(form.get('lastName') ?? '').trim();
    const month = Math.max(1, Math.min(12, parseInt(String(form.get('month') ?? '6'), 10) || 6));
    const day = Math.max(1, Math.min(31, parseInt(String(form.get('day') ?? '15'), 10) || 15));
    const year = Math.max(1940, Math.min(2007, parseInt(String(form.get('year') ?? '1995'), 10) || 1995));

    if (!email || !email.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password && selectedRetailer !== 'pbandai' && selectedRetailer !== 'pokemoncenter') {
      setError(`Enter a password for this ${retailerName} account.`);
      return;
    }
    const duplicateAnywhere = queue.groups.some(
      g => g.retailer === selectedRetailer && g.tasks.some(t => t.email.toLowerCase() === email)
    );
    if (duplicateAnywhere) {
      setError(`That email already has a ${retailerName} task. One task per email is allowed per retailer.`);
      return;
    }

    let assignedProxy: string | undefined;
    if (singleProxyGroupId) {
      if (window.desktopApp?.outlook?.getGroupProxyLines) {
        try {
          const res = await window.desktopApp.outlook.getGroupProxyLines(singleProxyGroupId);
          if (res?.value?.length) assignedProxy = res.value[0];
        } catch {
          // fallback
        }
      }
      if (!assignedProxy) {
        const pool = proxies?.proxies?.filter(p => p.groupId === singleProxyGroupId).map(formatProxyLine) ?? [];
        assignedProxy = pool[0];
      }
    }

    const chosenImap = singleImapAccountId
      ? accounts?.find(a => a.id === singleImapAccountId)
      : accounts?.find(a => a.email.toLowerCase() === email);
    const task: AccountTask = {
      id: crypto.randomUUID(),
      retailer: selectedRetailer,
      email,
      password: password || undefined,
      smsProvider: (selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') ? (singleSmsProvider || undefined) : undefined,
      firstName: firstName || 'User',
      lastName: lastName || 'Account',
      birthdate: { month, day, year },
      proxyGroupId: singleProxyGroupId || undefined,
      proxy: assignedProxy,
      imapAccountId: chosenImap?.id,
      imapEmail: chosenImap?.email,
      warmupEnabled: singleWarmup,
      addedAt: Date.now(),
      status: 'pending'
    };
    appendTasks([task], 'pending');
  }

  async function handleAddBatchEmails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!group) return;
    const existingEmails = new Set(
      queue.groups.filter(g => g.retailer === selectedRetailer).flatMap(g => g.tasks.map(t => t.email.toLowerCase()))
    );
    const parsed = parseBatchAccountEmailLines(batchText, existingEmails);
    if (parsed.entries.length === 0) {
      if (parsed.duplicateCount > 0 && parsed.invalidLines.length === 0) {
        setError(`All pasted emails already exist in this ${retailerName} group.`);
      } else {
        setError('Paste at least one valid email (email:password or email, one per line).');
      }
      return;
    }

    const needsPassword = selectedRetailer !== 'pokemoncenter';
    if (needsPassword && parsed.withoutPasswordCount > 0 && batchUseSharedPassword && !batchSharedPassword.trim()) {
      setError('Enter a shared password, or turn off shared password to generate random passwords.');
      return;
    }

    const proxyLines = batchProxyGroupId ? await loadProxyPoolForGroup(batchProxyGroupId, proxies) : [];
    const generated = buildBatchAccountEntries({
      entries: parsed.entries,
      passwordMode: batchUseSharedPassword ? 'shared' : 'random',
      sharedPassword: batchSharedPassword,
      needsPassword,
      proxyGroupId: batchProxyGroupId || undefined,
      proxyLines
    });

    const addedAt = Date.now();
    const explicitImap = batchImapAccountId
      ? accounts?.find(a => a.id === batchImapAccountId)
      : undefined;

    const toAdd: AccountTask[] = generated.map((entry, idx) => {
      const matchedImap = explicitImap ?? accounts?.find(a => a.email.toLowerCase() === entry.email);
      return {
        id: crypto.randomUUID(),
        retailer: selectedRetailer,
        email: entry.email,
        password: entry.password,
        smsProvider: (selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') ? (singleSmsProvider || undefined) : undefined,
        firstName: entry.firstName,
        lastName: entry.lastName,
        birthdate: entry.birthdate,
        proxy: entry.proxy,
        proxyGroupId: entry.proxyGroupId,
        imapAccountId: matchedImap?.id,
        imapEmail: matchedImap?.email,
        warmupEnabled: singleWarmup,
        addedAt: addedAt + idx,
        status: 'pending'
      };
    });

    appendTasks(toAdd, 'pending');
    const skippedParts: string[] = [];
    if (parsed.duplicateCount > 0) skippedParts.push(`${parsed.duplicateCount} duplicate`);
    if (parsed.invalidLines.length > 0) skippedParts.push(`${parsed.invalidLines.length} invalid`);
    const skippedSuffix = skippedParts.length ? ` (${skippedParts.join(', ')} skipped)` : '';
    showToast(`Added ${toAdd.length} ${retailerName} ${toAdd.length === 1 ? 'task' : 'tasks'} to ${group.name}${skippedSuffix}.`);
  }

  async function handleImportFromCreatedEmails() {
    if (!group) return;
    const allImportable = combinedEmailGroups.flatMap(g => g.tasks);
    const sourceTasks = allImportable.filter(t => importSelectedIds.has(t.id));
    if (!sourceTasks.length) {
      setError('Select at least one email account to import.');
      return;
    }
    const existingEmails = new Set(
      queue.groups.filter(g => g.retailer === selectedRetailer).flatMap(g => g.tasks.map(t => t.email.toLowerCase()))
    );
    const filteredSource = sourceTasks.filter(t => !existingEmails.has(t.email.toLowerCase()));
    if (!filteredSource.length) {
      setError(`All selected emails already exist in this ${retailerName} group.`);
      return;
    }

    const useExplicitProxyGroup = Boolean(importProxyGroupId && importProxyGroupId !== '__direct__');
    const explicitProxyLines = useExplicitProxyGroup
      ? await loadProxyPoolForGroup(importProxyGroupId, proxies)
      : [];
    const needsPassword = selectedRetailer !== 'pokemoncenter';
    const now = Date.now();

    const toAdd: AccountTask[] = filteredSource.map((t, idx) => {
      let proxy: string | undefined;
      let proxyGroupId: string | undefined;
      if (importProxyGroupId === '__direct__') {
        proxy = undefined;
        proxyGroupId = undefined;
      } else if (useExplicitProxyGroup) {
        proxyGroupId = importProxyGroupId;
        proxy = explicitProxyLines.length > 0 ? explicitProxyLines[idx % explicitProxyLines.length] : undefined;
      } else {
        const preservedProxy = resolvePreservedProxyFields(t, proxies, idx);
        proxy = preservedProxy.proxy;
        proxyGroupId = preservedProxy.proxyGroupId;
      }

      const firstName = t.firstName || generateRandomFirstName('mixed');
      const lastName = t.lastName || generateRandomLastName();
      const password = t.password || (needsPassword ? generateStandardPassword(12, 16) : undefined);
      const birthdate = t.birthdate || generateBirthdate();

      return {
        id: crypto.randomUUID(),
        retailer: selectedRetailer,
        email: t.email,
        password,
        smsProvider: (selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') ? (singleSmsProvider || undefined) : undefined,
        firstName,
        lastName,
        birthdate,
        proxy,
        proxyGroupId,
        imapAccountId: t.imapAccountId,
        imapEmail: t.imapEmail,
        sourceEmailTaskId: t.id,
        warmupEnabled: singleWarmup,
        addedAt: now + idx,
        status: 'pending'
      };
    });
    setImportSelectedIds(new Set());
    appendTasks(toAdd, 'pending');
  }

  async function handleStartTask(targetTask: AccountTask) {
    if (runningTaskIdRef.current === targetTask.id) {
      await handleStopQueue();
      return;
    }
    if (nextQueuedTaskIdRef.current === targetTask.id || queuedTaskIdsRef.current.includes(targetTask.id)) {
      removeTaskFromQueue(targetTask.id);
      return;
    }
    if (runningTaskIdRef.current || nextQueuedTaskIdRef.current) {
      stopRequestedRef.current = false;
      isQueueActiveRef.current = true;
      setIsQueueActive(true);
      const nextQueue = [...queuedTaskIdsRef.current, targetTask.id];
      queuedTaskIdsRef.current = nextQueue;
      setQueuedTaskIds(nextQueue);
      return;
    }
    // Pressing play on a row is an explicit request: clear any parking and run it regardless.
    clearEmailFailure(targetTask.email);
    await launchSingleTask(targetTask, { force: true });
  }

  function toggleSelectTask(id: string) {
    setSelectedTaskIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (tasks.every(t => selectedTaskIds.has(t.id))) setSelectedTaskIds(new Set());
    else setSelectedTaskIds(new Set(tasks.map(t => t.id)));
  }

  function changeStatus(taskId: string, nextStatus: AccountTaskStatus) {
    if (!group) return;
    const now = Date.now();
    save(queue.groups.map(item => (item.id === group.id
      ? {
          ...item,
          tasks: applyTaskUpdateWithCompletionOrder(item.tasks, taskId, t => ({
            ...t,
            status: nextStatus,
            completedAt: nextStatus === 'completed'
              ? (t.status === 'completed' ? (t.completedAt ?? now) : now)
              : undefined
          }))
        }
      : item)));
  }

  function deleteTask(taskId: string) {
    if (!group) return;
    save(queue.groups.map(item => (item.id === group.id
      ? { ...item, tasks: item.tasks.filter(t => t.id !== taskId) }
      : item)));
  }

  function bulkDeleteTasks() {
    if (!group || !selectedTaskIds.size) return;
    save(queue.groups.map(item => (item.id === group.id
      ? { ...item, tasks: item.tasks.filter(t => !selectedTaskIds.has(t.id)) }
      : item)));
    setSelectedTaskIds(new Set());
  }

  async function handleRotateTaskProxy(task: AccountTask) {
    const tried = task.proxy ? [task.proxy] : [];
    if (task.proxy) rememberRotatedProxy(task.proxy);
    const { nextProxy, resolvedGroupId, rotated } = await resolveRotatedProxy(task, tried, proxiesRef.current, recentRotatedProxiesRef.current);
    if (nextProxy) rememberRotatedProxy(nextProxy);
    if (!rotated || !nextProxy) {
      showToast('No other proxy available in this proxy group to rotate to.');
      return;
    }
    updateTaskInQueue(task.id, t => ({
      ...t,
      proxy: nextProxy,
      ...(resolvedGroupId ? { proxyGroupId: resolvedGroupId } : {})
    }));
    showToast(`Rotated proxy to ${redactProxyForLogs(nextProxy)}.`);
  }

  async function handleBulkProxyGroup(proxyGroupId: string) {
    if (!group || !selectedTaskIds.size) return;
    const { tasks: nextTasks, assignedCount, poolSize } = await assignProxyGroupToTasks(
      group.tasks,
      selectedTaskIds,
      proxyGroupId,
      proxiesRef.current
    );
    if (!assignedCount) return;
    if (proxyGroupId && poolSize === 0) {
      showToast('That proxy group has no saved proxies.');
      return;
    }
    if (save(queue.groups.map(item => (item.id === group.id ? { ...item, tasks: nextTasks } : item)))) {
      const label = proxyGroupId
        ? proxiesRef.current?.groups?.find(g => g.id === proxyGroupId)?.name || 'selected proxy group'
        : 'Direct (no proxy)';
      showToast(`Updated proxy group for ${assignedCount} ${assignedCount === 1 ? 'task' : 'tasks'} to ${label}.`);
      setSelectedTaskIds(new Set());
    }
  }

  function openTaskContextMenu(event: MouseEvent, task: AccountTask) {
    const isNextInQueue = nextQueuedTaskId === task.id && staggerCountdown > 0;
    const isQueued = queuedTaskIds.includes(task.id);
    const taskRetailerLabel = retailerDisplayName(task.retailer);
    const moveTargets = selectedTaskIds.has(task.id) && selectedTaskIds.size > 1 && group
      ? group.tasks.filter(t => selectedTaskIds.has(t.id))
      : [task];
    const hasActiveMoveTarget = moveTargets.some(
      t => runningTaskId === t.id || retryingTaskId === t.id || nextQueuedTaskId === t.id || queuedTaskIds.includes(t.id)
    );
    menu.open(event, [
      ...(task.status !== 'completed'
        ? [
            {
              label: runningTaskId === task.id
                ? 'Stop task'
                : isQueued || isNextInQueue
                  ? 'Remove from queue'
                  : runningTaskId || staggerCountdown > 0
                    ? 'Add to queue'
                    : `Start ${taskRetailerLabel} signup`,
              onSelect: () => void handleStartTask(task)
            },
            ...(runningTaskId === task.id && retryingTaskId !== task.id
              ? [{ label: 'Show browser', onSelect: () => void handleShowBrowser(task.id) }]
              : [])
          ]
        : []),
      { label: 'View logs', onSelect: () => setViewingLogsTaskId(task.id) },
      { label: 'View details', onSelect: () => setViewingTask(task) },
      { label: 'Edit task', onSelect: () => setEditingTask(task) },
      ...(task.proxy || task.proxyGroupId
        ? [{ label: 'Rotate proxy', onSelect: () => void handleRotateTaskProxy(task) }]
        : []),
      { label: 'Copy email', onSelect: () => { void navigator.clipboard?.writeText(task.email); showToast('Copied email to clipboard.'); } },
      ...(task.password
        ? [
            { label: 'Copy password', onSelect: () => { void navigator.clipboard?.writeText(task.password!); showToast('Copied password to clipboard.'); } },
            { label: 'Copy email:password', onSelect: () => { void navigator.clipboard?.writeText(`${task.email}:${task.password}`); showToast('Copied email:password to clipboard.'); } }
          ]
        : []),
      ...(task.username
        ? [{ label: 'Copy username', onSelect: () => { void navigator.clipboard?.writeText(task.username!); showToast('Copied username to clipboard.'); } }]
        : []),
      ...(task.phone
        ? [{ label: 'Copy phone', onSelect: () => { void navigator.clipboard?.writeText(task.phone!); showToast('Copied phone number to clipboard.'); } }]
        : []),
      {
        label: moveTargets.length > 1
          ? `Add ${moveTargets.length} selected to Saved Emails`
          : 'Add to Saved Emails',
        onSelect: () => setSaveToLibraryTasks(moveTargets)
      },
      {
        label: moveTargets.length > 1 ? `Move ${moveTargets.length} selected to group...` : 'Move to group...',
        disabled: hasActiveMoveTarget,
        onSelect: () => setMovingTasks(moveTargets)
      },
      ...(task.status !== 'completed' ? [{ label: 'Mark as Completed', onSelect: () => changeStatus(task.id, 'completed') }] : []),
      ...(task.status !== 'pending' ? [{ label: 'Mark as Pending', onSelect: () => changeStatus(task.id, 'pending') }] : []),
      ...(task.status !== 'failed' ? [{ label: 'Mark as Failed', onSelect: () => changeStatus(task.id, 'failed') }] : []),
      { label: 'Delete task', onSelect: () => deleteTask(task.id) }
    ]);
  }

  const outlookEmailGroups = (emailQueue?.groups ?? []).map(g => ({
    id: `outlook:${g.id}`,
    name: g.name,
    providerLabel: 'Outlook',
    tasks: g.tasks
  }));
  const icloudEmailGroups = (icloudQueue?.groups ?? [])
    .filter(g => g.completedEmails.length > 0)
    .map(g => ({
      id: `icloud:${g.id}`,
      name: `Apple: ${g.name}`,
      providerLabel: 'Apple Hide My Email',
      tasks: g.completedEmails.map((entry): EmailCreationTask => ({
        id: entry.id,
        email: entry.email,
        addedAt: entry.createdAt,
        completedAt: entry.createdAt,
        status: 'completed'
      }))
    }));
  const combinedEmailGroups = [...outlookEmailGroups, ...icloudEmailGroups];
  const emailGroupsList = combinedEmailGroups;
  const activeImportEmailGroup = emailGroupsList.find(g => g.id === importEmailGroupId) ?? emailGroupsList[0];
  const importCandidates: EmailCreationTask[] = sortCreationTasks(
    (activeImportEmailGroup?.tasks ?? []).filter(
      t => !group?.tasks.some(existing => existing.email.toLowerCase() === t.email.toLowerCase())
    ),
    'completed-first'
  );

  return (
    <>
      <div className="account-creation-workspace">
        <section className="email-panel account-retailer-strip" aria-label="Retailer accounts">
          <div className="email-panel-heading">
            <div>
              <h2>Retailers</h2>
              <p className="email-muted">Select a retailer</p>
            </div>
          </div>
          <ul className="account-retailer-list">
            {RETAILERS.map(retailer => {
              const isSelected = selectedRetailer === retailer.id;
              return (
                <li
                  key={retailer.id}
                  className="account-retailer-item"
                  data-current={isSelected ? 'true' : undefined}
                  style={retailer.enabled ? undefined : { opacity: 0.55 }}
                >
                  <button
                    type="button"
                    disabled={!retailer.enabled}
                    className="account-retailer-button"
                    aria-current={isSelected ? 'true' : undefined}
                    title={`${retailer.name} — ${retailer.description}`}
                    onClick={() => {
                      if (!retailer.enabled || retailer.id === selectedRetailer) return;
                      setSelectedRetailer(retailer.id);
                      const nextGroups = queue.groups.filter(g => g.retailer === retailer.id);
                      if (!nextGroups.length) {
                        const created = createPlaceholderAccountGroup(retailer.id);
                        save([created, ...queue.groups]);
                        setSelectedId(created.id);
                      } else {
                        setSelectedId(nextGroups[0].id);
                      }
                      setSelectedStatus('all');
                      setGroupSearch('');
                      setTaskSearch('');
                      setSelectedTaskIds(new Set());
                      setError('');
                    }}
                  >
                    <span className="account-retailer-icon">
                      <RetailerBrandIcon retailer={retailer.id} size={22} />
                    </span>
                    <span className="account-retailer-label">
                      {retailer.id === 'pbandai' ? 'P-Bandai' : retailer.id === 'pokemoncenter' ? 'Pokémon Ctr' : retailer.id === 'walmart' ? 'Walmart' : retailer.name}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="email-creation-layout account-creation-layout">
        <section className="email-panel account-group-panel" aria-label="Groups">
          <div className="email-panel-heading">
            <div>
              <h2>Groups</h2>
              <p className="email-muted">{retailerGroups.length.toLocaleString()} creation {retailerGroups.length === 1 ? 'queue' : 'queues'}</p>
            </div>
            <button
              type="button"
              className="email-control email-icon-control"
              aria-label="Add group"
              title={`Add ${retailerName} group`}
              onClick={() => { setError(''); setNewGroup(true); }}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <label className="email-search account-group-search">
            <Search size={15} aria-hidden="true" />
            <input className="email-field" type="search" aria-label="Search account groups" placeholder="Search groups"
              value={groupSearch} onChange={event => setGroupSearch(event.target.value)} />
          </label>
          {queue.error ? (
            <p className="email-notice email-error" role="alert">{queue.error}</p>
          ) : retailerGroups.length ? (
            <ul className="email-creation-groups account-group-list">
              {visibleRetailerGroups.map(item => (
                <li key={item.id} className="email-creation-group group/item" data-current={group?.id === item.id}>
                  {renamingGroupId === item.id ? (
                    <form
                      className="flex items-center gap-1 w-full"
                      onSubmit={e => {
                        e.preventDefault();
                        commitRenameGroup(item.id);
                      }}
                    >
                      <input
                        aria-label={`Rename ${retailerName} group ${item.name}`}
                        className="email-field flex-1 min-w-0 py-1 px-2 text-xs min-h-[28px]"
                        value={renameDraft}
                        onChange={e => setRenameDraft(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelRenameGroup();
                          }
                        }}
                        maxLength={60}
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="p-1.5 rounded-md hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex-none"
                        title="Save group name"
                        aria-label="Save group name"
                      >
                        <Check size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 flex-none"
                        title="Cancel rename"
                        aria-label="Cancel rename"
                        onClick={cancelRenameGroup}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center justify-between gap-1 w-full">
                      <button
                        type="button"
                        className="email-creation-group-name flex-1 min-w-0"
                        onClick={() => pickGroup(item.id)}
                        onDoubleClick={() => startRenameGroup(item)}
                        aria-current={group?.id === item.id ? 'true' : undefined}
                        title="Click to select · Double-click to rename"
                      >
                        <span className="email-avatar"><Folder size={15} aria-hidden="true" /></span>
                        <span className="truncate"><strong>{item.name}</strong><span className="email-muted">{retailerDomain}</span></span>
                      </button>
                      <button
                        type="button"
                        className="opacity-0 group-hover/item:opacity-100 focus:opacity-100 p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-violet-600 dark:hover:text-violet-400 transition-opacity flex-none"
                        title={`Rename group "${item.name}"`}
                        aria-label={`Rename group ${item.name}`}
                        onClick={e => {
                          e.stopPropagation();
                          startRenameGroup(item);
                        }}
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="opacity-0 group-hover/item:opacity-100 focus:opacity-100 p-1.5 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity flex-none"
                        title={`Delete group "${item.name}"`}
                        aria-label={`Delete group ${item.name}`}
                        onClick={e => {
                          e.stopPropagation();
                          handleDeleteGroup(item.id);
                        }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  <div className="email-creation-counts">
                    {accountStatuses.map(entry => {
                      const count = item.tasks.filter(task => task.status === entry.value).length;
                      return (
                        <button
                          key={entry.value}
                          type="button"
                          className="email-creation-count"
                          data-tone={entry.tone}
                          aria-label={count + ' ' + entry.label.toLowerCase() + (count === 1 ? ' task in ' : ' tasks in ') + item.name}
                          aria-pressed={group?.id === item.id && selectedStatus === entry.value}
                          onClick={() => pickGroup(item.id, entry.value)}
                        >
                          <strong>{count.toLocaleString()}</strong><span>{entry.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </li>
              ))}
              {!visibleRetailerGroups.length && <li className="email-empty">No groups match “{groupSearch}”.</li>}
            </ul>
          ) : (
            <p className="email-empty">Create a {retailerName} group, or right-click an email in Create Emails to assign one.</p>
          )}
        </section>

        <section className="email-panel account-queue-panel" aria-label={`${retailerName} account creation tasks`}>
          <div className="email-panel-heading">
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div>
                <div className="flex items-center gap-1.5">
                  <h2>{group?.name ?? `${retailerName} account tasks`}</h2>
                  {group && (
                    <button
                      type="button"
                      className="p-1 rounded-md text-slate-400 hover:text-violet-600 dark:hover:text-violet-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={`Rename "${group.name}"`}
                      aria-label={`Rename ${group.name}`}
                      onClick={() => startRenameGroup(group)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {group && (
                  <p className="email-muted" aria-live="polite">
                    {tasks.length.toLocaleString()} {selectedStatus === 'all' ? 'total' : status.label.toLowerCase()} {tasks.length === 1 ? 'task' : 'tasks'}
                  </p>
                )}
              </div>
              {group && (
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none"
                    title={`Run the browser hidden in the background while creating ${retailerName} accounts`}
                  >
                    <input
                      type="checkbox"
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer"
                      checked={hideBrowser}
                      onChange={e => {
                        const next = e.target.checked;
                        setHideBrowser(next);
                        hideBrowserRef.current = next;
                        try {
                          localStorage.setItem(hideBrowserStorageKey, String(next));
                        } catch {
                          // ignore
                        }
                      }}
                    />
                    <span>Hide browser</span>
                  </label>
                  <label
                    className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300"
                    title="Delay between finishing one task and starting the next"
                  >
                    <span>Stagger:</span>
                    <select
                      aria-label={`Stagger delay between ${retailerName} tasks`}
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
                  {isQueueActive || runningTaskId || staggerCountdown > 0 ? (
                    <button
                      type="button"
                      className="email-control text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5"
                      onClick={() => void handleStopQueue()}
                    >
                      <Square size={12} aria-hidden="true" />
                      <span>{queuedTaskIds.length > 0 || staggerCountdown > 0 ? 'Stop Queue' : 'Stop Task'}</span>
                    </button>
                  ) : (
                    (selectedStatus === 'failed' ? failedTasksInGroup.length > 0 : pendingTasksInGroup.length > 0) && (
                      <button
                        type="button"
                        className="email-control email-primary text-xs flex items-center gap-1.5"
                        onClick={() => startBatchQueue(selectedStatus === 'failed' ? failedTasksInGroup : pendingTasksInGroup)}
                      >
                        <Play size={13} aria-hidden="true" />
                        <span>
                          {selectedStatus === 'failed'
                            ? `Run All Failed (${failedTasksInGroup.length})`
                            : `Run All (${pendingTasksInGroup.length})`}
                        </span>
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    disabled={Boolean(runningTaskId || isQueueActive)}
                    className="email-control text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5"
                    title={runningTaskId || isQueueActive ? 'Stop active tasks before deleting group' : `Delete group "${group.name}"`}
                    onClick={() => handleDeleteGroup(group.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Delete group</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {group && (
            <div className="account-queue-toolbar" data-selecting={selectedTaskIds.size > 0 ? 'true' : undefined}>
              {selectedTaskIds.size > 0 ? (
                (() => {
                  const chosen = tasks.filter(t => selectedTaskIds.has(t.id));
                  const runnable = chosen.filter(t => t.status !== 'completed');
                  const withPasswords = chosen.filter(t => Boolean(t.password?.trim()));
                  return (
                    <>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-violet-900 dark:text-violet-200 whitespace-nowrap">
                          {chosen.length} selected
                        </span>
                        <button
                          type="button"
                          className="text-violet-600 dark:text-violet-400 hover:underline cursor-pointer whitespace-nowrap"
                          onClick={() => setSelectedTaskIds(new Set())}
                        >
                          Clear
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {runnable.length > 0 && (
                          <button
                            type="button"
                            className="email-control email-primary email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                            onClick={() => {
                              startBatchQueue(runnable);
                              setSelectedTaskIds(new Set());
                            }}
                          >
                            <Play size={12} aria-hidden="true" />
                            <span>Run {runnable.length} Pending/Failed</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                          aria-haspopup="menu"
                          onClick={event => {
                            if (!chosen.length) return;
                            menu.open(event, [
                              {
                                label: `Copy Email (${chosen.length})`,
                                onSelect: async () => {
                                  await navigator.clipboard?.writeText(chosen.map(t => t.email).join('\n'));
                                  showToast(`Copied ${chosen.length} ${chosen.length === 1 ? 'email' : 'emails'} to clipboard.`);
                                }
                              },
                              {
                                label: `Copy Password (${withPasswords.length})`,
                                disabled: withPasswords.length === 0,
                                onSelect: async () => {
                                  await navigator.clipboard?.writeText(withPasswords.map(t => t.password!).join('\n'));
                                  showToast(`Copied ${withPasswords.length} ${withPasswords.length === 1 ? 'password' : 'passwords'} to clipboard.`);
                                }
                              },
                              {
                                label: `Copy Email:Password (${chosen.length})`,
                                onSelect: async () => {
                                  await navigator.clipboard?.writeText(
                                    chosen.map(t => (t.password ? `${t.email}:${t.password}` : t.email)).join('\n')
                                  );
                                  showToast(`Copied ${chosen.length} email:password ${chosen.length === 1 ? 'entry' : 'entries'} to clipboard.`);
                                }
                              }
                            ]);
                          }}
                        >
                          <Copy size={12} aria-hidden="true" />
                          <span>Copy</span>
                          <ChevronDown size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                          aria-haspopup="menu"
                          onClick={event => {
                            menu.open(event, [
                              {
                                label: 'Direct (no proxy)',
                                onSelect: () => void handleBulkProxyGroup('')
                              },
                              ...(proxies?.groups ?? []).map(pg => ({
                                label: `${pg.name} (${pg.count})`,
                                disabled: pg.count === 0,
                                onSelect: () => void handleBulkProxyGroup(pg.id)
                              }))
                            ]);
                          }}
                        >
                          <span>Proxy Group</span>
                          <ChevronDown size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1 text-violet-700 dark:text-violet-300 font-medium"
                          onClick={() => {
                            if (chosen.length) setSaveToLibraryTasks(chosen);
                          }}
                        >
                          <BookmarkPlus size={13} aria-hidden="true" />
                          <span>Add to Saved Emails</span>
                        </button>
                        <button
                          type="button"
                          className="email-control email-control-sm text-xs py-1 px-2.5 text-red-600 dark:text-red-400"
                          onClick={bulkDeleteTasks}
                        >
                          Delete ({chosen.length})
                        </button>
                      </div>
                    </>
                  );
                })()
              ) : (
                <>
                  <div className="account-status-tabs" role="tablist" aria-label="Filter account tasks by status">
                    <button type="button" role="tab" aria-selected={selectedStatus === 'all'}
                      onClick={() => { setSelectedStatus('all'); setSelectedTaskIds(new Set()); }}>
                      All<span>{group.tasks.length.toLocaleString()}</span>
                    </button>
                    {(['pending', 'completed', 'failed'] as AccountTaskStatus[]).map(value => {
                      const entry = accountStatuses.find(item => item.value === value)!;
                      const count = group.tasks.filter(task => task.status === entry.value).length;
                      return (
                        <button key={entry.value} type="button" role="tab" aria-selected={selectedStatus === entry.value}
                          onClick={() => { setSelectedStatus(entry.value); setSelectedTaskIds(new Set()); }}>
                          {entry.label}<span>{count.toLocaleString()}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="account-queue-tools">
                    <select
                      aria-label="Sort account tasks by"
                      className="email-field account-task-sort"
                      value={sortMode}
                      onChange={event => {
                        const next = event.target.value as CreationTaskSortMode;
                        setSortMode(next);
                        saveCreationTaskSort(accountSortStorageKey, next);
                      }}
                    >
                      {CREATION_TASK_SORT_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                    <label className="email-search account-task-search">
                      <Search size={15} aria-hidden="true" />
                      <input className="email-field" type="search" aria-label="Search account tasks" placeholder="Search tasks"
                        value={taskSearch} onChange={event => setTaskSearch(event.target.value)} />
                    </label>
                  </div>
                </>
              )}
            </div>
          )}

          {(isQueueActive || runningTaskId || staggerCountdown > 0 || queuePauseCountdown > 0) && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 mx-3 mt-3 mb-1 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/30 text-xs"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center gap-2 min-w-0">
                {queuePauseCountdown > 0 ? (
                  <>
                    <Hourglass size={14} className="text-amber-600 dark:text-amber-400 flex-none" aria-hidden="true" />
                    <span className="text-amber-900 dark:text-amber-200 truncate">
                      Rate limited by {retailerName}: pausing the queue for <strong>{queuePauseCountdown}s</strong>
                      {queuePauseReason ? ` · ${queuePauseReason}` : ''}
                      {queuedTaskIds.length > 0 ? ` · ${queuedTaskIds.length} waiting` : ''}
                    </span>
                  </>
                ) : staggerCountdown > 0 ? (
                  <>
                    <Clock size={14} className="text-amber-600 dark:text-amber-400 flex-none" aria-hidden="true" />
                    <span className="text-amber-900 dark:text-amber-200 truncate">
                      Stagger wait: starting {nextQueuedTask ? retailerDisplayName(nextQueuedTask.retailer) : retailerName} for <strong>{nextQueuedTask?.email ?? 'next task'}</strong> in{' '}
                      <strong>{staggerCountdown}s</strong>
                      {queuedTaskIds.length > 0 ? ` · ${queuedTaskIds.length} more queued` : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <Loader2 size={14} className="animate-spin text-amber-600 dark:text-amber-400 flex-none" aria-hidden="true" />
                    <span className="text-amber-900 dark:text-amber-200 truncate">
                      Running {runningTask ? retailerDisplayName(runningTask.retailer) : retailerName} (1 at a time): <strong>{runningTask?.email ?? 'Active task'}</strong>
                      {runningTaskId && taskStatusMessages[runningTaskId] ? ` · ${taskStatusMessages[runningTaskId]}` : ''}
                      {queuedTaskIds.length > 0 ? ` · ${queuedTaskIds.length} queued (stagger: ${staggerSeconds}s)` : ''}
                    </span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-none">
                {runningTaskId && retryingTaskId !== runningTaskId && (
                  <button
                    type="button"
                    className={`email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1 ${
                      isManualActionStage(taskStatusStages[runningTaskId])
                        ? 'email-primary'
                        : ''
                    }`}
                    onClick={() => void handleShowBrowser(runningTaskId)}
                  >
                    <Eye size={12} aria-hidden="true" />
                    <span>Show Browser</span>
                  </button>
                )}
                {queuePauseCountdown > 0 && (
                  <button
                    type="button"
                    className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                    onClick={() => {
                      clearQueuePause();
                      if (
                        isQueueActiveRef.current &&
                        !stopRequestedRef.current &&
                        !runningTaskIdRef.current &&
                        !retryingTaskIdRef.current
                      ) {
                        scheduleNextInQueue();
                      }
                    }}
                  >
                    <SkipForward size={12} aria-hidden="true" />
                    <span>Resume now</span>
                  </button>
                )}
                {staggerCountdown > 0 && (
                  <button
                    type="button"
                    className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                    onClick={skipStaggerWait}
                  >
                    <SkipForward size={12} aria-hidden="true" />
                    <span>Start Now</span>
                  </button>
                )}
                <button
                  type="button"
                  className="email-control email-control-sm text-xs py-1 px-2.5 text-red-600 dark:text-red-400"
                  onClick={() => void handleStopQueue()}
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          {group && tasks.length > 0 ? (
            <div className="email-task-list">
              <table className="email-table">
                <thead>
                  <tr>
                    <th className="email-col-select">
                      <input
                        type="checkbox"
                        aria-label="Select all accounts"
                        checked={tasks.length > 0 && tasks.every(t => selectedTaskIds.has(t.id))}
                        onChange={toggleSelectAll}
                        className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer"
                      />
                    </th>
                    <th className="email-col-account">{retailerName} Account</th>
                    <th className="email-col-date">
                      {selectedStatus === 'completed' ? 'Completed' : selectedStatus === 'all' ? 'Date' : 'Added'}
                    </th>
                    <th className="email-col-status">Status</th>
                    <th className="email-col-actions"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map(task => {
                    const isNextInQueue = nextQueuedTaskId === task.id && staggerCountdown > 0;
                    const isQueued = queuedTaskIds.includes(task.id);
                    const proxyGroupLabel = proxyGroupDisplay(task, proxies);
                    const taskStatus = accountStatuses.find(item => item.value === task.status)!;
                    const taskRetailerLabel = retailerDisplayName(task.retailer);

                    const isRunningRow = runningTaskId === task.id || retryingTaskId === task.id;

                    return (
                      <tr
                        key={task.id}
                        className={
                          isRunningRow
                            ? 'email-task-row-running'
                            : selectedTaskIds.has(task.id)
                              ? 'bg-violet-50/50 dark:bg-violet-950/20'
                              : undefined
                        }
                        onContextMenu={event => {
                          event.preventDefault();
                          openTaskContextMenu(event, task);
                        }}
                      >
                        <td className="email-col-select">
                          <input
                            type="checkbox"
                            aria-label={`Select ${task.email}`}
                            checked={selectedTaskIds.has(task.id)}
                            onChange={() => toggleSelectTask(task.id)}
                            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer"
                          />
                        </td>
                        <td className="email-col-account">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100 text-[13px]">{task.email}</span>
                            {(task.firstName || task.lastName) && (
                              <span className="text-xs text-slate-500 dark:text-slate-400 font-normal">
                                {task.firstName} {task.lastName}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-x-2 gap-y-0.5 flex-wrap mt-0.5">
                            {(task.retailer === 'target' || task.retailer === 'riot' || task.retailer === 'pbandai' || task.retailer === 'pokemoncenter') && task.birthdate && (
                              <span>
                                {task.retailer === 'target' ? 'Circle DOB' : 'DOB'}: {String(task.birthdate.month).padStart(2, '0')}/{String(task.birthdate.day).padStart(2, '0')}{task.retailer === 'pokemoncenter' ? `/${task.birthdate.year}` : ''}
                              </span>
                            )}
                            {(task.retailer === 'topps' || task.retailer === 'riot' || task.retailer === 'pbandai') && task.imapEmail && (
                              <span className="text-[11px] truncate max-w-[220px]" title={`Verification Inbox: ${task.imapEmail}`}>
                                Inbox: {task.imapEmail}
                              </span>
                            )}
                            {task.retailer === 'pbandai' && (
                              <span className="text-[11px]" title="SMS provider used for phone verification">
                                SMS: {task.smsProvider ? smsProviderLabels[task.smsProvider] : (smsSettings?.defaultProvider ? `Default (${smsProviderLabels[smsSettings.defaultProvider]})` : 'Default')}
                              </span>
                            )}
                            {task.phone && (
                              <span className="text-[11px] font-mono" title={`Verified phone: ${task.phone}`}>
                                Phone: {task.phone}
                              </span>
                            )}
                            {(((task.retailer === 'target' || task.retailer === 'riot' || task.retailer === 'pbandai' || task.retailer === 'pokemoncenter') && task.birthdate) || ((task.retailer === 'topps' || task.retailer === 'riot' || task.retailer === 'pbandai') && task.imapEmail) || task.retailer === 'pbandai') && proxyGroupLabel && (
                              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                            )}
                            {proxyGroupLabel && (
                              <span className="text-[11px] truncate max-w-[240px]" title={`Proxy Group: ${proxyGroupLabel}`}>
                                Proxy: {proxyGroupLabel}
                              </span>
                            )}
                            {!proxyGroupLabel && (
                              <span className="text-[11px]">Proxy: Direct</span>
                            )}
                          </div>

                          {runningTaskId === task.id && taskStatusMessages[task.id] && (
                            <div className="text-xs text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1.5 mt-1">
                              <Loader2 size={12} className="animate-spin flex-none" />
                              {isManualActionStage(taskStatusStages[task.id]) && retryingTaskId !== task.id ? (
                                <button
                                  type="button"
                                  className="truncate text-left font-bold underline decoration-dotted cursor-pointer hover:opacity-80"
                                  title="Click to open the browser window and complete this step by hand"
                                  onClick={() => void handleShowBrowser(task.id)}
                                >
                                  {taskStatusMessages[task.id]}
                                </button>
                              ) : (
                                <span className="truncate" title={taskStatusMessages[task.id]}>{taskStatusMessages[task.id]}</span>
                              )}
                              {retryingTaskId !== task.id && (
                                <button
                                  type="button"
                                  className={`text-[11px] flex-none ml-1 cursor-pointer hover:underline ${
                                    isManualActionStage(taskStatusStages[task.id])
                                      ? 'font-bold text-amber-700 dark:text-amber-300 underline'
                                      : 'text-violet-600 dark:text-violet-400'
                                  }`}
                                  onClick={() => void handleShowBrowser(task.id)}
                                >
                                  Show browser
                                </button>
                              )}
                              <button
                                type="button"
                                className="text-[11px] text-violet-600 dark:text-violet-400 hover:underline flex-none ml-1 cursor-pointer"
                                onClick={() => setViewingLogsTaskId(task.id)}
                              >
                                View logs
                              </button>
                            </div>
                          )}

                          {runningTaskId !== task.id && task.lastStatusMessage && (() => {
                            const savedSummary = formatSavedTaskStatus(task.status, task.lastStatusMessage, 'account');
                            return (
                              <div className={`text-xs flex items-center gap-1.5 mt-1 ${task.status === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
                                <span className="truncate max-w-[460px]" title={savedSummary}>{savedSummary}</span>
                                {((taskLogs[task.id]?.length ?? 0) > 0 || (task.lastLogs?.length ?? 0) > 0) && (
                                  <button
                                    type="button"
                                    className="text-[11px] text-violet-600 dark:text-violet-400 hover:underline flex-none cursor-pointer"
                                    onClick={() => setViewingLogsTaskId(task.id)}
                                  >
                                    View logs
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="email-col-date">
                          {(() => {
                            const displayTs = task.status === 'completed' && task.completedAt ? task.completedAt : task.addedAt;
                            const title = task.status === 'completed' && task.completedAt
                              ? `Completed ${taskDateFormat.format(task.completedAt)} · Added ${taskDateFormat.format(task.addedAt)}`
                              : `Added ${taskDateFormat.format(task.addedAt)}`;
                            return (
                              <time dateTime={new Date(displayTs).toISOString()} title={title}>
                                {taskDateFormat.format(displayTs)}
                              </time>
                            );
                          })()}
                        </td>
                        <td className="email-col-status">
                          <span
                            className="email-badge"
                            data-tone={
                              runningTaskId === task.id || isNextInQueue
                                ? 'active'
                                : isQueued
                                  ? 'warning'
                                  : taskStatus.tone
                            }
                          >
                            {retryingTaskId === task.id
                              ? `Retrying (${attemptCountRef.current[task.id] ?? 2}/${maxTaskAttempts})`
                              : runningTaskId === task.id
                                ? (attemptCountRef.current[task.id] ?? 1) > 1
                                  ? `Running (${attemptCountRef.current[task.id]}/${maxTaskAttempts})`
                                  : 'Running'
                                : isNextInQueue
                                  ? `Next (${staggerCountdown}s)`
                                  : isQueued
                                    ? 'Queued'
                                    : taskStatus.label}
                          </span>
                        </td>
                        <td className="email-col-actions">
                          <div className="flex items-center justify-end gap-1">
                            {task.status !== 'completed' && (
                              <button
                                type="button"
                                className="email-quiet email-icon-control"
                                title={
                                  runningTaskId === task.id
                                    ? 'Pause task'
                                    : isQueued || isNextInQueue
                                      ? 'Remove from queue'
                                      : runningTaskId || staggerCountdown > 0
                                        ? 'Add to queue'
                                        : `Start ${taskRetailerLabel} signup`
                                }
                                aria-label={(runningTaskId === task.id ? 'Pause task' : `Start ${taskRetailerLabel} signup`) + ' for ' + task.email}
                                onClick={() => void handleStartTask(task)}
                              >
                                {runningTaskId === task.id ? (
                                  <Pause size={16} className="text-amber-500" aria-hidden="true" />
                                ) : isQueued || isNextInQueue ? (
                                  <Clock size={16} className="text-amber-600 dark:text-amber-400" />
                                ) : (
                                  <Play size={16} className="text-emerald-600 hover:text-emerald-500 dark:text-emerald-400" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              className="email-quiet email-icon-control"
                              title="View task logs"
                              aria-label={'View logs for ' + task.email}
                              onClick={() => setViewingLogsTaskId(task.id)}
                            >
                              <FileText
                                size={15}
                                aria-hidden="true"
                                className={((taskLogs[task.id]?.length ?? 0) > 0 || (task.lastLogs?.length ?? 0) > 0) ? 'text-violet-600 dark:text-violet-400' : 'opacity-60'}
                              />
                            </button>
                            <button
                              type="button"
                              className="email-quiet email-icon-control"
                              aria-haspopup="menu"
                              aria-label={'Actions for ' + task.email}
                              onClick={event => openTaskContextMenu(event, task)}
                            >
                              <Ellipsis size={17} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="email-empty">
              <ListChecks size={24} aria-hidden="true" />
              <p>
                {group
                  ? taskSearch.trim()
                    ? `No tasks match “${taskSearch.trim()}”.`
                    : selectedStatus === 'all'
                      ? `No ${retailerName} tasks`
                      : 'No ' + status.label.toLowerCase() + ' ' + retailerName + ' tasks'
                  : `Create a ${retailerName} group, or right-click a created email in Create Emails to assign it here.`}
              </p>
            </div>
          )}
        </section>
      </div>
      </div>

      {menu.menu}

      {viewingTask && (
        <AccountTaskDetailsDialog task={viewingTask} proxies={proxies} onClose={() => setViewingTask(null)} />
      )}

      {viewingLogsTask && (
        <SharedTaskLogsDialog
          task={viewingLogsTask}
          headerLabel={`${retailerDisplayName(viewingLogsTask.retailer)} Account Creation Logs`}
          proxies={proxies}
          liveLogs={taskLogs[viewingLogsTask.id]}
          isRunning={runningTaskId === viewingLogsTask.id}
          onClose={() => setViewingLogsTaskId('')}
        />
      )}

      {editingTask && (
        <AccountTaskEditDialog
          task={editingTask}
          proxies={proxies}
          accounts={accounts}
          smsSettings={smsSettings}
          onSave={updated => {
            if (!group) return;
            save(queue.groups.map(item => (item.id === group.id
              ? { ...item, tasks: applyTaskUpdateWithCompletionOrder(item.tasks, updated.id, () => updated) }
              : item)));
            setEditingTask(null);
          }}
          onClose={() => setEditingTask(null)}
        />
      )}

      {saveToLibraryTasks && saveToLibraryTasks.length > 0 && (
        <SaveToSavedEmailsDialog
          selectedTasks={saveToLibraryTasks}
          defaultGroupName={group?.name}
          onClose={() => setSaveToLibraryTasks(null)}
          onSaved={() => {
            setSaveToLibraryTasks(null);
            setSelectedTaskIds(new Set());
          }}
        />
      )}

      {movingTasks && movingTasks.length > 0 && group && (
        <MoveTasksToGroupDialog
          selectedCount={movingTasks.length}
          scopeLabel={retailerName}
          sourceGroupName={group.name}
          otherGroups={retailerGroups
            .filter(g => g.id !== group.id)
            .map(g => ({ id: g.id, name: g.name, taskCount: g.tasks.length }))}
          existingGroupNames={retailerGroups.map(g => g.name)}
          onMove={target => {
            const result = moveTasksBetweenGroups({
              groups: queue.groups,
              sourceGroupId: group.id,
              taskIds: new Set(movingTasks.map(t => t.id)),
              target,
              createNewGroup: (name, tasks) => ({
                id: crypto.randomUUID(),
                retailer: selectedRetailer,
                name,
                tasks
              })
            });
            if (!result) return;
            if (save(result.groups)) {
              setMovingTasks(null);
              setSelectedTaskIds(new Set());
              if (result.movedCount === 0 && result.skippedDuplicateCount > 0) {
                showToast(`All selected accounts already exist in "${result.destinationGroupName}".`);
              } else {
                const skipNote = result.skippedDuplicateCount > 0
                  ? ` (${result.skippedDuplicateCount} duplicate skipped)`
                  : '';
                showToast(`Moved ${result.movedCount} ${result.movedCount === 1 ? 'account' : 'accounts'} to "${result.destinationGroupName}"${skipNote}.`);
              }
            }
          }}
          onClose={() => setMovingTasks(null)}
        />
      )}

      {newGroup && (
        <EmailDialog title={`New ${retailerName} group`} onClose={closeForm}>
          <form className="space-y-3" onSubmit={createGroup}>
            <label className="email-form-field">
              Group name
              <input className="email-field" name="name" placeholder={defaultGroupName} maxLength={60} required autoFocus />
            </label>
            <div className="email-form-field"><span>Retailer</span><p>{retailerDomain}</p></div>
            {error && <p role="alert" className="email-error">{error}</p>}
            <button type="submit" className="email-control email-primary">Create group</button>
          </form>
        </EmailDialog>
      )}

      {addingTask && group && (
        <EmailDialog
          title={`Add ${retailerName} account task`}
          onClose={closeForm}
          className={addMode === 'single' ? 'w-[min(38rem,calc(100%-2rem))]' : 'w-[min(48rem,calc(100%-2rem))]'}
        >
          <div className="email-task-modes mb-3" role="group" aria-label="Task source">
            <button
              type="button"
              className="email-control"
              aria-pressed={addMode === 'from-emails'}
              onClick={() => { setError(''); setAddMode('from-emails'); }}
            >
              From Created Emails
            </button>
            <button
              type="button"
              className="email-control"
              aria-pressed={addMode === 'batch'}
              onClick={() => { setError(''); setAddMode('batch'); }}
            >
              Batch emails
            </button>
            <button
              type="button"
              className="email-control"
              aria-pressed={addMode === 'single'}
              onClick={() => { setError(''); setAddMode('single'); }}
            >
              Single task
            </button>
          </div>

          {addMode === 'from-emails' ? (
            <div className="space-y-3">
              {emailGroupsList.length === 0 ? (
                <p className="email-muted text-xs">No email creation groups found yet. Create or import emails in Create Emails first, or use Single task.</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="email-form-field flex-1">
                      Source Email Group
                      <select
                        className="email-field"
                        value={activeImportEmailGroup?.id ?? ''}
                        onChange={e => { setImportEmailGroupId(e.target.value); setImportSelectedIds(new Set()); }}
                      >
                        {emailGroupsList.map(eg => (
                          <option key={eg.id} value={eg.id}>
                            {eg.name} ({eg.tasks.length} emails)
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="flex items-center gap-2 pt-4">
                      <button
                        type="button"
                        className="email-control text-xs"
                        onClick={() => {
                          if (importCandidates.every(c => importSelectedIds.has(c.id))) {
                            setImportSelectedIds(new Set());
                          } else {
                            setImportSelectedIds(new Set(importCandidates.map(c => c.id)));
                          }
                        }}
                      >
                        {importCandidates.length > 0 && importCandidates.every(c => importSelectedIds.has(c.id))
                          ? 'Deselect all'
                          : `Select all (${importCandidates.length})`}
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[260px] overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-700 text-xs">
                    {importCandidates.length === 0 ? (
                      <p className="p-4 text-center email-muted">All emails in this group are already added to {group.name}.</p>
                    ) : (
                      importCandidates.map(cand => (
                        <label key={cand.id} className="flex items-center gap-2.5 p-2.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
                          <input
                            type="checkbox"
                            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                            checked={importSelectedIds.has(cand.id)}
                            onChange={() => {
                              setImportSelectedIds(prev => {
                                const next = new Set(prev);
                                if (next.has(cand.id)) next.delete(cand.id);
                                else next.add(cand.id);
                                return next;
                              });
                            }}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="font-medium truncate">{cand.email}</div>
                            <div className="email-muted truncate">
                              {[cand.firstName, cand.lastName].filter(Boolean).join(' ') || 'No name'} · Status: {cand.status}
                            </div>
                          </div>
                        </label>
                      ))
                    )}
                  </div>

                  <label className="email-form-field">
                    Proxy Group (distributed across all selected emails)
                    <select
                      className="email-field"
                      value={importProxyGroupId}
                      onChange={e => setImportProxyGroupId(e.target.value)}
                    >
                      <option value="">Keep email&apos;s existing proxy (or Direct)</option>
                      <option value="__direct__">Direct (no proxy)</option>
                      {proxies?.groups?.map(g => (
                        <option key={g.id} value={g.id}>{g.name} ({g.count})</option>
                      ))}
                    </select>
                  </label>

                  {(selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') && (
                    <label className="email-form-field">
                      SMS Provider
                      <select
                        className="email-field"
                        value={singleSmsProvider}
                        onChange={e => setSingleSmsProvider(e.target.value as SmsProviderId | '')}
                      >
                        <option value="">
                          Use Default ({smsSettings?.defaultProvider ? smsProviderLabels[smsSettings.defaultProvider] : 'Set in Settings → SMS'})
                        </option>
                        {(Object.keys(smsProviderLabels) as SmsProviderId[]).map(id => {
                          const info = smsSettings?.providers.find(p => p.id === id);
                          return (
                            <option key={id} value={id}>
                              {smsProviderLabels[id]}{info?.configured ? (info.lastBalance ? ` (${info.lastBalance})` : ' (Connected)') : ' (Not connected)'}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                  )}

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                      checked={singleWarmup}
                      onChange={e => setSingleWarmup(e.target.checked)}
                    />
                    <span>Enable post-signup random product search warmup</span>
                  </label>

                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" className="email-control" onClick={closeForm}>Cancel</button>
                    <button
                      type="button"
                      className="email-control email-primary"
                      disabled={importSelectedIds.size === 0}
                      onClick={() => void handleImportFromCreatedEmails()}
                    >
                      Add {importSelectedIds.size || ''} to {group.name}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : addMode === 'batch' ? (() => {
            const batchExisting = new Set(group.tasks.map(t => t.email.toLowerCase()));
            const batchPreview = parseBatchAccountEmailLines(batchText, batchExisting);
            return (
              <form className="space-y-3" onSubmit={e => void handleAddBatchEmails(e)}>
                <label className="email-form-field">
                  Emails (one per line — email:password or email)
                  <textarea
                    className="email-field font-mono text-xs min-h-[150px] resize-y"
                    rows={7}
                    value={batchText}
                    onChange={e => { setError(''); setBatchText(e.target.value); }}
                    placeholder={'alex.smith@outlook.com:MyPassword123!\njordan.lee@outlook.com'}
                    autoFocus
                  />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs email-muted">
                  <span>Random first name, last name, and birthday are generated for every email.</span>
                  {batchText.trim() && (
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {batchPreview.entries.length} ready
                      {selectedRetailer !== 'pokemoncenter' && batchPreview.withoutPasswordCount > 0
                        ? ` · ${batchPreview.withoutPasswordCount} without password`
                        : ''}
                      {batchPreview.duplicateCount > 0 ? ` · ${batchPreview.duplicateCount} duplicate skipped` : ''}
                      {batchPreview.invalidLines.length > 0 ? ` · ${batchPreview.invalidLines.length} invalid` : ''}
                    </span>
                  )}
                </div>

                {selectedRetailer !== 'pokemoncenter' && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/40">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-0.5 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                        checked={batchUseSharedPassword}
                        onChange={e => { setError(''); setBatchUseSharedPassword(e.target.checked); }}
                      />
                      <span className="text-xs">
                        <strong className="block text-slate-800 dark:text-slate-100">
                          Use shared password for emails pasted without a password
                        </strong>
                        <span className="email-muted">
                          Off = unique random password generated for each email without :password. Pasted email:password lines always keep their own password.
                        </span>
                      </span>
                    </label>
                    {batchUseSharedPassword && (
                      <label className="email-form-field">
                        Shared password
                        <input
                          className="email-field font-mono text-xs"
                          type="text"
                          value={batchSharedPassword}
                          onChange={e => { setError(''); setBatchSharedPassword(e.target.value); }}
                          placeholder="Enter shared password for emails missing :password"
                        />
                      </label>
                    )}
                  </div>
                )}

                <label className="email-form-field">
                  Proxy Group (distributed across all pasted emails)
                  <select className="email-field" value={batchProxyGroupId} onChange={e => setBatchProxyGroupId(e.target.value)}>
                    <option value="">Direct (no proxy)</option>
                    {proxies?.groups?.map(g => (
                      <option key={g.id} value={g.id}>{g.name} ({g.count})</option>
                    ))}
                  </select>
                </label>

                {selectedRetailer !== 'target' && selectedRetailer !== 'pokemoncenter' && (
                  <label className="email-form-field">
                    Verification IMAP Inbox (optional — auto-matches connected Outlook/IMAP)
                    <select className="email-field" value={batchImapAccountId} onChange={e => setBatchImapAccountId(e.target.value)}>
                      <option value="">Auto-match email address (or manual)</option>
                      {connectedImapAccounts.map(acc => (
                        <option key={acc.id} value={acc.id}>{acc.email} ({acc.provider})</option>
                      ))}
                    </select>
                  </label>
                )}

                {(selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') && (
                  <label className="email-form-field">
                    SMS Provider
                    <select
                      className="email-field"
                      value={singleSmsProvider}
                      onChange={e => setSingleSmsProvider(e.target.value as SmsProviderId | '')}
                    >
                      <option value="">
                        Use Default ({smsSettings?.defaultProvider ? smsProviderLabels[smsSettings.defaultProvider] : 'Set in Settings → SMS'})
                      </option>
                      {(Object.keys(smsProviderLabels) as SmsProviderId[]).map(id => {
                        const info = smsSettings?.providers.find(p => p.id === id);
                        return (
                          <option key={id} value={id}>
                            {smsProviderLabels[id]}{info?.configured ? (info.lastBalance ? ` (${info.lastBalance})` : ' (Connected)') : ' (Not connected)'}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                      checked={singleWarmup}
                      onChange={e => setSingleWarmup(e.target.checked)}
                    />
                    <span>Enable post-signup browsing warmup</span>
                  </label>
                  <button
                    type="submit"
                    className="email-control email-primary"
                    disabled={batchPreview.entries.length === 0}
                  >
                    Add {batchPreview.entries.length || ''} to {group.name}
                  </button>
                </div>
              </form>
            );
          })() : (
            <form className="space-y-3" onSubmit={e => void addSingleTask(e)}>
              <label className="email-form-field">
                Email Address
                <input className="email-field" type="email" name="email" maxLength={254} required autoFocus />
              </label>
              {selectedRetailer !== 'pokemoncenter' && (
                <label className="email-form-field">
                  {(selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') ? 'Password (optional — auto-generated & saved if blank)' : 'Password'}
                  <input
                    className="email-field font-mono text-xs"
                    type="text"
                    name="password"
                    placeholder={(selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') ? 'Auto-generated if blank' : undefined}
                    required={selectedRetailer !== 'pbandai' && selectedRetailer !== 'walmart'}
                  />
                </label>
              )}
              {selectedRetailer !== 'pokemoncenter' && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="email-form-field">
                    First Name
                    <input className="email-field" type="text" name="firstName" placeholder="Parker" />
                  </label>
                  <label className="email-form-field">
                    Last Name
                    <input className="email-field" type="text" name="lastName" placeholder="Torres" />
                  </label>
                </div>
              )}
              {(selectedRetailer === 'target' || selectedRetailer === 'riot' || selectedRetailer === 'pbandai' || selectedRetailer === 'pokemoncenter') && (
                <div className="grid grid-cols-3 gap-2">
                  <label className="email-form-field">
                    Birth Month
                    <input className="email-field" type="number" name="month" min={1} max={12} defaultValue={6} />
                  </label>
                  <label className="email-form-field">
                    Birth Day
                    <input className="email-field" type="number" name="day" min={1} max={31} defaultValue={15} />
                  </label>
                  <label className="email-form-field">
                    Birth Year
                    <input className="email-field" type="number" name="year" min={1940} max={2007} defaultValue={1995} />
                  </label>
                </div>
              )}
              {selectedRetailer !== 'target' && selectedRetailer !== 'pokemoncenter' && (
                <label className="email-form-field">
                  Verification IMAP Inbox (optional — auto-matches connected Outlook/IMAP)
                  <select className="email-field" value={singleImapAccountId} onChange={e => setSingleImapAccountId(e.target.value)}>
                    <option value="">Auto-match email address (or manual)</option>
                    {connectedImapAccounts.map(acc => (
                      <option key={acc.id} value={acc.id}>{acc.email} ({acc.provider})</option>
                    ))}
                  </select>
                </label>
              )}
              {(selectedRetailer === 'pbandai' || selectedRetailer === 'walmart') && (
                <label className="email-form-field">
                  SMS Provider
                  <select
                    className="email-field"
                    value={singleSmsProvider}
                    onChange={e => setSingleSmsProvider(e.target.value as SmsProviderId | '')}
                  >
                    <option value="">
                      Use Default ({smsSettings?.defaultProvider ? smsProviderLabels[smsSettings.defaultProvider] : 'Set in Settings → SMS'})
                    </option>
                    {(Object.keys(smsProviderLabels) as SmsProviderId[]).map(id => {
                      const info = smsSettings?.providers.find(p => p.id === id);
                      return (
                        <option key={id} value={id}>
                          {smsProviderLabels[id]}{info?.configured ? (info.lastBalance ? ` (${info.lastBalance})` : ' (Connected)') : ' (Not connected)'}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
              <label className="email-form-field">
                Proxy Group
                <select className="email-field" value={singleProxyGroupId} onChange={e => setSingleProxyGroupId(e.target.value)}>
                  <option value="">Direct (no proxy)</option>
                  {proxies?.groups?.map(g => (
                    <option key={g.id} value={g.id}>{g.name} ({g.count})</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                  checked={singleWarmup}
                  onChange={e => setSingleWarmup(e.target.checked)}
                />
                <span>Enable post-signup browsing warmup</span>
              </label>
              <button type="submit" className="email-control email-primary">Add {retailerName} task</button>
            </form>
          )}

          {error && <p role="alert" className="email-error mt-2">{error}</p>}
        </EmailDialog>
      )}

      {error && !newGroup && !addingTask && <p role="alert" className="email-notice email-error">{error}</p>}
    </>
  );
}
