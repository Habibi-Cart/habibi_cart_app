import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AtSign, ChevronDown, ChevronRight, Copy, Download, Ellipsis, Inbox as InboxIcon, Link2, Mail, MailPlus, Pencil, Play, Plus, RefreshCw, RotateCcw, Search, Send, ShoppingBag, SlidersHorizontal, Square, Trash2, Upload, Users, WandSparkles } from 'lucide-react';
import type { EmailAccount, EmailMessage, EmailProvider, InboxCursor, LoginTaskProgress, MailboxAuthorization, MessageMoveResult } from '../../types/desktop';
import { useProfileStore } from '../../store/useProfileStore';
import { useContextMenu, type ContextMenuItem } from '../common/ContextMenu';
import { EmailAccountImport, emailButton, emailField, providerNames, type EmailApi } from './EmailAccountImport';
import { EmailAccountEditor, EmailDialog } from './EmailAccountEditor';
import { EmailInbox } from './EmailInbox';
import { EmailAccountExport } from './EmailAccountExport';
import { EmailAccountDetails } from './EmailAccountDetails';
import {
  EmailCreationQueue,
  hydrateEmailCreationGroups,
  readEmailCreationQueue,
  saveEmailCreationQueue,
  type Task as CreationTask
} from './EmailCreationQueue';
import { IcloudHideMyEmailQueue } from './IcloudHideMyEmailQueue';
import { AccountCreationQueue } from './AccountCreationQueue';
import { CreatorTestLoggerBar } from './CreatorTestLoggerBar';
import { logCreatorEvent } from '../../utils/creatorTestLogger';
import { EmailCreatorProviderIcon, resolvePreservedProxyFields } from './creationQueueShared';
import { MAX_INTEGRATION_SLOTS, type IntegrationLiveCount } from '../../utils/creationSlotScheduler';
import {
  hydrateIcloudHmeGroups,
  readIcloudHmeQueue,
  saveIcloudHmeQueue
} from '../../utils/icloudHmeStorage';
import {
  RETAILERS,
  hydrateAccountCreationGroups,
  readAccountCreationQueue,
  saveAccountCreationQueue,
  type AccountTask,
  type RetailerId
} from '../../utils/accountCreationStorage';
import { isDesktopCreatorSecretsEnabled, loadAllCreatorSecrets } from '../../utils/creatorSecrets';
import { useProxyGroups, ConnectionOptions, ConnectionScope, connectionChoice } from './OutlookConnectionSelect';
import './emails.css';
import { resolveOrderInbox, type OrderEmailVisit } from '../../utils/order-email';
import { emailAccountStatus, emailAccountStatuses, emailDomain, scopeInboxes, sortEmailAccounts, sortedEmailProviders, type EmailGroup, type EmailSort } from '../../utils/emailView';
import { flushEmailViewPreferences, useEmailView, useEmailViewPreference } from './emailViewPreferences';
import { useEmailScroll } from './useEmailScroll';

const primary = `${emailButton} border-transparent bg-violet-700 text-white hover:bg-violet-800 dark:border-transparent`;
const accountStatuses = emailAccountStatuses;
const statusTone = { Connected: 'positive', 'Setup needed': 'warning', Pending: 'neutral', 'Needs attention': 'danger', 'Signing in': 'active', Queued: 'active', Refreshing: 'active' } as const;
const inboxStatusLabel = (status: string) => status === 'Pending' ? 'Not connected' : status;
const emptyGroups: EmailGroup[] = [];
type Inbox = { loading?: boolean; messages?: EmailMessage[]; error?: string; nextCursor?: InboxCursor | null; refreshNonce?: number };
type MessageAction = { messageId: string; requestId: string; pending: boolean; result?: MessageMoveResult };
type RemovalEntry = { id: string; email: string; reason?: string };
type Dialog = { kind: 'import' } | { kind: 'edit' | 'send-test'; id: string } |
  { kind: 'link' | 'proxy' | 'export'; ids: string[] } | { kind: 'remove'; entries: RemovalEntry[] };
type SignInQueue = {
  pending: { id?: string; index: number }[];
  current?: { id?: string; attemptId: string };
  action?: 'pause' | 'skip';
  skipped: number;
  total: number;
};

export const EmailAccountsView = memo(function EmailAccountsView({ orderVisit, onOpenLinkedOrder }: { orderVisit?: OrderEmailVisit; onOpenLinkedOrder?: (id:string)=>void } = {}) {
  const api = window.desktopApp?.outlook;
  const manager = useProfileStore(state => state.activeTab === 'email-account-manager');
  if (!api?.previewImport) return <section className="email-workspace"><header className="email-header">
    <div><h1>{manager ? 'Creator' : 'Emails'}</h1><p>Open Habibi Cart on desktop to use email accounts.</p></div>
  </header></section>;
  return <EmailAccounts api={api} orderVisit={orderVisit} onOpenLinkedOrder={onOpenLinkedOrder}/>;
});

function EmailAccounts({ api, orderVisit, onOpenLinkedOrder }: { api: EmailApi; orderVisit?: OrderEmailVisit; onOpenLinkedOrder?: (id:string)=>void }) {
  const activeTab = useProfileStore(state => state.activeTab);
  const inboxesActive = activeTab === 'email-accounts';
  const creator = activeTab === 'email-account-manager';
  const manager = creator || activeTab === 'email-connected';
  const [inboxSearch,setInboxSearch]=useState('');
  const emailsActive = inboxesActive || manager;
  const [managerTab, setManagerTab] = useState<'create' | 'accounts'>('create');
  const [emailCreatorProvider, setEmailCreatorProvider] = useState<'outlook' | 'apple'>('outlook');
  const [showFilters, setShowFilters] = useState(false);
  const [creationQueue, setCreationQueue] = useState(readEmailCreationQueue);
  const [addingCreationTask, setAddingCreationTask] = useState(false);
  const [icloudQueue, setIcloudQueue] = useState(readIcloudHmeQueue);
  const [addingIcloudTask, setAddingIcloudTask] = useState(false);
  const [accountQueue, setAccountQueue] = useState(readAccountCreationQueue);
  const [addingAccountTask, setAddingAccountTask] = useState(false);
  const [focusAccountGroupId, setFocusAccountGroupId] = useState('');
  const [focusAccountRetailer, setFocusAccountRetailer] = useState<{ retailer: RetailerId; nonce: number } | null>(null);
  const [externalAccountRunRequest, setExternalAccountRunRequest] = useState<{ taskId: string; nonce: number } | null>(null);
  const [creatorOpened, setCreatorOpened] = useState(creator);
  const [outlookLive, setOutlookLive] = useState({ runningCount: 0, queuedCount: 0 });
  const [icloudLive, setIcloudLive] = useState({ runningCount: 0, queuedCount: 0 });
  const [retailerLive, setRetailerLive] = useState<Record<RetailerId, { runningCount: number; queuedCount: number }>>(() => {
    const initial = {} as Record<RetailerId, { runningCount: number; queuedCount: number }>;
    for (const r of RETAILERS) initial[r.id] = { runningCount: 0, queuedCount: 0 };
    return initial;
  });
  const emailActiveStateRef = useRef({ runningCount: 0, queuedCount: 0 });
  const icloudActiveStateRef = useRef({ runningCount: 0, queuedCount: 0 });
  const accountActiveStateRef = useRef({ runningCount: 0, queuedCount: 0 });
  const creating = creator && managerTab === 'create';
  const creatingAccounts = creator && managerTab === 'accounts';

  const integrationCounts = useMemo<IntegrationLiveCount[]>(() => {
    const retailerShortLabel = (id: RetailerId, fallback: string) => {
      if (id === 'pbandai') return 'P-Bandai';
      if (id === 'pokemoncenter') return 'Pokémon';
      if (id === 'riot') return 'Riot';
      return fallback;
    };
    return [
      {
        id: 'outlook',
        label: 'Outlook',
        kind: 'email' as const,
        runningCount: outlookLive.runningCount,
        maxSlots: MAX_INTEGRATION_SLOTS,
        queuedCount: outlookLive.queuedCount
      },
      {
        id: 'icloud',
        label: 'iCloud',
        kind: 'email' as const,
        runningCount: icloudLive.runningCount,
        maxSlots: MAX_INTEGRATION_SLOTS,
        queuedCount: icloudLive.queuedCount
      },
      ...RETAILERS.filter(r => r.enabled).map(r => ({
        id: r.id,
        label: retailerShortLabel(r.id, r.name),
        kind: 'account' as const,
        runningCount: retailerLive[r.id]?.runningCount ?? 0,
        maxSlots: MAX_INTEGRATION_SLOTS,
        queuedCount: retailerLive[r.id]?.queuedCount ?? 0
      }))
    ];
  }, [outlookLive, icloudLive, retailerLive]);

  const handleSelectIntegration = useCallback((id: string) => {
    if (id === 'outlook') {
      setManagerTab('create');
      setEmailCreatorProvider('outlook');
      return;
    }
    if (id === 'icloud' || id === 'apple') {
      setManagerTab('create');
      setEmailCreatorProvider('apple');
      return;
    }
    if (RETAILERS.some(r => r.id === id && r.enabled)) {
      setManagerTab('accounts');
      setFocusAccountRetailer({ retailer: id as RetailerId, nonce: Date.now() });
    }
  }, []);

  useEffect(() => {
    if (creator) setCreatorOpened(true);
  }, [creator]);

  // Hydrate encrypted Creator credentials (passwords, phones, proxy logins) from safeStorage
  // and migrate any legacy plaintext localStorage secrets automatically on mount.
  useEffect(() => {
    if (!isDesktopCreatorSecretsEnabled()) return;
    let active = true;
    void loadAllCreatorSecrets().then(secrets => {
      if (!active) return;
      setCreationQueue(prev => {
        if (prev.error) return prev;
        const result = hydrateEmailCreationGroups(prev.groups, secrets);
        if (result.migratedLegacy) saveEmailCreationQueue(result.groups);
        return result.changed ? { groups: result.groups, error: '' } : prev;
      });
      setAccountQueue(prev => {
        if (prev.error) return prev;
        const result = hydrateAccountCreationGroups(prev.groups, secrets);
        if (result.migratedLegacy) saveAccountCreationQueue(result.groups);
        return result.changed ? { groups: result.groups, error: '' } : prev;
      });
      setIcloudQueue(prev => {
        if (prev.error) return prev;
        const result = hydrateIcloudHmeGroups(prev.groups, secrets);
        if (result.migratedLegacy) saveIcloudHmeQueue(result.groups);
        return result.changed ? { groups: result.groups, error: '' } : prev;
      });
    });
    return () => { active = false; };
  }, []);

  function syncActiveTasksToDesktop() {
    const runningCount =
      emailActiveStateRef.current.runningCount +
      icloudActiveStateRef.current.runningCount +
      accountActiveStateRef.current.runningCount;
    const queuedCount =
      emailActiveStateRef.current.queuedCount +
      icloudActiveStateRef.current.queuedCount +
      accountActiveStateRef.current.queuedCount;
    window.desktopApp?.setActiveTasksState?.({
      active: runningCount > 0 || queuedCount > 0,
      runningCount,
      queuedCount
    });
  }
  const { settings: proxies, error: proxyError } = useProxyGroups(api);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const accountsSnapshot = useRef(accounts);
  accountsSnapshot.current = accounts;
  const accountsLoaded = useRef(false);
  const [handledOrderVisit, setHandledOrderVisit] = useState('');
  const [selected, setSelected] = useEmailViewPreference('selectedId');
  const [inboxAccountId, setInboxAccountId] = useEmailViewPreference('inboxAccountId');
  const [inboxDomain, setInboxDomain] = useEmailViewPreference('inboxDomain');
  const [directoryDomain, setDirectoryDomain] = useEmailViewPreference('directoryDomain');
  const [orderInboxMissing, setOrderInboxMissing] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [inboxes, setInboxes] = useState<Record<string, Inbox>>({});
  const loadingInboxes = useRef(new Set<string>());
  const inboxLoads = useRef(new Map<string, Promise<void>>());
  const inboxVersions = useRef(new Map<string, number>());
  const messageActionsRef = useRef<Record<string, MessageAction>>({});
  const [messageActions, setMessageActions] = useState<Record<string, MessageAction>>({});
  const [deletionPending, setDeletionPending] = useState<Record<string, boolean>>({});
  const [deletionErrors, setDeletionErrors] = useState<Record<string, string>>({});
  const [mailboxApproval, setMailboxApproval] = useState<MailboxAuthorization | null>(null);
  const [cancelingApproval, setCancelingApproval] = useState('');
  const [busy, setBusy] = useState(true);
  const [inboxBatch, setInboxBatch] = useState<{ done: number; total: number }>();
  const inboxBatchRunning = useRef(false);
  const [status, setStatus] = useState('Loading email accounts…');
  const [error, setError] = useState('');
  const [activeSignIn, setActiveSignIn] = useState<{ id?: string; attemptId: string; index: number; total: number; automatic: boolean } | null>(null);
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [stopping, setStopping] = useState(false);
  const [taskProgress, setTaskProgress] = useState<Record<string, LoginTaskProgress | undefined>>({});
  const [testEmailPending, setTestEmailPending] = useState<Record<string, 'allow' | 'skip' | 'resend' | undefined>>({});
  const [testEmailErrors, setTestEmailErrors] = useState<Record<string, string>>({});
  const [search, setSearch] = useEmailViewPreference('search');
  const [filter, setFilter] = useEmailViewPreference('statusFilter');
  const [providerFilter, setProviderFilter] = useEmailViewPreference('providerFilter');
  const [sortBy, setSortBy] = useEmailViewPreference('sortBy');
  const [direction, setDirection] = useEmailViewPreference('direction');
  const [collapsedProviders, setCollapsedProviders] = useEmailViewPreference('collapsedProviders');
  const refreshedAt = useEmailView(state => state.preferences.refreshedAt);
  const viewError = useEmailView(state => state.error);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogError, setDialogError] = useState('');
  const signInQueue = useRef<SignInQueue | null>(null);
  const context = useContextMenu();

  const inboxScope = useMemo(() => scopeInboxes(accounts, emptyGroups, inboxDomain, ''), [accounts, inboxDomain]);
  const getStatus = useCallback((item: EmailAccount) => emailAccountStatus(item, taskProgress[item.id]?.state === 'failed' || !!inboxes[item.id]?.error), [taskProgress, inboxes]);
  const accountDomain = inboxScope.domains.includes(directoryDomain) ? directoryDomain : '';
  const visible = useMemo(() => sortEmailAccounts(accounts.filter(item =>
    (!accountDomain || emailDomain(item.email) === accountDomain) &&
    item.email.toLowerCase().includes(search.trim().toLowerCase()) &&
    (providerFilter === 'all' || item.provider === providerFilter) &&
    (filter === 'all' || getStatus(item) === filter)), { sortBy, direction, refreshedAt, grouped: true }, getStatus),
  [accounts, accountDomain, search, filter, providerFilter, sortBy, direction, refreshedAt, getStatus]);
  const directoryAccount = visible.find(item => item.id === selected) ?? visible[0];
  const inboxOptions = useMemo(() => sortEmailAccounts(inboxScope.accounts, { sortBy: 'email', direction: 'asc', refreshedAt: {} }, emailAccountStatus), [inboxScope.accounts]);
  const orderVisitPending = inboxesActive && orderVisit && handledOrderVisit !== orderVisit.requestId;
  const inboxAccount = orderInboxMissing || orderVisitPending ? undefined :
    inboxOptions.find(item => item.id === inboxAccountId) ?? inboxOptions.find(item => item.connected) ?? inboxOptions[0];
  const account = manager ? directoryAccount : inboxAccount;
  const editorAccount = dialog?.kind === 'edit' ? accounts.find(item => item.id === dialog.id) : undefined;
  const sendTestAccount = dialog?.kind === 'send-test' ? accounts.find(item => item.id === dialog.id) : undefined;
  const inbox = account && inboxes[account.id];
  const selection = visible.filter(item => checked.includes(item.id));
  const refreshable = (selection.length ? selection : visible).filter(item => item.connected);
  const connected = accounts.filter(item => item.connected);
  const mailboxSummary=accounts.reduce((summary,item)=>{const status=getStatus(item);if(status==='Connected')summary.connected++;else if(status==='Needs attention'||status==='Setup needed')summary.attention++;else summary.pending++;return summary;},{connected:0,attention:0,pending:0});
  const directoryRows = visible;
  const accountSections: EmailProvider[] = sortedEmailProviders(sortBy, direction);
  const targets = selection.length ? selection : account ? [account] : [];
  const imapAccounts = accounts.filter(item => item.provider !== 'outlook');
  const backup = accounts.find(item => item.id === account?.backupAccountId);
  const signingInAccount = accounts.find(item => item.id === activeSignIn?.id);
  const signingInBackup = accounts.find(item => item.id === signingInAccount?.backupAccountId);
  const selectedProgress = account && taskProgress[account.id];
  const testEmail = account?.testEmail;
  const testPending = account && testEmailPending[account.id];
  const messageAction = account && messageActions[account.id];
  const activeProgress = activeSignIn && taskProgress[activeSignIn.id ?? ''];
  const showingActiveTask = !!activeSignIn?.id && activeSignIn.id === account?.id;
  const canLoadConnected = !busy || !!activeSignIn;
  const canEditAccounts = !busy && !activeSignIn;
  const canRunTask = Boolean(window.desktopApp?.outlook) && window.desktopApp?.platform !== 'web';
  const listLayoutKey = JSON.stringify([search, filter, providerFilter, accountDomain, sortBy, direction, collapsedProviders]);
  const workspaceScroll = useEmailScroll(manager ? 'account-workspace' : 'workspace', emailsActive, !busy);
  const accountScroll = useEmailScroll('accounts', manager && !creating, !busy && accountsLoaded.current, listLayoutKey);

  useEffect(() => {
    if (manager && !busy && directoryAccount && directoryAccount.id !== selected) setSelected(directoryAccount.id);
  }, [manager, busy, directoryAccount, selected, setSelected]);
  useEffect(() => {
    if (!inboxesActive || !accountsLoaded.current || busy || orderVisitPending) return;
    if (inboxScope.domain !== inboxDomain) setInboxDomain(inboxScope.domain);
    if (inboxAccount && inboxAccount.id !== inboxAccountId) setInboxAccountId(inboxAccount.id);
  }, [inboxesActive, busy, inboxScope, inboxDomain, inboxAccount, inboxAccountId, orderVisitPending, setInboxDomain, setInboxAccountId]);
  useEffect(() => {
    if (accountsLoaded.current) useEmailView.getState().reconcile(accounts.map(item => item.id), []);
  }, [accounts, busy]);
  useEffect(() => {
    if (!emailsActive) flushEmailViewPreferences();
    const save = () => flushEmailViewPreferences();
    window.addEventListener('pagehide', save);
    window.addEventListener('beforeunload', save);
    return () => { window.removeEventListener('pagehide', save); window.removeEventListener('beforeunload', save); save(); };
  }, [emailsActive]);

  useEffect(() => {
    if (!emailsActive) return;
    let mounted = true;
    let pending = false;
    async function refreshAccounts() {
      if (pending) return;
      pending = true;
      const before = accountsSnapshot.current, initial = !accountsLoaded.current;
      try {
        const result = await api.list();
        if (!mounted || accountsSnapshot.current !== before) return;
        if (result.error !== undefined) { setError(result.error); return; }
        setAccounts(current => JSON.stringify(current) === JSON.stringify(result.value) ? current : result.value);
        setSelected(current => result.value.some(a => a.id === current) ? current : '');
        accountsLoaded.current = true;
      } catch { if (mounted) setError('Could not load email accounts.'); }
      finally { pending = false; if (mounted && initial) { setBusy(false); setStatus(''); } }
    }
    const onVisibility = () => { if (!document.hidden) void refreshAccounts(); };
    void refreshAccounts();
    const timer = window.setInterval(() => { if (!document.hidden) void refreshAccounts(); }, 5000);
    window.addEventListener('focus', refreshAccounts);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshAccounts);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, emailsActive]);

  useEffect(() => {
    if (!inboxesActive || busy || !accountsLoaded.current || !orderVisit || handledOrderVisit === orderVisit.requestId) return;
    setHandledOrderVisit(orderVisit.requestId);
    const match = resolveOrderInbox(orderVisit, accounts);
    const target = accounts.find(item => item.id === match?.accountId);
    setDialog(null);
    if (target) {
      setOrderInboxMissing(false);
      setInboxDomain(emailDomain(target.email)); setInboxAccountId(target.id); setError('');
      setStatus(match?.receiving && orderVisit.recipient ? 'Opened ' + target.email + ', the receiving inbox for ' + orderVisit.recipient + '.' : '');
    } else {
      setOrderInboxMissing(true); setStatus('');
      setInboxDomain(''); setInboxAccountId('');
      setError(orderVisit.recipient ? 'No saved inbox was found for ' + orderVisit.recipient + '. Add the email in Accounts to open it here.' : 'The receiving inbox for this order is no longer saved.');
    }
  }, [accounts, busy, inboxesActive, orderVisit, handledOrderVisit]);

  useEffect(() => {
    if (!activeSignIn) return;
    const { id, attemptId } = activeSignIn;
    const key = id ?? '';
    let mounted = true;
    let polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      try {
        const { value } = await api.loginTaskStatus(attemptId);
        if (mounted && value?.attemptId === attemptId && value.accountId === id) {
          setTaskProgress(current => current[key]?.attemptId === attemptId && current[key].state === 'running'
            ? { ...current, [key]: value } : current);
        }
      } catch {
        // The next poll or the connection result can still supply progress.
      } finally {
        polling = false;
      }
    }
    void poll();
    const timer = window.setInterval(poll, 750);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [activeSignIn, api]);

  useEffect(() => {
    if (!emailsActive || !api.mailboxAuthorizationStatus) return;
    let mounted = true;
    let polling = false;
    let timer: number | undefined;
    let delay = 5000;
    const schedule = () => {
      if (!mounted) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!document.hidden) void poll();
        else schedule();
      }, delay);
    };
    async function poll() {
      if (polling) return;
      polling = true;
      try {
        const result = await api.mailboxAuthorizationStatus();
        if (mounted && result.error === undefined) {
          setMailboxApproval(result.value);
          setCancelingApproval(current => result.value?.requestId === current ? current : '');
          delay = result.value ? 750 : 5000;
        }
      } catch { /* Keep existing approval controls until the next status check. */ }
      finally { polling = false; schedule(); }
    }
    const onVisibility = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', onVisibility);
    void poll();
    return () => {
      mounted = false;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, emailsActive]);

  function replace(updated: EmailAccount) {
    setAccounts(current => current.some(item => item.id === updated.id)
      ? current.map(item => item.id === updated.id ? updated : item)
      : [...current, updated]);
  }

  const updateMessageAction = useCallback((id: string, action: MessageAction) => {
    messageActionsRef.current = { ...messageActionsRef.current, [id]: action };
    setMessageActions(messageActionsRef.current);
  }, []);

  const clearMessageRecovery = useCallback((id: string) => {
    if (!messageActionsRef.current[id]?.result?.action) return;
    const next = { ...messageActionsRef.current };
    delete next[id];
    messageActionsRef.current = next;
    setMessageActions(next);
  }, []);

  const loadInbox = useCallback((id: string, connected: boolean): Promise<void> => {
    const existing = inboxLoads.current.get(id);
    if (existing) return existing;
    if (loadingInboxes.current.has(id)) return Promise.resolve();
    const version = inboxVersions.current.get(id);
    const operation = (async () => {
      loadingInboxes.current.add(id);
      setInboxes(current => ({ ...current, [id]: { ...current[id], loading: true, error: undefined } }));
      try {
        const action = messageActionsRef.current[id];
        if (action?.result?.status === 'unknown') {
          const checked = await api.refreshMessageMove({ id, messageId: action.messageId });
          if (inboxVersions.current.get(id) !== version) return;
          if (checked.error !== undefined) {
            setInboxes(current => ({ ...current, [id]: { ...current[id], loading: false,
              error: 'Could not verify the move. The message is kept until the provider can be checked.' } }));
          } else {
            const { messages, nextCursor, result } = checked.value;
            updateMessageAction(id, { ...action, result });
            useEmailView.getState().markRefreshed(id);
            setInboxes(current => {
              const previous = current[id]?.messages?.find(item => item.id === action.messageId);
              const verified = ['moved', 'missing'].includes(result.status)
                ? messages.filter(item => item.id !== action.messageId) : messages;
              const refreshed = result.retryAllowed && previous && !verified.some(item => item.id === previous.id)
                ? [...verified, previous] : verified;
              return { ...current, [id]: { messages: refreshed, nextCursor } };
            });
          }
          return;
        }
        const result = await api.inboxPage({ id });
        if (inboxVersions.current.get(id) !== version) return;
        if (result.error === undefined && action?.result?.action === 'edit-account') clearMessageRecovery(id);
        if (result.error === undefined) useEmailView.getState().markRefreshed(id);
        setInboxes(current => ({ ...current, [id]: result.error !== undefined
          ? { ...current[id], loading: false, error: result.error }
          : { ...result.value, refreshNonce: (current[id]?.refreshNonce ?? 0) + 1 } }));
        if (!connected || result.error !== undefined) {
          const list = await api.list();
          const updated = list.value?.find(item => item.id === id);
          if (updated) setAccounts(current => current.map(item => item.id === id ? { ...item, connected: updated.connected,
            deletionAccess: updated.deletionAccess, outlookSetupComplete: updated.outlookSetupComplete,
            outlookSetupAccessReady: updated.outlookSetupAccessReady, testEmail: updated.testEmail } : item));
        }
      } catch {
        if (inboxVersions.current.get(id) === version) {
          setInboxes(current => ({ ...current, [id]: { ...current[id], loading: false, error: 'Could not load this inbox.' } }));
        }
      } finally {
        loadingInboxes.current.delete(id);
        inboxLoads.current.delete(id);
        if (inboxVersions.current.get(id) !== version) {
          setInboxes(current => ({ ...current, [id]: { ...current[id], loading: false } }));
        }
      }
    })();
    inboxLoads.current.set(id, operation);
    return operation;
  }, [api, updateMessageAction, clearMessageRecovery]);

  async function refreshInboxes(items: EmailAccount[]) {
    if (inboxBatchRunning.current) return;
    const ids = [...new Set(items.filter(item => item.connected).map(item => item.id))];
    if (!ids.length) return;
    inboxBatchRunning.current = true;
    setInboxBatch({ done: 0, total: ids.length });
    try {
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (ids.length) {
          const id = ids.shift()!;
          await loadInbox(id, true);
          setInboxBatch(current => current && { ...current, done: current.done + 1 });
        }
      }));
    } finally { inboxBatchRunning.current = false; }
  }

  async function loadOlder(id: string) {
    const cursor = inboxes[id]?.nextCursor;
    if (!cursor || loadingInboxes.current.has(id) || messageActionsRef.current[id]?.pending || messageActionsRef.current[id]?.result?.status === 'unknown') return;
    const version = inboxVersions.current.get(id);
    loadingInboxes.current.add(id);
    setInboxes(current => ({ ...current, [id]: { ...current[id], loading: true, error: undefined } }));
    try {
      const result = await api.inboxPage({ id, cursor });
      if (inboxVersions.current.get(id) !== version) return;
      if (result.error !== undefined) throw new Error(result.error);
      setInboxes(current => ({ ...current, [id]: { messages: [...new Map([...(current[id]?.messages ?? []), ...result.value.messages].map(m => [m.id, m])).values()], nextCursor: result.value.nextCursor, refreshNonce: current[id]?.refreshNonce } }));
    } catch (e) {
      if (inboxVersions.current.get(id) === version) setInboxes(current => ({ ...current, [id]: { ...current[id], loading: false, error: e instanceof Error ? e.message : 'Could not load older messages.' } }));
    } finally {
      loadingInboxes.current.delete(id);
      if (inboxVersions.current.get(id) !== version) setInboxes(current => ({ ...current, [id]: { ...current[id], loading: false } }));
    }
  }

  async function deleteMessage(origin: EmailAccount, message: EmailMessage) {
    if (messageActionsRef.current[origin.id]?.pending ||
        messageActionsRef.current[origin.id]?.result?.status === 'unknown' || loadingInboxes.current.has(origin.id)) return;
    const action: MessageAction = { messageId: message.id, requestId: crypto.randomUUID(), pending: true };
    updateMessageAction(origin.id, action);
    let result: MessageMoveResult;
    try {
      const response = await api.deleteMessage({ id: origin.id, messageId: message.id, requestId: action.requestId });
      if (response.error !== undefined) throw new Error();
      result = response.value;
    } catch {
      result = { status: 'unknown', message: 'The move response was unavailable. The originating inbox must be checked.', retryAllowed: false };
    }
    inboxVersions.current.set(origin.id, (inboxVersions.current.get(origin.id) ?? 0) + 1);
    updateMessageAction(origin.id, { ...action, pending: false, result });
    if (result.status === 'moved' || result.status === 'missing') {
      setInboxes(current => ({ ...current, [origin.id]: {
        ...current[origin.id], messages: current[origin.id]?.messages?.filter(item => item.id !== message.id)
      } }));
    }
    await inboxLoads.current.get(origin.id);
    if (result.status === 'unknown') await loadInbox(origin.id, true);
    const list = await api.list().catch(() => undefined);
    const updated = list?.value?.find(item => item.id === origin.id);
    if (updated) setAccounts(current => current.map(item => item.id === origin.id
      ? { ...item, connected: updated.connected, deletionAccess: updated.deletionAccess,
        outlookSetupComplete: updated.outlookSetupComplete, outlookSetupAccessReady: updated.outlookSetupAccessReady,
        testEmail: updated.testEmail } : item));
  }

  async function deleteMessages(origin: EmailAccount, targets: EmailMessage[]) {
    let moved = 0;
    for (const msg of targets) {
      if (messageActionsRef.current[origin.id]?.result?.status === 'unknown') break;
      await deleteMessage(origin, msg);
      const last = messageActionsRef.current[origin.id]?.result?.status;
      if (last === 'moved' || last === 'missing') moved++;
      if (last === 'unknown' || last === 'unavailable' || last === 'declined') break;
    }
    if (moved > 1) {
      showToast(`Moved ${moved} messages to ${origin.provider === 'outlook' ? 'Deleted Items' : 'Trash'}.`);
    }
  }

  async function renewDeletionAccess(origin: EmailAccount) {
    if (deletionPending[origin.id]) return;
    setDeletionPending(current => ({ ...current, [origin.id]: true }));
    setDeletionErrors(current => ({ ...current, [origin.id]: '' }));
    try {
      const result = await api.enableMessageDeletion({ id: origin.id });
      if (result.error !== undefined) { setDeletionErrors(current => ({ ...current, [origin.id]: result.error })); return; }
      const updated = result.value;
      setAccounts(current => current.map(item => item.id === origin.id
        ? { ...item, connected: updated.connected, deletionAccess: updated.deletionAccess,
          outlookSetupComplete: updated.outlookSetupComplete, outlookSetupAccessReady: updated.outlookSetupAccessReady,
          testEmail: updated.testEmail } : item));
      clearMessageRecovery(origin.id);
    } catch { setDeletionErrors(current => ({ ...current, [origin.id]: 'Could not renew deletion access. Try again.' })); }
    finally { setDeletionPending(current => ({ ...current, [origin.id]: false })); }
  }

  async function cancelDeletionAuthorization(id: string) {
    const result = await api.cancelDeletionAuthorization({ id }).catch(() => undefined);
    if (result?.error) setDeletionErrors(current => ({ ...current, [id]: result.error }));
  }

  async function cancelMailboxApproval(approval: MailboxAuthorization) {
    setCancelingApproval(approval.requestId);
    const result = await api.cancelMailboxAuthorization({ requestId: approval.requestId }).catch(() => undefined);
    if (!result || result.error !== undefined) {
      setCancelingApproval('');
      setError(result?.error ?? 'Could not cancel the Microsoft approval request. Try again.');
    }
  }

  useEffect(() => {
    if (inboxesActive && canLoadConnected && inboxAccount?.connected && !inboxes[inboxAccount.id]) void loadInbox(inboxAccount.id, true);
  }, [inboxesActive, inboxAccount, canLoadConnected, inboxes, loadInbox]);

  useEffect(() => {
    if (checked.length !== selection.length) setChecked(selection.map(item => item.id));
  }, [checked.length, selection]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    setStatus('');
    try { await operation(); }
    catch { setError('Could not complete the email account request.'); }
    finally { setBusy(false); }
  }

  function connectQueue(ids: (string | undefined)[], chooseAccount = false, showWindow = false): boolean {
    if (busy || !ids.length) return false;
    if (signInQueue.current) {
      const existingIds = new Set([
        signInQueue.current.current?.id,
        ...signInQueue.current.pending.map(item => item.id)
      ]);
      const toAdd = ids.filter(id => id && !existingIds.has(id));
      if (!toAdd.length) return false;
      const startIndex = signInQueue.current.total + 1;
      signInQueue.current.total += toAdd.length;
      const updatedTotal = signInQueue.current.total;
      toAdd.forEach((id, offset) => {
        signInQueue.current!.pending.push({ id, index: startIndex + offset });
      });
      setQueuedIds(signInQueue.current.pending.flatMap(item => item.id ? [item.id] : []));
      setActiveSignIn(current => current ? { ...current, total: updatedTotal } : current);
      return true;
    }
    if (ids[0]) setSelected(ids[0]);
    const work: SignInQueue = { pending: ids.map((id, index) => ({ id, index: index + 1 })), skipped: 0, total: ids.length };
    signInQueue.current = work;
    setError('');
    setStatus('');
    void (async () => {
      let completed = 0;
      const failedIds = new Set<string>();
      let lastFailure = '';
      try {
        while (work.pending.length) {
          const { id, index } = work.pending.shift()!;
          const attemptId = crypto.randomUUID();
          const key = id ?? '';
          const automatic = canRunTask && !!id && !chooseAccount;
          work.current = { id, attemptId };
          setQueuedIds(work.pending.flatMap(item => item.id ? [item.id] : []));
          setTaskProgress(current => ({ ...current, [key]: {
            accountId: id, attemptId, state: 'running',
            wait: automatic ? 'Starting the background Login Task…' : 'Follow any prompts in your browser.'
          } }));
          setActiveSignIn({ id, attemptId, index, total: work.total, automatic });
          setStopping(false);
          const result = await api.connect(id, chooseAccount, showWindow, attemptId).catch(() => ({
            value: undefined, error: 'Could not complete the email account request. Try again shortly.'
          }));
          const finalProgress = (await api.loginTaskStatus(attemptId).catch(() => undefined))?.value;
          const action = work.action;
          work.action = undefined;
          const message = result.error ?? 'Could not connect to Outlook.';
          const failureMessage = finalProgress?.error || message;
          setTaskProgress(current => {
            const previous = current[key];
            if (previous?.attemptId !== attemptId) return current;
            if (finalProgress?.attemptId === attemptId && finalProgress.accountId === id && finalProgress.state !== 'running') {
              return { ...current, [key]: finalProgress };
            }
            return { ...current, [key]: {
              ...previous, wait: undefined, state: result.value ? 'succeeded' : action ? 'stopped' : 'failed',
              lastCompleted: result.value ? 'Outlook mailbox connected.' : previous.lastCompleted,
              error: result.value ? undefined : failureMessage
            } };
          });
          if (result.value) {
            replace(result.value);
            const connectedId = result.value.id;
            failedIds.delete(connectedId);
            if (messageActionsRef.current[connectedId]?.result?.action === 'reconnect-account') clearMessageRecovery(connectedId);
            setInboxes(current => { const next = { ...current }; delete next[connectedId]; return next; });
            setSelected(current => current || connectedId);
            completed++;
          } else if (action === 'skip') {
            work.skipped++;
          } else if (action !== 'pause') {
            if (id) {
              failedIds.add(id);
              lastFailure = failureMessage;
            } else {
              if (useProfileStore.getState().activeTab === 'email-account-manager') {
                showToast(failureMessage);
              } else {
                setError(failureMessage);
              }
              return;
            }
          }
          if (result.value || action === 'skip') setChecked(current => current.filter(item => item !== id));
          if (action === 'pause') {
            setStatus(`Queue paused. ${completed} connected in this run.`);
            return;
          }
        }
        const failed = failedIds.size;
        setStatus(`${completed} Outlook ${completed === 1 ? 'mailbox' : 'mailboxes'} connected.${work.skipped ? ` ${work.skipped} skipped.` : ''}${failed ? ` ${failed} could not connect.` : ''}`);
        if (failed > 0 && lastFailure) {
          const failureSummary = failed === 1 ? lastFailure : `${failed} accounts could not connect. Last error: ${lastFailure}`;
          if (useProfileStore.getState().activeTab === 'email-account-manager') {
            showToast(failureSummary);
          } else {
            setError(failureSummary);
          }
        } else {
          setError('');
        }
      } catch {
        const fallback = 'Could not complete the email account request.';
        if (useProfileStore.getState().activeTab === 'email-account-manager') {
          showToast(fallback);
        } else {
          setError(fallback);
        }
      } finally {
        signInQueue.current = null;
        setActiveSignIn(null);
        setQueuedIds([]);
        setStopping(false);
      }
    })();
    return true;
  }

  function stopSignIn(action: 'pause' | 'skip', attemptId = activeSignIn?.attemptId) {
    const work = signInQueue.current;
    if (!work?.current || work.current.attemptId !== attemptId || work.action) return;
    const current = work.current;
    work.action = action;
    setStopping(true);
    const failed = (message: string) => {
      if (signInQueue.current !== work || work.current !== current) return;
      work.action = undefined;
      setStopping(false);
      setError(message);
    };
    void api.cancelConnect({ attemptId: current.attemptId }).then(result => {
      if (result.error !== undefined) failed(result.error);
    }).catch(() => failed('Could not stop Microsoft sign-in.'));
  }

  function stopSelectedTasks(ids: string[]) {
    const work = signInQueue.current;
    if (!work) return;
    const selectedIds = new Set(ids);
    const remaining = work.pending.filter(item => !item.id || !selectedIds.has(item.id));
    const stopped = work.pending.length - remaining.length;
    if (stopped) {
      work.skipped += stopped;
      work.pending = remaining;
      setQueuedIds(remaining.flatMap(item => item.id ? [item.id] : []));
      setStatus(`Stopped ${stopped} queued ${stopped === 1 ? 'task' : 'tasks'}.`);
    }
    if (work.current?.id && selectedIds.has(work.current.id)) stopSignIn('skip', work.current.attemptId);
  }

  async function respondToTestEmail(item: EmailAccount, allow: boolean) {
    if (!item.testEmail || testEmailPending[item.id]) return;
    const { id, testEmail: { attemptId } } = item;
    setTestEmailPending(current => ({ ...current, [id]: allow ? 'allow' : 'skip' }));
    setTestEmailErrors(current => ({ ...current, [id]: '' }));
    try {
      const result = await api.respondToTestEmail({ id, attemptId, allow });
      if (result.error !== undefined) setTestEmailErrors(current => ({ ...current, [id]: result.error }));
      else if (result.value) {
        const outcome = result.value;
        setAccounts(current => current.map(row => row.id === id && row.testEmail?.attemptId === attemptId
          ? { ...row, testEmail: outcome } : row));
      }
    } catch {
      setTestEmailErrors(current => ({ ...current, [id]: 'Could not check the test email status.' }));
    } finally {
      setTestEmailPending(current => ({ ...current, [id]: undefined }));
    }
  }

  async function sendTestAgain(item: EmailAccount) {
    if (!api.sendTestEmail || testEmailPending[item.id]) return;
    setTestEmailPending(current => ({ ...current, [item.id]: 'resend' }));
    setTestEmailErrors(current => ({ ...current, [item.id]: '' }));
    setDialogError('');
    try {
      const result = await api.sendTestEmail({ id: item.id });
      if (result.error !== undefined) {
        setTestEmailErrors(current => ({ ...current, [item.id]: result.error! }));
        setDialogError(result.error);
      } else if (result.value) {
        const outcome = result.value;
        setAccounts(current => current.map(row => row.id === item.id ? { ...row, testEmail: outcome } : row));
        setDialog(null);
        showToast(outcome.state === 'accepted'
          ? `Test email submitted to ${outcome.recipient || item.backupEmail}.`
          : outcome.message || 'Test email request finished.');
      }
    } catch {
      const msg = 'Could not send the test email. Try again.';
      setTestEmailErrors(current => ({ ...current, [item.id]: msg }));
      setDialogError(msg);
    } finally {
      setTestEmailPending(current => ({ ...current, [item.id]: undefined }));
    }
  }

  const canShowBrowser = !!activeSignIn?.automatic && !stopping &&
    activeProgress?.state === 'running' && activeProgress.browserActive !== false;

  async function showRunningBrowser() {
    if (!activeSignIn?.id) return;
    try {
      const result = await api.showLoginTask({ id: activeSignIn.id, attemptId: activeSignIn.attemptId });
      if (result.error !== undefined) setError(result.error);
    } catch {
      setError('Could not show the managed sign-in window.');
    }
  }

  function actions(items: EmailAccount[]): ContextMenuItem[] {
    const pending = items.filter(item => item.provider === 'outlook' && !item.connected);
    const result: ContextMenuItem[] = [];
    const stoppable = items.filter(item => queuedIds.includes(item.id) || (!stopping && activeSignIn?.id === item.id));
    if (stoppable.length) {
      result.push({ label: items.length === 1 ? 'Stop Task' : `Stop Tasks (${stoppable.length} of ${items.length})`,
        icon: Square, onSelect: () => stopSelectedTasks(stoppable.map(item => item.id)) });
    } else if (pending.length) {
      const singleLabel = getStatus(pending[0]) === 'Needs attention' ? 'Retry connection' : canRunTask ? 'Run Task' : 'Connect';
      result.push({ label: items.length === 1 ? singleLabel
        : `${canRunTask ? 'Run Task' : 'Connect Outlook'} (${pending.length} of ${items.length})`,
      icon: Play, disabled: !canEditAccounts, onSelect: () => connectQueue(pending.map(item => item.id)) });
    }
    const single = items.length === 1 ? items[0] : undefined;
    if (single && !single.connected && single.provider !== 'outlook') {
      result.push({ label: getStatus(single) === 'Needs attention' ? 'Retry connection' : 'Test connection',
        icon: RefreshCw, disabled: !canEditAccounts || inboxes[single.id]?.loading,
        onSelect: () => void loadInbox(single.id, false) });
    }
    return result;
  }

  function openDialog(next: Dialog) {
    setDialogError('');
    setDialog(next);
  }

  function removalBlock(id: string) {
    const item = accounts.find(row => row.id === id);
    if (!item || !visible.some(row => row.id === id)) return 'This account is no longer in the current view.';
    if (activeSignIn?.id === id) return 'Microsoft sign-in is running.';
    if (queuedIds.includes(id)) return 'Microsoft sign-in is queued.';
    if (activeSignIn && !activeSignIn.id && item.provider === 'outlook') return 'Manual Outlook sign-in is running.';
    if (accounts.some(row => row.backupAccountId === id && (row.id === activeSignIn?.id || queuedIds.includes(row.id)))) {
      return 'This inbox is linked to a running or queued sign-in.';
    }
    if (loadingInboxes.current.has(id) || inboxes[id]?.loading) return 'The inbox is loading.';
    if (messageActions[id]?.pending) return 'A message move is in progress.';
    if (deletionPending[id]) return 'Deletion permission is being renewed.';
    if (testEmailPending[id] || item.testEmail?.state === 'authorizing' || item.testEmail?.state === 'sending') {
      return 'An Outlook test email is in progress.';
    }
    return undefined;
  }

  const removalEntries = dialog?.kind === 'remove'
    ? dialog.entries.map(entry => ({ ...entry, reason: entry.reason ?? removalBlock(entry.id) })) : [];
  const removalIds = new Set(removalEntries.filter(entry => !entry.reason).map(entry => entry.id));
  const affectedLinks = accounts.flatMap(item => item.backupAccountId && !removalIds.has(item.id) && removalIds.has(item.backupAccountId)
    ? [{ accountId: item.id, backupAccountId: item.backupAccountId, email: item.email }] : []);

  function removeReviewedAccounts() {
    const ids = [...removalIds];
    if (busy || !ids.length || ids.some(removalBlock)) return;
    void run(async () => {
      setDialogError('');
      const result = await api.disconnectMany({ ids, links: affectedLinks.map(({ accountId, backupAccountId }) => ({ accountId, backupAccountId })) });
      if (result.error !== undefined) {
        const latest = await api.list();
        if (latest.value) setAccounts(latest.value);
        setDialogError(result.error);
        return;
      }
      const unlinkedIds = new Set(affectedLinks.map(link => link.accountId));
      setAccounts(current => current.filter(item => !removalIds.has(item.id)).map(item => unlinkedIds.has(item.id)
        ? { ...item, backupAccountId: undefined } : item));
      setChecked(current => current.filter(id => !removalIds.has(id)));
      setStatus(`Removed ${ids.length} ${ids.length === 1 ? 'account' : 'accounts'} from Habibi Cart.`);
      setDialog(null);
    });
  }

  async function copyAccountCredentials(items: EmailAccount[], mode: 'email' | 'password' | 'both') {
    if (!items.length) return;
    try {
      if (mode === 'email') {
        await navigator.clipboard?.writeText(items.map(entry => entry.email).join('\n'));
        showToast(items.length === 1 ? 'Copied email to clipboard.' : `Copied ${items.length} emails to clipboard.`);
        return;
      }
      const withPassword = items.filter(entry => entry.provider === 'outlook' ? entry.hasLoginPassword : entry.hasAppPassword);
      let passwordsById: Record<string, string> = {};
      if (withPassword.length > 0) {
        if (api.getSavedPasswords) {
          const res = await api.getSavedPasswords({ ids: withPassword.map(entry => entry.id) });
          if (res.error !== undefined) {
            setError(res.error);
            return;
          }
          passwordsById = res.value;
        } else if (api.getSavedPassword) {
          for (const entry of withPassword) {
            const res = await api.getSavedPassword({ id: entry.id });
            if (res.value) passwordsById[entry.id] = res.value;
          }
        }
      }
      if (mode === 'password') {
        const passwords = items.map(entry => passwordsById[entry.id]).filter((pw): pw is string => Boolean(pw));
        if (!passwords.length) {
          setError('No saved password is stored for the selected account.');
          return;
        }
        await navigator.clipboard?.writeText(passwords.join('\n'));
        showToast(passwords.length === 1 ? 'Copied password to clipboard.' : `Copied ${passwords.length} passwords to clipboard.`);
        return;
      }
      const lines = items.map(entry => passwordsById[entry.id] ? `${entry.email}:${passwordsById[entry.id]}` : entry.email);
      await navigator.clipboard?.writeText(lines.join('\n'));
      showToast(items.length === 1 ? 'Copied email:password to clipboard.' : `Copied ${items.length} email:password entries to clipboard.`);
    } catch {
      setError('Could not copy to clipboard.');
    }
  }

  function menuItems(items: EmailAccount[]): ContextMenuItem[] {
    const item = items.length === 1 ? items[0] : undefined;
    const outlookIds = items.filter(entry => entry.provider === 'outlook').map(entry => entry.id);
    const hasAnySavedPassword = items.some(entry => entry.provider === 'outlook' ? entry.hasLoginPassword : entry.hasAppPassword);
    const result: ContextMenuItem[] = items.length ? [
      { heading: items.length === 1 ? items[0].email : `${items.length} selected accounts` }, ...actions(items)
    ] : [];
    if (items.length) {
      result.push(
        { label: items.length === 1 ? 'Copy email' : `Copy emails (${items.length})`, icon: Copy,
          onSelect: () => void copyAccountCredentials(items, 'email') },
        { label: items.length === 1 ? 'Copy password' : `Copy passwords`, icon: Copy,
          disabled: !hasAnySavedPassword || (!api.getSavedPassword && !api.getSavedPasswords),
          onSelect: () => void copyAccountCredentials(items, 'password') },
        { label: items.length === 1 ? 'Copy email:password' : `Copy email:password (${items.length})`, icon: Copy,
          disabled: !api.getSavedPassword && !api.getSavedPasswords,
          onSelect: () => void copyAccountCredentials(items, 'both') },
        { divider: true }
      );
    }
    if (canRunTask && item?.provider === 'outlook' && !item.connected) {
      result.push(
        { label: 'Run with browser visible', disabled: !canEditAccounts && !(canShowBrowser && activeSignIn?.id === item.id),
          onSelect: () => activeSignIn?.id === item.id ? void showRunningBrowser() : connectQueue([item.id], false, true) },
        { label: 'Reset Login Task', icon: RotateCcw, disabled: !canEditAccounts, onSelect: () => void run(async () => {
          const result = await api.resetLoginTask(item.id);
          if (result.error !== undefined) setError(result.error);
          else {
            setTaskProgress(current => ({ ...current, [item.id]: undefined }));
            setStatus('Login Task reset. The next sign-in will open a fresh browser session with the saved connection choice and assigned proxy.');
          }
        }) }
      );
    }
    if (outlookIds.length) {
      const blocked = (!!activeSignIn && !activeSignIn.id) || outlookIds.some(id => activeSignIn?.id === id || queuedIds.includes(id));
      const groupIds = items.filter(entry => entry.provider === 'outlook' && entry.proxyConnection?.mode === 'group').map(entry => entry.id);
      if (blocked) result.push({ heading: 'Stop selected running or queued tasks before changing proxies' });
      const suffix = items.length > 1 ? ` (${outlookIds.length} Outlook)` : '';
      result.push(
        { label: 'Use next proxy in group' + (items.length > 1 ? ` (${groupIds.length} of ${items.length})` : ''),
          disabled: busy || blocked || !groupIds.length, onSelect: () => void updateConnections(() => api.rotateProxies({ ids: groupIds })) },
        { label: 'Change proxy group' + suffix, disabled: busy || blocked,
          onSelect: () => openDialog({ kind: 'proxy', ids: outlookIds }) },
        { label: 'Use direct connection' + suffix, disabled: busy || blocked,
          onSelect: () => void updateConnections(() => api.setProxyConnection({ ids: outlookIds, connection: { mode: 'direct' } })) }
      );
    }
    if (item) result.push({ label: 'Edit Account', icon: Pencil, disabled: !canEditAccounts || inboxes[item.id]?.loading,
      onSelect: () => openDialog({ kind: 'edit', id: item.id }) });
    if (item && item.provider === 'outlook' && item.connected && api.sendTestEmail) {
      result.push({ label: 'Send test again', icon: Send, disabled: !canEditAccounts || !!testEmailPending[item.id],
        onSelect: () => openDialog({ kind: 'send-test', id: item.id }) });
    }
    if (outlookIds.length) {
      result.push({ label: items.length === 1 ? 'Choose Backup Inbox' : `Choose Backup Inbox (${outlookIds.length} Outlook)`, icon: Mail, disabled: !canEditAccounts,
        onSelect: () => openDialog({ kind: 'link', ids: outlookIds }) });
    }
    if (items.length) result.push({ divider: true }, { label: items.length === 1 ? 'Remove Account' : 'Remove Accounts',
      icon: Trash2, danger: true, disabled: busy,
      onSelect: () => openDialog({ kind: 'remove', entries: items.map(({ id, email }) => ({ id, email, reason: removalBlock(id) })) }) });
    return result;
  }

  async function updateConnections(operation: () => ReturnType<EmailApi['setProxyConnection']>) {
    await run(async () => {
      const result = await operation();
      if (result.error !== undefined) { setError(result.error); setDialogError(result.error); return; }
      for (const updated of result.value) replace(updated);
      setTaskProgress(current => ({ ...current, ...Object.fromEntries(result.value.map(account => [account.id, undefined])) }));
      setStatus(`Browser connection updated for ${result.value.length} Outlook account(s). Retained browser sessions cleared.`);
      closeDialog();
    });
  }

  function selectAccount(id: string) {
    setSelected(id);
    setChecked([]);
  }

  function openInbox(item: EmailAccount) {
    setOrderInboxMissing(false);
    setInboxDomain(emailDomain(item.email));
    setInboxAccountId(item.id);
    setError('');
    useProfileStore.getState().setActiveTab('email-accounts');
  }

  function clearAccountFilters() {
    setSearch('');
    setFilter('all');
    setProviderFilter('all');
    setDirectoryDomain('');
    setChecked([]);
  }

  function showInDirectory(item: EmailAccount) {
    clearAccountFilters();
    selectAccount(item.id);
    setCollapsedProviders(current => ({ ...current, [item.provider]: false }));
    useProfileStore.getState().setActiveTab('email-connected');
  }

  async function connectCreationTasks(tasksToConnect: CreationTask[]) {
    if (!api || !tasksToConnect.length) return;
    if (busy) {
      showToast('Email accounts are still loading. Try again in a moment.');
      return;
    }
    setError('');
    setStatus('');

    const idsToConnect: string[] = [];
    const emailsToConnect: string[] = [];
    const importErrors: string[] = [];
    let latestAccounts = accountsSnapshot.current;
    let alreadyConnectedCount = 0;

    for (const task of tasksToConnect) {
      const emailLower = task.email.trim().toLowerCase();
      let existing = latestAccounts.find(acc => acc.email.trim().toLowerCase() === emailLower);

      const backupAccount = latestAccounts.find(acc =>
        (task.imapAccountId && acc.id === task.imapAccountId) ||
        (task.imapEmail && acc.email.trim().toLowerCase() === task.imapEmail.trim().toLowerCase()) ||
        (task.backupEmail && acc.email.trim().toLowerCase() === task.backupEmail.trim().toLowerCase())
      );
      const validBackupId = backupAccount &&
        ['gmail', 'icloud', 'custom'].includes(backupAccount.provider) &&
        backupAccount.connected
        ? backupAccount.id
        : undefined;

      const nonEmptyGroups = (proxies?.groups ?? []).filter(g => g.count > 0);
      const extractHostPort = (raw?: string) => {
        if (!raw) return '';
        const trimmed = raw.trim();
        if (trimmed.includes('://')) {
          try {
            const parsed = new URL(trimmed);
            return parsed.hostname && parsed.port ? `${parsed.hostname.toLowerCase()}:${parsed.port}` : '';
          } catch {
            return '';
          }
        }
        const parts = trimmed.split(':');
        return parts.length >= 2 ? `${parts[0].toLowerCase()}:${parts[1]}` : '';
      };
      const taskHostPort = extractHostPort(task.proxy);
      const matchedSavedProxy = taskHostPort
        ? proxies?.proxies.find(p => p.server.toLowerCase().endsWith(`//${taskHostPort}`) && nonEmptyGroups.some(g => g.id === p.groupId))
        : undefined;
      const validProxyGroupId = task.proxyGroupId && nonEmptyGroups.some(g => g.id === task.proxyGroupId)
        ? task.proxyGroupId
        : matchedSavedProxy?.groupId
          ? matchedSavedProxy.groupId
          : (task.proxyGroupId || task.proxy) && nonEmptyGroups.length === 1
            ? nonEmptyGroups[0].id
            : undefined;

      if (!existing) {
        const importResult = await api.importAccounts({
          provider: 'outlook',
          useOutlookPasswords: Boolean(task.password),
          single: {
            email: emailLower,
            password: task.password ?? '',
            backupEmail: (task.backupEmail ?? '').trim()
          },
          ...(validBackupId ? { backupLinks: { 1: validBackupId } } : {}),
          proxyConnections: {
            1: validProxyGroupId
              ? { mode: 'group', groupId: validProxyGroupId }
              : { mode: 'direct' }
          },
          ...(task.proxy ? { preferredProxies: { 1: task.proxy } } : {})
        }).catch(() => ({ error: `Could not import ${emailLower}.` } as const));

        if (importResult.error !== undefined || !importResult.value) {
          importErrors.push(`${emailLower}: ${importResult.error || 'Could not import account.'}`);
          continue;
        }
        latestAccounts = importResult.value.accounts;
        accountsSnapshot.current = latestAccounts;
        setAccounts(latestAccounts);
        existing = latestAccounts.find(acc => acc.email.trim().toLowerCase() === emailLower);
        if (!existing) {
          const row = importResult.value.rows?.[0];
          const reason = row?.issue || row?.backupIssue || row?.proxyIssue || 'Could not add this email to Connected Accounts.';
          importErrors.push(`${emailLower}: ${reason}`);
          continue;
        }
      } else {
        if (!existing.connected && !existing.hasLoginPassword && task.password) {
          const pwRes = await api.saveLoginPassword({ id: existing.id, password: task.password }).catch(() => undefined);
          if (pwRes?.value) {
            existing = pwRes.value;
            latestAccounts = latestAccounts.map(acc => acc.id === existing!.id ? existing! : acc);
            accountsSnapshot.current = latestAccounts;
            setAccounts(latestAccounts);
          }
        }
        if (!existing.connected && ((task.backupEmail && !existing.backupEmail) || (validBackupId && !existing.backupAccountId))) {
          const backupRes = await api.setBackup({
            id: existing.id,
            backupEmail: (task.backupEmail || existing.backupEmail || '').trim(),
            backupAccountId: validBackupId || existing.backupAccountId || ''
          }).catch(() => undefined);
          if (backupRes?.value) {
            existing = backupRes.value;
            latestAccounts = latestAccounts.map(acc => acc.id === existing!.id ? existing! : acc);
            accountsSnapshot.current = latestAccounts;
            setAccounts(latestAccounts);
          }
        }
        if (!existing.connected && validProxyGroupId) {
          const existingGroupValid = existing.proxyConnection?.mode === 'group' &&
            nonEmptyGroups.some(g => g.id === existing!.proxyConnection?.groupId);
          if (!existingGroupValid || existing.proxyConnection?.groupId !== validProxyGroupId || task.proxy) {
            const connRes = await api.setProxyConnection({
              ids: [existing.id],
              connection: { mode: 'group', groupId: validProxyGroupId },
              ...(task.proxy ? { preferredProxy: task.proxy } : {})
            }).catch(() => undefined);
            if (connRes?.value?.[0]) {
              existing = connRes.value[0];
              latestAccounts = latestAccounts.map(acc => acc.id === existing!.id ? existing! : acc);
              accountsSnapshot.current = latestAccounts;
              setAccounts(latestAccounts);
            }
          }
        }
      }

      if (!existing) continue;
      if (existing.connected) {
        alreadyConnectedCount++;
      } else {
        idsToConnect.push(existing.id);
        emailsToConnect.push(existing.email);
      }
    }

    if (idsToConnect.length > 0) {
      const started = connectQueue(idsToConnect);
      logCreatorEvent('mail.connect_batch', {
        requestedCount: tasksToConnect.length,
        queuedCount: idsToConnect.length,
        alreadyConnectedCount,
        importErrorCount: importErrors.length,
        started,
        emails: emailsToConnect
      });
      if (started) {
        const msg = idsToConnect.length === 1
          ? `Added ${emailsToConnect[0]} to Connected Emails and started connecting…`
          : `Added ${idsToConnect.length} accounts to Connected Emails and started connecting…`;
        setStatus(msg);
        showToast(msg);
      } else {
        const msg = 'Could not start connecting right now. Another email operation is already in progress.';
        showToast(msg);
      }
    } else if (importErrors.length > 0) {
      showToast(importErrors[0]);
    } else if (alreadyConnectedCount > 0 && tasksToConnect.length === 1) {
      const target = latestAccounts.find(acc => acc.email.trim().toLowerCase() === tasksToConnect[0].email.trim().toLowerCase());
      if (target) openInbox(target);
    }

    if (idsToConnect.length > 0 && importErrors.length > 0) {
      showToast(importErrors[0]);
    }
  }

  function openBackup(item: EmailAccount) {
    openInbox(item);
    void loadInbox(item.id, item.connected);
  }

  const closeDialog = () => setDialog(null);
  const toolbarActions = actions(targets);
  const taskControls = activeSignIn && (
    <div className="email-actions">
      {canShowBrowser && <button className="email-control" onClick={() => void showRunningBrowser()}>Run with browser visible</button>}
      {(!activeSignIn.automatic || activeProgress?.manual) && signingInBackup && <button className="email-control" disabled={inboxes[signingInBackup.id]?.loading}
        onClick={() => openBackup(signingInBackup)}>Open backup inbox</button>}
      {queuedIds.length > 0 && <button className="email-control" disabled={stopping}
        onClick={() => stopSignIn('skip')}>Skip this account</button>}
      <button className="email-control" disabled={stopping} onClick={() => stopSignIn('pause')}>
        {activeSignIn.total > 1 ? 'Pause queue' : 'Cancel sign-in'}
      </button>
    </div>
  );
  const refreshing = !!inboxBatch && inboxBatch.done < inboxBatch.total;
  const accountNotices = account && <div className="email-account-notices">
    {((account.connected && account.outlookSetupComplete === false) || account.deletionAccess === 'reconnect' || messageAction?.result?.action === 'authorize-deletion' || deletionPending[account.id]) && (
      <section aria-label="Deletion access" className="email-info-card" data-tone="warning">
        <h3 className="font-semibold">{account.outlookSetupAccessReady ? 'Test email needs attention' : account.outlookSetupComplete === false ? 'Finish Outlook setup'
          : account.deletionAccess === 'not-enabled' ? 'Enable deletion' : 'Reconnect deletion access'}</h3>
        <p>{account.outlookSetupAccessReady ? 'Inbox and deletion access are ready. Review the test-email outcome below. No new sign-in is needed.'
          : 'Finish setup to enable reading, deletion, and the one-time test email. Habibi Cart uses the saved login and approves its standard Microsoft permission request automatically. Extra account verification opens for you when needed.'}</p>
        {account.testEmail?.state !== 'accepted' && account.backupEmail && <p>The setup test uses {account.backupEmail}, with subject “Habibi Cart test email” and body “This is a test message from Habibi Cart.” Previously submitted or uncertain tests are not sent again.</p>}
        {deletionPending[account.id] ? <>
          <p role="status">Waiting for Microsoft approval for {account.email}. Your message will stay in the inbox.</p>
          <button className="email-control" onClick={() => void cancelDeletionAuthorization(account.id)}>Cancel permission request</button>
        </> : !account.outlookSetupAccessReady && <button className="email-control" disabled={!canEditAccounts || !!messageAction?.pending || !account.connected || !!mailboxApproval}
          onClick={() => account.outlookSetupComplete !== undefined && (!account.hasLoginPassword || !account.backupEmail)
            ? openDialog({ kind: 'edit', id: account.id }) : void renewDeletionAccess(account)}>
          {account.outlookSetupComplete !== undefined && (!account.hasLoginPassword || !account.backupEmail) ? 'Add saved login details' : account.outlookSetupComplete === false ? 'Finish Outlook setup'
            : account.deletionAccess === 'not-enabled' ? 'Enable deletion' : 'Reconnect deletion access'}</button>}
        {deletionErrors[account.id] && <p role="alert" className="email-error">{deletionErrors[account.id]}</p>}
      </section>
    )}
    {messageAction?.result?.action === 'reconnect-account' && <div className="email-info-card" data-tone="warning">
      <p role="alert">Microsoft requires you to reconnect this mailbox.</p>
      <button className="email-control" disabled={!canEditAccounts} onClick={() => connectQueue([account.id])}>Reconnect account</button>
    </div>}
    {messageAction?.result?.action === 'edit-account' && <div className="email-info-card" data-tone="warning">
      <p role="alert">{account.provider === 'outlook' ? 'Add or update this account’s saved login password under Edit Account.'
        : 'Update this account’s app password or connection settings to continue deleting messages.'}</p>
      <button className="email-control" disabled={!canEditAccounts}
        onClick={() => openDialog({ kind: 'edit', id: account.id })}>Update account connection</button>
    </div>}
    {selectedProgress && (!account.connected || selectedProgress.state !== 'succeeded') && (
      <div className="email-info-card" data-tone="active">
        <h3 className="font-semibold">Connection progress{showingActiveTask && activeSignIn && <> · {activeSignIn.index} of {activeSignIn.total}</>}</h3>
        <div role="status">
          <p>Last completed step · {selectedProgress.lastCompleted ?? 'Waiting for the first step'}</p>
          {selectedProgress.wait && <p>{showingActiveTask && stopping ? 'Stopping sign-in…' : selectedProgress.wait}</p>}
        </div>
        {selectedProgress.error && <p role="alert" className="email-error">{selectedProgress.error}</p>}
        {showingActiveTask && taskControls}
      </div>
    )}
    {!inboxesActive && testEmail && (
      <section aria-label="Outlook test email" className="email-info-card" data-tone={testEmail.state === 'accepted' ? 'positive' : 'neutral'}>
        <h3 className="font-semibold">Outlook test email</h3>
        {testEmail.state === 'offered' ? (
          <>
            <p className="break-words">Send one test email from this Outlook mailbox to <strong>{testEmail.recipient}</strong>.</p>
            <dl className="space-y-1">
              <div><dt className="inline font-medium">Subject </dt><dd className="inline">{testEmail.subject}</dd></div>
              <div><dt className="inline font-medium">Message </dt><dd className="inline">{testEmail.body}</dd></div>
            </dl>
            <p>Microsoft’s Send mail permission lets Habibi Cart send mail as you. Habibi Cart will use it for this one test. You can skip it and keep using your inbox.</p>
            <div className="email-actions">
              <button className="email-control email-primary" disabled={!canEditAccounts || !account.connected || !!testPending}
                onClick={() => void respondToTestEmail(account, true)}>Allow test email</button>
              <button className="email-control" disabled={!!testPending}
                onClick={() => void respondToTestEmail(account, false)}>Skip test email</button>
            </div>
            {testPending && <p role="status">{testPending === 'allow'
              ? 'Waiting for Microsoft permission or submission. Follow any prompts in your browser. Your inbox is ready to use.'
              : 'Skipping the test email…'}</p>}
          </>
        ) : (
          <>
            {testEmail.recipient && <p className="break-words">To {testEmail.recipient}</p>}
            <p role="status">{testEmail.message}</p>
          </>
        )}
        {testEmailErrors[account.id] && <p role="alert" className="email-error">{testEmailErrors[account.id]}</p>}
      </section>
    )}
  </div>;
  const setup = account && !account.connected && (account.provider === 'outlook' || inbox?.error) && (
    <div className="email-info-card">
      {account.provider === 'outlook' && <div className="space-y-1">
        <p>Connecting requests reading, deletion, and test-email access together. Habibi Cart uses the saved login and backup inbox, approves its standard Microsoft permission request, and finishes setup automatically. Extra account verification opens for you when needed.</p>
        {account.backupEmail && <p>On the first connection, one email with subject “Habibi Cart test email” and message “This is a test message from Habibi Cart.” is sent to {account.backupEmail}.</p>}
      </div>}
      {inbox?.error && <p role="alert" className="email-error">{inbox.error}</p>}
      {account.provider === 'outlook' && (canRunTask || backup) && <div className="email-actions">
        {canRunTask && <button className="email-control" disabled={!canEditAccounts}
          onClick={() => connectQueue([account.id], true)}>Choose Microsoft account</button>}
        {backup && <button className="email-control" disabled={inboxes[backup.id]?.loading} onClick={() => openBackup(backup)}>Open backup inbox</button>}
      </div>}
    </div>
  );
  function accountActions(event: React.MouseEvent<HTMLButtonElement>) {
    const items = menuItems(targets);
    if (items.length) items.push({ divider: true });
    items.push(
      { label: 'Connect Outlook manually', disabled: !canEditAccounts, onSelect: () => connectQueue([undefined], true) }
    );
    context.open(event, items);
  }

  const showToast = useProfileStore(state => state.showToast);

  function handleAssignToAccount(
    emailTasks: CreationTask[],
    retailer: RetailerId,
    target: { existingGroupId?: string; newGroupName?: string },
    runNow: boolean
  ) {
    if (!emailTasks.length) return;
    const retailerLabel = RETAILERS.find(r => r.id === retailer)?.name ?? retailer;
    let targetGroupId = target.existingGroupId || '';
    let nextGroups = [...accountQueue.groups];

    if (!targetGroupId) {
      const cleanName = (target.newGroupName || '').trim() || `${retailerLabel} ${new Date().getMonth() + 1}/${new Date().getDate()}`;
      targetGroupId = crypto.randomUUID();
      nextGroups = [{ id: targetGroupId, retailer, name: cleanName, tasks: [] }, ...nextGroups];
    }

    const targetGroup = nextGroups.find(g => g.id === targetGroupId);
    if (!targetGroup) return;

    const createdIds: string[] = [];
    const updatedTasks = [...targetGroup.tasks];
    // One email may only have one task per retailer across ALL groups: assigning the
    // same email twice used to create duplicate rows (and duplicate account attempts).
    const existingEmailIds = new Map<string, string>();
    for (const g of nextGroups) {
      if (g.retailer !== retailer) continue;
      for (const t of g.tasks) existingEmailIds.set(t.email.toLowerCase(), t.id);
    }

    for (let idx = 0; idx < emailTasks.length; idx++) {
      const src = emailTasks[idx];
      const existingId = existingEmailIds.get(src.email.toLowerCase());
      if (existingId) {
        createdIds.push(existingId);
        continue;
      }
      const id = crypto.randomUUID();
      createdIds.push(id);
      existingEmailIds.set(src.email.toLowerCase(), id);
      const preservedProxy = resolvePreservedProxyFields(src, proxies, idx);
      const newTask: AccountTask = {
        id,
        retailer,
        email: src.email,
        password: src.password,
        firstName: src.firstName,
        lastName: src.lastName,
        birthdate: src.birthdate,
        proxy: preservedProxy.proxy,
        proxyGroupId: preservedProxy.proxyGroupId,
        imapAccountId: src.imapAccountId,
        imapEmail: src.imapEmail,
        sourceEmailTaskId: src.id,
        warmupEnabled: true,
        addedAt: Date.now(),
        status: 'pending'
      };
      updatedTasks.unshift(newTask);
    }

    nextGroups = nextGroups.map(g => (g.id === targetGroupId ? { ...g, tasks: updatedTasks } : g));
    if (saveAccountCreationQueue(nextGroups)) {
      setAccountQueue({ groups: nextGroups, error: '' });
      setFocusAccountGroupId(targetGroupId);
      logCreatorEvent('queue.assign_to_account', {
        retailer,
        groupName: targetGroup.name,
        count: emailTasks.length,
        runNow,
        emails: emailTasks.map(t => t.email)
      }, { retailer });
      showToast(
        `Assigned ${emailTasks.length} ${emailTasks.length === 1 ? 'account' : 'accounts'} to ${retailerLabel} group "${targetGroup.name}".`
      );
      if (runNow && createdIds[0]) {
        setManagerTab('accounts');
        setExternalAccountRunRequest({ taskId: createdIds[0], nonce: Date.now() });
      }
    }
  }

  return (
    <section {...workspaceScroll} className={`email-workspace${creator ? ' email-creator-workspace' : ''}`} aria-label={creator ? 'Creator workspace' : 'Emails workspace'}>
      <header className="email-header">
        <div className="email-page-title">
          <span className="email-page-icon">{creator ? <WandSparkles size={21} aria-hidden="true"/> : manager ? <Users size={21} aria-hidden="true"/> : <InboxIcon size={21} aria-hidden="true"/>}</span>
          <div>
            <h1>{creator ? 'Creator' : 'Emails'}</h1>
            {!creator && <p className="email-summary">
              <strong>{accounts.length.toLocaleString()} {accounts.length===1?'saved mailbox':'saved mailboxes'}</strong>
              <span data-tone="positive"><i aria-hidden="true"/>{mailboxSummary.connected.toLocaleString()} connected</span>{mailboxSummary.attention>0&&<span data-tone="warning">{mailboxSummary.attention.toLocaleString()} needs attention</span>}{mailboxSummary.pending>0&&<span>{mailboxSummary.pending.toLocaleString()} not connected</span>}
            </p>}
          </div>
        </div>
        <div className="email-actions" aria-label="Email tools">
          <CreatorTestLoggerBar showIdleButton={creator} />
          {!manager && <button type="button" className="email-control" disabled={!canLoadConnected || !connected.length || refreshing}
            onClick={() => void refreshInboxes(connected)}><RefreshCw size={15} aria-hidden="true"/>
            {refreshing ? 'Refreshing ' + inboxBatch?.done + '/' + inboxBatch?.total : 'Refresh all'}
          </button>}
          {!creator && manager && <button type="button" className="email-control" disabled={!accounts.length}
            onClick={() => openDialog({ kind: 'export', ids: selection.map(item => item.id) })}><Download size={15} aria-hidden="true"/>Export accounts</button>}
          {creating ? (
            emailCreatorProvider === 'apple' ? (
              <button
                type="button"
                className="email-control email-primary"
                disabled={!icloudQueue.groups.length}
                title={icloudQueue.groups.length ? 'Add an Apple iCloud account' : 'Add a group first'}
                onClick={() => setAddingIcloudTask(true)}
              >
                <Plus size={15} aria-hidden="true"/>Add Task
              </button>
            ) : (
              <button
                type="button"
                className="email-control email-primary"
                disabled={!connected.length || !creationQueue.groups.length}
                title={!connected.length ? 'Connect an email account first' : creationQueue.groups.length ? undefined : 'Add a group first'}
                onClick={() => setAddingCreationTask(true)}
              >
                <Plus size={15} aria-hidden="true"/>Add Task
              </button>
            )
          ) : creatingAccounts ? <button type="button" className="email-control email-primary" disabled={!accountQueue.groups.length}
            title={accountQueue.groups.length ? undefined : 'Add a retailer group first'} onClick={() => setAddingAccountTask(true)}>
            <Plus size={15} aria-hidden="true"/>Add Task
          </button> : <button type="button" className="email-control email-primary" disabled={!canEditAccounts} onClick={() => {
            if (!manager) {
              useProfileStore.getState().setActiveTab('email-connected');
            }
            openDialog({ kind: 'import' });
          }}><Upload size={15} aria-hidden="true"/>Add account</button>}
        </div>
      </header>
      {!creator && <div className="email-tabs" role="tablist" aria-label="Email views">
        <button type="button" role="tab" aria-selected={inboxesActive} onClick={()=>useProfileStore.getState().setActiveTab('email-accounts')}><InboxIcon size={15}/>Inbox</button>
        <button type="button" role="tab" aria-selected={activeTab==='email-connected'} onClick={()=>useProfileStore.getState().setActiveTab('email-connected')}><Link2 size={15}/>Connected Accounts</button>
      </div>}
      {creator && <div className="email-tabs" role="tablist" aria-label="Creator views" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const order: ('create' | 'accounts')[] = ['create', 'accounts'];
        const curIdx = managerTab === 'accounts' ? 1 : 0;
        const next = event.key === 'Home' ? 'create'
          : event.key === 'End' ? 'accounts'
          : event.key === 'ArrowRight' ? order[(curIdx + 1) % order.length]
          : order[(curIdx - 1 + order.length) % order.length];
        setManagerTab(next);
        event.currentTarget.querySelector<HTMLButtonElement>('#email-tab-' + next)?.focus();
      }}>
        <button type="button" role="tab" id="email-tab-create" aria-controls="email-create-panel"
          aria-selected={managerTab === 'create'} tabIndex={managerTab === 'create' ? 0 : -1} onClick={() => setManagerTab('create')}><MailPlus size={15} aria-hidden="true"/>Create Emails</button>
        <button type="button" role="tab" id="email-tab-accounts" aria-controls="email-accounts-panel"
          aria-selected={managerTab === 'accounts'} tabIndex={managerTab === 'accounts' ? 0 : -1} onClick={() => setManagerTab('accounts')}><ShoppingBag size={15} aria-hidden="true"/>Create Accounts</button>
      </div>}
      {activeSignIn && (!showingActiveTask || creating) && (
        <div className="email-notice email-task-notice">
          <p role="status">
            Microsoft sign-in {activeSignIn.index} of {activeSignIn.total}{signingInAccount && <> · {signingInAccount.email}</>}
            {(activeProgress?.wait || (!activeSignIn.id && taskProgress['']?.wait)) && (
              <>. {activeProgress?.wait || taskProgress['']?.wait}</>
            )}
          </p>
          {taskControls}
        </div>
      )}
      {!creator && status && <p role="status" className="email-notice">{status}</p>}
      {!creator && error && <p role="alert" className="email-notice email-error">{error}</p>}
      {!creator && viewError && <p role="alert" className="email-notice email-error">{viewError}</p>}
      {mailboxApproval && <section aria-label="Microsoft approval" className="email-info-card email-approval" data-tone="warning">
        <h3 className="font-semibold">{mailboxApproval.kind === 'setup' ? 'Finishing Outlook setup' : mailboxApproval.kind === 'deletion' ? 'Enabling deletion' : 'Test-email permission'}</h3>
        <p className="break-all">{mailboxApproval.email}</p>
        <p role="status">{cancelingApproval === mailboxApproval.requestId ? 'Canceling this request…' : mailboxApproval.wait}</p>
        <p>{mailboxApproval.managed ? mailboxApproval.manual ? 'Complete the account check in the managed browser, or cancel this request here.' : 'Setup is running automatically. You can keep using other inboxes.'
          : 'If you closed Microsoft’s browser window, cancel this request here before retrying.'}</p>
        <div className="email-actions">
          <button className="email-control" disabled={cancelingApproval === mailboxApproval.requestId}
            onClick={() => void cancelMailboxApproval(mailboxApproval)}>Cancel pending approval</button>
          {(creating || mailboxApproval.accountId !== account?.id) && <button className="email-control" onClick={() => {
            const item = accounts.find(entry => entry.id === mailboxApproval.accountId);
            if (item) showInDirectory(item);
          }}>Show account</button>}
        </div>
      </section>}
      {(creatorOpened || creator) && (
        <>
          <div id="email-create-panel" role="tabpanel" aria-labelledby="email-tab-create" className={creating ? 'email-tab-panel' : 'hidden'}>
            <div className="account-creation-workspace">
              <section className="email-panel account-retailer-strip" aria-label="Email providers">
                <div className="email-panel-heading">
                  <div>
                    <h2>Email Providers</h2>
                    <p className="email-muted">Select a provider</p>
                  </div>
                </div>
                <ul className="account-retailer-list">
                  {([
                    { id: 'outlook' as const, label: 'Outlook', description: 'Create @outlook.com email accounts', live: outlookLive },
                    { id: 'apple' as const, label: 'Apple', description: 'Create iCloud+ Hide My Email aliases (5/hr)', live: icloudLive }
                  ]).map(provider => {
                    const isSelected = emailCreatorProvider === provider.id;
                    const pActive = provider.live.runningCount > 0 || provider.live.queuedCount > 0;
                    return (
                      <li
                        key={provider.id}
                        className="account-retailer-item"
                        data-current={isSelected ? 'true' : undefined}
                      >
                        <button
                          type="button"
                          className="account-retailer-button"
                          aria-current={isSelected ? 'true' : undefined}
                          title={`${provider.label} — ${provider.live.runningCount}/${MAX_INTEGRATION_SLOTS} slots running · ${provider.live.queuedCount} queued`}
                          onClick={() => setEmailCreatorProvider(provider.id)}
                        >
                          <span className="account-retailer-icon">
                            <EmailCreatorProviderIcon provider={provider.id} size={22} />
                          </span>
                          <span className="account-retailer-label">{provider.label}</span>
                          <span className="account-retailer-live-count" data-active={pActive ? 'true' : undefined}>
                            {provider.live.runningCount}/{MAX_INTEGRATION_SLOTS}{provider.live.queuedCount > 0 ? ` · ${provider.live.queuedCount}q` : ''}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>

              <div className={emailCreatorProvider === 'outlook' ? 'flex-1 min-h-0 flex flex-col' : 'hidden'}>
                <EmailCreationQueue queue={creationQueue} onQueueChange={setCreationQueue}
                  addingTask={addingCreationTask} onCloseTask={() => setAddingCreationTask(false)}
                  proxies={proxies}
                  accounts={accounts}
                  onConnectEmail={() => {
                    useProfileStore.getState().setActiveTab('email-connected');
                    openDialog({ kind: 'import' });
                  }}
                  onConnectTasks={connectCreationTasks}
                  onOpenInbox={openInbox}
                  onShowAccount={showInDirectory}
                  connectingAccountIds={[...(activeSignIn?.id ? [activeSignIn.id] : []), ...queuedIds]}
                  connectionErrors={Object.fromEntries(
                    Object.entries(taskProgress).flatMap(([id, entry]) =>
                      id && entry?.state === 'failed' && entry.error ? [[id, entry.error]] : []
                    )
                  )}
                  connectionWaits={Object.fromEntries(
                    Object.entries(taskProgress).flatMap(([id, entry]) =>
                      id && entry?.state === 'running' && entry.wait ? [[id, entry.wait]] : []
                    )
                  )}
                  accountQueue={accountQueue}
                  onAssignToAccount={handleAssignToAccount}
                  onRunAccountTask={accountTaskId => {
                    setManagerTab('accounts');
                    setExternalAccountRunRequest({ taskId: accountTaskId, nonce: Date.now() });
                  }}
                  onOpenAccountGroup={groupId => {
                    setFocusAccountGroupId(groupId);
                    setManagerTab('accounts');
                  }}
                  onActiveStateChange={state => {
                    emailActiveStateRef.current = state;
                    setOutlookLive(prev =>
                      prev.runningCount === state.runningCount && prev.queuedCount === state.queuedCount ? prev : state
                    );
                    syncActiveTasksToDesktop();
                  }}
                  integrationCounts={integrationCounts}
                  onSelectIntegration={handleSelectIntegration}/>
              </div>

              <div className={emailCreatorProvider === 'apple' ? 'flex-1 min-h-0 flex flex-col' : 'hidden'}>
                <IcloudHideMyEmailQueue
                  queue={icloudQueue}
                  onQueueChange={setIcloudQueue}
                  addingTask={addingIcloudTask}
                  onCloseTask={() => setAddingIcloudTask(false)}
                  proxies={proxies}
                  onActiveStateChange={state => {
                    icloudActiveStateRef.current = state;
                    setIcloudLive(prev =>
                      prev.runningCount === state.runningCount && prev.queuedCount === state.queuedCount ? prev : state
                    );
                    syncActiveTasksToDesktop();
                  }}
                  integrationCounts={integrationCounts}
                  onSelectIntegration={handleSelectIntegration}
                />
              </div>
            </div>
          </div>
          <div id="email-accounts-panel" role="tabpanel" aria-labelledby="email-tab-accounts" className={creatingAccounts ? 'email-tab-panel' : 'hidden'}>
            <AccountCreationQueue
              queue={accountQueue}
              onQueueChange={setAccountQueue}
              emailQueue={creationQueue}
              icloudQueue={icloudQueue}
              addingTask={addingAccountTask}
              onCloseTask={() => setAddingAccountTask(false)}
              proxies={proxies}
              accounts={accounts}
              focusGroupId={focusAccountGroupId}
              onClearFocusGroup={() => setFocusAccountGroupId('')}
              focusRetailer={focusAccountRetailer}
              externalRunRequest={externalAccountRunRequest}
              onClearExternalRun={() => setExternalAccountRunRequest(null)}
              onActiveStateChange={state => {
                accountActiveStateRef.current = state;
                syncActiveTasksToDesktop();
              }}
              onRetailerCountsChange={counts => {
                setRetailerLive(prev => {
                  let same = true;
                  for (const r of RETAILERS) {
                    const a = prev[r.id];
                    const b = counts[r.id];
                    if (!a || !b || a.runningCount !== b.runningCount || a.queuedCount !== b.queuedCount) {
                      same = false;
                      break;
                    }
                  }
                  return same ? prev : counts;
                });
              }}
              integrationCounts={integrationCounts}
              onSelectIntegration={handleSelectIntegration}
            />
          </div>
        </>
      )}
      {manager ? (
        <>
          {!creator && <div id="email-connected-panel" role="tabpanel" aria-labelledby="email-tab-connected" className="email-tab-panel">
          <div className="email-management-layout">
            <section className="email-panel email-account-panel" aria-label="Manage email accounts">
              <div className="email-list-toolbar">
                <div className={"email-directory-tools "+(!creator?"email-connected-tools":"")}>
                  <label className="email-search">
                    <Search size={15} aria-hidden="true"/>
                    <input className="email-field" type="search" aria-label="Search accounts" placeholder="Search connected emails"
                      value={search} onChange={event => { setSearch(event.target.value); setChecked([]); }}/>
                  </label>
                  {creator&&<select className="email-field email-domain-filter" aria-label="Filter account domain" value={accountDomain}
                    onChange={event => { setDirectoryDomain(event.target.value); setChecked([]); }}>
                    <option value="">All domains</option>
                    {inboxScope.domains.map(value => <option key={value} value={value}>@{value}</option>)}
                  </select>}
                  {!creator&&<><select className="email-field" aria-label="Filter account status" value={filter} onChange={event=>{setFilter(event.target.value as typeof filter);setChecked([]);}}><option value="all">All statuses</option>{accountStatuses.map(value=><option key={value} value={value}>{inboxStatusLabel(value)}</option>)}</select><select className="email-field" aria-label="Sort accounts by" value={sortBy} onChange={event=>{const value=event.target.value as EmailSort;setSortBy(value);setDirection(value==='refreshed'?'desc':'asc');}}><option value="email">Sort: Email</option><option value="provider">Sort: Provider</option><option value="status">Sort: Status</option><option value="refreshed">Sort: Last synced</option></select></>}
                  <button type="button" className="email-control email-icon-control" aria-label="Account filters" title="Account filters"
                    aria-expanded={showFilters} aria-controls="email-account-filters" onClick={() => setShowFilters(value => !value)}><SlidersHorizontal size={15} aria-hidden="true"/></button>
                  <button type="button" className="email-control email-icon-control" aria-label="Account actions" title="Account actions"
                    aria-haspopup="menu" onClick={accountActions}><Ellipsis size={17} aria-hidden="true"/></button>
                </div>
                {showFilters && <div id="email-account-filters" className="email-advanced-filters">
                  <div className="email-filters">
                    <select className="email-field" aria-label="Filter account provider" value={providerFilter}
                      onChange={event => { setProviderFilter(event.target.value as typeof providerFilter); setChecked([]); }}>
                      <option value="all">All providers</option>
                      {(Object.keys(providerNames) as EmailProvider[]).map(provider => <option key={provider} value={provider}>{providerNames[provider]}</option>)}
                    </select>
                    <select className="email-field email-domain-filter" aria-label="Filter account domain" value={accountDomain}
                      onChange={event => { setDirectoryDomain(event.target.value); setChecked([]); }}>
                      <option value="">All domains</option>
                      {inboxScope.domains.map(value => <option key={value} value={value}>@{value}</option>)}
                    </select>
                  </div>
                  <div className="email-sort-controls">
                    <button type="button" className="email-control email-icon-control" aria-label={direction === 'asc' ? 'Sort descending' : 'Sort ascending'}
                      onClick={() => setDirection(direction === 'asc' ? 'desc' : 'asc')}>{direction === 'asc' ? <ArrowUp size={15} aria-hidden="true"/> : <ArrowDown size={15} aria-hidden="true"/>}</button>
                    <span className="email-muted text-xs">Organized automatically by provider</span>
                  </div>
                </div>}
                {(selection.length > 0 || toolbarActions.length > 0) && <div className="email-bulk-actions">
                  {!!selection.length && <span className="email-selection-count" role="status">{selection.length.toLocaleString()} selected</span>}
                  {!!selection.length && <button type="button" className="email-control" disabled={!canLoadConnected || !refreshable.length || refreshing}
                    onClick={() => void refreshInboxes(refreshable)}><RefreshCw size={14} aria-hidden="true"/>
                    {refreshing ? 'Refreshing ' + inboxBatch?.done + '/' + inboxBatch?.total : 'Refresh selected (' + refreshable.length + ')'}
                  </button>}
                  {toolbarActions.map(action => 'label' in action && <button type="button" key={action.label} className="email-control email-primary"
                    disabled={action.disabled} onClick={action.onSelect}>{action.icon && <action.icon size={14} aria-hidden="true"/>}{action.label}</button>)}
                </div>}
              </div>
              <div {...accountScroll} aria-label="Email accounts" className="email-account-list">
                {!visible.length && !busy && <div className="email-empty">
                  <Users size={24} aria-hidden="true"/>
                  <p>{accounts.length ? 'No accounts match this view.' : 'Import accounts or connect an Outlook mailbox to get started.'}</p>
                  {(search || filter !== 'all' || providerFilter !== 'all' || accountDomain) && <button type="button" className="email-control" onClick={clearAccountFilters}>Clear filters</button>}
                </div>}
                {!!visible.length && <table className="email-table email-directory-table" aria-label="Saved email accounts">
                  <colgroup><col className="email-check-column"/><col/><col className="email-status-column"/><col className="email-sync-column"/></colgroup>
                  <thead><tr>
                    <th scope="col"><input type="checkbox" aria-label="Select all accounts in this view" disabled={busy}
                      checked={selection.length === visible.length}
                      ref={element => { if (element) element.indeterminate = selection.length > 0 && selection.length < visible.length; }}
                      onChange={event => setChecked(event.target.checked ? visible.map(item => item.id) : [])}/></th>
                    <th scope="col">
                      <button type="button" className="email-table-sort" onClick={() => {
                        if (sortBy === 'email') setDirection(direction === 'asc' ? 'desc' : 'asc');
                        else { setSortBy('email'); setDirection('asc'); }
                      }}>Email {sortBy === 'email' && (direction === 'asc' ? <ArrowUp size={12} aria-hidden="true"/> : <ArrowDown size={12} aria-hidden="true"/>)}</button>
                    </th>
                    <th scope="col">Status</th><th scope="col" className="email-sync-cell">Last synced</th>
                  </tr></thead>
                  {accountSections.map(provider => {
                    const rows = directoryRows.filter(item => item.provider === provider);
                    if (!rows.length) return null;
                    const collapsed = !!collapsedProviders[provider];
                    const checkedRows = rows.filter(item => checked.includes(item.id)).length;
                    return <tbody key={provider}>
                      <tr><th colSpan={4} scope="rowgroup">
                        <div className="email-provider-heading">
                          <input type="checkbox" aria-label={'Select all ' + providerNames[provider] + ' accounts in this view'}
                            disabled={busy} checked={checkedRows === rows.length}
                            ref={element => { if (element) element.indeterminate = checkedRows > 0 && checkedRows < rows.length; }}
                            onChange={event => {
                              const ids = new Set(rows.map(item => item.id));
                              setChecked(current => event.target.checked ? [...current.filter(id => !ids.has(id)), ...ids] : current.filter(id => !ids.has(id)));
                            }}/>
                          <button type="button" aria-expanded={!collapsed} className="email-provider-toggle"
                            aria-label={(collapsed ? 'Expand ' : 'Collapse ') + providerNames[provider] + ' (' + rows.length + ')'}
                            onClick={() => setCollapsedProviders(current => ({ ...current, [provider]: !collapsed }))}>
                            {providerNames[provider]} <span className="email-provider-count">{rows.length}</span>
                            {!!checkedRows && <span className="email-provider-selected">{checkedRows} selected</span>}
                            {collapsed ? <ChevronRight size={14} aria-hidden="true"/> : <ChevronDown size={14} aria-hidden="true"/>}
                          </button>
                        </div>
                      </th></tr>
                      {!collapsed && rows.map(item => {
                        const label = activeSignIn?.id === item.id ? 'Signing in' : queuedIds.includes(item.id) ? 'Queued' : inboxes[item.id]?.loading ? 'Refreshing' : getStatus(item);
                        const displayLabel = creator ? label : inboxStatusLabel(label);
                        return (
                          <tr key={item.id} className="email-account-row" data-account-id={item.id} data-current={directoryAccount?.id === item.id} data-checked={checked.includes(item.id)}
                            onContextMenu={event => {
                              if (checked.includes(item.id)) context.open(event, menuItems(selection));
                              else { selectAccount(item.id); context.open(event, menuItems([item])); }
                            }}>
                            <td><input type="checkbox" disabled={busy} aria-label={'Select ' + item.email} checked={checked.includes(item.id)}
                              onChange={event => {
                                setSelected(item.id);
                                setChecked(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id));
                              }}/></td>
                            <td><button type="button" className="email-account-select" aria-label={item.email + ' ' + displayLabel}
                              aria-current={directoryAccount?.id === item.id ? 'true' : undefined}
                              onClick={() => selectAccount(item.id)}>
                              <span className="email-avatar" aria-hidden="true">{item.email.slice(0, 2).toUpperCase()}</span>
                              <span className="email-account-label">
                                <span className="email-account-address" title={item.email}>{item.email}</span>
                              </span>
                            </button></td>
                            <td><span className="email-badge" data-tone={statusTone[label]}>{displayLabel}</span></td><td className="email-sync-cell">{refreshedAt[item.id]?new Date(refreshedAt[item.id]).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"Never synced"}</td>
                          </tr>
                        );
                      })}
                    </tbody>;
                  })}
                </table>}
              </div>
              {!!visible.length && <div className="email-directory-footer">
                <span aria-live="polite">{visible.length.toLocaleString()} {visible.length === 1 ? 'account' : 'accounts'}</span>
              </div>}
            </section>
            <section className="email-panel" aria-label="Email details">
              <div className="email-panel-heading"><h2>Email details</h2>
                {account?.connected && <button type="button" className="email-control email-icon-control" aria-label="Refresh inbox" title="Refresh inbox"
                  disabled={!canLoadConnected || inbox?.loading} onClick={() => void loadInbox(account.id, true)}><RefreshCw size={15} aria-hidden="true"/></button>}
              </div>
              {account ? <EmailAccountDetails key={account.id} api={api} account={account}
                backupInbox={backup?.email} status={getStatus(account)} lastSynced={refreshedAt[account.id]}
                browserConnection={account.proxyConnection?.mode === 'group'
                  ? proxies?.groups.find(item => item.id === account.proxyConnection?.groupId)?.name ?? 'Unavailable proxy group' : undefined}
                canEdit={canEditAccounts && !inbox?.loading} onOpen={() => openInbox(account)}
                onEdit={() => openDialog({ kind: 'edit', id: account.id })}
                onSendTest={api.sendTestEmail ? () => openDialog({ kind: 'send-test', id: account.id }) : undefined}
                sendTestBusy={testPending === 'resend'}>
                {accountNotices}
                {setup}
                {account.connected && inbox?.error && <p className="email-error" role="alert">{inbox.error}</p>}
              </EmailAccountDetails> : <div className="email-empty"><p>Select an email to see its details.</p></div>}
            </section>
          </div>
          </div>}
        </>
      ) : (
        <section className="email-inbox-area" aria-label="Selected email account">
          <div className="email-panel email-inbox-picker">
            <span className="email-page-icon email-at-icon"><AtSign size={18} aria-hidden="true"/></span>
            <label className="email-form-field"><span>Domain</span>
              <select className="email-field" aria-label="Domain" value={inboxScope.domain} onChange={event => {
                const domain = event.target.value;
                setInboxDomain(domain);
                setOrderInboxMissing(false);
                setError('');
              }}>
                <option value="">All domains</option>
                {inboxScope.domains.map(domain => <option key={domain} value={domain}>@{domain}</option>)}
              </select>
            </label>
            <label className="email-form-field email-inbox-search"><span>Find inbox</span><input className="email-field" type="search" aria-label="Search inboxes" placeholder="Search email…" value={inboxSearch} onChange={event=>setInboxSearch(event.target.value)}/></label>
            <label className="email-form-field email-current-inbox"><span>Current inbox</span>
              <select className="email-field" aria-label="Current inbox" value={account?.id ?? ''} disabled={!inboxOptions.length}
                onChange={event => { setInboxAccountId(event.target.value); setOrderInboxMissing(false); setError(''); }}>
                {!account && <option value="">{inboxOptions.length ? 'Choose an inbox' : 'No inboxes'}</option>}
                {inboxOptions.filter(item=>item.id===account?.id||item.email.toLowerCase().includes(inboxSearch.trim().toLowerCase())).map(item => <option key={item.id} value={item.id}>{item.email}</option>)}
              </select>
            </label>
            {account && <div className="email-picker-actions">
              <span className="email-badge" data-tone={statusTone[getStatus(account)]}>{inboxStatusLabel(getStatus(account))}</span>
              {account.connected && <button type="button" className="email-control" aria-label="Refresh inbox" title="Refresh inbox"
                disabled={!canLoadConnected || inbox?.loading} onClick={() => void loadInbox(account.id, true)}>
                <RefreshCw size={15} aria-hidden="true"/><span>Refresh inbox</span>
              </button>}
            </div>}
          </div>
          {accountNotices}
          {account?.connected && <>
            {inbox?.loading && <p role="status" className="email-notice email-muted">Loading inbox…</p>}
            {inbox?.error && <p role="alert" className="email-notice email-error">{inbox.error}</p>}
            {messageAction && (
              <div className="email-info-card">
                {messageAction.pending ? <p role="status">{account.provider === 'outlook'
                  ? account.deletionAccess === 'ready' ? 'Moving the selected message to Deleted Items…'
                    : 'Waiting for Microsoft’s one-time deletion approval, then moving the selected message…'
                  : 'Moving the selected message to Trash…'}</p>
                  : <p role={['failed', 'unknown', 'unavailable', 'declined'].includes(messageAction.result?.status ?? '') ? 'alert' : 'status'}>
                    {messageAction.result?.message}
                  </p>}
                {messageAction.pending && account.provider === 'outlook' && account.deletionAccess !== 'ready' &&
                  <button className="email-control" onClick={() => void cancelDeletionAuthorization(account.id)}>Cancel permission request</button>}
                {messageAction.result?.status === 'unknown' && <button className="email-control" disabled={inbox?.loading}
                  onClick={() => void loadInbox(account.id, true)}>Check move status</button>}
              </div>
            )}
            {inbox?.messages && <EmailInbox key={account.id} api={api} active={inboxesActive} account={account} messages={inbox.messages}
              refreshNonce={inbox.refreshNonce ?? 0}
              hasMore={!!inbox.nextCursor} loadingOlder={!!inbox.loading} onLoadOlder={() => void loadOlder(account.id)}
              deleteBusy={!!messageAction?.pending || !!inbox.loading || messageAction?.result?.status === 'unknown' ||
                !!deletionPending[account.id] || account.deletionAccess === 'reconnect' ||
                (account.provider === 'outlook' && account.deletionAccess !== 'ready' && !!mailboxApproval)}
              blockedMessageId={messageAction?.result?.status === 'unknown' ? messageAction.messageId : undefined}
              onDelete={deleteMessage} onDeleteMany={deleteMessages} onOpenLinkedOrder={onOpenLinkedOrder}/>}
          </>}
          {account && !account.connected && <div className="email-panel email-empty">
            <InboxIcon size={24} aria-hidden="true"/><p>Finish connecting {account.email} to read its messages.</p>
            <button type="button" className="email-control" onClick={() => showInDirectory(account)}>Open account</button>
          </div>}
          {!account && !busy && !orderVisitPending && <div className="email-panel email-empty"><InboxIcon size={24} aria-hidden="true"/>
            <p>{accounts.length ? 'Choose an inbox to read its messages.' : 'Import an email account to start reading messages.'}</p>
          </div>}
        </section>
      )}
      {context.menu}
      {dialog?.kind === 'export' && <EmailAccountExport api={api} accounts={accounts} selectedIds={dialog.ids}
        onClose={closeDialog} onExport={setStatus} />}
      {dialog?.kind === 'import' && (
        <EmailDialog title="Add account" onClose={closeDialog}>
          <EmailAccountImport api={api} accounts={accounts} disabled={busy} onImport={(updated, added) => {
            const previousIds = new Set(accounts.map(item => item.id));
            const addedAccounts = updated.filter(item => !previousIds.has(item.id));
            setAccounts(updated);
            if (addedAccounts[0]) setSelected(addedAccounts[0].id);
            else setSelected(current => current || updated[0]?.id || '');
            closeDialog();

            const imapToConnect = addedAccounts.filter(item => item.provider !== 'outlook' && !item.connected);
            const outlookToConnect = addedAccounts.filter(item => item.provider === 'outlook' && !item.connected);
            if (imapToConnect.length) {
              void (async () => {
                for (const item of imapToConnect) {
                  await loadInbox(item.id, false);
                }
              })();
            }
            if (outlookToConnect.length && canEditAccounts) {
              connectQueue(outlookToConnect.map(item => item.id));
            }
            const autoConnecting = imapToConnect.length + (canEditAccounts ? outlookToConnect.length : 0);
            setStatus(
              autoConnecting > 0
                ? `Added ${added} ${added === 1 ? 'account' : 'accounts'} and connecting…`
                : `Added ${added} ${added === 1 ? 'account' : 'accounts'}.`
            );
          }} />
        </EmailDialog>
      )}
      {editorAccount && (
        <EmailDialog title="Edit account" onClose={closeDialog}>
          <EmailAccountEditor key={editorAccount.id} api={api} account={editorAccount} imapAccounts={imapAccounts} onSave={(updated, message) => {
            replace(updated);
            if (updated.provider !== 'outlook' && !updated.connected) {
              setInboxes(current => { const next = { ...current }; delete next[updated.id]; return next; });
              void loadInbox(updated.id, false);
            }
            setStatus(updated.provider !== 'outlook' && !updated.connected ? `${message} Connecting…` : message);
            if (updated.provider !== 'outlook') closeDialog();
          }} />
          {status && <p role="status" className="mt-3 text-sm">{status}</p>}
        </EmailDialog>
      )}
      {sendTestAccount && (
        <EmailDialog title="Send test email" onClose={closeDialog}>
          <div className="space-y-3 text-sm">
            {sendTestAccount.backupEmail ? (
              <>
                <p>Review the destination before sending a test email via Microsoft Graph:</p>
                <dl className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/70 dark:bg-slate-900/50">
                  <div><dt className="text-xs font-semibold text-slate-500 dark:text-slate-400">From mailbox</dt><dd className="break-all font-medium">{sendTestAccount.email}</dd></div>
                  <div><dt className="text-xs font-semibold text-slate-500 dark:text-slate-400">Destination (To)</dt><dd className="break-all font-semibold text-violet-700 dark:text-violet-300">{sendTestAccount.backupEmail}</dd></div>
                  <div><dt className="text-xs font-semibold text-slate-500 dark:text-slate-400">Subject</dt><dd>Habibi Cart test email</dd></div>
                  <div><dt className="text-xs font-semibold text-slate-500 dark:text-slate-400">Message</dt><dd>This is a test message from Habibi Cart.</dd></div>
                </dl>
              </>
            ) : (
              <p role="alert" className="text-amber-700 dark:text-amber-300">
                No backup destination email is saved on <strong>{sendTestAccount.email}</strong> yet. Add a backup email under Edit account first.
              </p>
            )}
            {dialogError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{dialogError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={emailButton} onClick={closeDialog} autoFocus>Cancel</button>
              {sendTestAccount.backupEmail ? (
                <button
                  type="button"
                  className={primary}
                  disabled={testEmailPending[sendTestAccount.id] === 'resend'}
                  onClick={() => void sendTestAgain(sendTestAccount)}
                >
                  {testEmailPending[sendTestAccount.id] === 'resend' ? 'Sending…' : 'Send test email'}
                </button>
              ) : (
                <button
                  type="button"
                  className={primary}
                  onClick={() => openDialog({ kind: 'edit', id: sendTestAccount.id })}
                >
                  Edit account
                </button>
              )}
            </div>
          </div>
        </EmailDialog>
      )}
      {dialog?.kind === 'remove' && (
        <EmailDialog title={dialog.entries.length === 1 ? 'Remove Account' : 'Remove Accounts'} onClose={() => { if (!busy) closeDialog(); }}>
          <div className="space-y-3 text-sm">
            <p>Removal clears the local account and connection in Habibi Cart. Your provider keeps the mailbox and its messages.</p>
            {removalIds.size > 0 && (
              <div>
                <h3 className="font-semibold">Accounts to remove</h3>
                <ul className="list-inside list-disc">
                  {removalEntries.filter(entry => !entry.reason).map(entry => <li key={entry.id} className="break-all">{entry.email}</li>)}
                </ul>
              </div>
            )}
            {removalEntries.some(entry => entry.reason) && (
              <div>
                <h3 className="font-semibold">Cannot remove</h3>
                <ul className="list-inside list-disc">
                  {removalEntries.filter(entry => entry.reason).map(entry =>
                    <li key={entry.id} className="break-words">{entry.email} · {entry.reason}</li>)}
                </ul>
              </div>
            )}
            {affectedLinks.length > 0 && (
              <div>
                <h3 className="font-semibold">Backup inbox links to clear</h3>
                <ul className="list-inside list-disc">
                  {affectedLinks.map(link => <li key={link.accountId} className="break-words">
                    {link.email} · linked to {accounts.find(item => item.id === link.backupAccountId)?.email}
                  </li>)}
                </ul>
                <p>The listed Outlook accounts and their backup email addresses will be kept.</p>
              </div>
            )}
            {dialogError && <p role="alert" className="text-red-700 dark:text-red-300">{dialogError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={emailButton} disabled={busy} onClick={closeDialog} autoFocus>Cancel</button>
              <button type="button" className={`${emailButton} border-transparent bg-red-700 text-white hover:bg-red-800`}
                disabled={busy || !removalIds.size} onClick={removeReviewedAccounts}>
                Remove {removalIds.size} {removalIds.size === 1 ? 'account' : 'accounts'}
              </button>
            </div>
          </div>
        </EmailDialog>
      )}
      {dialog?.kind === 'proxy' && (
        <EmailDialog title="Change proxy group" onClose={closeDialog}>
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const groupId = String(new FormData(event.currentTarget).get('proxy-group'));
            void updateConnections(() => api.setProxyConnection({ ids: dialog.ids, connection: connectionChoice(groupId) }));
          }}>
            <p className="text-sm">Change the browser connection for these {dialog.ids.length} Outlook accounts. Retained sessions will be cleared.</p>
            <ul className="text-sm">{accounts.filter(account => dialog.ids.includes(account.id)).map(account => <li key={account.id}>{account.email}</li>)}</ul>
            <ConnectionScope />
            <label className="flex flex-col gap-1 text-sm">Outlook browser connection
              <select aria-label="Outlook browser connection" name="proxy-group" className={emailField} defaultValue="">
                <ConnectionOptions settings={proxies} value="" />
              </select>
            </label>
            {(proxyError || dialogError) && <p role="alert" className="text-sm text-red-700">{dialogError || proxyError}</p>}
            <button className={primary} disabled={busy}>Save browser connection</button>
          </form>
        </EmailDialog>
      )}
      {dialog?.kind === 'link' && (
        <EmailDialog title="Choose Backup Inbox" onClose={closeDialog}>
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const backupAccountId = String(new FormData(event.currentTarget).get('backup'));
            void run(async () => {
              const result = await api.linkBackupInbox({ ids: dialog.ids, backupAccountId });
              if (result.error !== undefined) { setDialogError(result.error); return; }
              for (const updated of result.value) replace(updated);
              setStatus(`Backup inbox linked to ${result.value.length} Outlook accounts.`);
              closeDialog();
            });
          }}>
            <p className="text-sm">This inbox will be linked to {dialog.ids.length} Outlook {dialog.ids.length === 1 ? 'account' : 'accounts'}.</p>
            {!imapAccounts.length && <p className="text-sm">Import a Gmail, iCloud, or Custom IMAP account first.</p>}
            <label className="flex flex-col gap-1 text-sm">Backup IMAP inbox
              <select aria-label="Backup IMAP inbox" className={emailField} name="backup" required defaultValue="" disabled={!imapAccounts.length || !canEditAccounts}>
                <option value="">Choose a linked IMAP inbox</option>
                {imapAccounts.map(item => <option key={item.id} value={item.id}>{item.email}</option>)}
              </select>
            </label>
            {dialogError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{dialogError}</p>}
            <button className={primary} disabled={!imapAccounts.length || !canEditAccounts}>
              {dialog.ids.length === 1 ? 'Link inbox' : 'Save changes'}
            </button>
          </form>
        </EmailDialog>
      )}
    </section>
  );
}
