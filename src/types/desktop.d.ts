import type { OrderWorkspace, OrderProgress, OrderAssignment } from './orders';
export interface CreatorTestLogStatus {
  active: boolean;
  uiEnabled?: boolean;
  id?: string;
  label?: string;
  startedAt?: string;
  elapsedMs?: number;
  eventCount?: number;
  sessionDir?: string;
  jsonlPath?: string;
  timelinePath?: string;
  summaryPath?: string;
  lastSession?: {
    id: string;
    sessionDir: string;
    jsonlPath: string;
    timelinePath: string;
    summaryPath: string;
    eventCount: number;
    elapsedMs: number;
  };
}

export interface CreatorSecretRecord {
  password?: string;
  phone?: string;
  proxy?: string;
}

export interface UpdateResult {
  status: 'current' | 'available' | 'manual' | 'installing' | 'error';
  version?: string;
  message: string;
}

export type EmailProvider = 'outlook' | 'gmail' | 'icloud' | 'custom';

interface ImapServer {
  host: string;
  port: number;
  security: 'tls' | 'starttls';
}

export interface EmailAccount {
  id: string;
  email: string;
  provider: EmailProvider;
  backupEmail?: string;
  backupAccountId?: string;
  server?: ImapServer;
  connected: boolean;
  hasLoginPassword: boolean;
  hasAppPassword?: boolean;
  testEmail?: OutlookTestEmail;
  proxyConnection?: OutlookConnection;
  deletionAccess?: 'not-enabled' | 'ready' | 'reconnect';
  outlookSetupComplete?: boolean;
  outlookSetupAccessReady?: boolean;
}

export type OutlookConnection = { mode: 'direct'; groupId?: never } | { mode: 'group'; groupId: string };
export interface MailboxAuthorization {
  requestId: string;
  accountId: string;
  email: string;
  kind: 'deletion' | 'test-email' | 'setup';
  managed: boolean;
  manual: boolean;
  wait: string;
}
export interface ProxyGroup { id: string; name: string; count: number }

export interface OutlookTestEmail {
  attemptId: string;
  recipient?: string;
  state: 'offered' | 'authorizing' | 'sending' | 'accepted' | 'skipped' | 'failed' | 'unknown';
  message?: string;
  subject?: string;
  body?: string;
}

export interface ProxySettings {
  revision?: string;
  groups: ProxyGroup[];
  proxies: { id: string; server: string; username?: string; password?: string; groupId: string; authenticated: boolean; running: boolean;
    accounts: { id: string; email: string }[] }[];
  groupAccounts: Record<string, { id: string; email: string }[]>;
  brokenAccounts?: { id: string; email: string; missingGroupId: string }[];
}

export interface ImapBridgeStatus {
  running: boolean;
  host: string;
  tlsPort: number;
  plainPort?: number;
  username: string;
  password?: string;
  certificate?: string;
  accountIds: string[];
  excludedAccountIds: string[];
  allowPlain: boolean;
  syncedAccounts: number;
  unavailableAccounts: number;
  messages: number;
  lastSync?: string;
  error: string;
}

interface ProxyImportResult extends ProxySettings {
  added: number;
  issues: { line: number; message: string }[];
}

export type EmailImport = {
  provider: EmailProvider | 'auto';
  custom?: ImapServer;
  useOutlookPasswords?: boolean;
  requireOutlookCredentials?: boolean;
  backupLinks?: Record<number, string>;
  proxyConnections?: Record<number, OutlookConnection>;
  preferredProxies?: Record<number, string>;
} & ({ text: string; single?: never } | { text?: never; single: { email: string; password: string; backupEmail?: string } });

export interface EmailImportRow {
  line: number;
  email?: string;
  provider?: EmailProvider;
  backupEmail?: string;
  issue?: string;
  backupIssue?: string;
  proxyIssue?: string;
}

export interface EmailMessage {
  id: string;
  subject?: string;
  from?: string;
  to?: string[];
  receivedAt?: string;
  preview?: string;
  isRead: boolean;
}
export type InboxCursor = string | { validity: string; before: number };
export interface InboxPage { messages: EmailMessage[]; nextCursor: InboxCursor | null }

export interface MessageMoveResult {
  status: 'moved' | 'missing' | 'failed' | 'unavailable' | 'declined' | 'unknown';
  message: string;
  retryAllowed: boolean;
  action?: 'authorize-deletion' | 'reconnect-account' | 'edit-account';
}

export interface LoginTaskProgress {
  accountId?: string;
  attemptId: string;
  state: 'running' | 'succeeded' | 'failed' | 'stopped';
  lastCompleted?: string;
  wait?: string;
  error?: string;
  manual?: boolean;
  browserActive?: boolean;
}

export type SmsProviderId = '5sim' | 'smspool' | 'wealthsms' | 'textverified' | 'gearsms';

export interface SmsProviderInfo {
  id: SmsProviderId;
  name: string;
  requiresUsername: boolean;
  supportsCustomBaseUrl: boolean;
  docsHint: string;
  configured: boolean;
  maskedKey: string;
  username: string;
  baseUrl: string;
  isDefault: boolean;
  lastBalance: string | null;
  lastCurrency: string;
  lastCheckedAt: string | null;
}

export interface SmsSettingsState {
  defaultProvider: SmsProviderId | null;
  providers: SmsProviderInfo[];
}

export interface SmsBalanceResult {
  providerId: SmsProviderId;
  balance: number;
  currency: string;
  formatted: string;
  settings: SmsSettingsState;
}

type EmailResult<T> = { value: T; error?: never } | { error: string; value?: never };

declare global {
  const __APP_VERSION__: string;
  const __APP_DISPLAY_VERSION__: string;

  interface Window {
    desktopApp?: {
      platform?: string;
      setAppSize?: (size: 'compact' | 'default' | 'comfortable') => Promise<{ value?: number; viewport?: { width: number; height: number }; error?: string }>;
      onAppViewportChanged?: (listener: (viewport: { width: number; height: number }) => void) => () => void;
      outlook?: {
        ordersList: () => Promise<EmailResult<OrderWorkspace>>;
        ordersStatus: () => Promise<EmailResult<OrderProgress>>;
        ordersConfigure: (input: OrderWorkspace['settings'] & { rescan?: boolean }) => Promise<EmailResult<OrderWorkspace>>;
        ordersDiscordConfigure: (input: import('./orders').DiscordScanSettings) => Promise<EmailResult<OrderWorkspace>>;
        ordersOpenDiscord: (input: { id: string; sourceId: string }) => Promise<EmailResult<boolean>>;
        ordersScan: (input?: { failedOnly: boolean } | { incompleteOnly: boolean } | { withTracking: boolean }) => Promise<EmailResult<OrderProgress>>;
        ordersScanRaffles?: (input?: { days?: 1 | 7 | 14 | 30 | 90 }) => Promise<EmailResult<OrderProgress>>;
        ordersRafflesStatus?: () => Promise<EmailResult<OrderProgress>>;
        ordersCancelRaffles?: (input?: { runId?: string }) => Promise<EmailResult<boolean>>;
        ordersUpdateRaffle?: (input: { id: string; claimed: boolean }) => Promise<EmailResult<OrderWorkspace>>;
        ordersDeleteRaffle?: (input: { ids: string[] }) => Promise<EmailResult<OrderWorkspace>>;
        ordersDismissSourceConflict: (input: { sourceId: string; revision: string }) => Promise<EmailResult<OrderWorkspace>>;
        ordersCancel: (input: { runId: string }) => Promise<EmailResult<boolean>>;
        ordersAssign: (input: { id: string; assignment: OrderAssignment | null }) => Promise<EmailResult<OrderWorkspace>>;
        ordersBulkAssign: (input: import('./orders').OrderBulkAssignment) => Promise<EmailResult<OrderWorkspace>>;
        ordersEditDetails: (input: { id: string; fingerprint: string; expectedRevision: string | null; details: import('./orders').OrderManualDetails | null }) => Promise<EmailResult<OrderWorkspace>>;
        ordersBulkEditAmount: (input: import('./orders').OrderBulkAmountEdit) => Promise<EmailResult<OrderWorkspace>>;
        ordersReview: (input: { id: string; fingerprint: string }) => Promise<EmailResult<OrderWorkspace>>;
        ordersConfirm: (input: import('./orders').OrderRevision) => Promise<EmailResult<OrderWorkspace>>;
        ordersDelete: (input: { items: import('./orders').OrderRevision[] }) => Promise<EmailResult<OrderWorkspace>>;
        ordersOpenTracking: (input: { id: string; tracking: string }) => Promise<EmailResult<boolean>>;
        ordersRefreshTracking: (input?: { id?: string; tracking?: string; background?: boolean }) => Promise<EmailResult<OrderWorkspace>>;
        ordersCancelTracking: () => Promise<EmailResult<boolean>>;
        ordersConfigureTracking: (input: { automatic: boolean; refreshMinutes?: number; provider?: 'ship24' | 'carrier-page' | 'fedex' | 'usps' | 'scraper'; apiKey?: string;
          fedex?: { environment?: 'sandbox' | 'production'; apiKey?: string; secretKey?: string }; usps?: { apiKey?: string; secretKey?: string }; disconnect?: boolean }) => Promise<EmailResult<OrderWorkspace>>;
        ordersFindProductPhoto: (input: { id: string; index: number; url?: string }) => Promise<EmailResult<{ photo: string; source: string; title: string; exact: boolean }>>;
        ordersSaveProductPhoto: (input: { id: string; index: number; identity: string; photo: string | null; source?: string }) => Promise<EmailResult<OrderWorkspace>>;
        bridgeStatus: () => Promise<EmailResult<ImapBridgeStatus>>;
        startBridge: (input: { accountIds?: string[]; excludedAccountIds?: string[]; allowPlain: boolean }) => Promise<EmailResult<ImapBridgeStatus>>;
        updateBridge: (input: { excludedAccountIds: string[] }) => Promise<EmailResult<ImapBridgeStatus>>;
        stopBridge: () => Promise<EmailResult<ImapBridgeStatus>>;
        list: () => Promise<EmailResult<EmailAccount[]>>;
        exportAccounts: (input: { scope: 'all' } | { scope: 'selected'; ids: string[] }) =>
          Promise<EmailResult<{ cancelled: boolean; count: number; missingPasswords: number }>>;
        listProxies: () => Promise<EmailResult<ProxySettings>>;
        getGroupProxyLines?: (input?: string | { groupId?: string; excludeActive?: boolean; scope?: string }) => Promise<EmailResult<string[]>>;
        loadCreatorSecrets?: () => Promise<EmailResult<{ version: number; entries: Record<string, CreatorSecretRecord> }>>;
        saveCreatorSecrets?: (input: {
          upsert?: Record<string, CreatorSecretRecord | null>;
          removeIds?: string[];
          replaceAll?: Record<string, CreatorSecretRecord>;
        }) => Promise<EmailResult<{ count: number }>>;
        copyProxies?: (input?: { ids?: string[]; groupId?: string }) => Promise<EmailResult<{ count: number }>>;
        exportProxies?: (input?: { ids?: string[]; groupId?: string }) => Promise<EmailResult<{ cancelled: boolean; count: number }>>;
        getProxyForEdit?: (input: { id: string }) => Promise<EmailResult<{ id: string; line: string; groupId: string }>>;
        updateProxy?: (input: { id: string; line: string; groupId?: string }) => Promise<EmailResult<ProxySettings>>;
        bulkUpdateProxies?: (input: { ids: string[]; username?: string; password?: string; clearAuth?: boolean; scheme?: 'http:' | 'https:' | 'socks5:' | '' }) => Promise<EmailResult<ProxySettings & { updated: number; skipped: number }>>;
        startSignupTask?: (input: { task: any }) => Promise<EmailResult<{ started: boolean; taskId: string; slotIndex?: number; proxy?: string }>>;
        stopSignupTask?: (input: { taskId: string }) => Promise<EmailResult<{ stopped: boolean }>>;
        signupTaskStatus?: (input: { taskId: string }) => Promise<EmailResult<{ running: boolean; status?: string; slotIndex?: number }>>;
        showSignupBrowser?: (input: { taskId: string }) => Promise<EmailResult<{ shown: boolean }>>;
        submitSignupCode?: (input: { taskId: string; code: string }) => Promise<EmailResult<{ submitted: boolean }>>;
        clearIcloudCookies?: (input: { accountId: string }) => Promise<EmailResult<{ cleared: boolean; profileDir?: string }>>;
        onSignupProgress?: (listener: (progress: {
          taskId: string;
          slotIndex?: number;
          stage: string;
          message: string;
          status?: string;
          code?: string;
          /** How the failed attempt ran ('strict' = fresh browser context, no warm profile). */
          isolation?: 'strict' | 'persistent';
          timestamp?: string;
          credentials?: { password?: string; phone?: string; username?: string };
          createdEmail?: { id: string; email: string; label: string; createdAt: number };
        }) => void) => () => void;
        importProxies: (input: string | { text: string; groupId: string }) => Promise<EmailResult<ProxyImportResult>>;
        createProxyGroup: (name: string) => Promise<EmailResult<ProxySettings>>;
        renameProxyGroup: (input: { id: string; name: string }) => Promise<EmailResult<ProxySettings>>;
        deleteProxyGroup: (input: { id: string; moveTo?: string; removeProxies?: boolean; revision?: string }) => Promise<EmailResult<ProxySettings>>;
        moveProxies: (input: { ids: string[]; groupId: string }) => Promise<EmailResult<ProxySettings>>;
        removeProxies: (input: { ids: string[]; revision?: string }) => Promise<EmailResult<ProxySettings>>;
        setProxyConnection: (input: { ids: string[]; connection: OutlookConnection; preferredProxy?: string }) => Promise<EmailResult<EmailAccount[]>>;
        rotateProxies: (input: { ids: string[] }) => Promise<EmailResult<EmailAccount[]>>;
        removeProxy: (id: string) => Promise<EmailResult<ProxySettings>>;
        rotateProxy: (id: string) => Promise<EmailResult<boolean>>;
        connect: (id?: string, chooseAccount?: boolean, showWindow?: boolean, attemptId?: string) => Promise<EmailResult<EmailAccount>>;
        cancelConnect: (input?: { attemptId: string }) => Promise<EmailResult<boolean>>;
        respondToTestEmail: (input: { id: string; attemptId: string; allow: boolean }) => Promise<EmailResult<OutlookTestEmail | null>>;
        sendTestEmail?: (input: { id: string }) => Promise<EmailResult<OutlookTestEmail | null>>;
        setMessagesRead?: (input: { id: string; messageIds: string[]; isRead: boolean }) =>
          Promise<EmailResult<{ synced: boolean; updated: string[]; failed: string[]; reason?: string }>>;
        showLoginTask: (input: { id: string; attemptId: string }) => Promise<EmailResult<boolean>>;
        resetLoginTask: (id: string) => Promise<EmailResult<boolean>>;
        saveLoginPassword: (input: { id: string; password: string }) => Promise<EmailResult<EmailAccount>>;
        showSavedPassword?: (input: { id: string }) => Promise<EmailResult<boolean>>;
        getSavedPassword?: (input: { id: string }) => Promise<EmailResult<string>>;
        getSavedPasswords?: (input: { ids: string[] }) => Promise<EmailResult<Record<string, string>>>;
        openExternalUrl?: (input: { url: string }) => Promise<EmailResult<boolean>>;
        loginTaskStatus: (attemptId: string) => Promise<EmailResult<LoginTaskProgress | null>>;
        previewImport: (input: EmailImport) => Promise<EmailResult<EmailImportRow[]>>;
        importAccounts: (input: EmailImport) => Promise<EmailResult<{ accounts: EmailAccount[]; added: number; rows: EmailImportRow[] }>>;
        setBackup: (input: { id: string; backupEmail: string; backupAccountId: string }) => Promise<EmailResult<EmailAccount>>;
        updateImap: (input: { id: string; password: string; server?: ImapServer }) => Promise<EmailResult<EmailAccount>>;
        linkBackupInbox: (input: { ids: string[]; backupAccountId: string }) => Promise<EmailResult<EmailAccount[]>>;
        inbox: (id: string) => Promise<EmailResult<EmailMessage[]>>;
        inboxPage: (input: { id: string; cursor?: InboxCursor | null }) => Promise<EmailResult<InboxPage>>;
        readMessage: (input: { id: string; messageId: string }) => Promise<EmailResult<string>>;
        readImapMessage: (input: { id: string; messageId: string }) => Promise<EmailResult<string>>;
        deleteMessage: (input: { id: string; messageId: string; requestId: string }) => Promise<EmailResult<MessageMoveResult>>;
        enableMessageDeletion: (input: { id: string }) => Promise<EmailResult<EmailAccount>>;
        cancelDeletionAuthorization: (input: { id: string }) => Promise<EmailResult<boolean>>;
        mailboxAuthorizationStatus: () => Promise<EmailResult<MailboxAuthorization | null>>;
        cancelMailboxAuthorization: (input: { requestId: string }) => Promise<EmailResult<boolean>>;
        refreshMessageMove: (input: { id: string; messageId: string }) =>
          Promise<EmailResult<InboxPage & { result: MessageMoveResult }>>;
        disconnect: (id: string) => Promise<EmailResult<EmailAccount[]>>;
        disconnectMany: (input: { ids: string[]; links: { accountId: string; backupAccountId: string }[] }) =>
          Promise<EmailResult<EmailAccount[]>>;
      };
      sms?: {
        list: () => Promise<EmailResult<SmsSettingsState>>;
        saveProvider: (input: {
          providerId: SmsProviderId;
          apiKey?: string;
          username?: string;
          baseUrl?: string;
          setAsDefault?: boolean;
        }) => Promise<EmailResult<SmsSettingsState>>;
        removeProvider: (input: { providerId: SmsProviderId }) => Promise<EmailResult<SmsSettingsState>>;
        setDefault: (input: { providerId: SmsProviderId }) => Promise<EmailResult<SmsSettingsState>>;
        checkBalance: (input: { providerId: SmsProviderId }) => Promise<EmailResult<SmsBalanceResult>>;
      };
      encryptCardCvv: (cvv: string) => Promise<{ value?: string; error?: string }>;
      decryptCardCvv: (encrypted: string) => Promise<{ value?: string; error?: string }>;
      encryptCardNumber: (number: string) => Promise<{ value?: string; error?: string }>;
      decryptCardNumber: (encrypted: string) => Promise<{ value?: string; error?: string }>;
      matchCardNumbers?: (input: { number: string; candidates: string[] }) =>
        Promise<{ value?: Array<'same' | 'different' | 'unavailable'>; error?: string }>;
      libraryStorage?: {
        read: () => Promise<{ value?: string | null; error?: string }>;
        write: (value: string) => Promise<{ value?: boolean; error?: string }>;
        remove: () => Promise<{ value?: boolean; error?: string }>;
      };
      saveExportFile?: (input: {
        content: string | Uint8Array;
        defaultFilename: string;
        title?: string;
      }) => Promise<{ value?: { canceled: boolean; filePath?: string; filename?: string }; error?: string }>;
      checkForUpdates: () => Promise<UpdateResult>;
      installUpdate: () => Promise<UpdateResult>;
      openDownloadPage?: () => Promise<void>;
      onUpdateProgress?: (listener: (percent: number) => void) => () => void;
      minimize: () => void;
      toggleMaximize: () => void;
      close: () => void;
      setActiveTasksState?: (state: { active: boolean; runningCount: number; queuedCount: number }) => void;
      testLogger?: {
        start: (input?: { label?: string }) => Promise<EmailResult<CreatorTestLogStatus>>;
        stop: (input?: { reason?: string }) => Promise<EmailResult<CreatorTestLogStatus>>;
        status: () => Promise<EmailResult<CreatorTestLogStatus>>;
        addNote: (input: { text: string }) => Promise<EmailResult<{ added: boolean; status: CreatorTestLogStatus }>>;
        openFolder: (input?: { dir?: string }) => Promise<EmailResult<{ opened: boolean; path: string }>>;
        logEvent: (payload: {
          source: string;
          event: string;
          taskId?: string;
          slotIndex?: number;
          retailer?: string;
          email?: string;
          stage?: string;
          data?: Record<string, unknown>;
        }) => void;
      };
    };
  }
}
