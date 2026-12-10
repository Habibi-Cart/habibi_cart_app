import { useState, useEffect, useRef, type FormEvent, type MouseEvent } from 'react';
import { BookmarkPlus, Check, ChevronDown, Clock, Copy, Download, Ellipsis, Eye, EyeOff, FileText, Folder, Link2, ListChecks, Loader2, Pause, Pencil, Play, Plus, Search, ShoppingBag, Shuffle, SkipForward, Square, Trash2, X } from 'lucide-react';
import { useContextMenu } from '../common/ContextMenu';
import { EmailDialog } from './EmailAccountEditor';
import { emailDomain } from '../../utils/emailView';
import { useProfileStore } from '../../store/useProfileStore';
import { emailLists, listAccounts, uniqueAccounts } from '../../utils/savedLibrary';
import { formatAccount } from '../../utils/quickGeneration';
import { generateRandomFirstName, generateRandomLastName } from '../../data/sampleData';
import {
  RETAILERS,
  type AccountCreationGroup,
  type AccountCreationQueueState,
  type AccountTask,
  type RetailerId
} from '../../utils/accountCreationStorage';
import type { EmailAccount, ProxySettings } from '../../types/desktop';
import {
  cleanDomainName,
  formatProxyLine,
  generateBatchProfiles,
  generateBirthdate,
  generateHandle,
  generateStandardPassword,
  type GeneratedBatchProfile,
  type TaskBirthdate
} from '../../utils/batchProfileGenerator';
import {
  CREATION_TASK_SORT_OPTIONS,
  applyTaskUpdateWithCompletionOrder,
  isTerminalFailureCode,
  isTerminalTaskFailure,
  readInitialCreationTaskSort,
  retryCooldownForFailure,
  saveCreationTaskSort,
  shouldRotateProxyForFailure,
  sortCreationTasks,
  type CreationTaskSortMode
} from '../../utils/creationTaskSort';
import {
  formatLiveTaskStage,
  formatRetryTaskStatus,
  formatSavedTaskStatus,
  formatTaskOutcomeStatus,
  isManualActionStage
} from '../../utils/creationTaskStatus';
import {
  MoveTasksToGroupDialog,
  RetailerBrandIcon,
  assignProxyGroupToTasks,
  detectAppPlatformLabel,
  downloadTaskLogsFile,
  moveTasksBetweenGroups,
  resolveRotatedProxy as resolveSharedRotatedProxy
} from './creationQueueShared';

const storageKey = 'habibi-email-creation-v1';
const sortStorageKey = 'habibi-email-creation-sort';
const staggerStorageKey = 'habibi-email-creation-stagger-sec';
const hideBrowserStorageKey = 'habibi-email-creation-hide-browser';
const defaultStaggerSeconds = 10;
const staggerOptions = [0, 5, 10, 15, 30, 60] as const;

function readInitialStaggerSeconds(): number {
  try {
    const raw = Number(localStorage.getItem(staggerStorageKey));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 300) return raw;
  } catch {
    // ignore
  }
  return defaultStaggerSeconds;
}

function readInitialHideBrowser(): boolean {
  try {
    const raw = localStorage.getItem(hideBrowserStorageKey);
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}
const workflowStatuses = [
  { value: 'completed', label: 'Completed', tone: 'positive' },
  { value: 'failed', label: 'Failed', tone: 'danger' },
  { value: 'pending', label: 'Pending', tone: 'warning' }
] as const;
const testStatus = { value: 'test', label: 'Test', tone: 'active' } as const;
const statuses = [...workflowStatuses, testStatus] as const;
const maxBatchSize = 500;
const maxStoredTaskLogs = 150;
const maxTaskAttempts = 3;
const retryCooldownMs = 3000;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export interface TaskLogEntry {
  timestamp: string;
  stage: string;
  message: string;
}

export type TaskStatus = typeof statuses[number]['value'];
export interface Task {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
  handle?: string;
  backupEmail?: string;
  password?: string;
  birthdate?: TaskBirthdate;
  proxy?: string;
  proxyGroupId?: string;
  imapAccountId?: string;
  imapEmail?: string;
  addedAt: number;
  completedAt?: number;
  status: TaskStatus;
  lastStatusMessage?: string;
  lastLogs?: TaskLogEntry[];
}

export interface CreationGroup {
  id: string;
  name: string;
  tasks: Task[];
}

export interface CreationQueue {
  groups: CreationGroup[];
  error: string;
}

interface AssignedRetailerEntry {
  group: AccountCreationGroup;
  accountTask: AccountTask;
  label: string;
}

export function createPlaceholderEmailGroup(): CreationGroup {
  return { id: 'default-email-group', name: 'Default Group', tasks: [] };
}

export function readEmailCreationQueue(): CreationQueue {
  try {
    const raw = localStorage.getItem(storageKey);
    const saved = JSON.parse(raw ?? '[]');
    if (!Array.isArray(saved) || saved.some(group => !group || typeof group.id !== 'string' ||
      typeof group.name !== 'string' || !Array.isArray(group.tasks) || group.tasks.some((task: Task | null) =>
        !task || typeof task.id !== 'string' || typeof task.email !== 'string' || !Number.isFinite(task.addedAt) ||
        Math.abs(task.addedAt) > 8640000000000000 || !statuses.some(status => status.value === task.status)))) {
      throw new Error('Invalid creation queue.');
    }
    if (saved.length === 0) {
      return { groups: [createPlaceholderEmailGroup()], error: '' };
    }
    return { groups: saved, error: '' };
  } catch {
    return { groups: [], error: 'Could not load the saved creation queue.' };
  }
}

function proxyGroupDisplay(
  task: { proxy?: string; proxyGroupId?: string },
  proxies?: ProxySettings
): string {
  if (task.proxyGroupId) {
    const found = proxies?.groups?.find(g => g.id === task.proxyGroupId)?.name;
    if (found) return found;
  }
  if (task.proxy && proxies?.proxies?.length) {
    const cleanTaskProxy = task.proxy.trim().replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
    const matched = proxies.proxies.find(p => {
      const cleanServer = p.server.replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
      return cleanTaskProxy === cleanServer || cleanTaskProxy.startsWith(`${cleanServer}:`);
    });
    if (matched?.groupId) {
      const found = proxies.groups?.find(g => g.id === matched.groupId)?.name;
      if (found) return found;
    }
  }
  if (task.proxyGroupId) return 'Proxy Group';
  if (task.proxy) return 'Custom Proxy';
  return '';
}

const monthLabels = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

function defaultImapAccount(accounts?: EmailAccount[]): EmailAccount | undefined {
  if (!accounts?.length) return undefined;
  return accounts.find(a => a.connected && a.provider !== 'outlook')
    ?? accounts.find(a => a.connected)
    ?? accounts.find(a => a.provider !== 'outlook')
    ?? accounts[0];
}

function SingleEmailTaskForm({
  group,
  proxies,
  accounts,
  onAddTask
}: {
  group: CreationGroup;
  proxies?: ProxySettings;
  accounts?: EmailAccount[];
  onAddTask: (task: Task) => void;
}) {
  const initialImap = defaultImapAccount(accounts);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(() => generateStandardPassword(12, 16));
  const [backupEmail, setBackupEmail] = useState(() => initialImap?.email ?? '');
  const [birthMonth, setBirthMonth] = useState<number>(6);
  const [birthDay, setBirthDay] = useState<number>(15);
  const [birthYear, setBirthYear] = useState<number>(1995);
  const [imapAccountId, setImapAccountId] = useState<string>(() => initialImap?.id ?? '');
  const [proxyGroupId, setProxyGroupId] = useState<string>('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  function randomizeNameAndEmail() {
    const nextFirst = generateRandomFirstName('mixed');
    const nextLast = generateRandomLastName();
    const handle = generateHandle(nextFirst, nextLast);
    setFirstName(nextFirst);
    setLastName(nextLast);
    setEmail(`${handle}@outlook.com`);
    return { nextFirst, nextLast, handle };
  }

  function randomizeBirthday() {
    const bd = generateBirthdate();
    setBirthMonth(bd.month);
    setBirthDay(bd.day);
    setBirthYear(bd.year);
  }

  function randomizeBackupEmail(handleOverride?: string) {
    const selectedImap = accounts?.find(a => a.id === imapAccountId);
    const currentDomain = backupEmail.includes('@')
      ? backupEmail.split('@')[1].trim()
      : selectedImap?.email.includes('@')
        ? selectedImap.email.split('@')[1].trim()
        : '';
    const isPersonalProvider = ['gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'outlook.com', 'hotmail.com', 'live.com']
      .includes(currentDomain.toLowerCase());
    if (selectedImap && (isPersonalProvider || !currentDomain)) {
      setBackupEmail(selectedImap.email);
      return;
    }
    if (currentDomain) {
      const handle = handleOverride || generateHandle(firstName || generateRandomFirstName('mixed'), lastName || generateRandomLastName());
      setBackupEmail(`${handle}@${currentDomain}`);
    }
  }

  function randomizeAll() {
    setFormError('');
    const { handle } = randomizeNameAndEmail();
    setPassword(generateStandardPassword(12, 16));
    randomizeBirthday();
    randomizeBackupEmail(handle);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    const cleanEmail = email.trim().toLowerCase();
    if (emailDomain(cleanEmail) !== 'outlook.com' || !/^[^@\s]+@outlook\.com$/.test(cleanEmail)) {
      setFormError('Enter an @outlook.com email address.');
      return;
    }
    if (group.tasks.some(task => task.email.toLowerCase() === cleanEmail)) {
      setFormError('That email already has a task in this group.');
      return;
    }
    const cleanBackup = backupEmail.trim().toLowerCase();
    if (cleanBackup && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanBackup)) {
      setFormError('Enter a valid backup email address.');
      return;
    }

    const safeMonth = Math.max(1, Math.min(12, Number(birthMonth) || 6));
    const maxDays = [2, 4, 6, 9, 11].includes(safeMonth) ? (safeMonth === 2 ? 28 : 30) : 31;
    const safeDay = Math.max(1, Math.min(maxDays, Number(birthDay) || 15));
    const safeYear = Math.max(1940, Math.min(2007, Number(birthYear) || 1995));

    setBusy(true);
    try {
      let assignedProxy: string | undefined;
      if (proxyGroupId) {
        if (window.desktopApp?.outlook?.getGroupProxyLines) {
          try {
            const res = await window.desktopApp.outlook.getGroupProxyLines(proxyGroupId);
            if (res && !res.error && Array.isArray(res.value) && res.value.length > 0) {
              assignedProxy = res.value[0];
            }
          } catch {
            // fallback below
          }
        }
        if (!assignedProxy && proxies?.proxies?.length) {
          const pool = proxies.proxies.filter(p => p.groupId === proxyGroupId).map(formatProxyLine).filter(Boolean);
          assignedProxy = pool[0];
        }
      }

      const selectedImap = accounts?.find(a => a.id === imapAccountId);
      const cleanFirst = firstName.trim();
      const cleanLast = lastName.trim();
      const cleanPassword = password.trim();

      const task: Task = {
        id: crypto.randomUUID(),
        email: cleanEmail,
        handle: cleanEmail.split('@')[0],
        firstName: cleanFirst || undefined,
        lastName: cleanLast || undefined,
        password: cleanPassword || generateStandardPassword(12, 16),
        backupEmail: cleanBackup || undefined,
        birthdate: { month: safeMonth, day: safeDay, year: safeYear },
        proxy: assignedProxy,
        proxyGroupId: proxyGroupId || undefined,
        imapAccountId: imapAccountId || undefined,
        imapEmail: selectedImap?.email,
        addedAt: Date.now(),
        status: 'pending'
      };
      onAddTask(task);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={e => void handleSubmit(e)}>
      <div className="flex items-center justify-between gap-2">
        <p className="email-muted text-xs">
          Fill in custom details below or randomize identity fields automatically.
        </p>
        <button
          type="button"
          className="email-control text-xs flex items-center gap-1.5 flex-none"
          onClick={randomizeAll}
        >
          <Shuffle size={13} aria-hidden="true" />
          <span>Randomize</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="email-form-field">
          First Name
          <input
            className="email-field"
            type="text"
            placeholder="e.g. Jordan"
            value={firstName}
            onChange={e => setFirstName(e.target.value)}
            maxLength={60}
          />
        </label>
        <label className="email-form-field">
          Last Name
          <input
            className="email-field"
            type="text"
            placeholder="e.g. Rivera"
            value={lastName}
            onChange={e => setLastName(e.target.value)}
            maxLength={60}
          />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="email-form-field">
          Requested Outlook Email
          <input
            className="email-field"
            type="email"
            placeholder="name12345@outlook.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            maxLength={254}
            required
            autoFocus
          />
        </label>
        <label className="email-form-field">
          Password
          <input
            className="email-field font-mono text-xs"
            type="text"
            placeholder="Auto-generated if blank"
            value={password}
            onChange={e => setPassword(e.target.value)}
            maxLength={128}
          />
        </label>
      </div>

      <label className="email-form-field">
        Backup Email
        <input
          className="email-field"
          type="email"
          placeholder="backup@gmail.com or user@yourdomain.com"
          value={backupEmail}
          onChange={e => setBackupEmail(e.target.value)}
          maxLength={254}
        />
      </label>

      <div>
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-200">Birthday</span>
          <button
            type="button"
            className="text-[11px] text-violet-600 dark:text-violet-400 hover:underline flex items-center gap-1 cursor-pointer"
            onClick={randomizeBirthday}
          >
            <Shuffle size={11} aria-hidden="true" />
            <span>Randomize birthday</span>
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <label className="email-form-field">
            <span className="sr-only">Birth Month</span>
            <select
              aria-label="Birth Month"
              className="email-field"
              value={birthMonth}
              onChange={e => setBirthMonth(Number(e.target.value))}
            >
              {monthLabels.map((label, idx) => (
                <option key={label} value={idx + 1}>{label}</option>
              ))}
            </select>
          </label>
          <label className="email-form-field">
            <span className="sr-only">Birth Day</span>
            <input
              aria-label="Birth Day"
              className="email-field"
              type="number"
              min={1}
              max={31}
              value={birthDay}
              onChange={e => setBirthDay(Number(e.target.value))}
            />
          </label>
          <label className="email-form-field">
            <span className="sr-only">Birth Year</span>
            <input
              aria-label="Birth Year"
              className="email-field"
              type="number"
              min={1940}
              max={2007}
              value={birthYear}
              onChange={e => setBirthYear(Number(e.target.value))}
            />
          </label>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="email-form-field">
          IMAP Verification Inbox
          <select
            className="email-field"
            value={imapAccountId}
            onChange={e => {
              const nextId = e.target.value;
              setImapAccountId(nextId);
              if (!backupEmail.trim()) {
                const picked = accounts?.find(a => a.id === nextId);
                if (picked?.email) setBackupEmail(picked.email);
              }
            }}
          >
            <option value="">None / Manual verification</option>
            {accounts?.filter(acc => acc.connected).map(acc => (
              <option key={acc.id} value={acc.id}>
                {acc.email} ({acc.provider || 'IMAP'})
              </option>
            ))}
          </select>
        </label>

        <label className="email-form-field">
          Proxy Group
          <select
            className="email-field"
            value={proxyGroupId}
            onChange={e => setProxyGroupId(e.target.value)}
          >
            <option value="">Direct connection (No proxy)</option>
            {proxies?.groups.map(pg => (
              <option key={pg.id} value={pg.id}>
                {pg.name} ({pg.count} {pg.count === 1 ? 'proxy' : 'proxies'}{!pg.count ? ' · empty' : ''})
              </option>
            ))}
          </select>
        </label>
      </div>

      {formError && <p role="alert" className="email-error text-xs">{formError}</p>}

      <p className="email-muted text-xs">{group.name} · This adds a pending task to your local queue.</p>
      <div className="flex justify-end pt-1">
        <button type="submit" disabled={busy} className="email-control email-primary">Add task</button>
      </div>
    </form>
  );
}

function BatchProfileGeneratorForm({
  groupName,
  proxies,
  accounts,
  onSaveBatch
}: {
  groupName: string;
  proxies?: ProxySettings;
  accounts?: EmailAccount[];
  onSaveBatch: (tasks: Task[]) => void;
}) {
  const [step, setStep] = useState<'config' | 'review'>('config');
  const [countText, setCountText] = useState('10');
  const [domain, setDomain] = useState('');
  const [passwordMode, setPasswordMode] = useState<'shared' | 'random'>('random');
  const [sharedPassword, setSharedPassword] = useState('');
  const [proxyGroupId, setProxyGroupId] = useState('');
  const [imapAccountId, setImapAccountId] = useState(() => defaultImapAccount(accounts)?.id ?? '');
  const [generatedProfiles, setGeneratedProfiles] = useState<GeneratedBatchProfile[]>([]);
  const [showPasswords, setShowPasswords] = useState(false);
  const [formError, setFormError] = useState('');

  async function handleGenerateNext(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');

    const targetDomain = cleanDomainName(domain);
    if (!targetDomain || !targetDomain.includes('.') || targetDomain.length < 3) {
      setFormError('Please enter a valid domain (e.g. catchalldomain.com).');
      return;
    }

    const count = parseInt(countText, 10);
    if (!count || count < 1 || count > maxBatchSize) {
      setFormError(`Count must be between 1 and ${maxBatchSize}.`);
      return;
    }

    if (passwordMode === 'shared' && !sharedPassword.trim()) {
      setFormError('Please enter a shared password.');
      return;
    }

    let proxyLines: string[] | undefined;
    if (proxyGroupId && window.desktopApp?.outlook?.getGroupProxyLines) {
      try {
        const result = await window.desktopApp.outlook.getGroupProxyLines(proxyGroupId);
        if (result && !result.error && Array.isArray(result.value)) {
          proxyLines = result.value;
        }
      } catch {
        // Fallback to client-side proxy list
      }
    }

    const selectedImapAccount = accounts?.find(a => a.id === imapAccountId);

    const profiles = generateBatchProfiles({
      count,
      domain: targetDomain,
      passwordMode,
      sharedPassword: sharedPassword.trim(),
      proxyGroupId: proxyGroupId || undefined,
      proxyLines,
      availableProxies: proxies?.proxies,
      imapAccountId: imapAccountId || undefined,
      imapEmail: selectedImapAccount?.email
    });

    setGeneratedProfiles(profiles);
    setStep('review');
  }

  if (step === 'review') {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-sm">Review Generated Accounts</h3>
            <p className="email-muted text-xs">
              {generatedProfiles.length} accounts generated for <strong>{groupName}</strong>. Inspect details below before saving.
            </p>
          </div>
          <button
            type="button"
            className="email-control text-xs flex items-center gap-1"
            onClick={() => setShowPasswords(!showPasswords)}
          >
            {showPasswords ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
            {showPasswords ? 'Hide passwords' : 'Show passwords'}
          </button>
        </div>

        <div className="email-test-batch-preview" role="region" aria-label="Generated accounts review" tabIndex={0} style={{ maxHeight: '340px' }}>
          <table className="email-table">
            <thead>
              <tr>
                <th scope="col">Name / Handle</th>
                <th scope="col">Primary Outlook Email</th>
                <th scope="col">Backup Email</th>
                <th scope="col">Password</th>
                <th scope="col">Birthday</th>
                <th scope="col">Proxy Group</th>
                <th scope="col">IMAP Inbox</th>
              </tr>
            </thead>
            <tbody>
              {generatedProfiles.map(item => {
                const groupLabel = proxyGroupDisplay(item, proxies);
                return (
                <tr key={item.id}>
                  <td>
                    <strong>{item.firstName} {item.lastName}</strong>
                    <div className="email-muted text-xs">{item.handle}</div>
                  </td>
                  <td className="email-task-address">{item.email}</td>
                  <td className="email-muted text-xs">{item.backupEmail}</td>
                  <td className="text-xs font-mono">
                    {showPasswords ? item.password : '••••••••••••'}
                  </td>
                  <td className="text-xs whitespace-nowrap">
                    {item.birthdate.month}/{item.birthdate.day}/{item.birthdate.year}
                  </td>
                  <td className="text-xs whitespace-nowrap max-w-[140px] truncate" title={groupLabel || 'Direct connection'}>
                    {groupLabel || <span className="email-muted">Direct</span>}
                  </td>
                  <td className="text-xs whitespace-nowrap max-w-[130px] truncate" title={item.imapEmail || 'Manual'}>
                    {item.imapEmail ? (
                      <span className="font-medium text-violet-700 dark:text-violet-300">{item.imapEmail}</span>
                    ) : (
                      <span className="email-muted">Manual</span>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="email-test-batch-footer pt-2">
          <button type="button" className="email-control" onClick={() => setStep('config')}>
            Back to settings
          </button>
          <div className="flex items-center gap-2">
            <span className="email-muted text-xs">{generatedProfiles.length} pending tasks</span>
            <button
              type="button"
              className="email-control email-primary"
              onClick={() => onSaveBatch(generatedProfiles)}
            >
              Save Accounts to Queue
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={handleGenerateNext}>
      <p className="email-muted text-xs">
        Generate a batch of email profile accounts for <strong>{groupName}</strong>.
      </p>

      <div className="grid grid-cols-2 gap-3">
        <label className="email-form-field">
          Count (1 - {maxBatchSize})
          <input
            className="email-field"
            type="text"
            inputMode="numeric"
            value={countText}
            onChange={e => {
              const digits = e.target.value.replace(/[^0-9]/g, '');
              setCountText(digits);
            }}
            onBlur={() => {
              const parsed = parseInt(countText, 10);
              if (!parsed || parsed < 1) {
                setCountText('10');
              } else if (parsed > maxBatchSize) {
                setCountText(String(maxBatchSize));
              }
            }}
            required
            autoFocus
          />
        </label>

        <label className="email-form-field">
          Backup Domain (Catch-all / test)
          <input
            className="email-field"
            type="text"
            placeholder="domain.com"
            value={domain}
            onChange={e => setDomain(e.target.value)}
            required
          />
        </label>
      </div>

      <div className="email-form-field">
        <span>Password Mode</span>
        <div className="email-task-modes" role="group" aria-label="Password mode">
          <button
            type="button"
            className="email-control"
            aria-pressed={passwordMode === 'random'}
            onClick={() => { setPasswordMode('random'); setFormError(''); }}
          >
            Random (12-16 chars)
          </button>
          <button
            type="button"
            className="email-control"
            aria-pressed={passwordMode === 'shared'}
            onClick={() => { setPasswordMode('shared'); setFormError(''); }}
          >
            Shared Password
          </button>
        </div>
      </div>

      {passwordMode === 'shared' && (
        <label className="email-form-field">
          Shared Password
          <input
            className="email-field"
            type="text"
            placeholder="Enter password for all accounts"
            value={sharedPassword}
            onChange={e => setSharedPassword(e.target.value)}
            required
          />
        </label>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="email-form-field">
          Proxy Group
          <select
            className="email-field"
            value={proxyGroupId}
            onChange={e => setProxyGroupId(e.target.value)}
          >
            <option value="">Direct connection (No proxy)</option>
            {proxies?.groups.map(group => (
              <option key={group.id} value={group.id}>
                {group.name} ({group.count} {group.count === 1 ? 'proxy' : 'proxies'}{!group.count ? ' · empty' : ''})
              </option>
            ))}
          </select>
        </label>

        <label className="email-form-field">
          IMAP Verification Inbox
          <select
            className="email-field"
            value={imapAccountId}
            onChange={e => setImapAccountId(e.target.value)}
          >
            <option value="">None / Manual verification</option>
            {accounts?.map(acc => (
              <option key={acc.id} value={acc.id}>
                {acc.email} ({acc.provider || 'IMAP'})
              </option>
            ))}
          </select>
        </label>
      </div>

      <p className="email-muted text-[11px]">
        Linking an IMAP inbox allows the automated task worker to fetch Microsoft verification codes sent to the backup email automatically.
      </p>

      {formError && <p role="alert" className="email-error mt-2">{formError}</p>}

      <div className="pt-2 flex justify-end">
        <button type="submit" className="email-control email-primary">
          Next: Review Accounts
        </button>
      </div>
    </form>
  );
}

function TaskDetailsDialog({ task, proxies, onClose }: { task: Task; proxies?: ProxySettings; onClose: () => void }) {
  const [copiedKey, setCopiedKey] = useState<string>('');
  const proxyGroup = proxyGroupDisplay(task, proxies);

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
    <EmailDialog title="Account Task Details" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <span className="email-muted text-xs block">Full Name</span>
            <strong>{task.firstName || task.lastName ? `${task.firstName ?? ''} ${task.lastName ?? ''}`.trim() : '—'}</strong>
          </div>
          <div>
            <span className="email-muted text-xs block">Handle</span>
            <span className="font-mono text-xs">{task.handle ?? '—'}</span>
          </div>
          <div>
            <span className="email-muted text-xs block">Primary Outlook Email</span>
            <div className="flex items-center gap-1 font-semibold">
              <span className="break-all">{task.email}</span>
              <button
                type="button"
                className="email-quiet p-1"
                title="Copy email"
                onClick={() => copyValue('email', task.email)}
              >
                {copiedKey === 'email' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
              </button>
            </div>
          </div>
          <div>
            <span className="email-muted text-xs block">Backup Email</span>
            <div className="flex items-center gap-1">
              <span className="break-all">{task.backupEmail ?? '—'}</span>
              {task.backupEmail && (
                <button
                  type="button"
                  className="email-quiet p-1"
                  title="Copy backup email"
                  onClick={() => copyValue('backupEmail', task.backupEmail)}
                >
                  {copiedKey === 'backupEmail' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              )}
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
                  onClick={() => copyValue('password', task.password)}
                >
                  {copiedKey === 'password' ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
                </button>
              )}
            </div>
          </div>
          <div>
            <span className="email-muted text-xs block">Birthdate</span>
            <span>{task.birthdate ? `${task.birthdate.month}/${task.birthdate.day}/${task.birthdate.year}` : '—'}</span>
          </div>
          <div>
            <span className="email-muted text-xs block">IMAP Verification Inbox</span>
            <span>{task.imapEmail || 'None (Manual verification)'}</span>
          </div>
          <div>
            <span className="email-muted text-xs block">Status</span>
            <span className="email-badge capitalize">{task.status}</span>
          </div>
          <div className="col-span-2">
            <span className="email-muted text-xs block">Proxy Group</span>
            <div className="text-xs">
              <span>{proxyGroup || 'Direct connection'}</span>
            </div>
          </div>
          <div className={task.completedAt ? undefined : 'col-span-2'}>
            <span className="email-muted text-xs block">Added At</span>
            <span>{dateFormat.format(task.addedAt)}</span>
          </div>
          {task.completedAt && (
            <div>
              <span className="email-muted text-xs block">Completed At</span>
              <span>{dateFormat.format(task.completedAt)}</span>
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

function TaskEditDialog({
  task,
  accounts,
  onSave,
  onClose
}: {
  task: Task;
  accounts?: EmailAccount[];
  onSave: (updatedTask: Task) => void;
  onClose: () => void;
}) {
  const [email, setEmail] = useState(task.email);
  const [firstName, setFirstName] = useState(task.firstName ?? '');
  const [lastName, setLastName] = useState(task.lastName ?? '');
  const [password, setPassword] = useState(task.password ?? '');
  const [backupEmail, setBackupEmail] = useState(task.backupEmail ?? '');
  const [birthMonth, setBirthMonth] = useState(task.birthdate?.month ?? 6);
  const [birthDay, setBirthDay] = useState(task.birthdate?.day ?? 15);
  const [birthYear, setBirthYear] = useState(task.birthdate?.year ?? 1995);
  const [imapAccountId, setImapAccountId] = useState(task.imapAccountId ?? '');
  const [proxy, setProxy] = useState(task.proxy ?? '');
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [error, setError] = useState('');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail.endsWith('@outlook.com')) {
      setError('Email must be an @outlook.com address.');
      return;
    }
    const safeMonth = Math.max(1, Math.min(12, Number(birthMonth) || 6));
    const maxDays = [2, 4, 6, 9, 11].includes(safeMonth) ? (safeMonth === 2 ? 28 : 30) : 31;
    const safeDay = Math.max(1, Math.min(maxDays, Number(birthDay) || 15));
    const safeYear = Math.max(1940, Math.min(2007, Number(birthYear) || 1995));
    const selectedImap = accounts?.find(a => a.id === imapAccountId);
    const updated: Task = {
      ...task,
      email: cleanEmail,
      handle: cleanEmail.split('@')[0],
      firstName: firstName.trim() || undefined,
      lastName: lastName.trim() || undefined,
      password: password.trim() || undefined,
      backupEmail: backupEmail.trim() || undefined,
      birthdate: { month: safeMonth, day: safeDay, year: safeYear },
      imapAccountId: imapAccountId || undefined,
      imapEmail: selectedImap?.email || undefined,
      proxy: proxy.trim() || undefined,
      status
    };
    onSave(updated);
  }

  return (
    <EmailDialog title="Edit Account Task" onClose={onClose}>
      <form className="space-y-3" onSubmit={handleSubmit}>
        <div className="grid grid-cols-2 gap-3">
          <label className="email-form-field">
            First Name
            <input
              className="email-field"
              type="text"
              value={firstName}
              onChange={e => setFirstName(e.target.value)}
            />
          </label>
          <label className="email-form-field">
            Last Name
            <input
              className="email-field"
              type="text"
              value={lastName}
              onChange={e => setLastName(e.target.value)}
            />
          </label>
        </div>

        <label className="email-form-field">
          Primary Outlook Email
          <input
            className="email-field"
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
          />
        </label>

        <label className="email-form-field">
          Password
          <input
            className="email-field"
            type="text"
            value={password}
            onChange={e => setPassword(e.target.value)}
          />
        </label>

        <label className="email-form-field">
          Backup Email
          <input
            className="email-field"
            type="email"
            value={backupEmail}
            onChange={e => setBackupEmail(e.target.value)}
          />
        </label>

        <div className="grid grid-cols-3 gap-2">
          <label className="email-form-field">
            Birth Month
            <select
              className="email-field"
              value={birthMonth}
              onChange={e => setBirthMonth(Number(e.target.value))}
            >
              {monthLabels.map((label, idx) => (
                <option key={label} value={idx + 1}>{label}</option>
              ))}
            </select>
          </label>
          <label className="email-form-field">
            Birth Day
            <input
              className="email-field"
              type="number"
              min={1}
              max={31}
              value={birthDay}
              onChange={e => setBirthDay(Number(e.target.value))}
            />
          </label>
          <label className="email-form-field">
            Birth Year
            <input
              className="email-field"
              type="number"
              min={1940}
              max={2007}
              value={birthYear}
              onChange={e => setBirthYear(Number(e.target.value))}
            />
          </label>
        </div>

        <label className="email-form-field">
          IMAP Verification Inbox
          <select
            className="email-field"
            value={imapAccountId}
            onChange={e => setImapAccountId(e.target.value)}
          >
            <option value="">None / Manual verification</option>
            {accounts?.map(acc => (
              <option key={acc.id} value={acc.id}>
                {acc.email} ({acc.provider || 'IMAP'})
              </option>
            ))}
          </select>
        </label>

        <label className="email-form-field">
          Assigned Proxy
          <input
            className="email-field font-mono text-xs"
            type="text"
            value={proxy}
            placeholder="host:port:user:pass or host:port"
            onChange={e => setProxy(e.target.value)}
          />
        </label>

        <label className="email-form-field">
          Status
          <select
            className="email-field"
            value={status}
            onChange={e => setStatus(e.target.value as TaskStatus)}
          >
            {statuses.map(st => (
              <option key={st.value} value={st.value}>{st.label}</option>
            ))}
          </select>
        </label>

        {error && <p role="alert" className="email-error text-xs">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="submit" className="email-control email-primary">Save changes</button>
        </div>
      </form>
    </EmailDialog>
  );
}

function BulkImapDialog({
  selectedCount,
  accounts,
  onApply,
  onClose
}: {
  selectedCount: number;
  accounts?: EmailAccount[];
  onApply: (imapAccountId: string, imapEmail?: string) => void;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState('');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const targetAccount = accounts?.find(a => a.id === selectedId);
    onApply(selectedId, targetAccount?.email);
  }

  return (
    <EmailDialog title="Assign IMAP Verification Inbox" onClose={onClose}>
      <form className="space-y-3" onSubmit={handleSubmit}>
        <p className="email-muted text-xs">
          Select an IMAP connected inbox to assign to the <strong>{selectedCount}</strong> selected account {selectedCount === 1 ? 'task' : 'tasks'}. The automated registration runner will check this inbox for Microsoft verification codes.
        </p>

        <label className="email-form-field">
          Connected IMAP Inbox
          <select
            className="email-field"
            value={selectedId}
            onChange={e => setSelectedId(e.target.value)}
          >
            <option value="">None / Manual verification</option>
            {accounts?.map(acc => (
              <option key={acc.id} value={acc.id}>
                {acc.email} ({acc.provider || 'IMAP'})
              </option>
            ))}
          </select>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="submit" className="email-control email-primary">
            Apply to {selectedCount} {selectedCount === 1 ? 'task' : 'tasks'}
          </button>
        </div>
      </form>
    </EmailDialog>
  );
}

function SaveToSavedEmailsDialog({
  selectedTasks,
  defaultGroupName,
  onClose,
  onSaved
}: {
  selectedTasks: Task[];
  defaultGroupName?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { savedLists, addSavedList, updateSavedList, showToast } = useProfileStore();
  const savedEmailGroups = emailLists(savedLists);
  const [mode, setMode] = useState<'existing' | 'new'>(savedEmailGroups.length > 0 ? 'existing' : 'new');
  const [targetListId, setTargetListId] = useState<string>(savedEmailGroups[0]?.id ?? '');
  const [newGroupName, setNewGroupName] = useState<string>(defaultGroupName || '');
  const [includePasswords, setIncludePasswords] = useState<boolean>(
    selectedTasks.some(t => Boolean(t.password?.trim()))
  );
  const [error, setError] = useState('');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    const accountsToAdd = uniqueAccounts(
      selectedTasks.map(t => ({
        email: t.email.trim(),
        ...(includePasswords && t.password?.trim() ? { password: t.password.trim() } : {})
      }))
    );

    if (!accountsToAdd.length) {
      setError('No valid email accounts selected.');
      return;
    }

    if (mode === 'existing') {
      const targetList = savedEmailGroups.find(l => l.id === targetListId);
      if (!targetList) {
        setError('Please select an existing saved email group.');
        return;
      }
      const existing = listAccounts(targetList);
      const merged = uniqueAccounts([...existing, ...accountsToAdd]);
      updateSavedList(targetList.id, { items: merged.map(formatAccount) });
      const msg = `Added ${accountsToAdd.length} ${accountsToAdd.length === 1 ? 'account' : 'accounts'} to "${targetList.name}" in Saved Library.`;
      showToast(msg);
      onSaved(msg);
      return;
    }

    const cleanName = newGroupName.trim();
    if (!cleanName) {
      setError('Enter a name for the new saved email group.');
      return;
    }
    if (savedEmailGroups.some(l => l.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      setError(`A saved email group named "${cleanName}" already exists. Choose "Add to existing group" or use a different name.`);
      return;
    }

    addSavedList({
      name: cleanName,
      type: 'email',
      items: accountsToAdd.map(formatAccount)
    });
    const msg = `Created saved email group "${cleanName}" with ${accountsToAdd.length} ${accountsToAdd.length === 1 ? 'account' : 'accounts'}.`;
    showToast(msg);
    onSaved(msg);
  }

  return (
    <EmailDialog title="Add to Saved Emails" onClose={onClose}>
      <form className="space-y-3" onSubmit={handleSubmit}>
        <p className="email-muted text-xs">
          Save <strong>{selectedTasks.length}</strong> selected {selectedTasks.length === 1 ? 'account' : 'accounts'} to your app Saved Library so you can reuse them when generating profiles.
        </p>

        <div className="email-task-modes" role="group" aria-label="Destination group">
          <button
            type="button"
            className="email-control"
            disabled={savedEmailGroups.length === 0}
            aria-pressed={mode === 'existing'}
            onClick={() => { setError(''); setMode('existing'); }}
          >
            Existing group ({savedEmailGroups.length})
          </button>
          <button
            type="button"
            className="email-control"
            aria-pressed={mode === 'new'}
            onClick={() => { setError(''); setMode('new'); }}
          >
            Create new group
          </button>
        </div>

        {mode === 'existing' ? (
          <label className="email-form-field">
            Saved Email Group
            <select
              className="email-field"
              value={targetListId}
              onChange={e => setTargetListId(e.target.value)}
            >
              {savedEmailGroups.map(list => (
                <option key={list.id} value={list.id}>
                  {list.name} ({list.items.length} {list.items.length === 1 ? 'email' : 'emails'})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="email-form-field">
            New Group Name
            <input
              className="email-field"
              type="text"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              placeholder="e.g. Outlook Batch 1"
              maxLength={60}
              required
              autoFocus
            />
          </label>
        )}

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
          <input
            type="checkbox"
            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
            checked={includePasswords}
            onChange={e => setIncludePasswords(e.target.checked)}
          />
          <span>Include passwords (<code className="font-mono">email:password</code> format)</span>
        </label>

        {error && <p role="alert" className="email-error text-xs">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="submit" className="email-control email-primary">
            Save to Library
          </button>
        </div>
      </form>
    </EmailDialog>
  );
}

function redactProxyForLogs(proxy?: string): string {
  if (!proxy) return 'Direct (no proxy)';
  const parts = proxy.trim().split(':');
  if (parts.length >= 4) {
    return `${parts[0]}:${parts[1]}:<redacted>`;
  }
  return proxy.trim();
}

function formatLogTimestamp(iso: string): string {
  try {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) return timeFormat.format(dt);
  } catch {
    // ignore
  }
  return iso;
}

function stageColorClass(stage: string): string {
  const s = stage.toLowerCase();
  if (s === 'completed' || s === 'account_created' || s === 'test_email_sent' || s === 'captcha_cleared' || s === 'code_found' || s === 'inbox_ready' || s === 'proxy_ok') {
    return 'text-emerald-600 dark:text-emerald-400';
  }
  if (s === 'failed' || s === 'blocked' || s === 'stderr' || s === 'error' || s === 'code_error' || s === 'imap_error') {
    return 'text-red-600 dark:text-red-400';
  }
  if (s.includes('warn') || s.includes('skip') || s.includes('manual') || s.includes('retry') || s.includes('captcha')) {
    return 'text-amber-600 dark:text-amber-400';
  }
  return 'text-violet-600 dark:text-violet-400';
}

function TaskLogsDialog({
  task,
  proxies,
  liveLogs,
  isRunning,
  onClose
}: {
  task: Task;
  proxies?: ProxySettings;
  liveLogs?: TaskLogEntry[];
  isRunning: boolean;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  const logs = liveLogs && liveLogs.length > 0 ? liveLogs : (task.lastLogs ?? []);
  const proxyGroup = proxyGroupDisplay(task, proxies);

  useEffect(() => {
    if (isRunning) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs.length, isRunning]);

  function buildCopyableReport(): string {
    const lines = [
      '=== Habibi Cart Account Creation Logs ===',
      `Platform: ${detectAppPlatformLabel()}`,
      `Account: ${task.email}`,
      `Name: ${[task.firstName, task.lastName].filter(Boolean).join(' ') || 'N/A'}`,
      `Backup Email: ${task.backupEmail || 'N/A'}`,
      `IMAP Inbox: ${task.imapEmail || 'None (Manual)'}`,
      `Proxy: ${redactProxyForLogs(task.proxy)}`,
      `Status: ${isRunning ? 'running' : task.status}`,
      `Exported: ${new Date().toISOString()}`,
      '',
      '--- Step-by-Step Logs ---',
      ...(logs.length > 0
        ? logs.map(entry => `[${entry.timestamp}] [${entry.stage}] ${entry.message}`)
        : ['(No logs recorded for this task yet.)'])
    ];
    return lines.join('\n');
  }

  async function handleCopyLogs() {
    try {
      await navigator.clipboard.writeText(buildCopyableReport());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  }

  function handleDownloadLogs() {
    downloadTaskLogsFile(buildCopyableReport(), 'Outlook Email', task.email);
  }

  return (
    <EmailDialog
      title={`Task Logs — ${task.email}`}
      onClose={onClose}
      className="w-[min(52rem,calc(100%-2rem))]"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
            <span className="email-badge capitalize" data-tone={isRunning ? 'active' : task.status === 'completed' ? 'positive' : task.status === 'failed' ? 'danger' : 'warning'}>
              {isRunning ? 'Running' : task.status}
            </span>
            <span>{logs.length} {logs.length === 1 ? 'entry' : 'entries'}</span>
            {task.imapEmail && <span>· IMAP: {task.imapEmail}</span>}
            <span>· Proxy Group: {proxyGroup || 'Direct'}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="email-control text-xs flex items-center gap-1.5"
              onClick={handleDownloadLogs}
            >
              <Download size={14} aria-hidden="true" />
              <span>Download .txt</span>
            </button>
            <button
              type="button"
              className="email-control email-primary text-xs flex items-center gap-1.5"
              onClick={() => void handleCopyLogs()}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copied ? 'Copied logs!' : 'Copy logs'}</span>
            </button>
          </div>
        </div>

        <div
          className="max-h-[420px] overflow-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-100 p-3 font-mono text-[11px] leading-relaxed space-y-1"
          role="log"
          aria-live="polite"
        >
          {logs.length === 0 ? (
            <div className="text-slate-400 italic py-4 text-center">
              No execution logs recorded for this task yet. Start the task to see live step-by-step logs.
            </div>
          ) : (
            logs.map((entry, idx) => (
              <div key={`${entry.timestamp}-${idx}`} className="flex items-start gap-2 break-words">
                <span className="text-slate-500 flex-none select-none">{formatLogTimestamp(entry.timestamp)}</span>
                <span className={`font-semibold flex-none min-w-[115px] ${stageColorClass(entry.stage)}`}>
                  [{entry.stage}]
                </span>
                <span className="text-slate-100 whitespace-pre-wrap break-all">{entry.message}</span>
              </div>
            ))
          )}
          <div ref={logEndRef} />
        </div>

        <p className="email-muted text-[11px]">
          Passwords and proxy credentials are automatically excluded from copied and downloaded logs so you can safely share them for troubleshooting.
        </p>

        <div className="flex justify-end pt-1">
          <button type="button" className="email-control" onClick={onClose}>Close</button>
        </div>
      </div>
    </EmailDialog>
  );
}

function AssignToAccountDialog({
  selectedTasks,
  accountQueue,
  onAssign,
  onClose
}: {
  selectedTasks: Task[];
  accountQueue?: AccountCreationQueueState;
  onAssign: (
    retailer: RetailerId,
    target: { existingGroupId?: string; newGroupName?: string },
    runNow: boolean
  ) => void;
  onClose: () => void;
}) {
  const [retailer, setRetailer] = useState<RetailerId>('target');
  const retailerLabel = RETAILERS.find(r => r.id === retailer)?.name ?? retailer;
  const existingGroups = (accountQueue?.groups ?? []).filter(g => g.retailer === retailer);
  const [groupMode, setGroupMode] = useState<'existing' | 'new'>(existingGroups.length > 0 ? 'existing' : 'new');
  const [targetGroupId, setTargetGroupId] = useState<string>(existingGroups[0]?.id ?? '');
  const [newGroupName, setNewGroupName] = useState<string>(() => {
    const d = new Date();
    return `Target ${d.getMonth() + 1}/${d.getDate()}`;
  });
  const [error, setError] = useState('');

  function selectRetailer(nextRetailer: RetailerId) {
    setRetailer(nextRetailer);
    setError('');
    const nextGroups = (accountQueue?.groups ?? []).filter(g => g.retailer === nextRetailer);
    setGroupMode(nextGroups.length > 0 ? 'existing' : 'new');
    setTargetGroupId(nextGroups[0]?.id ?? '');
    const d = new Date();
    const nextLabel = RETAILERS.find(r => r.id === nextRetailer)?.name ?? nextRetailer;
    setNewGroupName(`${nextLabel} ${d.getMonth() + 1}/${d.getDate()}`);
  }

  function submit(runNow: boolean) {
    setError('');
    if (groupMode === 'existing') {
      if (!targetGroupId) {
        setError(`Select an existing ${retailerLabel} group or create a new one.`);
        return;
      }
      onAssign(retailer, { existingGroupId: targetGroupId }, runNow);
      return;
    }
    const clean = newGroupName.trim();
    if (!clean) {
      setError(`Enter a name for the new ${retailerLabel} group.`);
      return;
    }
    if (existingGroups.some(g => g.name.toLowerCase() === clean.toLowerCase())) {
      setError(`A ${retailerLabel} group named "${clean}" already exists.`);
      return;
    }
    onAssign(retailer, { newGroupName: clean }, runNow);
  }

  return (
    <EmailDialog title="Add to Create Accounts" onClose={onClose}>
      <div className="space-y-3">
        <p className="email-muted text-xs">
          Add <strong>{selectedTasks.length}</strong> {selectedTasks.length === 1 ? 'email' : 'emails'} to a retailer account creation group (carrying over password, name, birthday, and existing proxies).
        </p>

        <div className="email-form-field">
          <span>Retailer</span>
          <div className="assign-retailer-grid" role="group" aria-label="Select retailer">
            {RETAILERS.map(r => (
              <button
                key={r.id}
                type="button"
                disabled={!r.enabled}
                className="assign-retailer-card"
                aria-pressed={retailer === r.id}
                onClick={() => r.enabled && selectRetailer(r.id)}
                style={r.enabled ? undefined : { opacity: 0.5 }}
              >
                <RetailerBrandIcon retailer={r.id} size={20} />
                <span>{r.name}</span>
                {!r.enabled && <span className="email-muted text-[10px]">(Soon)</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="email-task-modes" role="group" aria-label={`${retailerLabel} group mode`}>
          <button
            type="button"
            className="email-control"
            disabled={existingGroups.length === 0}
            aria-pressed={groupMode === 'existing'}
            onClick={() => { setError(''); setGroupMode('existing'); }}
          >
            Existing group ({existingGroups.length})
          </button>
          <button
            type="button"
            className="email-control"
            aria-pressed={groupMode === 'new'}
            onClick={() => { setError(''); setGroupMode('new'); }}
          >
            New {retailerLabel} group
          </button>
        </div>

        {groupMode === 'existing' ? (
          <label className="email-form-field">
            {retailerLabel} Group
            <select
              className="email-field"
              value={targetGroupId}
              onChange={e => setTargetGroupId(e.target.value)}
            >
              {existingGroups.map(g => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.tasks.length} accounts)
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="email-form-field">
            New {retailerLabel} Group Name
            <input
              className="email-field"
              type="text"
              value={newGroupName}
              onChange={e => setNewGroupName(e.target.value)}
              maxLength={60}
              autoFocus
            />
          </label>
        )}

        {error && <p role="alert" className="email-error text-xs">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="button" className="email-control" onClick={() => submit(false)}>
            Assign to Group
          </button>
          <button type="button" className="email-control email-primary" onClick={() => submit(true)}>
            Assign &amp; Run Now
          </button>
        </div>
      </div>
    </EmailDialog>
  );
}

function TaskConnectionsDialog({
  task,
  account,
  retailerEntries,
  connecting,
  onConnectEmail,
  onOpenInbox,
  onOpenAccountGroup,
  onRunAccountTask,
  onClose
}: {
  task: Task;
  account?: EmailAccount;
  retailerEntries: AssignedRetailerEntry[];
  connecting: boolean;
  onConnectEmail?: () => void;
  onOpenInbox?: () => void;
  onOpenAccountGroup?: (groupId: string) => void;
  onRunAccountTask?: (accountTaskId: string) => void;
  onClose: () => void;
}) {
  const emailState = connecting
    ? 'Connecting to Habibi Cart…'
    : account?.connected
      ? 'Email connected'
      : account
        ? 'Email added, connection required'
        : 'Email not connected';

  return (
    <EmailDialog title={`Connections — ${task.email}`} onClose={onClose}>
      <div className="space-y-4">
        <section className="email-info-card" aria-label="Habibi Cart email connection">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-semibold">
                <Link2 size={15} className={account?.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'} aria-hidden="true" />
                <span>{emailState}</span>
              </div>
              <p className="email-muted text-xs mt-1">
                {account?.connected
                  ? 'Habibi Cart can read this mailbox in Inboxes.'
                  : 'Connect this mailbox before Habibi Cart can read its messages.'}
              </p>
            </div>
            {account?.connected && onOpenInbox ? (
              <button type="button" className="email-control text-xs flex-none" onClick={onOpenInbox}>Open inbox</button>
            ) : onConnectEmail ? (
              <button type="button" className="email-control email-primary text-xs flex-none" disabled={connecting} onClick={onConnectEmail}>
                {connecting ? 'Connecting…' : 'Connect email'}
              </button>
            ) : null}
          </div>
        </section>

        <section aria-label="Retailer account connections">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h3 className="font-semibold text-sm">Retailer accounts</h3>
            <span className="email-muted text-xs">
              {retailerEntries.filter(entry => entry.accountTask.status === 'completed').length} connected
            </span>
          </div>
          {retailerEntries.length ? (
            <div className="space-y-2">
              {retailerEntries.map(({ group, accountTask, label }) => (
                <div key={accountTask.id} className="email-info-card flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <ShoppingBag size={14} className={accountTask.status === 'completed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'} aria-hidden="true" />
                      <strong>{label}</strong>
                      <span className="email-badge" data-tone={accountTask.status === 'completed' ? 'positive' : accountTask.status === 'failed' ? 'danger' : 'warning'}>
                        {accountTask.status === 'completed' ? 'Connected' : accountTask.status === 'failed' ? 'Failed' : 'Pending'}
                      </span>
                    </div>
                    <p className="email-muted text-xs mt-1">Group: {group.name}</p>
                  </div>
                  <div className="flex items-center gap-2 flex-none">
                    {accountTask.status !== 'completed' && onRunAccountTask && (
                      <button type="button" className="email-control text-xs" onClick={() => onRunAccountTask(accountTask.id)}>Run</button>
                    )}
                    {onOpenAccountGroup && (
                      <button type="button" className="email-control text-xs" onClick={() => onOpenAccountGroup(group.id)}>Open group</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="email-empty py-5">
              <ShoppingBag size={20} aria-hidden="true" />
              <p>No retailer accounts are assigned to this email yet.</p>
            </div>
          )}
        </section>
      </div>
    </EmailDialog>
  );
}

export function EmailCreationQueue({
  queue,
  onQueueChange,
  addingTask,
  onCloseTask,
  proxies,
  accounts,
  onConnectEmail,
  onConnectTasks,
  onOpenInbox,
  onShowAccount,
  connectingAccountIds,
  connectionErrors,
  connectionWaits,
  accountQueue,
  onAssignToAccount,
  onRunAccountTask,
  onOpenAccountGroup,
  onActiveStateChange
}: {
  queue: CreationQueue;
  onQueueChange: (queue: CreationQueue) => void;
  addingTask: boolean;
  onCloseTask: () => void;
  proxies?: ProxySettings;
  accounts?: EmailAccount[];
  onConnectEmail?: () => void;
  onConnectTasks?: (tasks: Task[]) => Promise<void> | void;
  onOpenInbox?: (account: EmailAccount) => void;
  onShowAccount?: (account: EmailAccount) => void;
  connectingAccountIds?: string[];
  connectionErrors?: Record<string, string>;
  connectionWaits?: Record<string, string>;
  accountQueue?: AccountCreationQueueState;
  onAssignToAccount?: (
    tasks: Task[],
    retailer: RetailerId,
    target: { existingGroupId?: string; newGroupName?: string },
    runNow: boolean
  ) => void;
  onRunAccountTask?: (accountTaskId: string) => void;
  onOpenAccountGroup?: (groupId: string) => void;
  onActiveStateChange?: (state: { runningCount: number; queuedCount: number }) => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<TaskStatus | 'all'>('all');
  const [taskSearch, setTaskSearch] = useState('');
  const [sortMode, setSortMode] = useState<CreationTaskSortMode>(() => readInitialCreationTaskSort(sortStorageKey));
  const [newGroup, setNewGroup] = useState(false);
  const [renamingGroupId, setRenamingGroupId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [taskMode, setTaskMode] = useState<'single' | 'batch'>('batch');
  const [error, setError] = useState('');
  const [viewingTask, setViewingTask] = useState<Task | null>(null);
  const [viewingLogsTaskId, setViewingLogsTaskId] = useState<string>('');
  const [viewingConnectionsTaskId, setViewingConnectionsTaskId] = useState<string>('');
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
  const [bulkImapOpen, setBulkImapOpen] = useState(false);
  const [saveToLibraryTasks, setSaveToLibraryTasks] = useState<Task[] | null>(null);
  const [movingTasks, setMovingTasks] = useState<Task[] | null>(null);
  const [assigningTasks, setAssigningTasks] = useState<Task[] | null>(null);
  const [runningTaskId, setRunningTaskId] = useState<string>('');
  const showToast = useProfileStore(s => s.showToast);
  const [retryingTaskId, setRetryingTaskId] = useState<string>('');
  const [queuedTaskIds, setQueuedTaskIds] = useState<string[]>([]);
  const [isQueueActive, setIsQueueActive] = useState(false);
  const [staggerSeconds, setStaggerSeconds] = useState<number>(readInitialStaggerSeconds);
  const [hideBrowser, setHideBrowser] = useState<boolean>(readInitialHideBrowser);
  const [staggerCountdown, setStaggerCountdown] = useState<number>(0);
  const [nextQueuedTaskId, setNextQueuedTaskId] = useState<string>('');
  const onActiveStateChangeRef = useRef(onActiveStateChange);
  onActiveStateChangeRef.current = onActiveStateChange;

  useEffect(() => {
    const runningCount = runningTaskId || retryingTaskId ? 1 : 0;
    const queuedCount = queuedTaskIds.length + (nextQueuedTaskId ? 1 : 0);
    onActiveStateChangeRef.current?.({ runningCount, queuedCount });
  }, [runningTaskId, retryingTaskId, queuedTaskIds.length, nextQueuedTaskId, isQueueActive, staggerCountdown]);

  useEffect(() => () => {
    onActiveStateChangeRef.current?.({ runningCount: 0, queuedCount: 0 });
  }, []);
  const [taskStatusMessages, setTaskStatusMessages] = useState<Record<string, string>>({});
  const [taskStatusStages, setTaskStatusStages] = useState<Record<string, string>>({});
  const [taskLogs, setTaskLogs] = useState<Record<string, TaskLogEntry[]>>({});
  const menu = useContextMenu();
  const hasConnectedEmail = (accounts ?? []).some(acc => acc.connected);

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
  const stopRequestedRef = useRef(false);

  const group = queue.groups.find(item => item.id === selectedId) ?? queue.groups[0];
  const status = selectedStatus === 'all'
    ? { value: 'all' as const, label: 'All', tone: 'neutral' as const }
    : statuses.find(item => item.value === selectedStatus)!;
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
  const viewingLogsTask = viewingLogsTaskId
    ? allTasks.find(t => t.id === viewingLogsTaskId) ?? null
    : null;
  const viewingConnectionsTask = viewingConnectionsTaskId
    ? allTasks.find(t => t.id === viewingConnectionsTaskId) ?? null
    : null;
  const date = new Date();
  const defaultName = 'Outlook ' + (date.getMonth() + 1) + '/' + date.getDate();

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

  function retailerEntriesFor(task: Task): AssignedRetailerEntry[] {
    return (accountQueue?.groups ?? []).flatMap(targetGroup => {
      const matched = targetGroup.tasks.find(accountTask => accountTask.email.toLowerCase() === task.email.toLowerCase());
      if (!matched) return [];
      const label = RETAILERS.find(retailer => retailer.id === targetGroup.retailer)?.name ?? targetGroup.retailer;
      return [{ group: targetGroup, accountTask: matched, label }];
    });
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

  useEffect(() => {
    return () => {
      if (staggerIntervalRef.current !== null) {
        clearInterval(staggerIntervalRef.current);
        staggerIntervalRef.current = null;
      }
      if (retryTimeoutRef.current !== null) {
        clearTimeout(retryTimeoutRef.current);
        retryTimeoutRef.current = null;
      }
    };
  }, []);

  function updateTaskInQueue(taskId: string, updater: (task: Task) => Task) {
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
    try {
      localStorage.setItem(storageKey, JSON.stringify(nextGroups));
      queueRef.current = { groups: nextGroups, error: '' };
      onQueueChangeRef.current({ groups: nextGroups, error: '' });
    } catch {
      // ignore storage quota errors
    }
  }

  function appendTaskLog(taskId: string, entry: TaskLogEntry) {
    const prevLogs = taskLogsRef.current[taskId] ?? [];
    const nextLogs = [...prevLogs, entry].slice(-maxStoredTaskLogs);
    taskLogsRef.current = { ...taskLogsRef.current, [taskId]: nextLogs };
    setTaskLogs(prev => ({ ...prev, [taskId]: nextLogs }));
    return nextLogs;
  }

  const recentRotatedProxiesRef = useRef<string[]>([]);

  function rememberRotatedProxy(proxy?: string) {
    const clean = proxy?.trim();
    if (!clean) return;
    recentRotatedProxiesRef.current = [...recentRotatedProxiesRef.current.filter(p => p !== clean), clean].slice(-200);
  }

  async function resolveRotatedProxy(task: Task, tried: string[]): Promise<{
    nextProxy?: string;
    resolvedGroupId?: string;
    rotated: boolean;
  }> {
    if (task.proxy) rememberRotatedProxy(task.proxy);
    const result = await resolveSharedRotatedProxy(task, tried, proxiesRef.current, recentRotatedProxiesRef.current);
    if (result.nextProxy) rememberRotatedProxy(result.nextProxy);
    return result;
  }

  async function handleRotateTaskProxy(task: Task) {
    const tried = task.proxy ? [task.proxy] : [];
    const { nextProxy, resolvedGroupId, rotated } = await resolveRotatedProxy(task, tried);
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

  async function launchSingleTask(targetTask: Task, options?: { isRetry?: boolean; attempt?: number }) {
    if (!hasConnectedEmail) {
      setError('Connect an email account first before creating Outlook emails.');
      return;
    }
    if (runningTaskIdRef.current) {
      setError('Another email creation task is already running. Only one task can run at a time.');
      return;
    }

    const attempt = options?.attempt ?? 1;
    const isRetry = Boolean(options?.isRetry);
    if (!isRetry) {
      attemptCountRef.current[targetTask.id] = 1;
      triedProxiesRef.current[targetTask.id] = targetTask.proxy ? [targetTask.proxy] : [];
    } else {
      attemptCountRef.current[targetTask.id] = attempt;
    }

    stopRequestedRef.current = false;
    runningTaskIdRef.current = targetTask.id;
    setRunningTaskId(targetTask.id);
    const startEntry: TaskLogEntry = {
      timestamp: new Date().toISOString(),
      stage: 'init',
      message: isRetry
        ? `Attempt ${attempt}/${maxTaskAttempts}: Launching signup automation for ${targetTask.email}...`
        : `Launching signup automation for ${targetTask.email} (Attempt ${attempt}/${maxTaskAttempts})...`
    };
    if (isRetry) {
      appendTaskLog(targetTask.id, startEntry);
    } else {
      taskLogsRef.current = { ...taskLogsRef.current, [targetTask.id]: [startEntry] };
      setTaskLogs(prev => ({ ...prev, [targetTask.id]: [startEntry] }));
    }
    setTaskStatusMessages(prev => ({ ...prev, [targetTask.id]: 'Opening Browser' }));
    setError('');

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
        task: { ...targetTask, headless: hideBrowserRef.current }
      });
      if (res.error) {
        setError(res.error);
        runningTaskIdRef.current = '';
        setRunningTaskId('');
        if (isQueueActiveRef.current && !stopRequestedRef.current) {
          scheduleNextInQueue();
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Could not launch task automation.');
      runningTaskIdRef.current = '';
      setRunningTaskId('');
      if (isQueueActiveRef.current && !stopRequestedRef.current) {
        scheduleNextInQueue();
      }
    }
  }

  function scheduleNextInQueue() {
    clearStaggerTimer();
    if (!isQueueActiveRef.current || stopRequestedRef.current) return;

    const existingTasksById = new Map(queueRef.current.groups.flatMap(g => g.tasks).map(t => [t.id, t]));
    const remainingIds = queuedTaskIdsRef.current.filter(id => {
      const t = existingTasksById.get(id);
      return Boolean(t && t.status !== 'completed');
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

  function startBatchQueue(tasksToRun: Task[]) {
    if (!hasConnectedEmail) {
      setError('Connect an email account first before creating Outlook emails.');
      return;
    }
    const runnable = tasksToRun.filter(t => t.status !== 'completed');
    if (!runnable.length) return;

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
      if (runningTaskIdRef.current === taskId) {
        runningTaskIdRef.current = '';
      }
      setRunningTaskId(curr => (curr === taskId ? '' : curr));
      return;
    }

    const currentAttempt = attemptCountRef.current[taskId] ?? 1;
    const task = queueRef.current.groups.flatMap(g => g.tasks).find(t => t.id === taskId);
    const terminal = isTerminalTaskFailure(reason) || isTerminalFailureCode(failureCode);

    if (task && !terminal && currentAttempt < maxTaskAttempts) {
      const nextAttempt = currentAttempt + 1;
      attemptCountRef.current[taskId] = nextAttempt;
      retryingTaskIdRef.current = taskId;
      setRetryingTaskId(taskId);
      const cooldownMs = retryCooldownForFailure(failureCode, currentAttempt, retryCooldownMs);
      // CAPTCHA / OTP / SMS failures are not network problems, so keep the same proxy
      // instead of burning another exit IP on a captcha that was already solvable.
      const rotateProxy = shouldRotateProxyForFailure(failureCode);

      const tried = triedProxiesRef.current[taskId] ?? (task.proxy ? [task.proxy] : []);
      const { nextProxy, resolvedGroupId, rotated } = rotateProxy
        ? await resolveRotatedProxy(task, tried)
        : { nextProxy: undefined as string | undefined, resolvedGroupId: '', rotated: false };

      if (stopRequestedRef.current) {
        clearRetryTimer();
        if (runningTaskIdRef.current === taskId) runningTaskIdRef.current = '';
        setRunningTaskId(curr => (curr === taskId ? '' : curr));
        return;
      }

      if (nextProxy) {
        triedProxiesRef.current[taskId] = [...tried, nextProxy];
      }

      const updatedTask: Task = {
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
      const retryEntry: TaskLogEntry = {
        timestamp: new Date().toISOString(),
        stage: 'retry',
        message: `Attempt ${currentAttempt}/${maxTaskAttempts} failed (${reason || 'Error'}). Closed browser${proxyNote}. Retrying in ${Math.round(cooldownMs / 1000)}s (Attempt ${nextAttempt}/${maxTaskAttempts})...`
      };
      appendTaskLog(taskId, retryEntry);
      setTaskStatusMessages(prev => ({
        ...prev,
        [taskId]: formatRetryTaskStatus({
          nextAttempt,
          maxAttempts: maxTaskAttempts,
          rotateProxy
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

    // All attempts exhausted
    delete attemptCountRef.current[taskId];
    delete triedProxiesRef.current[taskId];
    clearRetryTimer();

    const finalEntry: TaskLogEntry = {
      timestamp: new Date().toISOString(),
      stage: 'failed',
      message: terminal
        ? `Stopped without retrying: ${reason || 'Signup failed'}`
        : `All ${maxTaskAttempts} attempts failed. Last error: ${reason || 'Signup failed'}`
    };
    const finalLogs = appendTaskLog(taskId, finalEntry);

    if (runningTaskIdRef.current === taskId) {
      runningTaskIdRef.current = '';
    }
    setRunningTaskId(curr => (curr === taskId ? '' : curr));
    updateTaskInQueue(taskId, t => ({
      ...t,
      status: 'failed',
      lastStatusMessage: formatTaskOutcomeStatus({
        status: 'failed',
        reason,
        code: failureCode,
        kind: 'email'
      }),
      lastLogs: finalLogs
    }));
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
        showToast('Opened the task browser window.');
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

  // Listen for background signup task progress updates from desktop runner
  useEffect(() => {
    const unsub = window.desktopApp?.outlook?.onSignupProgress?.(progress => {
      if (!progress?.taskId) return;
      const belongsHere = queueRef.current.groups.some(g => g.tasks.some(t => t.id === progress.taskId));
      if (!belongsHere) return;
      const entry: TaskLogEntry = {
        timestamp: progress.timestamp || new Date().toISOString(),
        stage: progress.stage || 'info',
        message: progress.message || ''
      };

      const nextLogs = appendTaskLog(progress.taskId, entry);

      if (progress.status === 'completed') {
        delete attemptCountRef.current[progress.taskId];
        delete triedProxiesRef.current[progress.taskId];
        clearRetryTimer();
        if (runningTaskIdRef.current === progress.taskId) {
          runningTaskIdRef.current = '';
        }
        setRunningTaskId(curr => (curr === progress.taskId ? '' : curr));
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          status: 'completed',
          completedAt: Date.now(),
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'completed', kind: 'email' }),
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
        clearRetryTimer();
        if (runningTaskIdRef.current === progress.taskId) {
          runningTaskIdRef.current = '';
        }
        setRunningTaskId(curr => (curr === progress.taskId ? '' : curr));
        updateTaskInQueue(progress.taskId, t => ({
          ...t,
          lastStatusMessage: formatTaskOutcomeStatus({ status: 'stopped', kind: 'email' }),
          lastLogs: nextLogs
        }));
      } else {
        const liveLabel = formatLiveTaskStage(progress.stage, progress.message, 'email');
        if (liveLabel) {
          setTaskStatusMessages(prev => ({ ...prev, [progress.taskId]: liveLabel }));
          setTaskStatusStages(prev => ({ ...prev, [progress.taskId]: progress.stage || 'info' }));
        }
      }
    });
    return () => unsub?.();
  }, []);

  function save(groups: CreationGroup[]) {
    if (queue.error) {
      setError(queue.error);
      return false;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(groups));
      onQueueChange({ groups, error: '' });
      setError('');
      return true;
    } catch {
      setError('Could not save the creation queue on this computer.');
      return false;
    }
  }

  function closeForm() {
    setError('');
    if (newGroup) setNewGroup(false);
    else onCloseTask();
  }

  function pickGroup(id: string, nextStatus: TaskStatus | 'all' = 'all') {
    setSelectedId(id);
    setSelectedStatus(nextStatus);
    setSelectedTaskIds(new Set());
    setError('');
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
    if (tasks.every(t => selectedTaskIds.has(t.id))) {
      setSelectedTaskIds(new Set());
    } else {
      setSelectedTaskIds(new Set(tasks.map(t => t.id)));
    }
  }

  function bulkDeleteTasks() {
    if (!group || !selectedTaskIds.size) return;
    save(queue.groups.map(item => item.id === group.id
      ? { ...item, tasks: item.tasks.filter(t => !selectedTaskIds.has(t.id)) }
      : item));
    setSelectedTaskIds(new Set());
  }

  function bulkAssignImap(imapAccountId: string, imapEmail?: string) {
    if (!group || !selectedTaskIds.size) return;
    save(queue.groups.map(item => item.id === group.id
      ? {
          ...item,
          tasks: item.tasks.map(t => selectedTaskIds.has(t.id)
            ? { ...t, imapAccountId: imapAccountId || undefined, imapEmail: imapEmail || undefined }
            : t)
        }
      : item));
    setSelectedTaskIds(new Set());
    setBulkImapOpen(false);
  }

  function handleSaveEditedTask(updated: Task) {
    if (!group) return;
    const normalized: Task = {
      ...updated,
      completedAt: updated.status === 'completed' ? (updated.completedAt ?? Date.now()) : undefined
    };
    save(queue.groups.map(item => item.id === group.id
      ? { ...item, tasks: applyTaskUpdateWithCompletionOrder(item.tasks, normalized.id, () => normalized) }
      : item));
    setEditingTask(null);
  }

  function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name || queue.groups.some(item => item.name.toLowerCase() === name.toLowerCase())) {
      setError('Enter a unique group name.');
      return;
    }
    const id = crypto.randomUUID();
    if (save([{ id, name, tasks: [] }, ...queue.groups])) {
      pickGroup(id);
      closeForm();
    }
  }

  function appendTasks(newTasks: Task[], nextStatus: TaskStatus = 'pending') {
    if (!group) return;
    if (!hasConnectedEmail) {
      setError('Connect an email account first before creating Outlook emails.');
      return;
    }
    if (save(queue.groups.map(item => item.id === group.id ? { ...item, tasks: [...newTasks, ...item.tasks] } : item))) {
      pickGroup(group.id, nextStatus);
      closeForm();
    }
  }

  function startRenameGroup(target: CreationGroup) {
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
    if (queue.groups.some(item => item.id !== groupId && item.name.toLowerCase() === cleanName.toLowerCase())) {
      setError('Enter a unique group name.');
      return;
    }
    if (save(queue.groups.map(item => (item.id === groupId ? { ...item, name: cleanName } : item)))) {
      cancelRenameGroup();
      showToast(`Renamed group to "${cleanName}".`);
    }
  }

  function changeStatus(taskId: string, nextStatus: TaskStatus) {
    if (!group) return;
    const now = Date.now();
    save(queue.groups.map(item => item.id === group.id
      ? {
          ...item,
          tasks: applyTaskUpdateWithCompletionOrder(item.tasks, taskId, task => ({
            ...task,
            status: nextStatus,
            completedAt: nextStatus === 'completed'
              ? (task.status === 'completed' ? (task.completedAt ?? now) : now)
              : undefined
          }))
        }
      : item));
  }

  function deleteTask(taskId: string) {
    if (!group) return;
    save(queue.groups.map(item => item.id === group.id
      ? { ...item, tasks: item.tasks.filter(task => task.id !== taskId) }
      : item));
  }

  function handleDeleteGroup(groupId: string) {
    const target = queue.groups.find(item => item.id === groupId);
    if (!target) return;
    const taskCount = target.tasks.length;
    const confirmMessage = taskCount > 0
      ? `Delete group "${target.name}" and all ${taskCount} tasks in it? This cannot be undone.`
      : `Delete group "${target.name}"?`;
    if (!window.confirm(confirmMessage)) return;

    const remaining = queue.groups.filter(item => item.id !== groupId);
    const nextGroups = remaining.length > 0 ? remaining : [createPlaceholderEmailGroup()];
    if (save(nextGroups)) {
      if (renamingGroupId === groupId) cancelRenameGroup();
      if (selectedId === groupId) {
        setSelectedId(nextGroups[0]?.id ?? '');
        setSelectedTaskIds(new Set());
      }
    }
  }

  async function handleStartTask(targetTask: Task) {
    if (runningTaskIdRef.current === targetTask.id) {
      // User clicked running task - stop it and pause/clear active queue
      await handleStopQueue();
      return;
    }

    if (nextQueuedTaskIdRef.current === targetTask.id || queuedTaskIdsRef.current.includes(targetTask.id)) {
      removeTaskFromQueue(targetTask.id);
      return;
    }

    if (runningTaskIdRef.current || nextQueuedTaskIdRef.current) {
      // One task is already running or waiting in stagger: queue this task instead of launching concurrently
      stopRequestedRef.current = false;
      isQueueActiveRef.current = true;
      setIsQueueActive(true);
      const nextQueue = [...queuedTaskIdsRef.current, targetTask.id];
      queuedTaskIdsRef.current = nextQueue;
      setQueuedTaskIds(nextQueue);
      return;
    }

    await launchSingleTask(targetTask);
  }

  return (
    <>
      <div className="email-creation-layout">
        <section className="email-panel" aria-label="Groups">
          <div className="email-panel-heading">
            <h2>Groups</h2>
            <button
              type="button"
              className="email-control email-icon-control"
              aria-label="Add group"
              title="Add group"
              onClick={() => { setError(''); setNewGroup(true); }}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          {queue.error ? (
            <p className="email-notice email-error" role="alert">{queue.error}</p>
          ) : queue.groups.length ? (
            <ul className="email-creation-groups">
              {queue.groups.map(item => (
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
                        aria-label={`Rename group ${item.name}`}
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
                        <span className="truncate"><strong>{item.name}</strong><span className="email-muted">@outlook.com</span></span>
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
                    {statuses.map(entry => {
                      const count = item.tasks.filter(task => task.status === entry.value).length;
                      if (entry.value === 'test' && !count) return null;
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
            </ul>
          ) : (
            <p className="email-empty">Create a group for your email tasks.</p>
          )}
        </section>

        <section className="email-panel" aria-label="Email creation tasks">
          <div className="email-panel-heading">
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <div>
                <div className="flex items-center gap-1.5">
                  <h2>{group?.name ?? 'Email creation tasks'}</h2>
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
                    title="Run the browser hidden in the background while creating accounts"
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
                      aria-label="Stagger delay between tasks"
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
                        disabled={!hasConnectedEmail}
                        title={hasConnectedEmail ? undefined : 'Connect an email account first'}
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
                  const unconnectedCompleted = chosen.filter(t => {
                    if (t.status !== 'completed') return false;
                    const acc = accounts?.find(a => a.email.trim().toLowerCase() === t.email.trim().toLowerCase());
                    return !acc?.connected;
                  });
                  const runnableChosen = chosen.filter(t => t.status !== 'completed');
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
                        {runnableChosen.length > 0 && (
                          <button
                            type="button"
                            disabled={!hasConnectedEmail}
                            title={hasConnectedEmail ? undefined : 'Connect an email account first'}
                            className="email-control email-primary email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                            onClick={() => {
                              startBatchQueue(runnableChosen);
                              setSelectedTaskIds(new Set());
                            }}
                          >
                            <Play size={12} aria-hidden="true" />
                            <span>Run ({runnableChosen.length})</span>
                          </button>
                        )}
                        {onConnectTasks && unconnectedCompleted.length > 0 && (
                          <button
                            type="button"
                            className="email-control email-primary email-control-sm text-xs py-1 px-2.5 flex items-center gap-1"
                            onClick={() => {
                              void onConnectTasks(unconnectedCompleted);
                              setSelectedTaskIds(new Set());
                            }}
                          >
                            <Plus size={13} aria-hidden="true" />
                            <span>Connect Inboxes ({unconnectedCompleted.length})</span>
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
                        {onAssignToAccount && (
                          <button
                            type="button"
                            className="email-control email-control-sm text-xs py-1 px-2.5 flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium"
                            onClick={() => {
                              if (chosen.length) setAssigningTasks(chosen);
                            }}
                          >
                            <ShoppingBag size={13} aria-hidden="true" />
                            <span>Add to Create Accounts</span>
                          </button>
                        )}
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
                  <div className="account-status-tabs" role="tablist" aria-label="Filter email tasks by status">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selectedStatus === 'all'}
                      onClick={() => { setSelectedStatus('all'); setSelectedTaskIds(new Set()); }}
                    >
                      All<span>{group.tasks.length.toLocaleString()}</span>
                    </button>
                    {(['pending', 'completed', 'failed', 'test'] as TaskStatus[]).map(value => {
                      const entry = statuses.find(item => item.value === value);
                      if (!entry) return null;
                      const count = group.tasks.filter(task => task.status === entry.value).length;
                      if (entry.value === 'test' && !count) return null;
                      return (
                        <button
                          key={entry.value}
                          type="button"
                          role="tab"
                          aria-selected={selectedStatus === entry.value}
                          onClick={() => { setSelectedStatus(entry.value); setSelectedTaskIds(new Set()); }}
                        >
                          {entry.label}<span>{count.toLocaleString()}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="account-queue-tools">
                    <select
                      aria-label="Sort email tasks by"
                      className="email-field account-task-sort"
                      value={sortMode}
                      onChange={event => {
                        const next = event.target.value as CreationTaskSortMode;
                        setSortMode(next);
                        saveCreationTaskSort(sortStorageKey, next);
                      }}
                    >
                      {CREATION_TASK_SORT_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                    <label className="email-search account-task-search">
                      <Search size={15} aria-hidden="true" />
                      <input
                        className="email-field"
                        type="search"
                        aria-label="Search email tasks"
                        placeholder="Search tasks"
                        value={taskSearch}
                        onChange={event => setTaskSearch(event.target.value)}
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
          )}
          {!hasConnectedEmail && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 mx-3 mt-3 mb-1 rounded-xl border border-violet-200 dark:border-violet-800/70 bg-violet-50/90 dark:bg-violet-950/30 text-xs"
              role="status"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <Link2 size={16} className="text-violet-600 dark:text-violet-400 flex-none mt-0.5" aria-hidden="true" />
                <div>
                  <strong className="text-slate-900 dark:text-slate-100 block">Connect an email account first</strong>
                  <span className="text-slate-600 dark:text-slate-300">
                    Connect at least one email inbox (Gmail, iCloud, or custom IMAP) to receive verification codes before creating Outlook emails.
                  </span>
                </div>
              </div>
              {onConnectEmail && (
                <button
                  type="button"
                  className="email-control email-primary text-xs flex-none"
                  onClick={onConnectEmail}
                >
                  Connect Email
                </button>
              )}
            </div>
          )}
          {(isQueueActive || runningTaskId || staggerCountdown > 0) && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 mx-3 mt-3 mb-1 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/30 text-xs"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center gap-2 min-w-0">
                {staggerCountdown > 0 ? (
                  <>
                    <Clock size={14} className="text-amber-600 dark:text-amber-400 flex-none" aria-hidden="true" />
                    <span className="text-amber-900 dark:text-amber-200 truncate">
                      Stagger wait: starting <strong>{nextQueuedTask?.email ?? 'next task'}</strong> in{' '}
                      <strong>{staggerCountdown}s</strong>
                      {queuedTaskIds.length > 0 ? ` · ${queuedTaskIds.length} more queued` : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <Loader2 size={14} className="animate-spin text-amber-600 dark:text-amber-400 flex-none" aria-hidden="true" />
                    <span className="text-amber-900 dark:text-amber-200 truncate">
                      Running (1 at a time): <strong>{runningTask?.email ?? 'Active task'}</strong>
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
                    <th className="email-col-account">Account</th>
                    <th className="email-col-date">
                      {selectedStatus === 'completed' ? 'Completed' : selectedStatus === 'all' ? 'Date' : 'Added'}
                    </th>
                    <th className="email-col-status">Status</th>
                    <th className="email-col-actions"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map(task => {
                    const matchedAccount = accounts?.find(acc => acc.email.trim().toLowerCase() === task.email.trim().toLowerCase());
                    const isConnectedAccount = Boolean(matchedAccount?.connected);
                    const isConnectingAccount = Boolean(matchedAccount && connectingAccountIds?.includes(matchedAccount.id));
                    const connectionError = matchedAccount && !isConnectedAccount && !isConnectingAccount
                      ? connectionErrors?.[matchedAccount.id]
                      : undefined;
                    const connectionWait = matchedAccount && isConnectingAccount
                      ? connectionWaits?.[matchedAccount.id]
                      : undefined;
                    const isNextInQueue = nextQueuedTaskId === task.id && staggerCountdown > 0;
                    const isQueued = queuedTaskIds.includes(task.id);
                    const proxyGroupLabel = proxyGroupDisplay(task, proxies);
                    const assignedRetailerEntries = retailerEntriesFor(task);
                    const completedRetailerEntries = assignedRetailerEntries.filter(entry => entry.accountTask.status === 'completed');

                    const moveTargets = selectedTaskIds.has(task.id) && selectedTaskIds.size > 1 && group
                      ? group.tasks.filter(t => selectedTaskIds.has(t.id))
                      : [task];
                    const hasActiveMoveTarget = moveTargets.some(
                      t => runningTaskId === t.id || retryingTaskId === t.id || nextQueuedTaskId === t.id || queuedTaskIds.includes(t.id)
                    );

                    const openRowMenu = (event: MouseEvent) => menu.open(event, [
                      ...(task.status === 'completed'
                        ? isConnectedAccount && matchedAccount
                          ? [
                              { label: 'Open inbox', onSelect: () => onOpenInbox?.(matchedAccount) },
                              ...(onShowAccount ? [{ label: 'Show in Connected Accounts', onSelect: () => onShowAccount(matchedAccount) }] : [])
                            ]
                          : [
                              {
                                label: isConnectingAccount ? 'Connecting…' : 'Add & connect to Connected Accounts',
                                disabled: isConnectingAccount,
                                onSelect: () => void onConnectTasks?.([task])
                              }
                            ]
                        : [
                            {
                              label: runningTaskId === task.id
                                ? 'Stop task'
                                : isQueued || isNextInQueue
                                  ? 'Remove from queue'
                                  : runningTaskId || staggerCountdown > 0
                                    ? 'Add to queue'
                                    : 'Start task',
                              disabled: !hasConnectedEmail && runningTaskId !== task.id && !isQueued && !isNextInQueue,
                              onSelect: () => void handleStartTask(task)
                            },
                            ...(runningTaskId === task.id && retryingTaskId !== task.id
                              ? [{ label: 'Show browser', onSelect: () => void handleShowBrowser(task.id) }]
                              : [])
                          ]),
                      ...(onAssignToAccount
                        ? [{
                            label: moveTargets.length > 1
                              ? `Add ${moveTargets.length} selected to Create Accounts...`
                              : 'Add to Create Accounts...',
                            onSelect: () => setAssigningTasks(moveTargets)
                          }]
                        : []),
                      {
                        label: moveTargets.length > 1 ? `Move ${moveTargets.length} selected to group...` : 'Move to group...',
                        disabled: hasActiveMoveTarget,
                        onSelect: () => setMovingTasks(moveTargets)
                      },
                      ...assignedRetailerEntries.flatMap(({ group: rGroup, accountTask: rTask, label }) => [
                        ...(rTask.status !== 'completed' && onRunAccountTask
                          ? [{ label: `Run ${label} Account`, onSelect: () => onRunAccountTask(rTask.id) }]
                          : []),
                        ...(onOpenAccountGroup
                          ? [{ label: `Open ${label} Group (${rGroup.name})`, onSelect: () => onOpenAccountGroup(rGroup.id) }]
                          : [])
                      ]),
                      { label: 'View logs', onSelect: () => setViewingLogsTaskId(task.id) },
                      { label: 'View details', onSelect: () => setViewingTask(task) },
                      { label: 'Edit task', onSelect: () => setEditingTask(task) },
                      ...(task.proxy || task.proxyGroupId
                        ? [{ label: 'Rotate proxy', onSelect: () => void handleRotateTaskProxy(task) }]
                        : []),
                      { label: 'Copy email', onSelect: () => { void navigator.clipboard?.writeText(task.email); showToast('Copied email to clipboard.'); } },
                      ...(task.password ? [
                        { label: 'Copy password', onSelect: () => { void navigator.clipboard?.writeText(task.password!); showToast('Copied password to clipboard.'); } },
                        { label: 'Copy email:password', onSelect: () => { void navigator.clipboard?.writeText(`${task.email}:${task.password}`); showToast('Copied email:password to clipboard.'); } }
                      ] : []),
                      {
                        label: moveTargets.length > 1
                          ? `Add ${moveTargets.length} selected to Saved Emails`
                          : 'Add to Saved Emails',
                        onSelect: () => setSaveToLibraryTasks(moveTargets)
                      },
                      ...(task.status !== 'completed' ? [{ label: 'Mark as Completed', onSelect: () => changeStatus(task.id, 'completed') }] : []),
                      ...(task.status !== 'pending' ? [{ label: 'Mark as Pending', onSelect: () => changeStatus(task.id, 'pending') }] : []),
                      ...(task.status !== 'failed' ? [{ label: 'Mark as Failed', onSelect: () => changeStatus(task.id, 'failed') }] : []),
                      { label: 'Delete task', onSelect: () => deleteTask(task.id) }
                    ]);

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
                        openRowMenu(event);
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
                        {(task.backupEmail || proxyGroupLabel || task.imapEmail) && (
                          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-x-2 gap-y-0.5 flex-wrap mt-0.5">
                            {task.backupEmail && (
                              <span title={`Backup: ${task.backupEmail}`} className="truncate max-w-[280px]">
                                {task.backupEmail}
                              </span>
                            )}
                            {task.backupEmail && proxyGroupLabel && (
                              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                            )}
                            {proxyGroupLabel && (
                              <span className="text-[11px] truncate max-w-[240px]" title={`Proxy Group: ${proxyGroupLabel}`}>
                                Proxy: {proxyGroupLabel}
                              </span>
                            )}
                            {(task.backupEmail || proxyGroupLabel) && task.imapEmail && (
                              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                            )}
                            {task.imapEmail && (
                              <span className="text-violet-600 dark:text-violet-400 font-medium truncate max-w-[220px]" title={`IMAP: ${task.imapEmail}`}>
                                IMAP: {task.imapEmail}
                              </span>
                            )}
                          </div>
                        )}
                        {runningTaskId === task.id && taskStatusMessages[task.id] && (
                          <div className="text-xs text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1.5 mt-1">
                            <Loader2 size={12} className="animate-spin flex-none" />
                            <span className="truncate" title={taskStatusMessages[task.id]}>{taskStatusMessages[task.id]}</span>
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
                        {runningTaskId !== task.id && isConnectingAccount && (
                          <div className="text-xs text-violet-600 dark:text-violet-400 font-medium flex items-center gap-1.5 mt-1">
                            <Loader2 size={12} className="animate-spin flex-none" />
                            <span className="truncate max-w-[460px]" title={connectionWait || 'Connecting to Connected Emails…'}>
                              {connectionWait || 'Connecting to Connected Emails…'}
                            </span>
                            {matchedAccount && onShowAccount && (
                              <button
                                type="button"
                                className="text-[11px] underline flex-none ml-1 cursor-pointer"
                                onClick={() => onShowAccount(matchedAccount)}
                              >
                                View progress
                              </button>
                            )}
                          </div>
                        )}
                        {runningTaskId !== task.id && connectionError && (
                          <div className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1.5 mt-1">
                            <span className="truncate max-w-[460px]" title={connectionError}>{connectionError}</span>
                            {matchedAccount && onShowAccount && (
                              <button
                                type="button"
                                className="text-[11px] text-violet-600 dark:text-violet-400 underline flex-none cursor-pointer"
                                onClick={() => onShowAccount(matchedAccount)}
                              >
                                View account
                              </button>
                            )}
                          </div>
                        )}
                        {runningTaskId !== task.id && (task.status === 'completed' || assignedRetailerEntries.length > 0) && (
                          <div className="email-task-connections" aria-label={`Connections for ${task.email}`}>
                            {task.status === 'completed' && (
                              <button
                                type="button"
                                className="email-connection-chip"
                                data-tone={isConnectedAccount ? 'positive' : isConnectingAccount ? 'active' : 'muted'}
                                disabled={isConnectingAccount}
                                onClick={() => {
                                  if (isConnectedAccount && matchedAccount && onOpenInbox) onOpenInbox(matchedAccount);
                                  else if (!isConnectingAccount) void onConnectTasks?.([task]);
                                }}
                              >
                                {isConnectingAccount ? <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                                  : isConnectedAccount ? <Check size={11} aria-hidden="true" />
                                    : <Plus size={11} aria-hidden="true" />}
                                <span>{isConnectingAccount ? 'Email connecting' : isConnectedAccount ? 'Email connected' : 'Email not connected'}</span>
                              </button>
                            )}
                            {assignedRetailerEntries.length === 1 ? (
                              <button
                                type="button"
                                className="email-connection-chip"
                                data-tone={assignedRetailerEntries[0].accountTask.status === 'completed' ? 'positive' : assignedRetailerEntries[0].accountTask.status === 'failed' ? 'danger' : 'warning'}
                                onClick={() => onOpenAccountGroup?.(assignedRetailerEntries[0].group.id)}
                              >
                                <ShoppingBag size={11} aria-hidden="true" />
                                <span>{assignedRetailerEntries[0].label} {assignedRetailerEntries[0].accountTask.status === 'completed' ? 'connected' : assignedRetailerEntries[0].accountTask.status}</span>
                              </button>
                            ) : assignedRetailerEntries.length > 1 ? (
                              <button
                                type="button"
                                className="email-connection-chip"
                                data-tone={completedRetailerEntries.length === assignedRetailerEntries.length ? 'positive' : 'active'}
                                onClick={() => setViewingConnectionsTaskId(task.id)}
                              >
                                <ShoppingBag size={11} aria-hidden="true" />
                                <span>{completedRetailerEntries.length === assignedRetailerEntries.length
                                  ? `${completedRetailerEntries.length} accounts connected`
                                  : `${completedRetailerEntries.length} of ${assignedRetailerEntries.length} accounts connected`}</span>
                              </button>
                            ) : null}
                            {(assignedRetailerEntries.length === 1 || (assignedRetailerEntries.length === 0 && (isConnectedAccount || matchedAccount))) && (
                              <button
                                type="button"
                                className="email-connection-details"
                                onClick={() => setViewingConnectionsTaskId(task.id)}
                              >
                                Details
                              </button>
                            )}
                          </div>
                        )}
                        {runningTaskId !== task.id && !isConnectingAccount && task.lastStatusMessage && !(task.status === 'completed' && isConnectedAccount) && (() => {
                          const savedSummary = formatSavedTaskStatus(task.status, task.lastStatusMessage, 'email');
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
                            ? `Completed ${dateFormat.format(task.completedAt)} · Added ${dateFormat.format(task.addedAt)}`
                            : `Added ${dateFormat.format(task.addedAt)}`;
                          return (
                            <time dateTime={new Date(displayTs).toISOString()} title={title}>
                              {dateFormat.format(displayTs)}
                            </time>
                          );
                        })()}
                      </td>
                      <td className="email-col-status">
                        {(() => {
                          const taskStatus = statuses.find(item => item.value === task.status) ?? status;
                          return (
                        <span
                          className="email-badge"
                          data-tone={
                            runningTaskId === task.id || isConnectingAccount || isNextInQueue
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
                                  : isConnectingAccount
                                    ? 'Connecting'
                                    : taskStatus.label}
                        </span>
                          );
                        })()}
                      </td>
                      <td className="email-col-actions">
                        <div className="flex items-center justify-end gap-1">
                          {task.status === 'completed' ? (
                            <button
                              type="button"
                              className={`email-quiet email-icon-control ${!isConnectedAccount && !isConnectingAccount ? 'email-connect-action' : ''}`}
                              disabled={isConnectingAccount}
                              title={
                                isConnectingAccount
                                  ? 'Connecting to Connected Emails…'
                                  : isConnectedAccount
                                    ? 'Connected — open inbox'
                                    : 'Add & connect to Connected Emails'
                              }
                              aria-label={
                                (isConnectingAccount
                                  ? 'Connecting'
                                  : isConnectedAccount
                                    ? 'Open inbox'
                                    : 'Add and connect to Connected Emails') + ' for ' + task.email
                              }
                              onClick={() => {
                                if (isConnectingAccount) return;
                                if (isConnectedAccount && matchedAccount && onOpenInbox) {
                                  onOpenInbox(matchedAccount);
                                } else {
                                  void onConnectTasks?.([task]);
                                }
                              }}
                            >
                              {isConnectingAccount ? (
                                <Loader2 size={16} className="animate-spin text-violet-500" />
                              ) : isConnectedAccount ? (
                                <Check size={16} className="text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Plus size={16} className="text-violet-600 hover:text-violet-500 dark:text-violet-400" />
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="email-quiet email-icon-control"
                              disabled={!hasConnectedEmail && runningTaskId !== task.id && !isQueued && !isNextInQueue}
                              title={
                                !hasConnectedEmail && runningTaskId !== task.id
                                  ? 'Connect an email account first'
                                  : runningTaskId === task.id
                                    ? 'Pause task'
                                    : isQueued || isNextInQueue
                                      ? 'Remove from queue'
                                      : runningTaskId || staggerCountdown > 0
                                        ? 'Add to queue'
                                        : 'Start task generation'
                              }
                              aria-label={
                                (runningTaskId === task.id
                                  ? 'Pause task'
                                  : isQueued || isNextInQueue
                                    ? 'Remove from queue'
                                    : runningTaskId || staggerCountdown > 0
                                      ? 'Add to queue'
                                      : 'Start task') + ' for ' + task.email
                              }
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
                            <FileText size={15} aria-hidden="true" className={((taskLogs[task.id]?.length ?? 0) > 0 || (task.lastLogs?.length ?? 0) > 0) ? 'text-violet-600 dark:text-violet-400' : 'opacity-60'} />
                          </button>
                          <button
                            type="button"
                            className="email-quiet email-icon-control"
                            aria-haspopup="menu"
                            aria-label={'Actions for ' + task.email}
                            onClick={openRowMenu}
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
                    ? 'No matching tasks'
                    : selectedStatus === 'all'
                      ? 'No tasks in this group yet.'
                      : 'No ' + status.label.toLowerCase() + ' tasks'
                  : 'Select a creation group to see its tasks.'}
              </p>
            </div>
          )}
        </section>
      </div>

      {menu.menu}

      {viewingTask && (
        <TaskDetailsDialog task={viewingTask} proxies={proxies} onClose={() => setViewingTask(null)} />
      )}

      {viewingLogsTask && (
        <TaskLogsDialog
          task={viewingLogsTask}
          proxies={proxies}
          liveLogs={taskLogs[viewingLogsTask.id]}
          isRunning={runningTaskId === viewingLogsTask.id}
          onClose={() => setViewingLogsTaskId('')}
        />
      )}

      {viewingConnectionsTask && (() => {
        const matchedAccount = accounts?.find(account => account.email.toLowerCase() === viewingConnectionsTask.email.toLowerCase());
        const retailerEntries = retailerEntriesFor(viewingConnectionsTask);
        const connecting = Boolean(matchedAccount && connectingAccountIds?.includes(matchedAccount.id));
        return (
          <TaskConnectionsDialog
            task={viewingConnectionsTask}
            account={matchedAccount}
            retailerEntries={retailerEntries}
            connecting={connecting}
            onConnectEmail={onConnectTasks ? () => void onConnectTasks([viewingConnectionsTask]) : undefined}
            onOpenInbox={matchedAccount?.connected && onOpenInbox ? () => onOpenInbox(matchedAccount) : undefined}
            onOpenAccountGroup={onOpenAccountGroup}
            onRunAccountTask={onRunAccountTask}
            onClose={() => setViewingConnectionsTaskId('')}
          />
        );
      })()}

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
          scopeLabel="email"
          sourceGroupName={group.name}
          otherGroups={queue.groups
            .filter(g => g.id !== group.id)
            .map(g => ({ id: g.id, name: g.name, taskCount: g.tasks.length }))}
          existingGroupNames={queue.groups.map(g => g.name)}
          onMove={target => {
            const result = moveTasksBetweenGroups({
              groups: queue.groups,
              sourceGroupId: group.id,
              taskIds: new Set(movingTasks.map(t => t.id)),
              target,
              createNewGroup: (name, tasks) => ({
                id: crypto.randomUUID(),
                name,
                tasks
              })
            });
            if (!result) return;
            if (save(result.groups)) {
              setMovingTasks(null);
              setSelectedTaskIds(new Set());
              if (result.movedCount === 0 && result.skippedDuplicateCount > 0) {
                showToast(`All selected emails already exist in "${result.destinationGroupName}".`);
              } else {
                const skipNote = result.skippedDuplicateCount > 0
                  ? ` (${result.skippedDuplicateCount} duplicate skipped)`
                  : '';
                showToast(`Moved ${result.movedCount} ${result.movedCount === 1 ? 'email' : 'emails'} to "${result.destinationGroupName}"${skipNote}.`);
              }
            }
          }}
          onClose={() => setMovingTasks(null)}
        />
      )}

      {assigningTasks && assigningTasks.length > 0 && onAssignToAccount && (
        <AssignToAccountDialog
          selectedTasks={assigningTasks}
          accountQueue={accountQueue}
          onClose={() => setAssigningTasks(null)}
          onAssign={(retailer, target, runNow) => {
            onAssignToAccount(assigningTasks, retailer, target, runNow);
            setAssigningTasks(null);
            setSelectedTaskIds(new Set());
          }}
        />
      )}

      {editingTask && (
        <TaskEditDialog
          task={editingTask}
          accounts={accounts}
          onSave={handleSaveEditedTask}
          onClose={() => setEditingTask(null)}
        />
      )}

      {bulkImapOpen && (
        <BulkImapDialog
          selectedCount={selectedTaskIds.size}
          accounts={accounts}
          onApply={bulkAssignImap}
          onClose={() => setBulkImapOpen(false)}
        />
      )}

      {newGroup && (
        <EmailDialog title="New creation group" onClose={closeForm}>
          <form className="space-y-3" onSubmit={createGroup}>
            <label className="email-form-field">
              Group name
              <input className="email-field" name="name" placeholder={defaultName} maxLength={60} required autoFocus />
            </label>
            <div className="email-form-field"><span>Domain</span><p>@outlook.com</p></div>
            {error && <p role="alert" className="email-error">{error}</p>}
            <button type="submit" className="email-control email-primary">Create group</button>
          </form>
        </EmailDialog>
      )}

      {addingTask && group && (
        <EmailDialog
          title="Add email task"
          onClose={closeForm}
          className={taskMode === 'batch' ? 'w-[min(58rem,calc(100%-2rem))]' : 'w-[min(38rem,calc(100%-2rem))]'}
        >
          <div className="email-task-modes mb-3" role="group" aria-label="Task type">
            <button
              type="button"
              className="email-control"
              aria-pressed={taskMode === 'batch'}
              onClick={() => { setError(''); setTaskMode('batch'); }}
            >
              Batch generator
            </button>
            <button
              type="button"
              className="email-control"
              aria-pressed={taskMode === 'single'}
              onClick={() => { setError(''); setTaskMode('single'); }}
            >
              Single task
            </button>
          </div>

          {taskMode === 'batch' ? (
            <BatchProfileGeneratorForm
              groupName={group.name}
              proxies={proxies}
              accounts={accounts}
              onSaveBatch={tasks => appendTasks(tasks, 'pending')}
            />
          ) : (
            <SingleEmailTaskForm
              group={group}
              proxies={proxies}
              accounts={accounts}
              onAddTask={task => appendTasks([task], 'pending')}
            />
          )}

          {error && <p role="alert" className="email-error mt-2">{error}</p>}
        </EmailDialog>
      )}

      {error && !newGroup && !addingTask && <p role="alert" className="email-notice email-error">{error}</p>}
    </>
  );
}
