import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Ellipsis,
  FileText,
  Folder,
  ListChecks,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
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
  INFRASTRUCTURE_RETRY_COOLDOWN_MS,
  applyTaskUpdateWithCompletionOrder,
  condenseFailureMessage,
  creatorBrowserLabel,
  isInfrastructureFailure,
  isMicrosoftBlockFailure,
  isTerminalFailureCode,
  isTerminalTaskFailure,
  maxInfrastructureRefunds,
  normalizeCreatorBrowserType,
  readInitialCreationTaskSort,
  retryCooldownForFailure,
  saveCreationTaskSort,
  shouldRotateProxyForFailure,
  sortCreationTasks,
  type CreationTaskSortMode,
  type CreatorBrowserType
} from '../../utils/creationTaskSort';
import {
  formatCountdownDuration,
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
  clearProxyDenial,
  isProxyDeniedToday,
  recordProxyDenial,
  recentlyDeniedProxies
} from '../../utils/proxyReputation';
import {
  MAX_INTEGRATION_SLOTS,
  allocateFreeSlotIndex,
  collectActiveProxies,
  countActionRequiredForScope,
  countFreeSlots,
  countOccupiedSlots,
  isTaskInActiveOrRetrying,
  normalizeIntegrationScope,
  slotIndexForTask,
  type ActiveSlotEntry,
  type IntegrationLiveCount,
  type RetryingSlotEntry,
  type ScheduledStartEntry
} from '../../utils/creationSlotScheduler';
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
  CreationQueueSummaryBar,
  CreatorBrowserBadge,
  CreatorBrowserTypeField,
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
import { logCreatorEvent } from '../../utils/creatorTestLogger';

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

function retailerDisplayName(retailer: RetailerId | string): string {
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
          {task.retailer === 'target' && (
            <div>
              <span className="email-muted text-xs block">Browser Type</span>
              <span>{creatorBrowserLabel(task.browserType)}</span>
            </div>
          )}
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
  const [browserType, setBrowserType] = useState<CreatorBrowserType>(() => normalizeCreatorBrowserType(task.browserType));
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
      ...(task.retailer === 'target' ? { browserType } : {}),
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

        {task.retailer === 'target' && (
          <CreatorBrowserTypeField value={browserType} onChange={setBrowserType} />
        )}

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
  focusRetailer,
  externalRunRequest,
  onClearExternalRun,
  onActiveStateChange,
  onRetailerCountsChange,
  integrationCounts,
  onSelectIntegration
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
  focusRetailer?: { retailer: RetailerId; nonce: number } | null;
  externalRunRequest?: { taskId: string; nonce: number } | null;
  onClearExternalRun?: () => void;
  onActiveStateChange?: (state: { runningCount: number; queuedCount: number }) => void;
  onRetailerCountsChange?: (counts: Record<RetailerId, { runningCount: number; queuedCount: number }>) => void;
  integrationCounts?: readonly IntegrationLiveCount[];
  onSelectIntegration?: (id: string) => void;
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
  const [singleBrowserType, setSingleBrowserType] = useState<CreatorBrowserType>('camoucat');
  const [singleBirthdate, setSingleBirthdate] = useState(() => generateBirthdate());
  const maxBirthYear = new Date().getFullYear() - 18;
  const [error, setError] = useState('');
  const [viewingTask, setViewingTask] = useState<AccountTask | null>(null);
  const [viewingLogsTaskId, setViewingLogsTaskId] = useState('');
  const [editingTask, setEditingTask] = useState<AccountTask | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
  const [saveToLibraryTasks, setSaveToLibraryTasks] = useState<AccountTask[] | null>(null);
  const [movingTasks, setMovingTasks] = useState<AccountTask[] | null>(null);
  const [activeSlots, setActiveSlots] = useState<Record<string, ActiveSlotEntry>>({});
  const [retryingTasks, setRetryingTasks] = useState<Record<string, RetryingSlotEntry>>({});
  const [queuedByRetailer, setQueuedByRetailer] = useState<Record<string, string[]>>({});
  const [scheduledStarts, setScheduledStarts] = useState<Record<string, ScheduledStartEntry>>({});
  const [activeQueueRetailers, setActiveQueueRetailers] = useState<Record<string, boolean>>({});
  const [staggerSeconds, setStaggerSeconds] = useState<number>(readInitialStaggerSeconds);
  const [hideBrowser, setHideBrowser] = useState<boolean>(readInitialHideBrowser);
  const [clockNow, setClockNow] = useState<number>(() => Date.now());
  const [queuePauseByRetailer, setQueuePauseByRetailer] = useState<Record<string, { remaining: number; reason: string }>>({});
  const [taskStatusMessages, setTaskStatusMessages] = useState<Record<string, string>>({});
  const [taskStatusStages, setTaskStatusStages] = useState<Record<string, string>>({});
  const [taskLogs, setTaskLogs] = useState<Record<string, AccountTaskLogEntry[]>>({});
  const [smsSettings, setSmsSettings] = useState<SmsSettingsState | null>(null);
  const [singleSmsProvider, setSingleSmsProvider] = useState<SmsProviderId | ''>('');
  const showToast = useProfileStore(s => s.showToast);
  const menu = useContextMenu();
  const onActiveStateChangeRef = useRef(onActiveStateChange);
  onActiveStateChangeRef.current = onActiveStateChange;
  const onRetailerCountsChangeRef = useRef(onRetailerCountsChange);
  onRetailerCountsChangeRef.current = onRetailerCountsChange;
  const onClearFocusGroupRef = useRef(onClearFocusGroup);
  onClearFocusGroupRef.current = onClearFocusGroup;
  const recentRotatedProxiesRef = useRef<string[]>([]);
  const queuePauseByRetailerRef = useRef<Record<string, { until: number; reason: string }>>({});
  const queuePauseTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  function scheduledEntriesForScope(
    retailer: string,
    source: Record<string, ScheduledStartEntry> = scheduledStarts
  ): ScheduledStartEntry[] {
    const clean = normalizeIntegrationScope(retailer);
    return Object.values(source)
      .filter(entry => normalizeIntegrationScope(entry.scope) === clean)
      .sort((a, b) => a.startAt - b.startAt);
  }

  const activeSlotCount = countOccupiedSlots(activeSlots, retryingTasks, selectedRetailer);
  const selectedScheduledEntries = scheduledEntriesForScope(selectedRetailer, scheduledStarts);
  const selectedQueuedIds = queuedByRetailer[selectedRetailer] ?? [];
  const selectedTotalQueuedCount = selectedQueuedIds.length + selectedScheduledEntries.length;
  const earliestSelectedScheduled = selectedScheduledEntries[0] ?? null;
  const staggerCountdown = earliestSelectedScheduled
    ? Math.max(1, Math.ceil((earliestSelectedScheduled.startAt - clockNow) / 1000))
    : 0;
  const isSelectedQueueActive = Boolean(activeQueueRetailers[selectedRetailer]);

  const selectedPauseEntry =
    queuePauseByRetailer[selectedRetailer]?.remaining > 0 ? queuePauseByRetailer[selectedRetailer] : undefined;
  const queuePauseCountdown = selectedPauseEntry ? selectedPauseEntry.remaining : 0;
  const queuePauseReason = selectedPauseEntry ? selectedPauseEntry.reason : '';

  function rememberRotatedProxy(proxy?: string) {
    const clean = proxy?.trim();
    if (!clean) return;
    recentRotatedProxiesRef.current = [...recentRotatedProxiesRef.current.filter(p => p !== clean), clean].slice(-200);
  }

  useEffect(() => {
    if (Object.keys(scheduledStarts).length === 0) return;
    setClockNow(Date.now());
    const id = window.setInterval(() => setClockNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [scheduledStarts]);

  useEffect(() => {
    const perRetailer = {} as Record<RetailerId, { runningCount: number; queuedCount: number }>;
    let totalRunning = 0;
    let totalQueued = 0;
    for (const r of RETAILERS) {
      const rRunning = countOccupiedSlots(activeSlots, retryingTasks, r.id);
      const rQueued = (queuedByRetailer[r.id]?.length ?? 0) + scheduledEntriesForScope(r.id, scheduledStarts).length;
      perRetailer[r.id] = { runningCount: rRunning, queuedCount: rQueued };
      totalRunning += rRunning;
      totalQueued += rQueued;
    }
    onRetailerCountsChangeRef.current?.(perRetailer);
    onActiveStateChangeRef.current?.({ runningCount: totalRunning, queuedCount: totalQueued });
  }, [activeSlots, retryingTasks, queuedByRetailer, scheduledStarts]);

  useEffect(() => () => {
    const zeroed = {} as Record<RetailerId, { runningCount: number; queuedCount: number }>;
    for (const r of RETAILERS) {
      zeroed[r.id] = { runningCount: 0, queuedCount: 0 };
    }
    onRetailerCountsChangeRef.current?.(zeroed);
    onActiveStateChangeRef.current?.({ runningCount: 0, queuedCount: 0 });
  }, []);

  useEffect(() => {
    let active = true;
    window.desktopApp?.sms?.list().then(res => {
      if (active && res?.value) setSmsSettings(res.value);
    }).catch(() => {});
    return () => { active = false; };
  }, [addingTask, editingTask]);

  const selectedRetailerRef = useRef<RetailerId>(selectedRetailer);
  selectedRetailerRef.current = selectedRetailer;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const onQueueChangeRef = useRef(onQueueChange);
  onQueueChangeRef.current = onQueueChange;
  const proxiesRef = useRef(proxies);
  proxiesRef.current = proxies;
  const taskLogsRef = useRef(taskLogs);
  taskLogsRef.current = taskLogs;
  const activeSlotsRef = useRef<Record<string, ActiveSlotEntry>>(activeSlots);
  activeSlotsRef.current = activeSlots;
  const retryingTasksRef = useRef<Record<string, RetryingSlotEntry>>(retryingTasks);
  retryingTasksRef.current = retryingTasks;
  const queuedByRetailerRef = useRef<Record<string, string[]>>(queuedByRetailer);
  queuedByRetailerRef.current = queuedByRetailer;
  const scheduledStartsRef = useRef<Record<string, ScheduledStartEntry>>(scheduledStarts);
  scheduledStartsRef.current = scheduledStarts;
  const activeQueueRetailersRef = useRef<Record<string, boolean>>(activeQueueRetailers);
  activeQueueRetailersRef.current = activeQueueRetailers;
  const staggerSecondsRef = useRef(staggerSeconds);
  staggerSecondsRef.current = staggerSeconds;
  const hideBrowserRef = useRef(hideBrowser);
  hideBrowserRef.current = hideBrowser;
  const staggerTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const nextLaunchAllowedAtByRetailerRef = useRef<Record<string, number>>({});
  const retryTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const attemptCountRef = useRef<Record<string, number>>({});
  const triedProxiesRef = useRef<Record<string, string[]>>({});
  // How many infrastructure refunds a task has already used (see isInfrastructureFailure).
  const infraRefundCountRef = useRef<Record<string, number>>({});
  const stoppedTaskIdsRef = useRef<Set<string>>(new Set());

  const retailerName = retailerDisplayName(selectedRetailer);
  const retailerDomain = retailerDomainLabel(selectedRetailer);
  const retailerGroups = queue.groups.filter(g => g.retailer === selectedRetailer);
  const visibleRetailerGroups = retailerGroups.filter(item => item.name.toLowerCase().includes(groupSearch.trim().toLowerCase()));
  const group = retailerGroups.find(item => item.id === selectedId) ?? retailerGroups[0];
  const status = selectedStatus === 'all'
    ? { value: 'all' as const, label: 'All', tone: 'neutral' as const }
    : accountStatuses.find(item => item.value === selectedStatus)!;
  const sortedFilteredTasks = sortCreationTasks(
    (group?.tasks.filter(task => selectedStatus === 'all' || task.status === selectedStatus) ?? []).filter(task => {
      const query = taskSearch.trim().toLowerCase();
      if (!query) return true;
      return [task.email, task.firstName, task.lastName, task.imapEmail].some(value => value?.toLowerCase().includes(query));
    }),
    sortMode
  );
  const activePinnedIds = new Set<string>([...Object.keys(activeSlots), ...Object.keys(retryingTasks)]);
  const tasks = activePinnedIds.size > 0
    ? [
        ...sortedFilteredTasks
          .filter(t => activePinnedIds.has(t.id))
          .sort((a, b) => (slotIndexForTask(a.id, activeSlots, retryingTasks) ?? 9) - (slotIndexForTask(b.id, activeSlots, retryingTasks) ?? 9)),
        ...sortedFilteredTasks.filter(t => !activePinnedIds.has(t.id))
      ]
    : sortedFilteredTasks;
  const allTasks = queue.groups.flatMap(g => g.tasks);
  const actionRequiredCount = countActionRequiredForScope(activeSlots, taskStatusStages, selectedRetailer);
  const nextQueuedTask = earliestSelectedScheduled
    ? allTasks.find(t => t.id === earliestSelectedScheduled.taskId) ?? null
    : null;
  const busyOrQueuedIds = new Set<string>([
    ...Object.keys(activeSlots),
    ...Object.keys(retryingTasks),
    ...Object.keys(scheduledStarts),
    ...Object.values(queuedByRetailer).flat()
  ]);
  const pendingTasksInGroup = sortCreationTasks(
    group?.tasks.filter(task => task.status === 'pending' && !busyOrQueuedIds.has(task.id)) ?? [],
    sortMode
  );
  const failedTasksInGroup = sortCreationTasks(
    group?.tasks.filter(task => task.status === 'failed' && !busyOrQueuedIds.has(task.id)) ?? [],
    sortMode
  );
  const viewingLogsTask = viewingLogsTaskId ? allTasks.find(t => t.id === viewingLogsTaskId) ?? null : null;
  const connectedImapAccounts = (accounts ?? []).filter(a => a.provider !== 'outlook' && a.connected);

  const date = new Date();
  const defaultGroupName = `${retailerName} ${date.getMonth() + 1}/${date.getDate()}`;

  function setActiveSlotEntry(taskId: string, entry: ActiveSlotEntry | null) {
    const next = { ...activeSlotsRef.current };
    if (entry) next[taskId] = entry;
    else delete next[taskId];
    activeSlotsRef.current = next;
    setActiveSlots(next);
  }

  function setRetryingTaskEntry(taskId: string, entry: RetryingSlotEntry | null) {
    const next = { ...retryingTasksRef.current };
    if (entry) next[taskId] = entry;
    else delete next[taskId];
    retryingTasksRef.current = next;
    setRetryingTasks(next);
  }

  function selectRetailerView(nextRetailer: RetailerId) {
    setSelectedRetailer(nextRetailer);
    const nextGroups = queueRef.current.groups.filter(g => g.retailer === nextRetailer);
    if (!nextGroups.length) {
      const created = createPlaceholderAccountGroup(nextRetailer);
      save([created, ...queueRef.current.groups]);
      setSelectedId(created.id);
    } else {
      setSelectedId(nextGroups[0].id);
    }
    setSelectedStatus('all');
    setGroupSearch('');
    setTaskSearch('');
    setSelectedTaskIds(new Set());
    setError('');
  }

  useEffect(() => {
    if (!focusRetailer?.retailer) return;
    if (focusRetailer.retailer !== selectedRetailerRef.current) {
      selectRetailerView(focusRetailer.retailer);
    }
  }, [focusRetailer]);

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

  function getRetailerQueue(retailer: string): string[] {
    return queuedByRetailerRef.current[retailer] ?? [];
  }

  function setRetailerQueue(retailer: string, ids: string[]) {
    const next = { ...queuedByRetailerRef.current };
    if (ids.length > 0) next[retailer] = ids;
    else delete next[retailer];
    queuedByRetailerRef.current = next;
    setQueuedByRetailer(next);
  }

  function setRetailerQueueActive(retailer: string, active: boolean) {
    const next = { ...activeQueueRetailersRef.current };
    if (active) next[retailer] = true;
    else delete next[retailer];
    activeQueueRetailersRef.current = next;
    setActiveQueueRetailers(next);
  }

  function setScheduledStartEntry(taskId: string, entry: ScheduledStartEntry | null) {
    const next = { ...scheduledStartsRef.current };
    if (entry) next[taskId] = entry;
    else delete next[taskId];
    scheduledStartsRef.current = next;
    setScheduledStarts(next);
  }

  function clearScheduledStartFor(taskId: string) {
    const timer = staggerTimersRef.current[taskId];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete staggerTimersRef.current[taskId];
    }
    if (scheduledStartsRef.current[taskId]) {
      setScheduledStartEntry(taskId, null);
    }
  }

  function clearScheduledStartsForRetailer(retailer: string) {
    const clean = normalizeIntegrationScope(retailer);
    let changed = false;
    const next = { ...scheduledStartsRef.current };
    for (const [taskId, entry] of Object.entries(next)) {
      if (normalizeIntegrationScope(entry.scope) !== clean) continue;
      const timer = staggerTimersRef.current[taskId];
      if (timer !== undefined) {
        clearTimeout(timer);
        delete staggerTimersRef.current[taskId];
      }
      delete next[taskId];
      changed = true;
    }
    nextLaunchAllowedAtByRetailerRef.current[retailer] = 0;
    if (changed) {
      scheduledStartsRef.current = next;
      setScheduledStarts(next);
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

  function clearRetryTimerFor(taskId: string) {
    const timer = retryTimersRef.current[taskId];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete retryTimersRef.current[taskId];
    }
    if (retryingTasksRef.current[taskId]) {
      setRetryingTaskEntry(taskId, null);
    }
  }

  function clearRetryTimersForRetailer(retailer: string) {
    const clean = normalizeIntegrationScope(retailer);
    let changed = false;
    const next = { ...retryingTasksRef.current };
    for (const [taskId, entry] of Object.entries(next)) {
      if (normalizeIntegrationScope(entry.scope) !== clean) continue;
      const timer = retryTimersRef.current[taskId];
      if (timer !== undefined) {
        clearTimeout(timer);
        delete retryTimersRef.current[taskId];
      }
      delete next[taskId];
      changed = true;
    }
    if (changed) {
      retryingTasksRef.current = next;
      setRetryingTasks(next);
    }
  }

  function isRetailerPaused(retailer: string): boolean {
    const entry = queuePauseByRetailerRef.current[retailer];
    return Boolean(entry && entry.until > Date.now());
  }

  function syncQueuePauseTick() {
    const now = Date.now();
    const nextVisible: Record<string, { remaining: number; reason: string }> = {};
    const expiredRetailers: string[] = [];
    for (const [retailer, entry] of Object.entries(queuePauseByRetailerRef.current)) {
      const remaining = queuePauseSecondsRemaining(entry.until, now);
      if (remaining <= 0) {
        delete queuePauseByRetailerRef.current[retailer];
        expiredRetailers.push(retailer);
      } else {
        nextVisible[retailer] = { remaining, reason: entry.reason };
      }
    }
    setQueuePauseByRetailer(nextVisible);
    if (Object.keys(nextVisible).length === 0 && queuePauseTimerRef.current !== null) {
      clearInterval(queuePauseTimerRef.current);
      queuePauseTimerRef.current = null;
    }
    for (const r of expiredRetailers) {
      if (activeQueueRetailersRef.current[r]) {
        scheduleNextInQueueRef.current(r);
      }
    }
  }

  function clearQueuePause(retailer?: string) {
    if (retailer) {
      delete queuePauseByRetailerRef.current[retailer];
      syncQueuePauseTick();
      return;
    }
    if (queuePauseTimerRef.current !== null) {
      clearInterval(queuePauseTimerRef.current);
      queuePauseTimerRef.current = null;
    }
    queuePauseByRetailerRef.current = {};
    setQueuePauseByRetailer({});
  }

  /**
   * Holds a single retailer's waiting tasks after a rate-limit/soft-block failure so a Target
   * limiter pause never stalls queued Walmart or Topps tasks.
   */
  function armQueuePause(retailer: string, remainingMs: number, reason: string): boolean {
    if (remainingMs <= 0) return false;
    const deferredEntries = scheduledEntriesForScope(retailer, scheduledStartsRef.current);
    if (deferredEntries.length > 0) {
      clearScheduledStartsForRetailer(retailer);
      const currentWaiting = getRetailerQueue(retailer);
      const deferredIds = deferredEntries.map(e => e.taskId).filter(id => !currentWaiting.includes(id));
      if (deferredIds.length > 0) {
        setRetailerQueue(retailer, [...deferredIds, ...currentWaiting]);
      }
    }
    queuePauseByRetailerRef.current[retailer] = {
      until: Date.now() + remainingMs,
      reason: condenseFailureMessage(reason || `${retailerDisplayName(retailer)} rate limit`, 90)
    };
    syncQueuePauseTick();
    if (queuePauseTimerRef.current === null) {
      queuePauseTimerRef.current = setInterval(syncQueuePauseTick, 1000);
    }
    return true;
  }

  function pauseQueueForRateLimit(retailer: string, failureCode: string | undefined, attempt: number, reason: string): number {
    if (!shouldPauseQueueForFailure(failureCode)) return 0;
    const pauseMs = queuePauseMsForFailure(failureCode, attempt);
    if (pauseMs <= 0) return 0;
    logCreatorEvent('queue.rate_limit_pause', { failureCode, attempt, pauseMs, reason: condenseFailureMessage(reason, 90) }, { source: 'queue', retailer });
    armQueuePause(retailer, pauseMs, reason);
    return pauseMs;
  }

  useEffect(() => {
    return () => {
      for (const timer of Object.values(staggerTimersRef.current)) {
        clearTimeout(timer);
      }
      staggerTimersRef.current = {};
      if (queuePauseTimerRef.current !== null) clearInterval(queuePauseTimerRef.current);
      for (const timer of Object.values(retryTimersRef.current)) {
        clearTimeout(timer);
      }
      retryTimersRef.current = {};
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
    options?: { isRetry?: boolean; attempt?: number; force?: boolean; preferredSlotIndex?: number }
  ) {
    if (activeSlotsRef.current[targetTask.id]) return;

    const existingRetrying = retryingTasksRef.current[targetTask.id];
    const preferredSlot = options?.preferredSlotIndex ?? existingRetrying?.slotIndex;
    if (existingRetrying) {
      clearRetryTimerFor(targetTask.id);
    }

    const taskRetailer = targetTask.retailer || selectedRetailerRef.current;
    const taskRetailerLabel = retailerDisplayName(taskRetailer);
    const reservedSlots = new Set(
      scheduledEntriesForScope(taskRetailer, scheduledStartsRef.current)
        .filter(s => s.taskId !== targetTask.id)
        .map(s => s.slotIndex)
    );
    const slotIndex = allocateFreeSlotIndex(
      activeSlotsRef.current,
      retryingTasksRef.current,
      preferredSlot,
      MAX_INTEGRATION_SLOTS,
      taskRetailer,
      reservedSlots
    );
    if (slotIndex === null) {
      setError(`Both ${taskRetailerLabel} browser slots (${MAX_INTEGRATION_SLOTS}) are busy. Wait for a slot to finish or queue this task.`);
      return;
    }

    // An address that has failed maxEmailFailuresBeforeParking times for THIS retailer is skipped by
    // automatic batches; an explicit row retry (`force`) still runs it and clears the record.
    if (!options?.force && !options?.isRetry && isEmailParkedForBatches(targetTask.email, undefined, taskRetailer)) {
      const failures = emailFailureCount(targetTask.email, undefined, taskRetailer);
      logCreatorEvent('queue.task_parked_skip', { failures }, { source: 'queue', taskId: targetTask.id, retailer: taskRetailer, email: targetTask.email });
      appendTaskLog(targetTask.id, {
        timestamp: new Date().toISOString(),
        stage: 'parked',
        message: `Skipped: ${targetTask.email} has ${failures} failed ${taskRetailerLabel} runs. Use the row's play button to try it again.`
      });
      setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Skipped · Parked' }));
      if (queueRef.current && activeQueueRetailersRef.current[taskRetailer]) {
        scheduleNextInQueue(taskRetailer);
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

    stoppedTaskIdsRef.current.delete(targetTask.id);
    if (options?.force) {
      clearQueuePause(taskRetailer);
    }

    // Reserve the slot synchronously before any async proxy checks so a parallel launch cannot steal it.
    setActiveSlotEntry(targetTask.id, {
      taskId: targetTask.id,
      slotIndex,
      startedAt: Date.now(),
      proxy: targetTask.proxy?.trim() || undefined,
      scope: taskRetailer
    });
    logCreatorEvent('queue.launch_task', {
      attempt,
      isRetry,
      force: Boolean(options?.force),
      headless: hideBrowserRef.current,
      proxy: redactProxyForLogs(targetTask.proxy),
      proxyGroupId: targetTask.proxyGroupId || null,
      smsProvider: targetTask.smsProvider || null,
      hasImap: Boolean(targetTask.imapAccountId || targetTask.imapEmail)
    }, { source: 'queue', taskId: targetTask.id, slotIndex, retailer: taskRetailer, email: targetTask.email });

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
    setTaskStatusStages(prev => ({ ...prev, [targetTask.id]: 'init' }));
    setError('');

    // Ensure no two active slots for THIS retailer share the same exit proxy, and rotate away from exits denied for this retailer today.
    const activeProxies = collectActiveProxies(activeSlotsRef.current, retryingTasksRef.current, targetTask.id, taskRetailer);
    const currentProxyClean = targetTask.proxy?.trim() || '';
    const proxyCollides = Boolean(currentProxyClean && activeProxies.has(currentProxyClean));
    const proxyDenied = Boolean(currentProxyClean && isProxyDeniedToday(currentProxyClean, undefined, taskRetailer));
    if (currentProxyClean && (proxyCollides || proxyDenied)) {
      const tried = triedProxiesRef.current[targetTask.id] ?? [currentProxyClean];
      const { nextProxy, resolvedGroupId, rotated } = await resolveRotatedProxy(
        targetTask,
        tried,
        proxiesRef.current,
        [...recentRotatedProxiesRef.current, ...recentlyDeniedProxies(undefined, Date.now(), taskRetailer)],
        activeProxies,
        taskRetailer
      );
      if (stoppedTaskIdsRef.current.has(targetTask.id)) {
        stoppedTaskIdsRef.current.delete(targetTask.id);
        setActiveSlotEntry(targetTask.id, null);
        return;
      }
      if (rotated && nextProxy && nextProxy.trim() !== currentProxyClean) {
        rememberRotatedProxy(nextProxy);
        triedProxiesRef.current[targetTask.id] = [...tried, nextProxy];
        targetTask = {
          ...targetTask,
          proxy: nextProxy,
          ...(resolvedGroupId && !targetTask.proxyGroupId ? { proxyGroupId: resolvedGroupId } : {})
        };
        setActiveSlotEntry(targetTask.id, {
          taskId: targetTask.id,
          slotIndex,
          startedAt: activeSlotsRef.current[targetTask.id]?.startedAt ?? Date.now(),
          proxy: nextProxy.trim(),
          scope: taskRetailer
        });
        updateTaskInQueue(targetTask.id, t => ({
          ...t,
          proxy: nextProxy,
          ...(resolvedGroupId && !t.proxyGroupId ? { proxyGroupId: resolvedGroupId } : {})
        }));
        appendTaskLog(targetTask.id, {
          timestamp: new Date().toISOString(),
          stage: 'proxy_reputation',
          message: proxyCollides
            ? `${redactProxyForLogs(currentProxyClean)} is already active in another slot — switched to ${redactProxyForLogs(nextProxy)}.`
            : `${redactProxyForLogs(currentProxyClean)} already refused a ${taskRetailerLabel} account today — rotated to ${redactProxyForLogs(nextProxy)} before launching.`
        });
        logCreatorEvent('queue.proxy_rotated', {
          reason: proxyCollides ? 'slot_collision' : 'denied_today',
          from: redactProxyForLogs(currentProxyClean),
          to: redactProxyForLogs(nextProxy)
        }, { source: 'queue', taskId: targetTask.id, slotIndex, retailer: taskRetailer, email: targetTask.email });
      } else if (!proxyCollides) {
        appendTaskLog(targetTask.id, {
          timestamp: new Date().toISOString(),
          stage: 'proxy_reputation',
          message: `${redactProxyForLogs(currentProxyClean)} already refused a ${taskRetailerLabel} account today, but no alternative proxy is available — running on it anyway.`
        });
      }
    }

    if (!window.desktopApp?.outlook?.startSignupTask) {
      setTimeout(() => {
        setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Failed · Setup Required' }));
        setActiveSlotEntry(targetTask.id, null);
        if (activeQueueRetailersRef.current[taskRetailer]) {
          scheduleNextInQueue(taskRetailer);
        }
      }, 1500);
      return;
    }

    try {
      const res = await window.desktopApp.outlook.startSignupTask({
        task: {
          ...targetTask,
          ...(taskRetailer === 'target' ? { browserType: normalizeCreatorBrowserType(targetTask.browserType) } : {}),
          retailer: taskRetailer,
          slotIndex,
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
        setActiveSlotEntry(targetTask.id, null);
        const isConfigError = /SMS provider|not configured|unavailable/i.test(res.error);
        if (isConfigError) {
          setRetailerQueueActive(taskRetailer, false);
          setRetailerQueue(taskRetailer, []);
          clearScheduledStartsForRetailer(taskRetailer);
          updateTaskInQueue(targetTask.id, t => ({
            ...t,
            lastStatusMessage: highLevelError,
            lastLogs: failLogs
          }));
        } else if (activeQueueRetailersRef.current[taskRetailer]) {
          scheduleNextInQueue(taskRetailer);
        }
      } else if (typeof res.value?.slotIndex === 'number' && res.value.slotIndex !== slotIndex) {
        setActiveSlotEntry(targetTask.id, {
          taskId: targetTask.id,
          slotIndex: res.value.slotIndex,
          startedAt: activeSlotsRef.current[targetTask.id]?.startedAt ?? Date.now(),
          proxy: targetTask.proxy?.trim() || undefined,
          scope: taskRetailer
        });
      }
    } catch (err: any) {
      setError(err?.message || `Could not launch ${taskRetailerLabel} automation.`);
      setActiveSlotEntry(targetTask.id, null);
      if (activeQueueRetailersRef.current[taskRetailer]) {
        scheduleNextInQueue(taskRetailer);
      }
    }
  }

  function notifySlotFreedAndPump(retailer: string) {
    if (!activeQueueRetailersRef.current[retailer]) return;
    const waiting = getRetailerQueue(retailer);
    if (waiting.length > 0 && staggerSecondsRef.current > 0) {
      const prevAllowed = nextLaunchAllowedAtByRetailerRef.current[retailer] ?? 0;
      nextLaunchAllowedAtByRetailerRef.current[retailer] = Math.max(
        prevAllowed,
        Date.now() + staggerSecondsRef.current * 1000
      );
    }
    scheduleNextInQueueRef.current(retailer);
  }

  function scheduleNextForRetailer(retailer: string) {
    if (!activeQueueRetailersRef.current[retailer]) return;
    if (isRetailerPaused(retailer)) return;

    const existingTasksById = new Map(queueRef.current.groups.flatMap(g => g.tasks).map(t => [t.id, t]));
    const activeIds = new Set<string>([
      ...Object.keys(activeSlotsRef.current),
      ...Object.keys(retryingTasksRef.current),
      ...Object.keys(scheduledStartsRef.current)
    ]);
    const currentWaiting = getRetailerQueue(retailer);
    let remainingIds = currentWaiting.filter(id => {
      if (activeIds.has(id)) return false;
      const t = existingTasksById.get(id);
      return Boolean(t && t.retailer === retailer && t.status !== 'completed' && !isEmailParkedForBatches(t.email, undefined, retailer));
    });

    if (remainingIds.length !== currentWaiting.length) {
      setRetailerQueue(retailer, remainingIds);
    }

    while (remainingIds.length > 0) {
      const reservedSlots = new Set(scheduledEntriesForScope(retailer, scheduledStartsRef.current).map(s => s.slotIndex));
      const freeSlotIndex = allocateFreeSlotIndex(
        activeSlotsRef.current,
        retryingTasksRef.current,
        undefined,
        MAX_INTEGRATION_SLOTS,
        retailer,
        reservedSlots
      );
      if (freeSlotIndex === null) break;

      const [nextId, ...restIds] = remainingIds;
      remainingIds = restIds;
      setRetailerQueue(retailer, restIds);

      const nextTask = existingTasksById.get(nextId);
      if (!nextTask) continue;

      const delay = staggerSecondsRef.current;
      const now = Date.now();
      const allowedAt = nextLaunchAllowedAtByRetailerRef.current[retailer] ?? 0;
      const waitMs = delay > 0 ? Math.max(0, allowedAt - now) : 0;

      if (waitMs <= 0) {
        if (delay > 0) {
          nextLaunchAllowedAtByRetailerRef.current[retailer] = now + delay * 1000;
        }
        void launchSingleTask(nextTask, { preferredSlotIndex: freeSlotIndex });
        continue;
      }

      const startAt = now + waitMs;
      nextLaunchAllowedAtByRetailerRef.current[retailer] = startAt + delay * 1000;
      setScheduledStartEntry(nextId, {
        taskId: nextId,
        slotIndex: freeSlotIndex,
        startAt,
        scope: retailer
      });
      setClockNow(now);
      logCreatorEvent('queue.stagger_armed', {
        delaySeconds: Math.ceil(waitMs / 1000),
        queuedRemaining: restIds.length
      }, { source: 'queue', taskId: nextTask.id, slotIndex: freeSlotIndex, retailer, email: nextTask.email });

      staggerTimersRef.current[nextId] = setTimeout(() => {
        delete staggerTimersRef.current[nextId];
        setScheduledStartEntry(nextId, null);
        if (!activeQueueRetailersRef.current[retailer]) return;
        if (isRetailerPaused(retailer)) {
          const cur = getRetailerQueue(retailer);
          if (!cur.includes(nextId)) {
            setRetailerQueue(retailer, [nextId, ...cur]);
          }
          return;
        }
        const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === nextId);
        if (latestTask && latestTask.status !== 'completed') {
          void launchSingleTask(latestTask, { preferredSlotIndex: freeSlotIndex });
        }
        if (activeQueueRetailersRef.current[retailer]) {
          scheduleNextInQueueRef.current(retailer);
        }
      }, waitMs);
    }

    if (
      getRetailerQueue(retailer).length === 0 &&
      scheduledEntriesForScope(retailer, scheduledStartsRef.current).length === 0 &&
      countOccupiedSlots(activeSlotsRef.current, retryingTasksRef.current, retailer) === 0
    ) {
      nextLaunchAllowedAtByRetailerRef.current[retailer] = 0;
      setRetailerQueueActive(retailer, false);
    }
  }

  function scheduleNextInQueue(retailer?: string) {
    if (retailer) {
      scheduleNextForRetailer(retailer);
      return;
    }
    for (const r of Object.keys(activeQueueRetailersRef.current)) {
      scheduleNextForRetailer(r);
    }
  }

  const scheduleNextInQueueRef = useRef(scheduleNextInQueue);
  scheduleNextInQueueRef.current = scheduleNextInQueue;

  function skipStaggerWait(retailer: string = selectedRetailerRef.current) {
    const entries = scheduledEntriesForScope(retailer, scheduledStartsRef.current);
    const earliest = entries[0];
    if (!earliest || !activeQueueRetailersRef.current[retailer]) return;
    clearScheduledStartFor(earliest.taskId);
    if (staggerSecondsRef.current > 0) {
      nextLaunchAllowedAtByRetailerRef.current[retailer] = Date.now() + staggerSecondsRef.current * 1000;
    }
    const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === earliest.taskId);
    if (latestTask && latestTask.status !== 'completed') {
      void launchSingleTask(latestTask, { preferredSlotIndex: earliest.slotIndex });
    }
    if (activeQueueRetailersRef.current[retailer]) {
      scheduleNextInQueue(retailer);
    }
  }

  function startBatchQueue(tasksToRun: AccountTask[]) {
    const parked = tasksToRun.filter(t => t.status !== 'completed' && isEmailParkedForBatches(t.email, undefined, t.retailer));
    const runnable = tasksToRun.filter(t => t.status !== 'completed' && !isEmailParkedForBatches(t.email, undefined, t.retailer));
    if (parked.length > 0) {
      showToast(
        `Skipped ${parked.length} parked ${parked.length === 1 ? 'account' : 'accounts'} with repeated failures — press play on a row to try it again.`
      );
    }
    if (!runnable.length) return;

    setError('');
    const existing = new Set([
      ...Object.keys(activeSlotsRef.current),
      ...Object.keys(retryingTasksRef.current),
      ...Object.keys(scheduledStartsRef.current),
      ...Object.values(queuedByRetailerRef.current).flat()
    ]);

    const byRetailer = new Map<string, AccountTask[]>();
    for (const t of runnable) {
      const list = byRetailer.get(t.retailer) ?? [];
      list.push(t);
      byRetailer.set(t.retailer, list);
    }

    let addedTotal = 0;
    for (const [r, rTasks] of byRetailer.entries()) {
      clearQueuePause(r);
      setRetailerQueueActive(r, true);
      const additions = rTasks.map(t => t.id).filter(id => !existing.has(id));
      if (additions.length > 0) {
        addedTotal += additions.length;
        setRetailerQueue(r, [...getRetailerQueue(r), ...additions]);
      }
      scheduleNextForRetailer(r);
    }

    logCreatorEvent('queue.start_batch', {
      retailers: [...byRetailer.keys()],
      requestedCount: tasksToRun.length,
      runnableCount: runnable.length,
      parkedSkipped: parked.length,
      addedCount: addedTotal,
      staggerSeconds: staggerSecondsRef.current,
      hideBrowser: hideBrowserRef.current,
      emails: runnable.map(t => t.email)
    }, { source: 'queue', retailer: byRetailer.size === 1 ? [...byRetailer.keys()][0] : 'multi' });
  }

  async function handleTaskFailureOrRetry(taskId: string, reason: string, failureCode?: string) {
    const slotIndex = slotIndexForTask(taskId, activeSlotsRef.current, retryingTasksRef.current) ?? 0;
    if (stoppedTaskIdsRef.current.has(taskId)) {
      stoppedTaskIdsRef.current.delete(taskId);
      setActiveSlotEntry(taskId, null);
      clearRetryTimerFor(taskId);
      return;
    }

    const currentAttempt = attemptCountRef.current[taskId] ?? 1;
    const task = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId);
    const taskRetailer = task?.retailer || selectedRetailerRef.current;
    const terminal = isTerminalTaskFailure(reason) || isTerminalFailureCode(failureCode);

    // A run the retailer never saw says nothing about the address. Refund it: the same try number
    // runs again on a different exit, up to maxInfrastructureRefunds times, so one dead endpoint in
    // the pool can neither burn the account nor eat one of its three tries.
    // `exit_region`: the worker refused the session before its first request because the exit's
    // clock was not a US clock. Infrastructure, not the account - refund the try and rotate.
    const infraFailure = isInfrastructureFailure(reason) || failureCode === 'exit_region';
    const refundsUsed = infraRefundCountRef.current[taskId] ?? 0;
    const refund = infraFailure && refundsUsed < maxInfrastructureRefunds;
    const nextAttempt = refund ? currentAttempt : currentAttempt + 1;
    const triesLeft = refund || currentAttempt < maxTaskAttempts;

    // Remember the exit that failed for THIS retailer so later tasks rotate away from it before it comes round again.
    // `blocked_risk` is deliberately absent: Microsoft scored the machine/session there, so marking the
    // exit as denied would just push the next task onto a fresh IP with no better odds.
    if (
      task?.proxy &&
      (infraFailure ||
        failureCode === 'auth_denied' ||
        failureCode === 'captcha' ||
        failureCode === 'proxy')
    ) {
      recordProxyDenial(task.proxy, undefined, taskRetailer);
    }

    // Release the live browser slot; if retrying we reserve its slotIndex in retryingTasks.
    setActiveSlotEntry(taskId, null);

    if (task && !terminal && triesLeft) {
      if (refund) infraRefundCountRef.current[taskId] = refundsUsed + 1;
      attemptCountRef.current[taskId] = nextAttempt;
      const cooldownMs = refund
        ? INFRASTRUCTURE_RETRY_COOLDOWN_MS
        : retryCooldownForFailure(failureCode, currentAttempt, retryCooldownMs);
      const rotateProxy = shouldRotateProxyForFailure(failureCode) || infraFailure;

      setRetryingTaskEntry(taskId, {
        taskId,
        slotIndex,
        attempt: nextAttempt,
        reason,
        proxy: task.proxy?.trim() || undefined,
        retryAt: Date.now() + cooldownMs,
        scope: taskRetailer
      });

      const tried = triedProxiesRef.current[taskId] ?? (task.proxy ? [task.proxy] : []);
      if (task.proxy) rememberRotatedProxy(task.proxy);
      const activeProxies = collectActiveProxies(activeSlotsRef.current, retryingTasksRef.current, taskId, taskRetailer);
      const recentlyUsed = [
        ...recentRotatedProxiesRef.current,
        ...recentlyDeniedProxies(undefined, Date.now(), taskRetailer)
      ];
      const { nextProxy, resolvedGroupId, rotated } = rotateProxy
        ? await resolveRotatedProxy(task, tried, proxiesRef.current, recentlyUsed, activeProxies, taskRetailer)
        : { nextProxy: undefined as string | undefined, resolvedGroupId: '', rotated: false };
      if (nextProxy) rememberRotatedProxy(nextProxy);

      if (stoppedTaskIdsRef.current.has(taskId)) {
        stoppedTaskIdsRef.current.delete(taskId);
        clearRetryTimerFor(taskId);
        return;
      }

      if (nextProxy) {
        triedProxiesRef.current[taskId] = [...tried, nextProxy];
        setRetryingTaskEntry(taskId, {
          taskId,
          slotIndex,
          attempt: nextAttempt,
          reason,
          proxy: nextProxy.trim(),
          retryAt: Date.now() + cooldownMs,
          scope: taskRetailer
        });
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
          refunded: refund,
          failureCode
        })
      }));
      setTaskStatusStages(prev => ({ ...prev, [taskId]: 'retry' }));
      logCreatorEvent('queue.retry_scheduled', {
        attempt: currentAttempt,
        nextAttempt,
        maxAttempts: maxTaskAttempts,
        cooldownMs,
        rotateProxy,
        rotated,
        refund,
        failureCode: failureCode || null,
        reason: condenseFailureMessage(reason, 140),
        proxy: redactProxyForLogs(nextProxy || task.proxy)
      }, { source: 'queue', taskId, slotIndex, retailer: taskRetailer, email: task.email });

      retryTimersRef.current[taskId] = setTimeout(() => {
        delete retryTimersRef.current[taskId];
        setRetryingTaskEntry(taskId, null);
        if (stoppedTaskIdsRef.current.has(taskId)) {
          stoppedTaskIdsRef.current.delete(taskId);
          return;
        }
        const latestTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId) ?? updatedTask;
        void launchSingleTask(latestTask, { isRetry: true, attempt: nextAttempt, preferredSlotIndex: slotIndex });
      }, cooldownMs);
      return;
    }

    delete attemptCountRef.current[taskId];
    delete triedProxiesRef.current[taskId];
    delete infraRefundCountRef.current[taskId];
    clearRetryTimerFor(taskId);

    const failedEmail = task?.email;
    const countsTowardParking = failureCode !== 'exists' && failureCode !== 'closed' && !infraFailure;
    const failuresSoFar = countsTowardParking
      ? recordEmailFailure(failedEmail, failureCode, undefined, taskRetailer)
      : emailFailureCount(failedEmail, undefined, taskRetailer);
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
          message: `Parked: ${failedEmail} has now failed ${failuresSoFar} ${retailerDisplayName(taskRetailer)} runs — automatic batches will skip it until you press play on this row.`
        })
      : finalLogs;

    // Even when a task gives up, the next task for THIS retailer must not walk straight into the same limiter.
    const pauseMs = pauseQueueForRateLimit(taskRetailer, failureCode, currentAttempt, reason);
    const logsWithPause =
      pauseMs >= 60_000
        ? appendTaskLog(taskId, {
            timestamp: new Date().toISOString(),
            stage: 'cooldown',
            message: `Account creation block risk after ${maxTaskAttempts} attempts — pausing ${retailerDisplayName(taskRetailer)} queue for ${formatCountdownDuration(Math.ceil(pauseMs / 1000))} before trying again.`
          })
        : logsWithParking;

    updateTaskInQueue(taskId, t => ({
      ...t,
      status: 'failed',
      ...(failureCode ? { lastErrorCode: failureCode } : {}),
      lastStatusMessage: formatTaskOutcomeStatus({
        status: 'failed',
        reason,
        code: failureCode,
        kind: 'account',
        parked: justParked
      }),
      lastLogs: logsWithPause
    }));
    logCreatorEvent('queue.task_failed', {
      terminal,
      infraFailure,
      justParked,
      failuresSoFar,
      failureCode: failureCode || null,
      pauseMs,
      reason: condenseFailureMessage(reason, 180)
    }, { source: 'queue', taskId, slotIndex, retailer: taskRetailer, email: task?.email });
    notifySlotFreedAndPump(taskRetailer);
  }

  const handleTaskFailureOrRetryRef = useRef(handleTaskFailureOrRetry);
  handleTaskFailureOrRetryRef.current = handleTaskFailureOrRetry;

  function handleStopQueue() {
    const targetRetailer = selectedRetailerRef.current;
    const targetRetailerLabel = retailerDisplayName(targetRetailer);
    const cleanScope = normalizeIntegrationScope(targetRetailer);
    const runningBrowsers = Object.values(activeSlotsRef.current).filter(
      s => normalizeIntegrationScope(s.scope) === cleanScope
    ).length;
    const clearedQueuedCount =
      getRetailerQueue(targetRetailer).length +
      scheduledEntriesForScope(targetRetailer, scheduledStartsRef.current).length;
    logCreatorEvent('queue.stop_queue', {
      activeCount: runningBrowsers,
      clearedQueuedCount,
      retailer: targetRetailer
    }, { source: 'queue', retailer: targetRetailer });
    setRetailerQueueActive(targetRetailer, false);
    setRetailerQueue(targetRetailer, []);
    clearScheduledStartsForRetailer(targetRetailer);
    clearRetryTimersForRetailer(targetRetailer);
    clearQueuePause(targetRetailer);
    if (runningBrowsers === 0) {
      showToast(`${targetRetailerLabel} queue stopped.`);
    } else {
      showToast(
        runningBrowsers === 1
          ? `${targetRetailerLabel} queue stopped. 1 running task will finish.`
          : `${targetRetailerLabel} queue stopped. ${runningBrowsers} running tasks will finish.`
      );
    }
  }

  async function handleStopTask(targetId?: string) {
    const cleanScope = normalizeIntegrationScope(selectedRetailerRef.current);
    const id =
      targetId ||
      Object.values(activeSlotsRef.current).find(s => normalizeIntegrationScope(s.scope) === cleanScope)?.taskId ||
      Object.values(retryingTasksRef.current).find(s => normalizeIntegrationScope(s.scope) === cleanScope)?.taskId;
    if (!id) return;
    stoppedTaskIdsRef.current.add(id);
    delete attemptCountRef.current[id];
    delete triedProxiesRef.current[id];
    delete infraRefundCountRef.current[id];
    const wasRetrying = Boolean(retryingTasksRef.current[id]);
    const wasLive = Boolean(activeSlotsRef.current[id]);
    const stopSlotIndex = slotIndexForTask(id, activeSlotsRef.current, retryingTasksRef.current);
    const stopTaskObj = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === id);
    const taskRetailer =
      stopTaskObj?.retailer ||
      activeSlotsRef.current[id]?.scope ||
      retryingTasksRef.current[id]?.scope ||
      selectedRetailerRef.current;
    logCreatorEvent('queue.stop_task', {
      wasLive,
      wasRetrying,
      queuedRemaining: getRetailerQueue(taskRetailer).length + scheduledEntriesForScope(taskRetailer, scheduledStartsRef.current).length
    }, { source: 'queue', taskId: id, slotIndex: stopSlotIndex ?? undefined, retailer: taskRetailer, email: stopTaskObj?.email });
    if (wasRetrying) {
      clearRetryTimerFor(id);
      updateTaskInQueue(id, t => ({
        ...t,
        lastStatusMessage: formatTaskOutcomeStatus({ status: 'stopped', kind: 'account' })
      }));
    }
    if (wasLive) {
      try {
        await window.desktopApp?.outlook?.stopSignupTask?.({ taskId: id });
      } catch {
        // ignore
      }
      setActiveSlotEntry(id, null);
    }
    if (activeQueueRetailersRef.current[taskRetailer] && getRetailerQueue(taskRetailer).length > 0) {
      notifySlotFreedAndPump(taskRetailer);
    } else if (
      countOccupiedSlots(activeSlotsRef.current, retryingTasksRef.current, taskRetailer) === 0 &&
      getRetailerQueue(taskRetailer).length === 0 &&
      scheduledEntriesForScope(taskRetailer, scheduledStartsRef.current).length === 0
    ) {
      setRetailerQueueActive(taskRetailer, false);
    }
  }

  async function handleShowBrowser(taskId: string) {
    try {
      const target = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId);
      const res = await window.desktopApp?.outlook?.showSignupBrowser?.({ taskId });
      logCreatorEvent('queue.show_browser', { shown: Boolean(res?.value?.shown) }, { source: 'queue', taskId, retailer: target?.retailer || selectedRetailerRef.current });
      if (res?.value?.shown) {
        showToast('Opened the signup browser window.');
      }
    } catch {
      // ignore
    }
  }

  function removeTaskFromQueue(taskId: string) {
    const task = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId);
    const taskRetailer =
      task?.retailer ||
      scheduledStartsRef.current[taskId]?.scope ||
      selectedRetailerRef.current;
    const fromStagger = Boolean(scheduledStartsRef.current[taskId]);
    logCreatorEvent('queue.remove_from_queue', { fromStagger }, { source: 'queue', taskId, retailer: taskRetailer });
    if (fromStagger) {
      clearScheduledStartFor(taskId);
      if (activeQueueRetailersRef.current[taskRetailer]) {
        scheduleNextInQueue(taskRetailer);
      }
      return;
    }
    const nextQueue = getRetailerQueue(taskRetailer).filter(id => id !== taskId);
    setRetailerQueue(taskRetailer, nextQueue);
    if (
      nextQueue.length === 0 &&
      countOccupiedSlots(activeSlotsRef.current, retryingTasksRef.current, taskRetailer) === 0 &&
      scheduledEntriesForScope(taskRetailer, scheduledStartsRef.current).length === 0
    ) {
      setRetailerQueueActive(taskRetailer, false);
    }
  }

  // Handle external run requests from Create Emails ("Assign & Run Now" or "Run Target Account")
  useEffect(() => {
    if (!externalRunRequest?.taskId) return;
    const targetTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === externalRunRequest.taskId);
    onClearExternalRun?.();
    if (!targetTask) return;
    // An explicit "Run now" from Create Emails must not be blocked by parking.
    clearEmailFailure(targetTask.email, undefined, targetTask.retailer);
    const reservedSlots = new Set(scheduledEntriesForScope(targetTask.retailer, scheduledStartsRef.current).map(s => s.slotIndex));
    setRetailerQueueActive(targetTask.retailer, true);
    if (
      countFreeSlots(activeSlotsRef.current, retryingTasksRef.current, MAX_INTEGRATION_SLOTS, targetTask.retailer, reservedSlots) <= 0 ||
      isRetailerPaused(targetTask.retailer)
    ) {
      startBatchQueue([targetTask]);
    } else {
      void launchSingleTask(targetTask, { force: true });
    }
  }, [externalRunRequest]);

  // Listen for progress updates belonging to account tasks
  useEffect(() => {
    const unsub = window.desktopApp?.outlook?.onSignupProgress?.(progress => {
      if (!progress?.taskId) return;
      const matchedTask = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === progress.taskId);
      if (!matchedTask) return;
      const taskRetailer = matchedTask.retailer;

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
        clearRetryTimerFor(progress.taskId);
        clearEmailFailure(matchedTask.email, undefined, taskRetailer);
        if (matchedTask.proxy) clearProxyDenial(matchedTask.proxy, undefined, taskRetailer);
        setActiveSlotEntry(progress.taskId, null);
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          status: 'completed',
          completedAt: Date.now(),
          lastErrorCode: undefined,
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'completed', kind: 'account' }),
          lastLogs: nextLogs
        }));
        logCreatorEvent('queue.task_completed', {
          queuedRemaining: getRetailerQueue(taskRetailer).length + scheduledEntriesForScope(taskRetailer, scheduledStartsRef.current).length
        }, { source: 'queue', taskId: progress.taskId, retailer: taskRetailer, email: matchedTask.email });
        notifySlotFreedAndPump(taskRetailer);
      } else if (progress.status === 'failed') {
        void handleTaskFailureOrRetryRef.current(progress.taskId, progress.message, progress.code);
      } else if (progress.status === 'stopped' || progress.stage === 'stopped') {
        delete attemptCountRef.current[progress.taskId];
        delete triedProxiesRef.current[progress.taskId];
        delete infraRefundCountRef.current[progress.taskId];
        clearRetryTimerFor(progress.taskId);
        setActiveSlotEntry(progress.taskId, null);
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'stopped', kind: 'account' }),
          lastLogs: nextLogs
        }));
        logCreatorEvent('queue.task_stopped', {}, { source: 'queue', taskId: progress.taskId, retailer: taskRetailer });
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
    setSingleBrowserType('camoucat');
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
    const month = Math.max(1, Math.min(12, parseInt(String(form.get('month') ?? singleBirthdate.month), 10) || singleBirthdate.month));
    const day = Math.max(1, Math.min(31, parseInt(String(form.get('day') ?? singleBirthdate.day), 10) || singleBirthdate.day));
    const year = Math.max(1940, Math.min(maxBirthYear, parseInt(String(form.get('year') ?? singleBirthdate.year), 10) || singleBirthdate.year));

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
      ...(selectedRetailer === 'target' ? { browserType: singleBrowserType } : {}),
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
        ...(selectedRetailer === 'target' ? { browserType: singleBrowserType } : {}),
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
        ...(selectedRetailer === 'target' ? { browserType: singleBrowserType } : {}),
        addedAt: now + idx,
        status: 'pending'
      };
    });
    setImportSelectedIds(new Set());
    appendTasks(toAdd, 'pending');
  }

  async function handleStartTask(targetTask: AccountTask) {
    if (isTaskInActiveOrRetrying(targetTask.id, activeSlotsRef.current, retryingTasksRef.current)) {
      await handleStopTask(targetTask.id);
      return;
    }
    const r = targetTask.retailer;
    if (Boolean(scheduledStartsRef.current[targetTask.id]) || getRetailerQueue(r).includes(targetTask.id)) {
      removeTaskFromQueue(targetTask.id);
      return;
    }
    // Pressing play on a row is an explicit request: clear any parking for this retailer.
    clearEmailFailure(targetTask.email, undefined, r);
    const reservedSlots = new Set(scheduledEntriesForScope(r, scheduledStartsRef.current).map(s => s.slotIndex));
    setRetailerQueueActive(r, true);
    if (
      countFreeSlots(activeSlotsRef.current, retryingTasksRef.current, MAX_INTEGRATION_SLOTS, r, reservedSlots) <= 0 ||
      isRetailerPaused(r)
    ) {
      const cur = getRetailerQueue(r);
      if (!cur.includes(targetTask.id)) {
        setRetailerQueue(r, [...cur, targetTask.id]);
      }
      scheduleNextInQueue(r);
      return;
    }
    if (staggerSecondsRef.current > 0) {
      const prevAllowed = nextLaunchAllowedAtByRetailerRef.current[r] ?? 0;
      nextLaunchAllowedAtByRetailerRef.current[r] = Math.max(
        prevAllowed,
        Date.now() + staggerSecondsRef.current * 1000
      );
    }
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

  function setTargetTasksBrowserType(taskIds: readonly string[], nextBrowser: CreatorBrowserType) {
    if (!group || !taskIds.length) return;
    const idSet = new Set(taskIds);
    if (
      save(
        queue.groups.map(item =>
          item.id === group.id
            ? {
                ...item,
                tasks: item.tasks.map(t =>
                  idSet.has(t.id) && t.retailer === 'target' ? { ...t, browserType: nextBrowser } : t
                )
              }
            : item
        )
      )
    ) {
      showToast(
        `Set browser to ${creatorBrowserLabel(nextBrowser)} for ${idSet.size} ${idSet.size === 1 ? 'task' : 'tasks'}.`
      );
    }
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
    const activeProxies = collectActiveProxies(activeSlotsRef.current, retryingTasksRef.current, task.id, task.retailer);
    const { nextProxy, resolvedGroupId, rotated } = await resolveRotatedProxy(
      task,
      tried,
      proxiesRef.current,
      recentRotatedProxiesRef.current,
      activeProxies,
      task.retailer
    );
    if (nextProxy) rememberRotatedProxy(nextProxy);
    if (!rotated || !nextProxy) {
      showToast('No other unused proxy available in this proxy group to rotate to.');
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
    const taskQueue = queuedByRetailer[task.retailer] ?? [];
    const isNextInQueue = Boolean(scheduledStarts[task.id]);
    const isQueued = taskQueue.includes(task.id) || isNextInQueue;
    const isLiveSlot = Boolean(activeSlots[task.id]);
    const isRunningRow = isTaskInActiveOrRetrying(task.id, activeSlots, retryingTasks);
    const retailerReservedCount = scheduledEntriesForScope(task.retailer, scheduledStarts).length;
    const allSlotsFull = countOccupiedSlots(activeSlots, retryingTasks, task.retailer) + retailerReservedCount >= MAX_INTEGRATION_SLOTS;
    const taskRetailerLabel = retailerDisplayName(task.retailer);
    const moveTargets = selectedTaskIds.has(task.id) && selectedTaskIds.size > 1 && group
      ? group.tasks.filter(t => selectedTaskIds.has(t.id))
      : [task];
    const hasActiveMoveTarget = moveTargets.some(
      t =>
        isTaskInActiveOrRetrying(t.id, activeSlots, retryingTasks) ||
        Boolean(scheduledStarts[t.id]) ||
        (queuedByRetailer[t.retailer] ?? []).includes(t.id)
    );
    menu.open(event, [
      ...(task.status !== 'completed'
        ? [
            {
              label: isRunningRow
                ? 'Stop task'
                : isQueued || isNextInQueue
                  ? 'Remove from queue'
                  : allSlotsFull
                    ? 'Add to queue'
                    : `Start ${taskRetailerLabel} signup`,
              onSelect: () => void handleStartTask(task)
            },
            ...(isLiveSlot
              ? [{ label: 'Show browser', onSelect: () => void handleShowBrowser(task.id) }]
              : [])
          ]
        : []),
      { label: 'View logs', onSelect: () => setViewingLogsTaskId(task.id) },
      { label: 'View details', onSelect: () => setViewingTask(task) },
      { label: 'Edit task', onSelect: () => setEditingTask(task) },
      ...(task.retailer === 'target'
        ? [
            {
              label: moveTargets.length > 1
                ? `Set Browser: Camoucat (${moveTargets.length} selected)`
                : 'Set Browser: Camoucat (Firefox)',
              onSelect: () => setTargetTasksBrowserType(moveTargets.map(t => t.id), 'camoucat')
            },
            {
              label: moveTargets.length > 1
                ? `Set Browser: Fingerprint-Chromium (${moveTargets.length} selected)`
                : 'Set Browser: Fingerprint-Chromium (Chrome)',
              onSelect: () => setTargetTasksBrowserType(moveTargets.map(t => t.id), 'fpchromium')
            }
          ]
        : []),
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
              const rRunning = countOccupiedSlots(activeSlots, retryingTasks, retailer.id);
              const rQueued = (queuedByRetailer[retailer.id]?.length ?? 0) + scheduledEntriesForScope(retailer.id, scheduledStarts).length;
              const rActive = rRunning > 0 || rQueued > 0;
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
                    title={`${retailer.name} — ${rRunning}/${MAX_INTEGRATION_SLOTS} slots running · ${rQueued} queued`}
                    onClick={() => {
                      if (!retailer.enabled || retailer.id === selectedRetailer) return;
                      selectRetailerView(retailer.id);
                    }}
                  >
                    <span className="account-retailer-icon">
                      <RetailerBrandIcon retailer={retailer.id} size={22} />
                    </span>
                    <span className="account-retailer-label">
                      {retailer.id === 'pbandai' ? 'P-Bandai' : retailer.id === 'pokemoncenter' ? 'Pokémon Ctr' : retailer.id === 'walmart' ? 'Walmart' : retailer.name}
                    </span>
                    <span className="account-retailer-live-count" data-active={rActive ? 'true' : undefined}>
                      {rRunning}/{MAX_INTEGRATION_SLOTS}{rQueued > 0 ? ` · ${rQueued}q` : ''}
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
              <p className="email-muted">{retailerGroups.length.toLocaleString()} {retailerGroups.length === 1 ? 'group' : 'groups'}</p>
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
                  {(selectedTotalQueuedCount > 0 || queuePauseCountdown > 0) && (
                    <button
                      type="button"
                      title={`Cancel pending queued ${retailerName} tasks and let running ${retailerName} tasks finish`}
                      className="email-control text-xs text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 flex items-center gap-1.5"
                      onClick={handleStopQueue}
                    >
                      <Square size={12} aria-hidden="true" />
                      <span>Stop Queue</span>
                    </button>
                  )}
                  {(() => {
                    const selectedRunnable = tasks.filter(
                      t => selectedTaskIds.has(t.id) && t.status !== 'completed' && !busyOrQueuedIds.has(t.id)
                    );
                    if (selectedRunnable.length > 0) {
                      return (
                        <button
                          type="button"
                          title={`Run only the ${selectedRunnable.length} checked tasks`}
                          className="email-control email-primary text-xs flex items-center gap-1.5"
                          onClick={() => {
                            startBatchQueue(selectedRunnable);
                            setSelectedTaskIds(new Set());
                          }}
                        >
                          <Play size={13} aria-hidden="true" />
                          <span>Run Selected ({selectedRunnable.length})</span>
                        </button>
                      );
                    }
                    const batch = selectedStatus === 'failed' ? failedTasksInGroup : pendingTasksInGroup;
                    if (!batch.length) return null;
                    return (
                      <button
                        type="button"
                        className="email-control email-primary text-xs flex items-center gap-1.5"
                        onClick={() => startBatchQueue(batch)}
                      >
                        <Play size={13} aria-hidden="true" />
                        <span>
                          {selectedStatus === 'failed'
                            ? `Run All Failed (${failedTasksInGroup.length})`
                            : `Run All (${pendingTasksInGroup.length})`}
                        </span>
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={Boolean(activeSlotCount > 0 || isSelectedQueueActive)}
                    className="email-control text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5"
                    title={activeSlotCount > 0 || isSelectedQueueActive ? `Stop active ${retailerName} tasks before deleting group` : `Delete group "${group.name}"`}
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
                  const runnable = chosen.filter(t => t.status !== 'completed' && !busyOrQueuedIds.has(t.id));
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
                            <span>Run ({runnable.length})</span>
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

          {group && (
            <CreationQueueSummaryBar
              runningCount={activeSlotCount}
              maxSlots={MAX_INTEGRATION_SLOTS}
              queuedCount={selectedTotalQueuedCount}
              actionRequiredCount={actionRequiredCount}
              staggerCountdown={staggerCountdown}
              nextQueuedEmail={nextQueuedTask?.email}
              pauseCountdown={queuePauseCountdown}
              pauseLabel={retailerName}
              pauseReason={queuePauseReason}
              integrationCounts={integrationCounts}
              currentIntegrationId={selectedRetailer}
              onSelectIntegration={id => {
                if (RETAILERS.some(r => r.id === id && r.enabled)) {
                  if (id !== selectedRetailer) selectRetailerView(id as RetailerId);
                  return;
                }
                onSelectIntegration?.(id);
              }}
              onSkipStagger={() => skipStaggerWait(selectedRetailer)}
              onResumePause={() => {
                clearQueuePause(selectedRetailer);
                if (activeQueueRetailersRef.current[selectedRetailer]) {
                  scheduleNextInQueue(selectedRetailer);
                }
              }}
            />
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
                    const scheduledEntry = scheduledStarts[task.id];
                    const isNextInQueue = Boolean(scheduledEntry);
                    const rowStaggerSec = scheduledEntry ? Math.max(1, Math.ceil((scheduledEntry.startAt - clockNow) / 1000)) : 0;
                    const isQueued = selectedQueuedIds.includes(task.id) || isNextInQueue;
                    const proxyGroupLabel = proxyGroupDisplay(task, proxies);
                    const taskStatus = accountStatuses.find(item => item.value === task.status)!;
                    const taskRetailerLabel = retailerDisplayName(task.retailer);

                    const isLiveSlot = Boolean(activeSlots[task.id]);
                    const isRetryingRow = Boolean(retryingTasks[task.id]);
                    const isRunningRow = isLiveSlot || isRetryingRow;
                    const needsAttention = isLiveSlot && isManualActionStage(taskStatusStages[task.id]);
                    const allSlotsFull = activeSlotCount + selectedScheduledEntries.length >= MAX_INTEGRATION_SLOTS;
                    const liveRowMessage = taskStatusMessages[task.id] || (isRetryingRow ? 'Retrying…' : 'Running…');
                    const isBlockedFailure = !isRunningRow && task.status === 'failed' && isMicrosoftBlockFailure(task.lastStatusMessage, task.lastErrorCode);

                    return (
                      <tr
                        key={task.id}
                        className={
                          needsAttention
                            ? 'email-task-row-action-required'
                            : isRunningRow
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
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100 text-[13px]">{task.email}</span>
                            {task.retailer === 'target' && <CreatorBrowserBadge browserType={task.browserType} />}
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

                          {isRunningRow && (
                            <div className="text-xs text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1.5 flex-wrap mt-1">
                              <Loader2 size={12} className="animate-spin flex-none" />
                              {needsAttention ? (
                                <button
                                  type="button"
                                  className="truncate text-left font-bold underline decoration-dotted cursor-pointer hover:opacity-80"
                                  title="Click to open the browser window and complete this step by hand"
                                  onClick={() => void handleShowBrowser(task.id)}
                                >
                                  {liveRowMessage}
                                </button>
                              ) : (
                                <span className="truncate" title={liveRowMessage}>{liveRowMessage}</span>
                              )}
                              {isLiveSlot && (
                                <button
                                  type="button"
                                  className={`text-[11px] flex-none ml-1 cursor-pointer hover:underline ${
                                    needsAttention
                                      ? 'font-bold text-amber-700 dark:text-amber-300 underline'
                                      : 'text-violet-600 dark:text-violet-400'
                                  }`}
                                  onClick={() => void handleShowBrowser(task.id)}
                                >
                                  Show Browser
                                </button>
                              )}
                              <button
                                type="button"
                                className="text-[11px] text-red-600 dark:text-red-400 hover:underline flex-none ml-1 cursor-pointer"
                                onClick={() => void handleStopTask(task.id)}
                              >
                                Stop Task
                              </button>
                              <button
                                type="button"
                                className="text-[11px] text-violet-600 dark:text-violet-400 hover:underline flex-none ml-1 cursor-pointer"
                                onClick={() => setViewingLogsTaskId(task.id)}
                              >
                                View logs
                              </button>
                            </div>
                          )}

                          {!isRunningRow && task.lastStatusMessage && (() => {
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
                              needsAttention
                                ? 'warning'
                                : isRunningRow
                                  ? 'active'
                                  : isQueued
                                    ? 'warning'
                                    : isBlockedFailure
                                      ? 'danger'
                                      : taskStatus.tone
                            }
                          >
                            {needsAttention
                              ? 'Action Needed'
                              : isRetryingRow
                                ? `Retrying ${attemptCountRef.current[task.id] ?? 2}/${maxTaskAttempts}`
                                : isLiveSlot
                                  ? 'Running'
                                  : isNextInQueue
                                    ? `Queued (${rowStaggerSec}s)`
                                    : isQueued
                                      ? 'Queued'
                                      : isBlockedFailure
                                        ? `Blocked · ${task.lastErrorCode || 'blocked_risk'}`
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
                                  isRunningRow
                                    ? 'Stop task'
                                    : isQueued || isNextInQueue
                                      ? 'Remove from queue'
                                      : allSlotsFull
                                        ? 'Add to queue'
                                        : `Start ${taskRetailerLabel} signup`
                                }
                                aria-label={(isRunningRow ? 'Stop task' : `Start ${taskRetailerLabel} signup`) + ' for ' + task.email}
                                onClick={() => void handleStartTask(task)}
                              >
                                {isRunningRow ? (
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
          isRunning={Boolean(activeSlots[viewingLogsTask.id])}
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

                  {selectedRetailer === 'target' && (
                    <CreatorBrowserTypeField value={singleBrowserType} onChange={setSingleBrowserType} />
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

                {selectedRetailer === 'target' && (
                  <CreatorBrowserTypeField value={singleBrowserType} onChange={setSingleBrowserType} />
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
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Birthdate</span>
                    <button
                      type="button"
                      className="text-[11px] font-medium text-violet-600 dark:text-violet-400 hover:underline"
                      onClick={() => setSingleBirthdate(generateBirthdate())}
                    >
                      Randomize
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="email-form-field">
                      Birth Month
                      <input className="email-field" type="number" name="month" min={1} max={12} value={singleBirthdate.month} onChange={e => setSingleBirthdate(prev => ({ ...prev, month: Number(e.target.value) || 1 }))} />
                    </label>
                    <label className="email-form-field">
                      Birth Day
                      <input className="email-field" type="number" name="day" min={1} max={31} value={singleBirthdate.day} onChange={e => setSingleBirthdate(prev => ({ ...prev, day: Number(e.target.value) || 1 }))} />
                    </label>
                    <label className="email-form-field">
                      Birth Year
                      <input className="email-field" type="number" name="year" min={1940} max={maxBirthYear} value={singleBirthdate.year} onChange={e => setSingleBirthdate(prev => ({ ...prev, year: Number(e.target.value) || maxBirthYear }))} />
                    </label>
                  </div>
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
              {selectedRetailer === 'target' && (
                <CreatorBrowserTypeField value={singleBrowserType} onChange={setSingleBrowserType} />
              )}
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
