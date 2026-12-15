import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, Clock, Copy, Download, Eye, FileText, Hourglass, Loader2, ShoppingBag, SkipForward, Square } from 'lucide-react';
import { EmailDialog } from './EmailAccountEditor';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { emailLists, listAccounts, uniqueAccounts } from '../../utils/savedLibrary';
import { formatAccount } from '../../utils/quickGeneration';
import { formatProxyLine } from '../../utils/batchProfileGenerator';
import { pickNextRotatedProxy } from '../../utils/creationTaskSort';
import { formatCountdownDuration } from '../../utils/queueRateLimit';
import type { SlotViewModel } from '../../utils/creationSlotScheduler';
import type { RetailerId } from '../../utils/accountCreationStorage';
import type { ProxySettings } from '../../types/desktop';

export function RetailerBrandIcon({ retailer, size = 22 }: { retailer: RetailerId | string; size?: number }) {
  if (retailer === 'target') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9.25" stroke="#dc2626" strokeWidth="3" />
        <circle cx="12" cy="12" r="3.75" fill="#dc2626" />
      </svg>
    );
  }
  if (retailer === 'topps') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="4" width="19" height="16" rx="4" fill="#2563eb" />
        <path d="M7.5 9h9M12 9v7" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (retailer === 'riot') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#e11d48" />
        <path d="M7.5 14.2 9.7 8l2.1 4.2L14 9.2l2.5 5h-9Zm1.3 2.8h6.4" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (retailer === 'pbandai') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#d97706" />
        <path d="M9 16.2V7.8h4a2.6 2.6 0 0 1 0 5.2H9" stroke="#ffffff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (retailer === 'pokemoncenter') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M3 12a9 9 0 0 1 18 0H3Z" fill="#ef4444" />
        <path d="M21 12a9 9 0 0 1-18 0h18Z" fill="#ffffff" />
        <circle cx="12" cy="12" r="9" stroke="#1e293b" strokeWidth="1.8" />
        <line x1="3" y1="12" x2="21" y2="12" stroke="#1e293b" strokeWidth="1.8" />
        <circle cx="12" cy="12" r="3.1" fill="#ffffff" stroke="#1e293b" strokeWidth="1.8" />
        <circle cx="12" cy="12" r="1.2" fill="#1e293b" />
      </svg>
    );
  }
  if (retailer === 'walmart') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#0071dc" />
        <g stroke="#ffc220" strokeWidth="2.2" strokeLinecap="round">
          <line x1="12" y1="6.2" x2="12" y2="9.3" />
          <line x1="12" y1="14.7" x2="12" y2="17.8" />
          <line x1="7" y1="9.1" x2="9.7" y2="10.7" />
          <line x1="14.3" y1="13.3" x2="17" y2="14.9" />
          <line x1="17" y1="9.1" x2="14.3" y2="10.7" />
          <line x1="9.7" y1="13.3" x2="7" y2="14.9" />
        </g>
      </svg>
    );
  }
  return <ShoppingBag size={Math.max(14, size - 4)} aria-hidden="true" />;
}

export function EmailCreatorProviderIcon({ provider, size = 22 }: { provider: 'outlook' | 'apple'; size?: number }) {
  if (provider === 'apple') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#111827" />
        <path
          d="M15.1 12.65c-.02-1.62 1.32-2.4 1.38-2.44-.75-1.1-1.92-1.25-2.34-1.27-.99-.1-1.94.59-2.44.59-.51 0-1.29-.58-2.12-.56-1.09.02-2.1.63-2.66 1.61-1.14 1.98-.29 4.91.81 6.51.54.78 1.19 1.66 2.04 1.63.82-.03 1.13-.53 2.12-.53.99 0 1.27.53 2.13.51.88-.02 1.44-.8 1.98-1.58.62-.91.88-1.79.89-1.84-.02-.01-1.77-.68-1.79-2.63Zm-1.63-4.82c.45-.55.76-1.31.67-2.08-.65.03-1.45.44-1.91.98-.42.49-.79 1.27-.69 2.02.73.06 1.48-.37 1.93-.92Z"
          fill="#ffffff"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#0078d4" />
      <rect x="6" y="7.5" width="12" height="9" rx="1.6" stroke="#ffffff" strokeWidth="1.8" />
      <path d="M6.8 8.4 12 12.6l5.2-4.2" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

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

export function resolveTaskProxyGroupId(
  task: { proxy?: string; proxyGroupId?: string },
  currentProxies?: ProxySettings
): string | undefined {
  const hasActiveGroup = Boolean(
    task.proxyGroupId && currentProxies?.groups?.some(g => g.id === task.proxyGroupId && g.count > 0)
  );
  if (hasActiveGroup) return task.proxyGroupId;

  if (task.proxy && currentProxies?.proxies?.length) {
    const cleanTaskProxy = task.proxy.trim().replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
    const matched = currentProxies.proxies.find(p => {
      const cleanServer = p.server.replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
      return cleanTaskProxy === cleanServer || cleanTaskProxy.startsWith(`${cleanServer}:`);
    });
    if (matched?.groupId) return matched.groupId;
  }

  return task.proxyGroupId || undefined;
}

export async function loadProxyPoolForGroup(
  groupId: string | undefined,
  currentProxies?: ProxySettings,
  options?: { excludeActive?: boolean }
): Promise<string[]> {
  let pool: string[] = [];
  if (window.desktopApp?.outlook?.getGroupProxyLines) {
    try {
      const arg = options?.excludeActive ? { groupId, excludeActive: true } : groupId;
      const res = await window.desktopApp.outlook.getGroupProxyLines(arg);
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
  return pool;
}

export async function resolveRotatedProxy(
  task: { proxy?: string; proxyGroupId?: string },
  tried: string[],
  currentProxies?: ProxySettings,
  recentlyUsed: readonly string[] = [],
  excludeActiveProxies?: ReadonlySet<string>
): Promise<{
  nextProxy?: string;
  resolvedGroupId?: string;
  rotated: boolean;
}> {
  const excludeActive = Boolean(excludeActiveProxies && excludeActiveProxies.size > 0);
  let groupId = resolveTaskProxyGroupId(task, currentProxies);
  let pool = groupId ? await loadProxyPoolForGroup(groupId, currentProxies, { excludeActive }) : [];

  // If the stored groupId was deleted/empty or only contained 1 entry, try re-matching the proxy across all current groups
  if (pool.length <= 1 && task.proxy && currentProxies?.proxies?.length) {
    const cleanTaskProxy = task.proxy.trim().replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
    const matched = currentProxies.proxies.find(p => {
      const cleanServer = p.server.replace(/^[a-z0-9]+:\/\//i, '').toLowerCase();
      return cleanTaskProxy === cleanServer || cleanTaskProxy.startsWith(`${cleanServer}:`);
    });
    if (matched?.groupId && matched.groupId !== groupId) {
      const rematchedPool = await loadProxyPoolForGroup(matched.groupId, currentProxies, { excludeActive });
      if (rematchedPool.length > pool.length) {
        groupId = matched.groupId;
        pool = rematchedPool;
      }
    }
  }

  // If no specific group could be resolved at all (legacy custom proxy without groupId), fall back to all saved proxies.
  // Never assign a proxy to a task that was intentionally configured as Direct (no proxy).
  if (pool.length === 0 && !groupId && task.proxy) {
    pool = await loadProxyPoolForGroup(undefined, currentProxies, { excludeActive });
  }

  if (excludeActiveProxies && excludeActiveProxies.size > 0) {
    pool = pool.filter(line => !excludeActiveProxies.has(line.trim()));
  }

  if (pool.length === 0) {
    return { nextProxy: task.proxy, resolvedGroupId: groupId, rotated: false };
  }

  const nextProxy = pickNextRotatedProxy(pool, tried, task.proxy, recentlyUsed);

  const rotated = Boolean(nextProxy && (!task.proxy || nextProxy.trim() !== task.proxy.trim()));
  return { nextProxy, resolvedGroupId: groupId, rotated };
}

export async function assignProxyGroupToTasks<T extends { id: string; proxy?: string; proxyGroupId?: string }>(
  tasks: readonly T[],
  selectedIds: ReadonlySet<string>,
  proxyGroupId: string,
  currentProxies?: ProxySettings
): Promise<{ tasks: T[]; assignedCount: number; poolSize: number }> {
  if (!proxyGroupId) {
    let assignedCount = 0;
    const next = tasks.map(t => {
      if (!selectedIds.has(t.id)) return t;
      assignedCount++;
      return { ...t, proxy: undefined, proxyGroupId: undefined };
    });
    return { tasks: next, assignedCount, poolSize: 0 };
  }

  const pool = await loadProxyPoolForGroup(proxyGroupId, currentProxies);
  let assignedCount = 0;
  const next = tasks.map(t => {
    if (!selectedIds.has(t.id)) return t;
    const picked = pool.length > 0 ? pool[assignedCount % pool.length] : t.proxy;
    assignedCount++;
    return { ...t, proxyGroupId, proxy: picked };
  });
  return { tasks: next, assignedCount, poolSize: pool.length };
}

export function resolvePreservedProxyFields(
  src: { proxy?: string; proxyGroupId?: string },
  currentProxies?: ProxySettings,
  index = 0
): { proxy?: string; proxyGroupId?: string } {
  const resolvedGroupId = resolveTaskProxyGroupId(src, currentProxies);
  if (src.proxy) {
    return { proxy: src.proxy, proxyGroupId: resolvedGroupId };
  }
  if (resolvedGroupId && currentProxies?.proxies?.length) {
    const groupPool = currentProxies.proxies
      .filter(p => p.groupId === resolvedGroupId)
      .map(formatProxyLine)
      .filter(Boolean);
    if (groupPool.length > 0) {
      return { proxy: groupPool[index % groupPool.length], proxyGroupId: resolvedGroupId };
    }
  }
  return { proxy: src.proxy, proxyGroupId: resolvedGroupId };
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
  const { savedLists, addSavedList, updateSavedList, showToast } = useProfileStore(useShallow(s => ({
    savedLists: s.savedLists,
    addSavedList: s.addSavedList,
    updateSavedList: s.updateSavedList,
    showToast: s.showToast
  })));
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

export function detectAppPlatformLabel(): string {
  const platform = window.desktopApp?.platform;
  const osLabel = platform === 'darwin'
    ? 'macOS'
    : platform === 'win32'
      ? 'Windows'
      : platform === 'linux'
        ? 'Linux'
        : /Mac|iPhone|iPad/i.test(navigator.userAgent)
          ? 'macOS'
          : /Win/i.test(navigator.userAgent)
            ? 'Windows'
            : 'Desktop';
  const version = typeof __APP_DISPLAY_VERSION__ === 'string' && __APP_DISPLAY_VERSION__.trim()
    ? ` (${__APP_DISPLAY_VERSION__.trim()})`
    : '';
  return `${osLabel}${version}`;
}

export function downloadTaskLogsFile(content: string, headerLabel: string, email: string): void {
  const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  const labelSlug = slug(headerLabel.replace(/\baccount creation logs\b/i, '').trim()) || 'task';
  const emailSlug = slug(email) || 'account';
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `habibi-cart-${labelSlug}-logs-${emailSlug}-${stamp}.txt`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      `Platform: ${detectAppPlatformLabel()}`,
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

  function handleDownloadLogs() {
    downloadTaskLogsFile(buildCopyableReport(), headerLabel, task.email);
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

export function moveTasksBetweenGroups<
  TGroup extends { id: string; name: string; tasks: Array<{ id: string; email: string }> }
>({
  groups,
  sourceGroupId,
  taskIds,
  target,
  createNewGroup
}: {
  groups: readonly TGroup[];
  sourceGroupId: string;
  taskIds: ReadonlySet<string>;
  target: { existingGroupId?: string; newGroupName?: string };
  createNewGroup: (name: string, tasks: TGroup['tasks']) => TGroup;
}): {
  groups: TGroup[];
  destinationGroupId: string;
  destinationGroupName: string;
  movedCount: number;
  skippedDuplicateCount: number;
} | null {
  type TTask = TGroup['tasks'][number];
  const sourceGroup = groups.find(g => g.id === sourceGroupId);
  if (!sourceGroup) return null;

  const candidates = sourceGroup.tasks.filter(t => taskIds.has(t.id)) as TGroup['tasks'];
  if (candidates.length === 0) return null;

  if (target.existingGroupId) {
    const destGroup = groups.find(g => g.id === target.existingGroupId);
    if (!destGroup || destGroup.id === sourceGroupId) return null;

    const existingEmails = new Set(destGroup.tasks.map(t => t.email.toLowerCase()));
    const toMove: TTask[] = [];
    const movedIds = new Set<string>();
    let skippedDuplicateCount = 0;

    for (const item of candidates) {
      const key = item.email.toLowerCase();
      if (existingEmails.has(key)) {
        skippedDuplicateCount += 1;
        continue;
      }
      existingEmails.add(key);
      toMove.push(item);
      movedIds.add(item.id);
    }

    const nextGroups = groups.map(g => {
      if (g.id === sourceGroupId) {
        return { ...g, tasks: g.tasks.filter(t => !movedIds.has(t.id)) };
      }
      if (g.id === destGroup.id) {
        return { ...g, tasks: [...toMove, ...g.tasks] };
      }
      return g;
    });

    return {
      groups: nextGroups,
      destinationGroupId: destGroup.id,
      destinationGroupName: destGroup.name,
      movedCount: toMove.length,
      skippedDuplicateCount
    };
  }

  const cleanName = target.newGroupName?.trim() ?? '';
  if (!cleanName) return null;

  const movedIds = new Set(candidates.map(t => t.id));
  const created = createNewGroup(cleanName, candidates);
  const nextGroups = [
    created,
    ...groups.map(g => (g.id === sourceGroupId ? { ...g, tasks: g.tasks.filter(t => !movedIds.has(t.id)) } : g))
  ];

  return {
    groups: nextGroups,
    destinationGroupId: created.id,
    destinationGroupName: created.name,
    movedCount: candidates.length,
    skippedDuplicateCount: 0
  };
}

export function MoveTasksToGroupDialog({
  selectedCount,
  scopeLabel,
  sourceGroupName,
  otherGroups,
  existingGroupNames,
  onMove,
  onClose
}: {
  selectedCount: number;
  scopeLabel: string;
  sourceGroupName: string;
  otherGroups: Array<{ id: string; name: string; taskCount: number }>;
  existingGroupNames: string[];
  onMove: (target: { existingGroupId?: string; newGroupName?: string }) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'existing' | 'new'>(otherGroups.length > 0 ? 'existing' : 'new');
  const [targetGroupId, setTargetGroupId] = useState(otherGroups[0]?.id ?? '');
  const [newGroupName, setNewGroupName] = useState('');
  const [error, setError] = useState('');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === 'existing') {
      if (!targetGroupId) {
        setError('Select a destination group or create a new one.');
        return;
      }
      onMove({ existingGroupId: targetGroupId });
      return;
    }
    const clean = newGroupName.trim();
    if (!clean) {
      setError('Enter a name for the new group.');
      return;
    }
    if (existingGroupNames.some(name => name.toLowerCase() === clean.toLowerCase())) {
      setError(`A ${scopeLabel} group named "${clean}" already exists.`);
      return;
    }
    onMove({ newGroupName: clean });
  }

  const taskWord = selectedCount === 1 ? 'task' : 'tasks';

  return (
    <EmailDialog
      title={`Move ${selectedCount} ${taskWord} to group`}
      onClose={onClose}
      className="w-[min(32rem,calc(100%-2rem))]"
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        <p className="text-xs email-muted">
          Moving <strong>{selectedCount}</strong> {taskWord} out of <strong>{sourceGroupName}</strong>.
        </p>

        <div className="email-task-modes" role="group" aria-label="Destination group mode">
          <button
            type="button"
            className="email-control"
            aria-pressed={mode === 'existing'}
            disabled={otherGroups.length === 0}
            onClick={() => { setMode('existing'); setError(''); }}
          >
            Existing group
          </button>
          <button
            type="button"
            className="email-control"
            aria-pressed={mode === 'new'}
            onClick={() => { setMode('new'); setError(''); }}
          >
            Create new group
          </button>
        </div>

        {mode === 'existing' ? (
          <label className="email-form-field">
            Destination {scopeLabel} group
            <select
              className="email-field"
              value={targetGroupId}
              onChange={e => { setTargetGroupId(e.target.value); setError(''); }}
            >
              {otherGroups.map(g => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.taskCount} {g.taskCount === 1 ? 'task' : 'tasks'})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="email-form-field">
            New {scopeLabel} group name
            <input
              className="email-field"
              type="text"
              value={newGroupName}
              onChange={e => { setNewGroupName(e.target.value); setError(''); }}
              placeholder="e.g. Batch 2"
              maxLength={60}
              required
              autoFocus
            />
          </label>
        )}

        {error && <p role="alert" className="email-error">{error}</p>}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
          <button type="button" className="email-control" onClick={onClose}>Cancel</button>
          <button type="submit" className="email-control email-primary">
            {mode === 'new' ? `Create group & move ${selectedCount}` : `Move ${selectedCount} ${taskWord}`}
          </button>
        </div>
      </form>
    </EmailDialog>
  );
}

export function CreationSlotStrip<TTask extends { id: string; email: string }>({
  slots,
  actionRequiredCount,
  waitingCount,
  staggerCountdown,
  staggerSeconds,
  nextQueuedEmail,
  pauseCountdown,
  pauseLabel,
  pauseReason,
  getTaskBadge,
  onShowBrowser,
  onStopTask,
  onViewLogs,
  onSkipStagger,
  onResumePause
}: {
  slots: readonly SlotViewModel<TTask>[];
  actionRequiredCount: number;
  waitingCount: number;
  staggerCountdown: number;
  staggerSeconds: number;
  nextQueuedEmail?: string;
  pauseCountdown?: number;
  pauseLabel?: string;
  pauseReason?: string;
  getTaskBadge?: (task: TTask) => string | undefined;
  onShowBrowser: (taskId: string) => void;
  onStopTask: (taskId: string) => void;
  onViewLogs: (taskId: string) => void;
  onSkipStagger: () => void;
  onResumePause?: () => void;
}) {
  const occupiedCount = slots.filter(s => s.state !== 'idle').length;

  return (
    <div className="creation-slot-strip" role="status" aria-live="polite" aria-label="Active creation slots">
      <div className="creation-slot-strip-header">
        <div className="creation-slot-summary">
          <span className="creation-summary-pill" data-tone={occupiedCount > 0 ? 'active' : 'neutral'}>
            {occupiedCount > 0 && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            <span>{occupiedCount}/{slots.length} slots active</span>
          </span>
          {actionRequiredCount > 0 && (
            <span className="creation-summary-pill" data-tone="warning">
              <AlertTriangle size={12} aria-hidden="true" />
              <span>
                {actionRequiredCount} {actionRequiredCount === 1 ? 'needs' : 'need'} attention
              </span>
            </span>
          )}
          <span className="creation-summary-pill" data-tone={waitingCount > 0 ? 'neutral' : 'muted'}>
            <Clock size={12} aria-hidden="true" />
            <span>
              {waitingCount > 0
                ? `${waitingCount} waiting${staggerSeconds > 0 ? ` (${staggerSeconds}s stagger)` : ''}`
                : 'Queue empty'}
            </span>
          </span>
          {(pauseCountdown ?? 0) > 0 && (
            <span className="creation-summary-pill" data-tone="warning" title={pauseReason || undefined}>
              <Hourglass size={12} aria-hidden="true" />
              <span>
                {pauseLabel ? `${pauseLabel} paused` : 'Rate-limit pause'} ({formatCountdownDuration(pauseCountdown ?? 0)})
              </span>
            </span>
          )}
          {staggerCountdown > 0 && (
            <span className="creation-summary-pill" data-tone="active" title={nextQueuedEmail || undefined}>
              <Clock size={12} aria-hidden="true" />
              <span className="truncate max-w-[220px]">
                Next in {staggerCountdown}s{nextQueuedEmail ? `: ${nextQueuedEmail}` : ''}
              </span>
            </span>
          )}
        </div>
        {((pauseCountdown ?? 0) > 0 && onResumePause) || staggerCountdown > 0 ? (
          <div className="creation-slot-strip-controls">
            {(pauseCountdown ?? 0) > 0 && onResumePause && (
              <button
                type="button"
                className="email-control email-control-sm flex items-center gap-1"
                onClick={onResumePause}
              >
                <SkipForward size={12} aria-hidden="true" />
                <span>Resume now</span>
              </button>
            )}
            {staggerCountdown > 0 && (
              <button
                type="button"
                className="email-control email-control-sm flex items-center gap-1"
                onClick={onSkipStagger}
              >
                <SkipForward size={12} aria-hidden="true" />
                <span>Start Now</span>
              </button>
            )}
          </div>
        ) : null}
      </div>

      <div className="creation-slot-grid">
        {slots.map(slot => {
          const badge = slot.task && getTaskBadge ? getTaskBadge(slot.task) : undefined;
          const stateLabel =
            slot.state === 'action_required'
              ? 'Action required'
              : slot.state === 'retrying'
                ? `Retrying (${slot.retryingEntry?.attempt ?? 2})`
                : slot.state === 'running'
                  ? 'Running'
                  : 'Idle';
          const badgeTone =
            slot.state === 'action_required'
              ? 'warning'
              : slot.state === 'running'
                ? 'active'
                : slot.state === 'retrying'
                  ? 'warning'
                  : 'neutral';

          return (
            <div
              key={slot.slotIndex}
              className="creation-slot-card"
              data-state={slot.state}
              data-slot-index={slot.slotIndex}
            >
              <div className="creation-slot-card-top">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="creation-slot-label">{slot.label}</span>
                  {badge && <span className="creation-slot-retailer">{badge}</span>}
                </div>
                <span className="email-badge creation-slot-badge" data-tone={badgeTone}>
                  {stateLabel}
                </span>
              </div>

              {slot.task ? (
                <>
                  <div className="creation-slot-card-body">
                    <div className="creation-slot-email" title={slot.task.email}>
                      {slot.task.email}
                    </div>
                    <div className="creation-slot-message" title={slot.statusMessage || undefined}>
                      {slot.state === 'action_required' ? (
                        <button
                          type="button"
                          className="creation-slot-action-link"
                          onClick={() => onShowBrowser(slot.task!.id)}
                        >
                          <AlertTriangle size={12} className="flex-none" aria-hidden="true" />
                          <span className="truncate">{slot.statusMessage || 'Manual action required in browser'}</span>
                        </button>
                      ) : (
                        <span className="truncate">{slot.statusMessage || (slot.state === 'retrying' ? 'Waiting to retry…' : 'Starting…')}</span>
                      )}
                    </div>
                  </div>
                  <div className="creation-slot-actions">
                    {slot.activeEntry && (
                      <button
                        type="button"
                        className={`email-control email-control-sm flex items-center gap-1 ${
                          slot.state === 'action_required' ? 'email-primary' : ''
                        }`}
                        onClick={() => onShowBrowser(slot.task!.id)}
                      >
                        <Eye size={12} aria-hidden="true" />
                        <span>Show Browser</span>
                      </button>
                    )}
                    <button
                      type="button"
                      title={`Stop only ${slot.label} (${slot.task.email})`}
                      className="email-control email-control-sm text-red-600 dark:text-red-400 flex items-center gap-1"
                      onClick={() => onStopTask(slot.task!.id)}
                    >
                      <Square size={11} aria-hidden="true" />
                      <span>Stop Task</span>
                    </button>
                    <button
                      type="button"
                      title={`View logs for ${slot.task.email}`}
                      aria-label={`View logs for ${slot.task.email}`}
                      className="email-quiet email-icon-control creation-slot-logs-btn"
                      onClick={() => onViewLogs(slot.task!.id)}
                    >
                      <FileText size={13} aria-hidden="true" />
                    </button>
                  </div>
                </>
              ) : (
                <div className="creation-slot-idle">
                  Ready — {waitingCount > 0 ? 'waiting for stagger or rate-limit timer' : 'no task assigned'}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
