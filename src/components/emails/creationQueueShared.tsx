import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import { EmailDialog } from './EmailAccountEditor';
import { useProfileStore } from '../../store/useProfileStore';
import { emailLists, listAccounts, uniqueAccounts } from '../../utils/savedLibrary';
import { formatAccount } from '../../utils/quickGeneration';
import { formatProxyLine } from '../../utils/batchProfileGenerator';
import type { ProxySettings } from '../../types/desktop';

export const staggerStorageKey = 'habibi-email-creation-stagger-sec';
export const hideBrowserStorageKey = 'habibi-email-creation-hide-browser';
export const defaultStaggerSeconds = 10;
export const staggerOptions = [0, 5, 10, 15, 30, 60] as const;
export const maxStoredTaskLogs = 150;
export const maxTaskAttempts = 3;
export const retryCooldownMs = 3000;

export const logTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const taskDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export interface SharedLogEntry {
  timestamp: string;
  stage: string;
  message: string;
}

export interface SharedTaskBase {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
  backupEmail?: string;
  password?: string;
  proxy?: string;
  proxyGroupId?: string;
  imapEmail?: string;
  status: 'pending' | 'completed' | 'failed' | 'test';
  lastStatusMessage?: string;
  lastLogs?: SharedLogEntry[];
}

export function readInitialStaggerSeconds(): number {
  try {
    const raw = Number(localStorage.getItem(staggerStorageKey));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 300) return raw;
  } catch {
    // ignore
  }
  return defaultStaggerSeconds;
}

export function readInitialHideBrowser(): boolean {
  try {
    const raw = localStorage.getItem(hideBrowserStorageKey);
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function proxyGroupDisplay(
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

export function redactProxyForLogs(proxy?: string): string {
  if (!proxy) return 'Direct (no proxy)';
  const parts = proxy.trim().split(':');
  if (parts.length >= 4) {
    return `${parts[0]}:${parts[1]}:<redacted>`;
  }
  return proxy.trim();
}

export async function resolveRotatedProxy(
  task: { proxy?: string; proxyGroupId?: string },
  tried: string[],
  currentProxies?: ProxySettings
): Promise<{
  nextProxy?: string;
  resolvedGroupId?: string;
  rotated: boolean;
}> {
  let groupId = task.proxyGroupId;

  if (!groupId && task.proxy && currentProxies?.proxies?.length) {
    const cleanTaskProxy = task.proxy.trim().replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
    const matched = currentProxies.proxies.find(p => {
      const cleanServer = p.server.replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
      return cleanTaskProxy === cleanServer || cleanTaskProxy.startsWith(`${cleanServer}:`);
    });
    if (matched?.groupId) {
      groupId = matched.groupId;
    }
  }

  let pool: string[] = [];
  if (window.desktopApp?.outlook?.getGroupProxyLines) {
    try {
      const res = await window.desktopApp.outlook.getGroupProxyLines(groupId);
      if (res && !res.error && Array.isArray(res.value)) {
        pool = res.value.filter(Boolean);
      }
    } catch {
      // fallback below
    }
  }

  if (pool.length === 0 && currentProxies?.proxies?.length) {
    const filtered = groupId
      ? currentProxies.proxies.filter(p => p.groupId === groupId)
      : currentProxies.proxies;
    pool = filtered.map(formatProxyLine).filter(Boolean);
  }

  if (pool.length === 0) {
    return { nextProxy: task.proxy, resolvedGroupId: groupId, rotated: false };
  }

  const triedSet = new Set(tried.map(p => p.trim()));
  const untried = pool.find(line => !triedSet.has(line.trim()));
  let nextProxy: string;
  if (untried) {
    nextProxy = untried;
  } else if (pool.length > 1) {
    const currentIdx = task.proxy ? pool.findIndex(line => line.trim() === task.proxy!.trim()) : -1;
    nextProxy = pool[(currentIdx + 1) % pool.length];
  } else {
    nextProxy = pool[0];
  }

  const rotated = Boolean(nextProxy && (!task.proxy || nextProxy.trim() !== task.proxy.trim()));
  return { nextProxy, resolvedGroupId: groupId, rotated };
}

export function formatLogTimestamp(iso: string): string {
  try {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) return logTimeFormat.format(dt);
  } catch {
    // ignore
  }
  return iso;
}

export function stageColorClass(stage: string): string {
  const s = stage.toLowerCase();
  if (
    s === 'completed' ||
    s === 'account_created' ||
    s === 'test_email_sent' ||
    s === 'captcha_cleared' ||
    s === 'code_found' ||
    s === 'inbox_ready' ||
    s === 'proxy_ok' ||
    s === 'warmup_done'
  ) {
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

export function SaveToSavedEmailsDialog({
  selectedTasks,
  defaultGroupName,
  onClose,
  onSaved
}: {
  selectedTasks: { email: string; password?: string }[];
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
              placeholder="e.g. Target Batch 1"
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

export function SharedTaskLogsDialog({
  task,
  headerLabel = 'Account Creation Logs',
  proxies,
  liveLogs,
  isRunning,
  onClose
}: {
  task: SharedTaskBase;
  headerLabel?: string;
  proxies?: ProxySettings;
  liveLogs?: SharedLogEntry[];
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
      `=== Habibi Cart ${headerLabel} ===`,
      `Account: ${task.email}`,
      `Name: ${[task.firstName, task.lastName].filter(Boolean).join(' ') || 'N/A'}`,
      ...(task.backupEmail ? [`Backup Email: ${task.backupEmail}`] : []),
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

  return (
    <EmailDialog
      title={`Task Logs — ${task.email}`}
      onClose={onClose}
      className="w-[min(52rem,calc(100%-2rem))]"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
            <span
              className="email-badge capitalize"
              data-tone={isRunning ? 'active' : task.status === 'completed' ? 'positive' : task.status === 'failed' ? 'danger' : 'warning'}
            >
              {isRunning ? 'Running' : task.status}
            </span>
            <span>{logs.length} {logs.length === 1 ? 'entry' : 'entries'}</span>
            {task.imapEmail && <span>· IMAP: {task.imapEmail}</span>}
            <span>· Proxy Group: {proxyGroup || 'Direct'}</span>
          </div>
          <button
            type="button"
            className="email-control email-primary text-xs flex items-center gap-1.5"
            onClick={() => void handleCopyLogs()}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            <span>{copied ? 'Copied logs!' : 'Copy logs'}</span>
          </button>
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
          Passwords and proxy credentials are automatically excluded from copied logs so you can safely paste and share them for troubleshooting.
        </p>

        <div className="flex justify-end pt-1">
          <button type="button" className="email-control" onClick={onClose}>Close</button>
        </div>
      </div>
    </EmailDialog>
  );
}
