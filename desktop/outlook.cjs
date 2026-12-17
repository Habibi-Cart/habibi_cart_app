const { createHash, randomBytes, randomInt, randomUUID } = require('node:crypto');
const { readFile, rename, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { dirname, join } = require('node:path');
const { domainToASCII } = require('node:url');
const { isDeepStrictEqual } = require('node:util');
const { parseImport, emailKey, isEmail, customServer } = require('./email-import.cjs');
const { formatEmailAccounts } = require('./email-export.cjs');
const { listImapPage, readImap, readImapProductSource, listBridgeImap, readBridgeImap, probeImapMessage, moveImapToTrash, setImapMessagesRead, scanImapOrders } = require('./email-imap.cjs');
const { graphInboxPage, graphInboxMessage } = require('./email-inbox.cjs');
const { readGraph, GraphReadError } = require('./graph-read.cjs');
const { createOrders } = require('./orders.cjs');
const { scanGraphOrders } = require('./order-mail.cjs');
const { parseProxy, importProxies, publicProxySettings, browserProxy, migrateProxyGroups, formatProxyEntryLine, isSameProxyEntry } = require('./proxy-settings.cjs');
const { createImapBridge } = require('./imap-bridge.cjs');
const { runSignupTask } = require('./signup-task.cjs');
const { runTargetSignupTask } = require('./target-signup-task.cjs');
const { runToppsSignupTask } = require('./topps-signup-task.cjs');
const { runRiotSignupTask } = require('./riot-signup-task.cjs');
const { runPbandaiSignupTask } = require('./pbandai-signup-task.cjs');
const { runWalmartSignupTask } = require('./walmart-signup-task.cjs');
const { runPokemonCenterSignupTask } = require('./pokemoncenter-signup-task.cjs');
const { runIcloudHmeTask, clearIcloudProfileCookies } = require('./icloud-hme-task.cjs');
const { createCreationStatsReporter } = require('./creation-stats.cjs');
const { emitTestLog, redactProxyLine } = require('./creator-test-logger.cjs');
const { validatePublicHttpsUrl } = require('./network-safety.cjs');

const CLIENT_ID = '8d44c764-f493-4852-b1b8-beb09629be3c';
const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read';
const TEST_SEND_SCOPE = 'https://graph.microsoft.com/Mail.Send';
const TEST_SCOPE = `https://graph.microsoft.com/User.Read ${TEST_SEND_SCOPE}`;
const MOVE_PERMISSION = 'https://graph.microsoft.com/Mail.ReadWrite';
const MOVE_SCOPE = `offline_access https://graph.microsoft.com/User.Read ${MOVE_PERMISSION}`;
const SETUP_SCOPE = `${SCOPE} ${MOVE_PERMISSION} ${TEST_SEND_SCOPE}`;
const TEST_SUBJECT = 'Habibi Cart test email';
const TEST_BODY = 'This is a test message from Habibi Cart.';
const TEST_UNKNOWN = 'Microsoft’s acceptance is unknown. The test email will not be retried automatically.';
const OWNER_WAIT_MS = 5 * 60_000;
const RETAINED_SESSION_MS = 2 * 60_000;
const MAX_RETAINED_SESSIONS = 4;
const PROXY_FAILURE_COOLDOWN_MS = 5 * 60_000;
const MAX_LOGIN_PROXY_ATTEMPTS = 3;

class OutlookError extends Error {}
class ReconnectError extends OutlookError {}
class ConsentDeniedError extends OutlookError {}
class DeletionPermissionError extends OutlookError {}
class MissingLoginPasswordError extends OutlookError {}

const grantsPermission = (token, permission) => token.scope === undefined || String(token.scope).split(/\s+/).some(scope =>
  [permission.toLowerCase(), permission.split('/').at(-1).toLowerCase()].includes(scope.toLowerCase()));

async function authorize(openExternal, email, signal, browserSignal, {
  chooseAccount = false, timeoutMs = 180_000, ownerWaitMs = OWNER_WAIT_MS, scope = SCOPE
} = {}) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer();
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  let timeout;
  let cancel;

  try {
    signal.throwIfAborted();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const redirect = new URL(`http://localhost:${server.address().port}/`);
    const url = new URL(`${AUTHORITY}/authorize`);
    url.search = new URLSearchParams({
      client_id: CLIENT_ID, response_type: 'code', response_mode: 'query',
      redirect_uri: redirect.href, scope, state,
      code_challenge: challenge, code_challenge_method: 'S256'
    });
    if (email) url.searchParams.set('login_hint', email);
    if (!email || chooseAccount) url.searchParams.set('prompt', 'select_account');

    signal.throwIfAborted();
    const code = await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new OutlookError('Microsoft did not return to Habibi Cart before the sign-in callback timed out.')), timeoutMs);
      let waitingForOwner = false;
      const waitForOwner = () => {
        if (waitingForOwner) return;
        waitingForOwner = true;
        clearTimeout(timeout);
        timeout = setTimeout(() => reject(new OutlookError(
          'The five-minute manual sign-in wait expired. Retry or choose Microsoft account in your regular browser.')), ownerWaitMs);
      };
      server.on('request', (request, response) => {
        const params = new URLSearchParams(request.url?.slice(2));
        if (request.method !== 'GET' || request.headers.host !== redirect.host ||
            !request.url?.startsWith('/?') || params.get('state') !== state) {
          response.writeHead(404).end();
          return;
        }
        const authorizationCode = params.get('code');
        const oauthError = params.get('error') || '';
        const oauthErrorDescription = params.get('error_description') || '';
        const oauthErrorSubcode = params.get('error_subcode') || '';
        const success = Boolean(authorizationCode) && !oauthError;
        emitTestLog({
          source: 'mail-connect',
          event: success ? 'oauth.callback_ok' : 'oauth.callback_error',
          email: email || undefined,
          data: {
            hasCode: Boolean(authorizationCode),
            error: oauthError || null,
            errorSubcode: oauthErrorSubcode || null,
            errorDescription: oauthErrorDescription ? oauthErrorDescription.slice(0, 300) : null
          }
        });
        const callbackHtml = success
          ? '<!doctype html><html lang="en"><meta charset="utf-8"><title>Outlook sign-in · Habibi Cart</title><p>Return to Habibi Cart to check the result of your Microsoft sign-in.</p></html>'
          : '<!doctype html><html lang="en"><meta charset="utf-8"><title>Outlook sign-in failed · Habibi Cart</title><p>Microsoft sign-in did not complete. Return to Habibi Cart to see details and try again.</p></html>';
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer',
          Connection: 'close'
        }).end(callbackHtml);
        if (success) resolve(authorizationCode);
        else {
          const ErrorType = oauthError === 'access_denied' ? ConsentDeniedError : OutlookError;
          const detail = oauthError ? ` (${oauthError})` : '';
          reject(new ErrorType(`Microsoft sign-in did not complete${detail}. Check the account and consent in your browser, then try again.`));
        }
      });
      Promise.resolve().then(() => openExternal(url.href, browserSignal, waitForOwner)).catch(error => {
        reject(error instanceof OutlookError ? error : new OutlookError('Could not open the browser for Microsoft sign-in.'));
      });
    });
    return { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect.href };
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
    clearTimeout(timeout);
    server.close();
    server.closeIdleConnections();
  }
}

async function tokenRequest(fetch, grant, signal = AbortSignal.timeout(20_000), scope = SCOPE) {
  const response = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: CLIENT_ID, scope, ...grant }),
    redirect: 'error',
    signal
  });
  const data = await response.json();
  if (data.error === 'invalid_grant' || data.error === 'interaction_required') {
    throw new ReconnectError('Microsoft requires a new sign-in. Reconnect this Outlook mailbox.');
  }
  if (!response.ok || typeof data.access_token !== 'string' || !data.access_token) {
    throw new OutlookError('Microsoft could not authorize Outlook. Check the app registration and try again.');
  }
  return data;
}

async function graphResponse(fetch, endpoint, accessToken, params, signal, headers) {
  const url = new URL(`${GRAPH}${endpoint}`);
  url.search = new URLSearchParams(params);
  try {
    return await readGraph(fetch, url, { headers: { ...headers, Authorization: `Bearer ${accessToken}` }, signal });
  } catch (error) {
    if (error instanceof GraphReadError) {
      throw new (error.code === 'access' ? ReconnectError : OutlookError)(error.message);
    }
    throw error;
  }
}

async function graphRequest(...args) {
  return (await graphResponse(...args)).json();
}

function isTestRecipient(value) {
  if (!isEmail(value) || value !== value.trim() || /[\u0000-\u001f\u007f,;]/.test(value)) return false;
  const [local, domain] = value.split('@');
  if (Buffer.byteLength(local) > 64 || /^\.|\.$|\.\.|[()\[\]"\\]/.test(local) ||
      !/^[\p{L}\p{M}\p{N}.-]+$/u.test(domain)) return false;
  return domainToASCII(domain).split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
}

async function sendTestMail(fetch, accessToken, recipient, timeoutMs) {
  try {
    const response = await fetch(`${GRAPH}/me/sendMail`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ message: {
        subject: TEST_SUBJECT,
        body: { contentType: 'Text', content: TEST_BODY },
        toRecipients: [{ emailAddress: { address: recipient } }]
      } })
    });
    if (response.status === 202) {
      return { state: 'accepted', message: 'Microsoft accepted the test email. Delivery is unconfirmed.' };
    }
    if (response.status === 408 || response.status === 504) return { state: 'unknown', message: TEST_UNKNOWN };
    if (response.status === 401 || response.status === 403) {
      return { state: 'skipped', message: 'Microsoft did not allow sending from this mailbox. Inbox access is still available.' };
    }
    return { state: 'failed', message: `Microsoft rejected the test email (HTTP ${response.status}). Inbox access is still available.` };
  } catch {
    return { state: 'unknown', message: TEST_UNKNOWN };
  }
}

const immutableIds = { Prefer: 'IdType="ImmutableId"' };
const graphAddresses = entries => (entries ?? []).map(({ emailAddress }) => emailAddress).filter(Boolean);

const isOutlook = account => !account.provider || account.provider === 'outlook';
const sameImapServer = (left, right) => left?.host === right?.host && left?.port === right?.port && left?.security === right?.security;
const publicImportRow = ({ line, email, provider, backupEmail, issue, backupIssue, proxyIssue }) =>
  ({ line, email, provider, backupEmail, issue, backupIssue, proxyIssue });

function createOutlook({ storePath, safeStorage, smsService, openExternal, openLoginTask, saveAccountExport, saveProxyExport, copyToClipboard, displayAccountPassword, onSignupProgress, readTrackingPage, readScrapedTracking, prepareProductPhoto, fetch = globalThis.fetch, ImapClient,
  completeOutlookSetup = false,
  maxConcurrentSignupTasks = 2,
  signupTaskRunner,
  retainedSessionMs = RETAINED_SESSION_MS, loginTaskTimeoutMs = 480_000, ownerWaitMs = OWNER_WAIT_MS,
  testMailTimeoutMs = 20_000, messageMoveTimeoutMs = 20_000 }) {
  const proxyPath = join(dirname(storePath), 'email-proxies.enc');
  const bridgePath = join(dirname(storePath), 'email-bridge.enc');
  const creatorSecretsPath = join(dirname(storePath), 'creator-secrets.enc');
  const perIntegrationSlotCap = Math.max(
    1,
    Number.isFinite(Number(maxConcurrentSignupTasks)) && Number(maxConcurrentSignupTasks) > 0
      ? Math.trunc(Number(maxConcurrentSignupTasks))
      : 2
  );

  function resolveSignupScope(rawTask) {
    if (rawTask?.provider === 'icloud-hme') return 'icloud';
    const raw = String(rawTask?.retailer || rawTask?.scope || rawTask?.provider || '').trim().toLowerCase();
    if (!raw || raw === 'email' || raw === 'outlook') return 'outlook';
    if (raw === 'icloud-hme' || raw === 'apple') return 'icloud';
    return raw;
  }

  function countActiveTasksForScope(scopeKey) {
    let count = 0;
    for (const active of activeSignupTasks.values()) {
      if (active?.scope === scopeKey) count += 1;
    }
    return count;
  }
  let queue = Promise.resolve();
  let connecting;
  let mailboxConsent;
  let loginTaskProgress = null;
  let nextProxyIndex;
  let proxySettingsCache = { entries: [], groups: [] };
  const retainedSessions = new Map();
  const proxyCooldowns = new Map();
  let closing = false;
  let bridgeAccountsChanged = () => {};
  const graphSessions = new Map();
  const graphQueues = new Map();
  const liveTests = new Map();
  const messageMoves = new Map();
  const movingAccounts = new Set();
  const deletionRequests = new Map();
  const activeSignupTasks = new Map();
  const reportCreationStat = createCreationStatsReporter({ fetch });
  let exportingAccounts = false;

  function testEmailView(account) {
    if (!account.testEmail) return undefined;
    const { attemptId, recipient, state, message } = account.testEmail;
    const test = { attemptId, recipient, state, message };
    if (liveTests.get(account.id) !== test.attemptId) {
      if (test.state === 'sending') return { ...test, state: 'unknown', message: TEST_UNKNOWN };
      if (test.state === 'offered' || test.state === 'authorizing') {
        return { ...test, state: 'skipped', message: 'The app closed before the test email could be sent.' };
      }
    }
    return test.state === 'offered' ? { ...test, subject: TEST_SUBJECT, body: TEST_BODY } : test;
  }

  function publicAccount(account) {
    const { id, email, provider = 'outlook', backupEmail, backupAccountId, server } = account;
    const connected = isOutlook(account) ? !!account.refreshToken && !account.needsSignIn : !!account.imapReady;
    const setupReady = connected && !!account.deleteAuthorization?.refreshToken && !account.deleteAuthorization.needsSignIn;
    return { id, email, provider, backupEmail, backupAccountId, server, connected, ...(isOutlook(account) ? {
      proxyConnection: accountConnection(account), deletionAccess: account.deleteAuthorization?.needsSignIn ? 'reconnect'
        : account.deleteAuthorization?.refreshToken ? 'ready' : 'not-enabled',
      ...(completeOutlookSetup && { outlookSetupComplete: setupReady, outlookSetupAccessReady: setupReady })
    } : { hasAppPassword: !!account.password }),
      hasLoginPassword: !!account.outlookPassword, ...(account.testEmail && { testEmail: testEmailView(account) }) };
  }

  function serialize(operation) {
    const pending = queue.then(operation);
    queue = pending.catch(() => {});
    return pending;
  }

  async function checkStorage() {
    const linuxBackend = process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function'
      ? String(safeStorage.getSelectedStorageBackend() || '').toLowerCase()
      : '';
    if (!await safeStorage.isAsyncEncryptionAvailable() ||
        linuxBackend === 'basic_text' ||
        linuxBackend === 'unknown') {
      throw new OutlookError('Secure storage is unavailable on this computer. Email connections and proxies cannot be saved.');
    }
  }

  const encryptedCache = new Map();

  async function readEncrypted(file, fallback) {
    let encrypted;
    try {
      encrypted = await readFile(file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        encryptedCache.delete(file);
        return fallback;
      }
      throw error;
    }
    const cached = encryptedCache.get(file);
    if (cached && cached.raw.length === encrypted.length && cached.raw.equals(encrypted)) {
      return structuredClone(cached.value);
    }
    await checkStorage();
    const result = await safeStorage.decryptStringAsync(encrypted);
    if (result.isTemporarilyUnavailable || typeof result.result !== 'string') {
      throw new OutlookError('Secure storage is temporarily unavailable. Try again shortly.');
    }
    const value = JSON.parse(result.result);
    encryptedCache.set(file, { raw: encrypted, value: structuredClone(value) });
    if (result.shouldReEncrypt) await writeEncrypted(file, value);
    return value;
  }

  async function writeEncrypted(file, value, beforeCommit) {
    await checkStorage();
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, encrypted, { flag: 'wx', mode: 0o600 });
      beforeCommit?.();
      await rename(temp, file);
      encryptedCache.set(file, { raw: encrypted, value: structuredClone(value) });
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }

  function accountConnection(account) {
    const settings = proxySettingsCache;
    // Edits and proxy moves are committed atomically with assignments in the proxy
    // store. Imported accounts carry their initial choice on their account record.
    if (settings.connections?.[account.id]) return settings.connections[account.id];
    if (account.proxyConnection) return account.proxyConnection;
    const assigned = settings.assignments?.[account.id];
    if (!assigned) return { mode: 'direct' };
    const groupId = settings.entries.find(entry => entry.id === assigned)?.groupId ||
      settings.groups.find(group => group.name === 'TB Deleted')?.id || 'missing-group';
    return { mode: 'group', groupId };
  }

  const readAccounts = async () => {
    const accounts = await readEncrypted(storePath, []);
    await readProxies();
    return accounts;
  };
  const saveAccounts = async (accounts, beforeCommit) => { await writeEncrypted(storePath, accounts, beforeCommit); bridgeAccountsChanged(); };
  const readProxies = async () => {
    const migrated = migrateProxyGroups(await readEncrypted(proxyPath, { entries: [], groups: [], groupVersion: 1 }));
    if (migrated.changed) await saveProxies(migrated.settings);
    proxySettingsCache = migrated.settings;
    return migrated.settings;
  };
  const saveProxies = settings => {
    settings.revision = randomUUID();
    return writeEncrypted(proxyPath, settings);
  };

  function activeProxyIds(scopeKey) {
    const ids = new Set();
    if (!scopeKey) {
      if (connecting?.proxyId) ids.add(connecting.proxyId);
      if (mailboxConsent?.assignedProxyId) ids.add(mailboxConsent.assignedProxyId);
    }
    for (const active of activeSignupTasks.values()) {
      if (scopeKey && active?.scope !== scopeKey) continue;
      if (active?.proxyId) ids.add(active.proxyId);
    }
    return ids;
  }

  function normalizeProxyLineKey(line) {
    return typeof line === 'string' ? line.trim().toLowerCase() : '';
  }

  function activeProxyLines(scopeKey) {
    const lines = new Set();
    for (const active of activeSignupTasks.values()) {
      if (scopeKey && active?.scope !== scopeKey) continue;
      const key = normalizeProxyLineKey(active?.proxyLine);
      if (key) lines.add(key);
    }
    return lines;
  }

  // The /24 subnet (a.b.c) of a proxy line, or null when it is not a dotted IPv4 host.
  // Two browser slots on the same /24 read as one bot-farm burst to Microsoft's risk gate, so
  // concurrent signups must be spread across distinct /24 subnets, not just distinct lines.
  function proxySlash24(line) {
    const parsed = parseProxy(typeof line === 'string' ? line.trim() : '');
    if (!parsed) return null;
    const match = String(parsed.server || '').match(/^[a-z0-9]+:\/\/([^:]+):\d+$/i);
    const host = match ? match[1] : '';
    const parts = host.split('.');
    if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
    return `${parts[0]}.${parts[1]}.${parts[2]}`;
  }

  function activeProxySlash24(scopeKey) {
    const subnets = new Set();
    for (const active of activeSignupTasks.values()) {
      if (scopeKey && active?.scope !== scopeKey) continue;
      const slash24 = proxySlash24(active?.proxyLine);
      if (slash24) subnets.add(slash24);
    }
    return subnets;
  }

  function allocateSignupSlot(scopeKey, requestedSlot) {
    const usedSlots = new Set();
    for (const active of activeSignupTasks.values()) {
      if (active?.scope === scopeKey && Number.isInteger(active?.slotIndex)) usedSlots.add(active.slotIndex);
    }
    if (Number.isInteger(requestedSlot) && requestedSlot >= 0 && requestedSlot < perIntegrationSlotCap && !usedSlots.has(requestedSlot)) {
      return requestedSlot;
    }
    for (let i = 0; i < perIntegrationSlotCap; i++) {
      if (!usedSlots.has(i)) return i;
    }
    return -1;
  }

  function sanitizeCreatorSecretRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const field of ['password', 'phone', 'proxy']) {
      if (typeof raw[field] === 'string' && raw[field].length > 0) {
        out[field] = raw[field].slice(0, 2000);
      }
    }
    return Object.keys(out).length ? out : null;
  }

  async function readCreatorSecretsStore() {
    const data = await readEncrypted(creatorSecretsPath, { version: 1, entries: {} });
    const rawEntries = data && typeof data === 'object' && data.entries && typeof data.entries === 'object' ? data.entries : {};
    const entries = {};
    for (const [key, val] of Object.entries(rawEntries)) {
      if (typeof key !== 'string' || !key.trim() || key.length > 200) continue;
      const clean = sanitizeCreatorSecretRecord(val);
      if (clean) entries[key] = clean;
    }
    return { version: 1, entries };
  }

  async function proxyView() {
    const accounts = (await readAccounts()).map(publicAccount);
    const settings = proxySettingsCache;
    const revision = createHash('sha256').update(JSON.stringify([settings.revision,
      accounts.map(({ id, email, proxyConnection }) => ({ id, email, proxyConnection }))])).digest('hex');
    return { ...publicProxySettings(settings, accounts, activeProxyIds()), revision };
  }

  function checkProxyChange(ids) {
    if (mailboxConsent?.approval?.managed && ids.includes(mailboxConsent.approval.accountId)) {
      throw new OutlookError('Cancel the Microsoft approval before changing this connection or proxy.');
    }
    if (connecting && (!connecting.accountId || ids.includes(connecting.accountId))) {
      throw new OutlookError('Stop the running Microsoft sign-in before changing this connection or proxy.');
    }
  }

  function validateConnection(choice, settings) {
    if (choice?.mode === 'direct' && !choice.groupId) return { mode: 'direct' };
    if (choice?.mode === 'group' && settings.groups.some(group => group.id === choice.groupId)) {
      return { mode: 'group', groupId: choice.groupId };
    }
    throw new OutlookError('This proxy group is unavailable. Choose a saved group or Direct connection.');
  }

  async function changeConnection(input, rotate = false) {
    const ids = input?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string')) {
      throw new OutlookError('Select up to 500 Outlook accounts.');
    }
    checkProxyChange(ids);
    const accounts = await readAccounts();
    const selected = [...new Set(ids)].map(id => accountById(accounts, id));
    if (selected.some(account => !isOutlook(account))) throw new OutlookError('Connection choices apply only to Outlook browser sign-in.');
    const settings = await readProxies();
    const assignments = { ...settings.assignments };
    const connections = { ...settings.connections };
    for (const account of selected) {
      const choice = validateConnection(rotate ? accountConnection(account) : input.connection, settings);
      const candidates = settings.entries.filter(entry => entry.groupId === choice.groupId);
      if (rotate) {
        if (choice.mode !== 'group') throw new OutlookError('Choose a proxy group before using the next proxy.');
        const others = candidates.filter(entry => entry.id !== assignments[account.id]);
        if (!others.length) throw new OutlookError(candidates.length ? 'Add another proxy to this group to use the next proxy.' : 'This proxy group is empty. Add or move proxies into it.');
        assignments[account.id] = pickGroupProxy(candidates, new Set(assignments[account.id] ? [assignments[account.id]] : [])).id;
      } else if (choice.mode === 'group' && typeof input.preferredProxy === 'string') {
        const preferred = findMatchingGroupProxy(candidates, input.preferredProxy);
        if (preferred) assignments[account.id] = preferred.id;
        else if (!candidates.some(entry => entry.id === assignments[account.id])) delete assignments[account.id];
      } else if (choice.mode === 'direct' || !candidates.some(entry => entry.id === assignments[account.id])) {
        delete assignments[account.id];
      }
      connections[account.id] = choice;
    }
    await saveProxies({ ...settings, assignments, connections });
    for (const account of selected) discardSession(account.id);
    return (await readAccounts()).filter(account => ids.includes(account.id)).map(publicAccount);
  }

  function protectProxies(ids) {
    if (mailboxConsent?.assignedProxyId && ids.includes(mailboxConsent.assignedProxyId)) {
      throw new OutlookError('Cancel the Microsoft approval using this proxy before moving or removing it.');
    }
    if (connecting?.proxyId && ids.includes(connecting.proxyId)) {
      throw new OutlookError('Stop the Login Task using this proxy before moving or removing it.');
    }
    for (const active of activeSignupTasks.values()) {
      if (active?.proxyId && ids.includes(active.proxyId)) {
        throw new OutlookError('Stop the running Creator task using this proxy before editing, moving, or removing it.');
      }
    }
  }

  function proxyGroupName(name, settings, exceptId) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new OutlookError('Enter a proxy group name between 1 and 80 characters.');
    }
    name = name.trim();
    if (settings.groups.some(group => group.id !== exceptId && group.name.toLowerCase() === name.toLowerCase())) {
      throw new OutlookError('A proxy group with this name already exists.');
    }
    return name;
  }

  function proxyIds(ids, settings) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id =>
      typeof id !== 'string' || !settings.entries.some(entry => entry.id === id))) {
      throw new OutlookError('Select saved proxies from the current view.');
    }
    return [...new Set(ids)];
  }

  async function checkProxyReview(revision) {
    if (revision !== undefined && (await proxyView()).revision !== revision) {
      throw new OutlookError('Proxies or assignments changed. Review the updated affected accounts before confirming again.');
    }
  }

  async function removeProxyEntries(input, revision) {
    const settings = await readProxies();
    await checkProxyReview(revision);
    const ids = proxyIds(input, settings);
    protectProxies(ids);
    const entries = settings.entries.filter(entry => !ids.includes(entry.id));
    await saveProxies({ ...settings, entries });
    // Keep dangling IDs: subsequent login must explain the missing proxy, never go direct.
    for (const [id, retained] of retainedSessions) if (ids.includes(retained.proxyId)) discardSession(id);
    return proxyView();
  }

  function takeNextProxy(entries, avoidIds = new Set()) {
    const start = (nextProxyIndex ?? randomInt(entries.length)) % entries.length;
    for (let offset = 0; offset < entries.length; offset++) {
      const index = (start + offset) % entries.length;
      if (avoidIds.has(entries[index].id)) continue;
      nextProxyIndex = index + 1;
      return entries[index];
    }
    return undefined;
  }

  function redactProxyEndpoint(entry) {
    return String(entry?.server || '').replace(/^[a-z0-9]+:\/\//i, '') || 'proxy';
  }

  function isProxyConnectionError(error) {
    return Boolean(error && (
      error.code === 'PROXY_CONNECTION_FAILED' ||
      /The proxy picked for this task|ERR_(?:PROXY_|TUNNEL_|INVALID_AUTH_CREDENTIALS|NO_SUPPORTED_PROXIES|SOCKS_|TIMED_OUT|CONNECTION_)|ECONN(?:REFUSED|RESET|ABORTED)|NS_ERROR_PROXY/i.test(error.message || '')
    ));
  }

  function extractProxyFailureReason(error) {
    return error?.proxyErrorCode ||
      String(error?.message || '').match(/\b(ERR_[A-Z0-9_]+|NS_ERROR_[A-Z0-9_]+|ECONN[A-Z0-9_]+)\b/)?.[1] ||
      'connection failed';
  }

  function findMatchingGroupProxy(candidates, rawProxyLine) {
    if (typeof rawProxyLine !== 'string' || !rawProxyLine.trim()) return undefined;
    const parsed = parseProxy(rawProxyLine.trim());
    if (!parsed) return undefined;
    const exact = candidates.find(entry => entry.server === parsed.server &&
      (entry.username ?? '') === (parsed.username ?? '') &&
      (entry.password ?? '') === (parsed.password ?? ''));
    if (exact) return exact;
    const sameServerUser = candidates.find(entry => entry.server === parsed.server && (!parsed.username || entry.username === parsed.username));
    if (sameServerUser) return sameServerUser;
    // Fallback when a legacy scheme-stripped line matches an https:// or socks5:// entry by host:port
    const stripScheme = s => String(s || '').replace(/^[a-z0-9]+:\/\//i, '');
    const parsedHostPort = stripScheme(parsed.server);
    return candidates.find(entry => stripScheme(entry.server) === parsedHostPort && (!parsed.username || entry.username === parsed.username))
      || candidates.find(entry => entry.server === parsed.server);
  }

  // Prefer entries that have not recently failed, while never locking out the sole/last entry
  // in a group (e.g. a single rotating residential gateway endpoint).
  function pickGroupProxy(candidates, avoidIds = new Set()) {
    const available = candidates.filter(entry => !avoidIds.has(entry.id));
    if (!available.length) return undefined;
    const nowMs = Date.now();
    const healthy = available.filter(entry => (proxyCooldowns.get(entry.id) ?? 0) <= nowMs);
    const excluded = new Set(avoidIds);
    // Keep the cursor aligned with the full group order. Rotating over a shortened
    // array can otherwise select the same proxy that another account just reserved.
    if (healthy.length > 0) {
      for (const entry of available) {
        if ((proxyCooldowns.get(entry.id) ?? 0) > nowMs) excluded.add(entry.id);
      }
    }
    return takeNextProxy(candidates, excluded);
  }

  function formatProxyFailureMessage(failures) {
    const details = failures.map(item => `${item.label}: ${item.reason}`).join('; ');
    const prefix = failures.length > 1
      ? `The assigned proxy connection failed after ${failures.length} attempts (${details}).`
      : `The assigned proxy connection failed (${details}).`;
    return `${prefix} Check the proxy or proxy group. Direct connection was not used.`;
  }

  function takeSession(id) {
    const entry = retainedSessions.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    retainedSessions.delete(id);
    return entry;
  }

  function discardSession(id) {
    takeSession(id)?.session.close();
  }

  function retainSession(id, proxyId, session) {
    if (session.closed) return;
    if (retainedSessions.size >= MAX_RETAINED_SESSIONS) discardSession(retainedSessions.keys().next().value);
    const timer = setTimeout(() => discardSession(id), retainedSessionMs).unref();
    retainedSessions.set(id, { proxyId, session, timer });
  }

  function accountById(accounts, id) {
    const account = accounts.find(item => item.id === id);
    if (!account) throw new OutlookError('This email account is no longer in Habibi Cart.');
    return account;
  }

  function importRows(input, accounts) {
    try { return parseImport(input, accounts); }
    catch (error) { throw new OutlookError(error.message); }
  }

  async function removeAccounts(accounts, ids) {
    const remaining = accounts.filter(item => !ids.has(item.id));
    if (remaining.length === accounts.length) return remaining.map(publicAccount);
    for (const account of remaining) {
      if (ids.has(account.backupAccountId)) delete account.backupAccountId;
    }
    await saveAccounts(remaining);
    for (const id of ids) {
      discardSession(id);
      liveTests.delete(id);
      if (connecting?.accountId === id) connecting.discardSession = true;
      graphSessions.delete(id);
      graphSessions.delete(`delete:${id}`);
      graphSessions.delete(`send:${id}`);
    }
    return remaining.map(publicAccount);
  }

  async function authorizeMailboxAction(account, controller, scope = TEST_SCOPE, requiredPermission = TEST_SEND_SCOPE, returnGrant = false) {
    const { signal } = controller;
    if (completeOutlookSetup) scope = SETUP_SCOPE;
    const managed = (requiredPermission === MOVE_PERMISSION || completeOutlookSetup) && !!openLoginTask;
    controller.approval = { requestId: randomUUID(), accountId: account.id, email: account.email,
      kind: completeOutlookSetup ? 'setup' : requiredPermission === MOVE_PERMISSION ? 'deletion' : 'test-email', managed, manual: false,
      wait: managed ? 'Preparing sign-in with this account’s saved credentials…' : 'Waiting for Microsoft in your regular browser…' };
    const grant = managed ? await authorizeManagedMailbox(account, controller, scope)
      : await authorize(openExternal, account.email, signal, signal, { chooseAccount: true, scope });
    controller.approval = { ...controller.approval, manual: false, wait: 'Checking Microsoft’s permission and mailbox identity…' };
    const token = await tokenRequest(fetch, grant, AbortSignal.any([signal, AbortSignal.timeout(20_000)]), scope);
    // The OAuth response may omit scope when the token covers the requested scopes.
    if (!grantsPermission(token, requiredPermission)) throw new OutlookError('Microsoft did not grant the requested mailbox permission.');
    if (completeOutlookSetup && (!grantsPermission(token, MOVE_PERMISSION) || !grantsPermission(token, TEST_SEND_SCOPE) ||
        !grantsPermission(token, 'https://graph.microsoft.com/Mail.Read'))) {
      throw new OutlookError('Microsoft did not grant both deletion and test-email permission. Finish Outlook setup again.');
    }
    const profile = await graphRequest(fetch, '/me', token.access_token, { $select: 'id' },
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
    // Older connected accounts can predate the stored Graph identity field.
    const expectedId = account.graphId ?? (await withGraph(account.id,
      readToken => graphRequest(fetch, '/me', readToken, { $select: 'id' }))).id;
    if (!expectedId || profile.id !== expectedId) throw new OutlookError('Microsoft returned a different mailbox.');
    return returnGrant ? { ...token, graphId: profile.id } : token.access_token;
  }

  async function authorizeManagedMailbox(account, controller, scope) {
    if (!account.outlookPassword) {
      throw new MissingLoginPasswordError('No login password is saved for this Outlook account. Add it under Edit Account, then enable deletion again.');
    }
    const { signal } = controller;
    const { records, choice } = await serialize(async () => {
      const records = await readAccounts();
      const current = accountById(records, account.id);
      if (current.email !== account.email || current.graphId !== account.graphId || current.outlookPassword !== account.outlookPassword) {
        throw new OutlookError('This account changed. Refresh it before enabling deletion.');
      }
      const settings = await readProxies();
      signal.throwIfAborted();
      const choice = validateConnection(accountConnection(current), settings);
      if (choice.mode === 'group') {
        const candidates = settings.entries.filter(item => item.groupId === choice.groupId);
        if (!candidates.length) throw new OutlookError('This proxy group is empty. Add proxies before enabling deletion.');
      }
      return { records, choice };
    });
    const backup = records.find(item => item.id === account.backupAccountId && !isOutlook(item));
    const backupEmail = account.backupEmail || backup?.email;
    const sharedBackup = !!backupEmail && records.some(item => item.id !== account.id && isOutlook(item) &&
      emailKey(item.backupEmail || (item.backupAccountId === backup?.id ? backup?.email : '') || '') === emailKey(backupEmail));
    const lifetime = new AbortController();
    let session;
    let awaitingCallback = true;
    const stop = () => lifetime.abort(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      return await authorize(async (url, browserSignal, waitForOwner) => {
        if (choice.mode !== 'group') {
          try {
            await openLoginTask({ url, signal: browserSignal,
              login: { email: account.email, password: account.outlookPassword, backupEmail, sharedBackup, proxy: undefined,
                showWindow: false, automaticConsent: completeOutlookSetup ? 'setup' : 'deletion',
                backup: backup && { email: backup.email, password: backup.password, server: backup.server } },
              onSession: value => {
                session = value;
                if (signal.aborted || !awaitingCallback || closing) value.close();
              },
              onStatus: ({ wait, manual }) => {
                if (mailboxConsent !== controller || signal.aborted || !awaitingCallback) return;
                if (manual) waitForOwner();
                controller.approval = { ...controller.approval, ...(wait && { wait }), manual: !!manual };
              }
            });
            return;
          } catch (error) {
            throw new OutlookError(`Deletion sign-in stopped: ${error.message}`);
          }
        }
        const triedIds = new Set();
        const failures = [];
        for (let attemptIndex = 0; attemptIndex < MAX_LOGIN_PROXY_ATTEMPTS; attemptIndex++) {
          const picked = await serialize(async () => {
            const settings = await readProxies();
            signal.throwIfAborted();
            browserSignal.throwIfAborted();
            const candidates = settings.entries.filter(item => item.groupId === choice.groupId);
            if (!candidates.length) throw new OutlookError('This proxy group is empty. Add proxies before enabling deletion.');
            let entry;
            if (attemptIndex === 0) {
              const assigned = settings.assignments?.[account.id];
              const existing = candidates.find(item => item.id === assigned);
              if (existing && ((proxyCooldowns.get(existing.id) ?? 0) <= Date.now() ||
                  !candidates.some(item => item.id !== existing.id && (proxyCooldowns.get(item.id) ?? 0) <= Date.now()))) {
                entry = existing;
              }
            }
            if (!entry) entry = pickGroupProxy(candidates, triedIds);
            if (!entry) return null;
            triedIds.add(entry.id);
            controller.assignedProxyId = entry.id;
            return { entry, proxy: browserProxy(entry) };
          });
          if (!picked) break;
          try {
            await openLoginTask({ url, signal: browserSignal,
              login: { email: account.email, password: account.outlookPassword, backupEmail, sharedBackup, proxy: picked.proxy,
                showWindow: false, automaticConsent: completeOutlookSetup ? 'setup' : 'deletion',
                backup: backup && { email: backup.email, password: backup.password, server: backup.server } },
              onSession: value => {
                session = value;
                if (signal.aborted || !awaitingCallback || closing) value.close();
              },
              onStatus: ({ wait, manual }) => {
                if (mailboxConsent !== controller || signal.aborted || !awaitingCallback) return;
                if (manual) waitForOwner();
                controller.approval = { ...controller.approval, ...(wait && { wait }), manual: !!manual };
              }
            });
            proxyCooldowns.delete(picked.entry.id);
            await serialize(async () => {
              const latest = await readProxies();
              if (latest.entries.some(item => item.id === picked.entry.id) && latest.assignments?.[account.id] !== picked.entry.id) {
                await saveProxies({ ...latest, assignments: { ...latest.assignments, [account.id]: picked.entry.id } });
              }
            });
            return;
          } catch (error) {
            if (signal.aborted || browserSignal.aborted) throw error;
            if (!isProxyConnectionError(error)) {
              proxyCooldowns.delete(picked.entry.id);
              await serialize(async () => {
                const latest = await readProxies();
                if (latest.entries.some(item => item.id === picked.entry.id) && latest.assignments?.[account.id] !== picked.entry.id) {
                  await saveProxies({ ...latest, assignments: { ...latest.assignments, [account.id]: picked.entry.id } });
                }
              });
              throw new OutlookError(`Deletion sign-in stopped: ${error.message}`);
            }
            session?.close();
            session = undefined;
            proxyCooldowns.set(picked.entry.id, Date.now() + PROXY_FAILURE_COOLDOWN_MS);
            failures.push({ id: picked.entry.id, label: redactProxyEndpoint(picked.entry), reason: extractProxyFailureReason(error) });
          }
        }
        controller.assignedProxyId = undefined;
        await serialize(async () => {
          const latest = await readProxies();
          const currentAssigned = latest.assignments?.[account.id];
          if (currentAssigned && (triedIds.has(currentAssigned) || !latest.entries.some(item => item.id === currentAssigned && item.groupId === choice.groupId))) {
            const nextAssignments = { ...latest.assignments };
            delete nextAssignments[account.id];
            await saveProxies({ ...latest, assignments: nextAssignments });
          }
        });
        throw new OutlookError(`Deletion sign-in stopped: ${formatProxyFailureMessage(failures)}`);
      }, account.email, signal, lifetime.signal, { scope, timeoutMs: loginTaskTimeoutMs, ownerWaitMs });
    } finally {
      awaitingCallback = false;
      signal.removeEventListener('abort', stop);
      lifetime.abort();
      session?.close();
    }
  }

  async function enableDeletion(account, explicit = false, controller) {
    controller.signal.throwIfAborted();
    if (!explicit && account.deleteAuthorization?.needsSignIn) {
      throw new DeletionPermissionError('Deletion access needs to be renewed. Your inbox can still be read.');
    }
    if (!explicit && account.deleteAuthorization?.refreshToken) return;
    if (connecting || (mailboxConsent && mailboxConsent !== controller) || closing) throw new OutlookError('Finish the current Microsoft sign-in before enabling deletion.');
    mailboxConsent = controller;
    try {
      const grant = await authorizeMailboxAction(account, controller, MOVE_SCOPE, MOVE_PERMISSION, true);
      if (typeof grant.refresh_token !== 'string' || !grant.refresh_token) {
        throw new OutlookError('Microsoft did not grant renewable deletion access. Approve Maintain access when enabling deletion.');
      }
      controller.signal.throwIfAborted();
      await serialize(async () => {
        const accounts = await readAccounts();
        const current = accountById(accounts, account.id);
        if (closing || !publicAccount(current).connected || current.email !== account.email ||
            current.provider !== account.provider || current.graphId !== account.graphId ||
            !isDeepStrictEqual(current.deleteAuthorization, account.deleteAuthorization)) {
          throw new OutlookError('The mailbox connection changed. Refresh this account before enabling deletion.');
        }
        current.deleteAuthorization = { refreshToken: grant.refresh_token, graphId: grant.graphId,
          ...(completeOutlookSetup && { testSendApproved: true }) };
        await saveAccounts(accounts, () => {
          controller.signal.throwIfAborted();
          if (closing) throw new OutlookError('The app is closing.');
        });
      });
      graphSessions.delete(`delete:${account.id}`);
      graphSessions.delete(`send:${account.id}`);
    } finally {
      if (mailboxConsent === controller) mailboxConsent = undefined;
    }
  }

  async function completeTestMail(account, controller) {
    let accessToken;
    try {
      if (completeOutlookSetup) {
        if (!account.deleteAuthorization?.testSendApproved || account.deleteAuthorization.needsSignIn) {
          await enableDeletion(account, true, controller);
        }
        accessToken = await withGraph(account.id, token => token, 'send');
      } else accessToken = await authorizeMailboxAction(account, controller);
    } catch (error) {
      return { state: 'skipped', message: error instanceof ConsentDeniedError
        ? 'Microsoft send permission was declined or cancelled. Inbox access is still available.'
        : 'Microsoft send permission or mailbox verification was unavailable. Inbox access is still available.' };
    }
    const offer = account.testEmail;
    const dispatch = await serialize(async () => {
      const accounts = await readAccounts();
      const current = accounts.find(item => item.id === account.id);
      if (closing || !current || !isOutlook(current) || !current.refreshToken || current.needsSignIn ||
          current.graphId !== account.graphId || current.backupEmail !== offer.recipient ||
          current.testEmail?.attemptId !== offer.attemptId || current.testEmail.state !== 'authorizing') return;
      current.testEmail = { ...current.testEmail, state: 'sending', message: 'Submitting the test email to Microsoft…' };
      await saveAccounts(accounts);
      if (closing) return;
      // Persist the one-shot dispatch before starting the request. The queue does not await the POST.
      return { response: sendTestMail(fetch, accessToken, offer.recipient, testMailTimeoutMs) };
    });
    return dispatch ? dispatch.response : {
      state: 'skipped', message: 'The mailbox connection or backup address changed before the test email could be sent.'
    };
  }

  async function respondToTestEmail({ id, attemptId, allow } = {}, setupAttempt) {
    if (typeof allow !== 'boolean') throw new OutlookError('Choose whether to allow the Outlook test email.');
    const controller = new AbortController();
    let claimed;
    try {
      const result = await serialize(async () => {
        const accounts = await readAccounts();
        const account = accountById(accounts, id);
        const test = testEmailView(account);
        if (!isOutlook(account) || !test || test.attemptId !== attemptId || test.state !== 'offered') return { test };
        if (!allow || !isTestRecipient(test.recipient) || account.backupEmail !== test.recipient ||
            !account.refreshToken || account.needsSignIn) {
          account.testEmail = { ...account.testEmail, state: 'skipped', message: allow
            ? 'The mailbox connection or backup address changed before the test email could be sent.'
            : 'You skipped the test email. Inbox access is still available.' };
          await saveAccounts(accounts);
          liveTests.delete(id);
          return { test: testEmailView(account) };
        }
        if (closing || (connecting && connecting !== setupAttempt) || mailboxConsent) throw new OutlookError('Finish the current Microsoft sign-in before allowing the test email.');
        mailboxConsent = controller;
        account.testEmail = { ...account.testEmail, state: 'authorizing', message: 'Waiting for Microsoft send permission…' };
        await saveAccounts(accounts);
        return { account };
      });
      claimed = result.account;
      if (!claimed) return result.test ?? null;
      const outcome = await completeTestMail(claimed, controller);
      return await serialize(async () => {
        const accounts = await readAccounts();
        const account = accounts.find(item => item.id === id);
        if (!account || account.testEmail?.attemptId !== attemptId) return null;
        account.testEmail = { ...account.testEmail, ...outcome };
        await saveAccounts(accounts);
        return testEmailView(account);
      });
    } finally {
      if (mailboxConsent === controller) mailboxConsent = undefined;
      if (claimed && liveTests.get(id) === attemptId) liveTests.delete(id);
    }
  }

  async function finishSetupTestEmail(id, setupAttempt) {
    if (!completeOutlookSetup) return;
    const test = await serialize(async () => {
      const accounts = await readAccounts();
      const account = accountById(accounts, id);
      if (!account.testEmail) {
        const attemptId = randomUUID();
        account.testEmail = isTestRecipient(account.backupEmail)
          ? { attemptId, recipient: account.backupEmail, state: 'offered' }
          : { attemptId, state: 'skipped', message: 'A valid backup email address is required for the setup test email.' };
        await saveAccounts(accounts);
        if (account.testEmail.state === 'offered') liveTests.set(id, attemptId);
      }
      if (['offered', 'authorizing'].includes(account.testEmail.state) &&
          account.testEmail.recipient === account.backupEmail && isTestRecipient(account.backupEmail) &&
          liveTests.get(id) !== account.testEmail.attemptId) {
        // No dispatch was recorded for these states. A closed consent window can
        // resume its first test; sending/unknown/accepted are never retried.
        account.testEmail = { ...account.testEmail, state: 'offered' };
        await saveAccounts(accounts);
        liveTests.set(id, account.testEmail.attemptId);
      }
      return testEmailView(account);
    });
    return test?.state === 'offered' ? respondToTestEmail({ id, attemptId: test.attemptId, allow: true }, setupAttempt) : test;
  }

  async function withGraph(id, operation, write = false) {
    const pending = (graphQueues.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const account = await serialize(async () => accountById(await readAccounts(), id));
      if (!isOutlook(account) || !account.refreshToken || account.needsSignIn) {
        throw new OutlookError('Connect this Outlook account first.');
      }
      const authorization = write ? account.deleteAuthorization : undefined;
      if (write && (!authorization?.refreshToken || authorization.needsSignIn)) {
        throw new DeletionPermissionError('Deletion access needs to be renewed. Your inbox can still be read.');
      }
      const permission = write === 'send' ? TEST_SEND_SCOPE : MOVE_PERMISSION;
      const writeScope = write === 'send' ? `offline_access ${TEST_SCOPE}` : MOVE_SCOPE;
      const cacheKey = write ? `${write === 'send' ? 'send' : 'delete'}:${id}` : id;
      let refreshToken = write ? authorization.refreshToken : account.refreshToken;
      try {
        let session = graphSessions.get(cacheKey);
        if (session?.refreshToken !== refreshToken || session.expiresAt <= Date.now()) {
          const token = await tokenRequest(fetch, { grant_type: 'refresh_token', refresh_token: refreshToken },
            AbortSignal.timeout(20_000), write ? writeScope : SCOPE);
          if (write) {
            if (!grantsPermission(token, permission)) throw new DeletionPermissionError('Microsoft no longer grants the required mailbox permission.');
            const profile = await graphRequest(fetch, '/me', token.access_token, { $select: 'id' });
            if (profile.id !== authorization.graphId || (account.graphId && profile.id !== account.graphId)) {
              throw new DeletionPermissionError('Microsoft did not confirm the originating mailbox for deletion.');
            }
          }
          if (typeof token.refresh_token === 'string' && token.refresh_token && token.refresh_token !== refreshToken) {
            await serialize(async () => {
              const accounts = await readAccounts();
              const current = accountById(accounts, id);
              if ((write ? current.deleteAuthorization?.refreshToken : current.refreshToken) !== refreshToken ||
                  (write && (current.deleteAuthorization.graphId !== authorization.graphId || current.deleteAuthorization.needsSignIn))) {
                throw new OutlookError('The Outlook connection changed. Try again.');
              }
              if (write) current.deleteAuthorization.refreshToken = token.refresh_token;
              else current.refreshToken = token.refresh_token;
              await saveAccounts(accounts, write ? () => {
                if (closing) throw new OutlookError('The app is closing.');
              } : undefined);
            });
            refreshToken = token.refresh_token;
          }
          const seconds = Math.max(0, Math.min(Number(token.expires_in) || 0, 3600) - 60);
          session = { refreshToken, accessToken: token.access_token, expiresAt: Date.now() + seconds * 1000 };
          graphSessions.set(cacheKey, session);
        }
        return await operation(session.accessToken);
      } catch (error) {
        if (error instanceof ReconnectError || error instanceof DeletionPermissionError) {
          graphSessions.delete(cacheKey);
          await serialize(async () => {
            const accounts = await readAccounts();
            const current = accounts.find(item => item.id === id);
            if ((write ? current?.deleteAuthorization?.refreshToken : current?.refreshToken) !== refreshToken) return;
            if (write) current.deleteAuthorization.needsSignIn = true;
            else current.needsSignIn = true;
            await saveAccounts(accounts);
          });
          if (write) throw new DeletionPermissionError('Deletion access expired or was revoked. Reconnect deletion access to continue. Your inbox can still be read.');
        }
        throw error;
      }
    });
    graphQueues.set(id, pending);
    try { return await pending; }
    finally { if (graphQueues.get(id) === pending) graphQueues.delete(id); }
  }

  function validateMessageInput(input, requireRequest = false) {
    if (typeof input?.id !== 'string' || typeof input.messageId !== 'string' ||
        !input.messageId || input.messageId.length > 2048 ||
        (requireRequest && (typeof input.requestId !== 'string' || !input.requestId || input.requestId.length > 128))) {
      throw new OutlookError('Open one inbox message before deleting it.');
    }
  }

  async function messageAccount(id, messageId) {
    const account = await serialize(async () => accountById(await readAccounts(), id));
    if (!publicAccount(account).connected) throw new OutlookError('Connect this mailbox first.');
    if (!isOutlook(account) && !/^\d{1,20}:[1-9]\d{0,9}$/.test(messageId)) {
      throw new OutlookError('Refresh the IMAP inbox and open the message again.');
    }
    return account;
  }

  async function checkMessageAccount(expected) {
    await serialize(async () => {
      const current = accountById(await readAccounts(), expected.id);
      if (closing || !publicAccount(current).connected || current.email !== expected.email ||
          current.provider !== expected.provider || (isOutlook(expected) ? current.graphId !== expected.graphId
            : current.password !== expected.password || !sameImapServer(current.server, expected.server))) {
        throw new OutlookError('The mailbox connection changed. Refresh the inbox before deleting the message.');
      }
    });
  }

  async function outlookMessagePresent(id, messageId) {
    return withGraph(id, async token => {
      const folder = await graphRequest(fetch, '/me/mailFolders/inbox', token, { $select: 'id' });
      const url = new URL(`${GRAPH}/me/messages/${encodeURIComponent(messageId)}`);
      url.searchParams.set('$select', 'id,parentFolderId');
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, ...immutableIds }, redirect: 'error', signal: AbortSignal.timeout(20_000)
      });
      if (response.status === 404) return false;
      if (!response.ok) throw new OutlookError('Could not check this message in the originating inbox.');
      const message = await response.json();
      if (!folder.id || typeof message.parentFolderId !== 'string' || message.id !== messageId) {
        throw new OutlookError('Microsoft did not confirm the message identity.');
      }
      return message.parentFolderId === folder.id;
    });
  }

  async function performMessageMove(input, controller) {
    let submitted = false;
    try {
      const account = await messageAccount(input.id, input.messageId);
      controller.signal.throwIfAborted();
      if (!isOutlook(account)) return await moveImapToTrash(account, input.messageId, () => {
        controller.signal.throwIfAborted();
        return checkMessageAccount(account);
      }, ImapClient);
      if (!await outlookMessagePresent(input.id, input.messageId)) {
        return { status: 'missing', message: 'This message is no longer in the originating inbox.' };
      }
      try {
        await enableDeletion(account, false, controller);
        if (completeOutlookSetup) await finishSetupTestEmail(account.id);
      } catch (error) {
        return { status: error instanceof ConsentDeniedError ? 'declined' : 'unavailable',
          action: error instanceof MissingLoginPasswordError ? 'edit-account' : 'authorize-deletion',
          message: error instanceof ConsentDeniedError
            ? 'Microsoft mailbox-change permission was declined or cancelled. Inbox reading is still available.'
            : error instanceof OutlookError ? error.message
              : 'Microsoft mailbox-change permission or identity verification was unavailable. Inbox reading is still available.' };
      }
      await checkMessageAccount(account);
      if (!await outlookMessagePresent(input.id, input.messageId)) {
        return { status: 'missing', message: 'This message is no longer in the originating inbox.' };
      }
      await checkMessageAccount(account);
      return await withGraph(account.id, async token => {
        await checkMessageAccount(account);
        controller.signal.throwIfAborted();
        deletionRequests.delete(account.id);
        submitted = true;
        const response = await fetch(`${GRAPH}/me/mailFolders/inbox/messages/${encodeURIComponent(input.messageId)}/move`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...immutableIds },
          body: JSON.stringify({ destinationId: 'deleteditems' }), redirect: 'error', signal: AbortSignal.timeout(messageMoveTimeoutMs)
        });
        if (response.status === 201) return { status: 'moved', message: 'Microsoft moved the message to Deleted Items.' };
        if (response.status === 401 || response.status === 403) {
          submitted = false;
          throw new DeletionPermissionError('Microsoft did not allow the move. Renew deletion access.');
        }
        if (response.status >= 500 || response.status === 408 || response.status === 404) {
          return { status: 'unknown', message: 'Microsoft did not confirm the move. Refreshing the originating inbox is required.' };
        }
        return { status: 'failed', message: `Microsoft rejected the move (HTTP ${response.status}). The message is kept in the inbox.` };
      }, true);
    } catch (error) {
      if (error instanceof ConsentDeniedError) return { status: 'declined', action: 'authorize-deletion',
        message: 'Deletion permission was cancelled. The message is kept in the inbox.' };
      if (error instanceof DeletionPermissionError) return { status: 'unavailable', action: 'authorize-deletion', message: error.message };
      if (error instanceof ReconnectError) return { status: 'unavailable', action: 'reconnect-account', message: error.message };
      return submitted
        ? { status: 'unknown', message: 'The move outcome is uncertain. Refreshing the originating inbox is required.' }
        : { status: 'failed', message: 'Could not prepare the move. The message is kept in the inbox.' };
    }
  }

  async function deleteMessage(input) {
    validateMessageInput(input, true);
    const key = JSON.stringify([input.id, input.messageId]);
    const previous = messageMoves.get(key);
    if (previous?.pending) return previous.pending;
    if (previous && (previous.requestId === input.requestId ||
        (previous.result.status === 'unknown' && !previous.result.retryAllowed))) return previous.result;
    if (movingAccounts.has(input.id)) throw new OutlookError('Finish the current message move in this mailbox first.');
    const record = { requestId: input.requestId };
    messageMoves.set(key, record);
    movingAccounts.add(input.id);
    const controller = new AbortController();
    deletionRequests.set(input.id, controller);
    record.pending = performMessageMove(input, controller).then(result => {
      record.result = { ...result, retryAllowed: !['moved', 'missing', 'unknown'].includes(result.status) };
      return record.result;
    });
    try { return await record.pending; }
    finally { record.pending = undefined; movingAccounts.delete(input.id); deletionRequests.delete(input.id); }
  }

  const bridge = createImapBridge({
    readSettings: () => readEncrypted(bridgePath, null),
    saveSettings: value => writeEncrypted(bridgePath, value),
    listAccounts: () => serialize(async () => (await readAccounts()).map(publicAccount)),
    async listMessages(id) {
      const account = await serialize(async () => accountById(await readAccounts(), id));
      if (!publicAccount(account).connected) return [];
      if (!isOutlook(account)) return listBridgeImap(account, ImapClient);
      return withGraph(id, async token => {
        const folders = await Promise.all(['inbox', 'junkemail'].map(folder =>
          graphRequest(fetch, `/me/mailFolders/${folder}/messages`, token, {
            $top: '25', $orderby: 'receivedDateTime desc',
            $select: 'id,subject,from,toRecipients,ccRecipients,bccRecipients,internetMessageId,receivedDateTime,isRead'
          }, undefined, immutableIds)));
        return folders.flatMap(folder => folder.value.map(message => ({
          key: message.id, sourceId: message.id, date: message.receivedDateTime, subject: message.subject,
          from: graphAddresses([message.from ?? {}]), to: graphAddresses(message.toRecipients),
          cc: graphAddresses(message.ccRecipients), bcc: graphAddresses(message.bccRecipients),
          messageId: message.internetMessageId, seen: message.isRead
        })));
      });
    },
    async readMessage(message, maxBytes) {
      const account = await serialize(async () => accountById(await readAccounts(), message.accountId));
      if (!publicAccount(account).connected) return null;
      if (!isOutlook(account)) return readBridgeImap(account, message, maxBytes, ImapClient);
      return withGraph(account.id, async token => {
        const response = await graphResponse(fetch, `/me/messages/${encodeURIComponent(message.sourceId)}/$value`,
          token, undefined, undefined, immutableIds);
        let length = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          length += chunk.byteLength;
          if (length > maxBytes) return null;
          chunks.push(chunk);
        }
        return Buffer.concat(chunks, length);
      });
    }
  });

  const { accountsChanged, ...bridgeActions } = bridge;
  bridgeAccountsChanged = accountsChanged;
  const orders = createOrders({
    path: join(dirname(storePath), 'email-orders.enc'), readEncrypted, writeEncrypted, openExternal, discordFetch: fetch,
    readTrackingPage, readScrapedTracking, prepareProductPhoto, assetFetch: fetch, trackingFetch: fetch,
    async readProductSource(source, signal) {
      const account = await serialize(async () => accountById(await readAccounts(), source.accountId));
      if (!publicAccount(account).connected || typeof source.messageId !== 'string' || source.messageId.length > 2048) return;
      if (!isOutlook(account)) return readImapProductSource(account, source.messageId, signal, ImapClient);
      return withGraph(account.id, async token => {
        const message = await graphRequest(fetch, `/me/messages/${encodeURIComponent(source.messageId)}`, token,
          { $select: 'id,body' }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]), { Prefer: 'IdType="ImmutableId", outlook.body-content-type="html"' });
        if (message.id !== source.messageId || !message.body?.content) return;
        return { body: String(message.body.content).slice(0, 1_500_000) };
      });
    },
    listAccounts: () => serialize(async () => (await readAccounts()).map(publicAccount)),
    async scanPage(input) {
      const account = await serialize(async () => accountById(await readAccounts(), input.id));
      if (!publicAccount(account).connected) throw new OutlookError('Connect this inbox first.');
      if (!isOutlook(account)) return scanImapOrders(account, input, ImapClient);
      return withGraph(input.id, token => scanGraphOrders({ ...input,
        request: (endpoint, params, signal, headers) => graphRequest(fetch, endpoint, token, params,
          AbortSignal.any([signal, AbortSignal.timeout(20_000)]), headers)
      }));
    }
  });
  const service = {
    ...orders,
    ...bridgeActions,
    closeLoginTasks() {
      closing = true;
      for (const controller of deletionRequests.values()) controller.abort(new OutlookError('The app is closing.'));
      mailboxConsent?.abort(new OutlookError('Microsoft sign-in was stopped.'));
      if (connecting && !connecting.committing) connecting.controller.abort(new OutlookError('Microsoft sign-in was stopped.'));
      connecting?.session?.close();
      for (const id of retainedSessions.keys()) discardSession(id);
    },
    list: () => serialize(async () => (await readAccounts()).map(publicAccount)),
    async showSavedPassword({ id } = {}) {
      if (!displayAccountPassword) throw new OutlookError('Saved password viewing is unavailable.');
      const account = await serialize(async () => accountById(await readAccounts(), id));
      const outlook = isOutlook(account);
      const password = outlook ? account.outlookPassword : account.password;
      if (!password) throw new OutlookError('This account has no saved password.');
      await displayAccountPassword({ email: account.email, password, outlook });
      return true;
    },
    async getSavedPassword({ id } = {}) {
      const account = await serialize(async () => accountById(await readAccounts(), id));
      const outlook = isOutlook(account);
      const password = outlook ? account.outlookPassword : account.password;
      if (!password) throw new OutlookError('This account has no saved password.');
      return password;
    },
    async getSavedPasswords({ ids } = {}) {
      if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id)) {
        throw new OutlookError('Select at least one saved account.');
      }
      return serialize(async () => {
        const accounts = await readAccounts();
        const byId = new Map(accounts.map(account => [account.id, account]));
        const result = {};
        for (const id of ids) {
          const account = byId.get(id);
          if (!account) continue;
          const password = isOutlook(account) ? account.outlookPassword : account.password;
          if (password) result[id] = password;
        }
        return result;
      });
    },
    async openExternalUrl({ url } = {}) {
      if (!openExternal) throw new OutlookError('Opening external links is unavailable.');
      let safeUrl;
      try {
        safeUrl = validatePublicHttpsUrl(url, { label: 'External link' });
      } catch (err) {
        throw new OutlookError(err.message);
      }
      await openExternal(safeUrl);
      return true;
    },
    mailboxAuthorizationStatus: () => mailboxConsent?.approval ?? null,
    cancelMailboxAuthorization({ requestId } = {}) {
      if (!requestId || mailboxConsent?.approval?.requestId !== requestId) return false;
      mailboxConsent.abort(new ConsentDeniedError('Microsoft permission request was cancelled.'));
      return true;
    },
    async enableMessageDeletion({ id } = {}) {
      if (typeof id !== 'string' || movingAccounts.has(id)) throw new OutlookError('Finish the current message action first.');
      movingAccounts.add(id);
      const controller = new AbortController();
      deletionRequests.set(id, controller);
      try {
        const account = await serialize(async () => accountById(await readAccounts(), id));
        if (!isOutlook(account) || !publicAccount(account).connected) throw new OutlookError('Connect this Outlook account first.');
        await enableDeletion(account, true, controller);
        if (completeOutlookSetup) await finishSetupTestEmail(id);
        return await serialize(async () => publicAccount(accountById(await readAccounts(), id)));
      } catch (error) {
        if (error instanceof ConsentDeniedError) throw new OutlookError('Microsoft deletion permission was declined or cancelled. Your inbox is still available.');
        throw error;
      } finally { movingAccounts.delete(id); deletionRequests.delete(id); }
    },
    cancelDeletionAuthorization({ id } = {}) {
      const controller = typeof id === 'string' && deletionRequests.get(id);
      if (!controller) return false;
      controller.abort(new ConsentDeniedError('Deletion permission was cancelled.'));
      return true;
    },
    async exportAccounts(input) {
      if (!input || (input.scope !== 'all' && input.scope !== 'selected') ||
          (input.scope === 'selected' && (!Array.isArray(input.ids) || !input.ids.length ||
            input.ids.some(id => typeof id !== 'string' || !id)))) {
        throw new OutlookError('Choose all saved accounts or check accounts to export.');
      }
      if (!saveAccountExport) throw new OutlookError('Open the updated desktop app to export accounts.');
      if (exportingAccounts) throw new OutlookError('Finish the current account export first.');
      exportingAccounts = true;
      try {
        const exported = await serialize(async () => {
          const accounts = await readAccounts();
          const ids = input.scope === 'selected' ? new Set(input.ids) : null;
          if (ids && [...ids].some(id => !accounts.some(account => account.id === id))) {
            throw new OutlookError('A selected account was removed. Close export and select the accounts again.');
          }
          const rows = ids ? accounts.filter(account => ids.has(account.id)) : accounts;
          if (!rows.length) throw new OutlookError('There are no accounts to export.');
          try { return formatEmailAccounts(rows); }
          catch (error) { throw new OutlookError(error.message); }
        });
        const saved = await saveAccountExport(exported.text);
        return saved ? { cancelled: false, count: exported.count, missingPasswords: exported.missingPasswords }
          : { cancelled: true, count: 0, missingPasswords: 0 };
      } finally {
        exportingAccounts = false;
      }
    },
    listProxies: () => serialize(proxyView),
    startSignupTask: input => serialize(async () => {
      const task = input?.task;
      if (!task || !task.id) throw new OutlookError('Invalid task.');
      if (activeSignupTasks.has(task.id)) throw new OutlookError('This task is already running.');
      const taskScope = resolveSignupScope(task);
      const scopeActiveCount = countActiveTasksForScope(taskScope);
      if (scopeActiveCount >= perIntegrationSlotCap) {
        throw new OutlookError(
          perIntegrationSlotCap === 1
            ? 'Another browser task is already running. Wait for it to finish or stop it first.'
            : `All ${perIntegrationSlotCap} browser slots are currently running for ${taskScope}. Wait for a slot to finish or stop one first.`
        );
      }
      const slotIndex = allocateSignupSlot(taskScope, Number.isInteger(task.slotIndex) ? task.slotIndex : -1);
      if (slotIndex < 0) {
        throw new OutlookError(`All ${perIntegrationSlotCap} browser slots are currently busy for ${taskScope}.`);
      }

      let imap = null;
      const accounts = await readAccounts();
      const imapAccount = accounts.find(a =>
        (task.imapAccountId && a.id === task.imapAccountId) ||
        (task.imapEmail && a.email?.toLowerCase() === task.imapEmail?.toLowerCase())
      ) || accounts.find(a =>
        !isOutlook(a) && a.email?.toLowerCase() === task.email?.toLowerCase() && a.password
      );
      if (imapAccount && imapAccount.password) {
        imap = {
          email: imapAccount.email,
          password: imapAccount.password,
          server: imapAccount.server?.host || (imapAccount.provider === 'icloud' ? 'imap.mail.me.com' : 'imap.gmail.com'),
          port: imapAccount.server?.port || 993
        };
      }

      const isTargetTask = task.retailer === 'target';
      const isToppsTask = task.retailer === 'topps';
      const isRiotTask = task.retailer === 'riot';
      const isPbandaiTask = task.retailer === 'pbandai';
      const isPokemonCenterTask = task.retailer === 'pokemoncenter';
      const isWalmartTask = task.retailer === 'walmart';
      const isIcloudHmeTask = task.provider === 'icloud-hme';
      const isRetailerTask = isTargetTask || isToppsTask || isRiotTask || isPbandaiTask || isPokemonCenterTask || isWalmartTask;
      const retailerLabel = isPokemonCenterTask ? 'Pokemon Center' : isPbandaiTask ? 'Premium Bandai' : isRiotTask ? 'Riot' : isToppsTask ? 'Topps' : isTargetTask ? 'Target' : isWalmartTask ? 'Walmart' : '';
      const statsType = isIcloudHmeTask ? 'icloud' : isRetailerTask ? task.retailer : 'outlook';
      let creationStatQueued = false;
      const reportTaskCompletion = () => {
        if (isIcloudHmeTask || creationStatQueued) return;
        creationStatQueued = true;
        void reportCreationStat({ eventId: task.id, type: statsType });
      };
      let otpServer = null;
      let otpEndpoint = null;
      let smsBridge = null;
      let smsEndpoint = null;

      const decodeHtmlEntities = str => String(str || '')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#x3d;/gi, '=')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');

      const extractToppsVerificationLink = (htmlBody, textBody) => {
        const skipRe = /unsubscribe|privacy|terms|policy|help|support|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|tiktok\.com|linkedin\.com|apple\.com|play\.google\.com|mailto:|\.(?:png|jpe?g|gif|svg|webp|ico|css|js)(?:\?|$)/i;
        const verifyTextRe = /verify|confirm|activate|validate|complete|email/i;
        const verifyUrlRe = /verif|confirm|activat|validat|email|token|ticket|auth|fanatics|topps|click\.|links\.|email\./i;
        const scoreUrl = (rawUrl, anchorText) => {
          const clean = decodeHtmlEntities(rawUrl).trim().replace(/[.,;)>\]"']+$/, '');
          if (!/^https?:\/\//i.test(clean) || skipRe.test(clean)) return -100;
          let score = 0;
          if (verifyTextRe.test(anchorText || '')) score += 50;
          if (/verify|confirm|activate/i.test(clean)) score += 35;
          if (/fanatics|topps/i.test(clean)) score += 20;
          if (/token=|ticket=|code=|\/u\/|\/c\//i.test(clean)) score += 15;
          if (verifyUrlRe.test(clean)) score += 10;
          if (clean.length > 40) score += 5;
          return score;
        };
        const candidates = [];
        const hrefRe = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = hrefRe.exec(htmlBody || '')) !== null) {
          const url = decodeHtmlEntities(m[1]).trim();
          const anchor = String(m[2] || '').replace(/<[^>]+>/g, ' ').trim();
          const sc = scoreUrl(url, anchor);
          if (sc > 0) candidates.push({ score: sc, url });
        }
        const plainRe = /https?:\/\/[^\s<>"')\]}]+/gi;
        for (const source of [textBody || '', htmlBody || '']) {
          let pm;
          while ((pm = plainRe.exec(source)) !== null) {
            const url = decodeHtmlEntities(pm[0]).trim().replace(/[.,;)>\]"']+$/, '');
            const sc = scoreUrl(url, '');
            if (sc > 0) candidates.push({ score: sc, url });
          }
        }
        candidates.sort((a, b) => b.score - a.score);
        return candidates[0]?.url || null;
      };

      if (isRetailerTask && !isPokemonCenterTask) {
        const targetMailbox = accounts.find(a =>
          isOutlook(a) && a.email?.toLowerCase() === task.email?.toLowerCase() && a.refreshToken && !a.needsSignIn
        );
        if (targetMailbox) {
          const otpToken = randomBytes(16).toString('hex');
          otpServer = createServer(async (req, res) => {
            try {
              const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
              if (reqUrl.pathname !== '/code' || reqUrl.searchParams.get('token') !== otpToken) {
                res.writeHead(403).end();
                return;
              }
              const sinceMs = Number(reqUrl.searchParams.get('since') || 0);
              const kind = reqUrl.searchParams.get('kind') || 'code';
              const retailerParam = reqUrl.searchParams.get('retailer') || task.retailer || 'target';
              const selectFields = 'subject,from,receivedDateTime,bodyPreview,body';
              const pollStartedAt = Date.now();
              const payload = await withGraph(targetMailbox.id, async accessToken => graphRequest(
                fetch,
                '/me/messages',
                accessToken,
                {
                  $top: '12',
                  $orderby: 'receivedDateTime desc',
                  $select: selectFields
                }
              ));
              let foundCode = null;
              let foundLink = null;
              for (const msg of payload?.value || []) {
                const receivedMs = Date.parse(msg.receivedDateTime || '');
                if (sinceMs && Number.isFinite(receivedMs) && receivedMs < sinceMs) continue;
                const sender = `${msg.from?.emailAddress?.address || ''} ${msg.from?.emailAddress?.name || ''}`.toLowerCase();
                const subject = String(msg.subject || '').toLowerCase();
                const preview = String(msg.bodyPreview || '');
                const rawBody = String(msg.body?.content || '');
                const strippedBody = rawBody.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
                if (retailerParam === 'topps') {
                  const hay = `${sender} ${subject} ${preview}`.toLowerCase();
                  if (!hay.includes('topps') && !hay.includes('fanatics')) continue;
                  if (kind === 'link') {
                    const link = extractToppsVerificationLink(rawBody, preview);
                    if (link) {
                      foundLink = link;
                      break;
                    }
                  } else {
                    const match = `${msg.subject || ''} ${preview} ${strippedBody}`.match(/\b(\d{6})\b/);
                    if (match) {
                      foundCode = match[1];
                      break;
                    }
                  }
                } else if (retailerParam === 'pbandai') {
                  const hay = `${sender} ${subject} ${preview}`.toLowerCase();
                  if (!hay.includes('bandai') && !hay.includes('p-bandai')) continue;
                  const match = `${msg.subject || ''} ${preview} ${strippedBody}`.match(/\b(\d{6})\b/);
                  if (match) {
                    foundCode = match[1];
                    break;
                  }
                } else if (retailerParam === 'riot') {
                  const hay = `${sender} ${subject} ${preview}`.toLowerCase();
                  if (!hay.includes('riot') && !hay.includes('riotgames')) continue;
                  const match = `${msg.subject || ''} ${preview} ${strippedBody}`.match(/\b(\d{6})\b/);
                  if (match) {
                    foundCode = match[1];
                    break;
                  }
                } else if (retailerParam === 'walmart') {
                  const hay = `${sender} ${subject} ${preview} ${strippedBody.slice(0, 400)}`.toLowerCase();
                  if (!hay.includes('walmart') && !hay.includes('wal-mart')) continue;
                  const match = `${msg.subject || ''} ${preview} ${strippedBody}`.match(/\b(\d{6})\b/);
                  if (match) {
                    foundCode = match[1];
                    break;
                  }
                } else {
                  const hay = `${sender} ${subject} ${preview} ${strippedBody.slice(0, 400)}`.toLowerCase();
                  if (!hay.includes('target')) continue;
                  const match = `${msg.subject || ''} ${preview} ${strippedBody}`.match(/\b(\d{6})\b/);
                  if (match) {
                    foundCode = match[1];
                    break;
                  }
                }
              }
              emitTestLog({
                source: 'otp-bridge',
                event: foundCode || foundLink ? 'otp.hit' : 'otp.poll',
                taskId: task.id,
                slotIndex,
                retailer: retailerParam || 'outlook',
                email: task.email,
                durationMs: Date.now() - pollStartedAt,
                data: {
                  kind,
                  foundCode: Boolean(foundCode),
                  foundLink: Boolean(foundLink),
                  scannedMessages: Array.isArray(payload?.value) ? payload.value.length : 0
                }
              });
              res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: foundCode, link: foundLink }));
            } catch (otpErr) {
              emitTestLog({
                source: 'otp-bridge',
                event: 'otp.error',
                taskId: task.id,
                slotIndex,
                retailer: task.retailer || 'outlook',
                email: task.email,
                data: { message: otpErr?.message || 'OTP poll failed' }
              });
              res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: null, link: null }));
            }
          });
          await new Promise((resolve, reject) => {
            otpServer.once('error', reject);
            otpServer.listen(0, '127.0.0.1', resolve);
          });
          otpEndpoint = {
            url: `http://127.0.0.1:${otpServer.address().port}/code`,
            token: otpToken
          };
        }
      }

      if (isPbandaiTask || isWalmartTask) {
        if (!smsService) {
          throw new OutlookError('SMS provider service is unavailable in this session.');
        }
        try {
          smsBridge = await smsService.createLocalEndpoint({
            providerId: task.smsProvider || undefined,
            serviceHint: isWalmartTask ? 'walmart' : 'pbandai'
          });
          smsEndpoint = smsBridge.endpoint;
        } catch (smsErr) {
          if (otpServer) {
            try { otpServer.close(); otpServer.closeIdleConnections?.(); } catch { /* ignore */ }
            otpServer = null;
          }
          throw new OutlookError(smsErr?.message || `Configure an SMS provider in Settings → SMS Providers before running ${retailerLabel || 'this retailer'} tasks.`);
        }
      }

      const closeOtpServer = () => {
        if (otpServer) {
          try {
            otpServer.close();
            otpServer.closeIdleConnections?.();
            otpServer.closeAllConnections?.();
          } catch { /* ignore */ }
          otpServer = null;
        }
        if (smsBridge) {
          try { smsBridge.close(); } catch { /* ignore */ }
          smsBridge = null;
        }
      };

      const controller = new AbortController();
      // Watchdog: a wedged browser (or a hanging IMAP login) used to block every other task
      // forever because only one signup task may run at a time.
      const taskStartedAt = Date.now();
      // Manual CAPTCHA/code waits can legitimately stay quiet for ~5 minutes, so the silence
      // allowance stays above that.
      const silenceLimitMs = isIcloudHmeTask ? 18 * 60_000 : 8 * 60_000;
      const totalLimitMs = isIcloudHmeTask ? Number.POSITIVE_INFINITY : 25 * 60_000;
      const watchdogState = { lastProgressAt: Date.now(), stoppedReason: '' };
      const watchdog = setInterval(() => {
        if (!activeSignupTasks.has(task.id) || controller.signal.aborted) {
          clearInterval(watchdog);
          return;
        }
        const silentMs = Date.now() - watchdogState.lastProgressAt;
        const totalMs = Date.now() - taskStartedAt;
        if (silentMs > silenceLimitMs) {
          watchdogState.stoppedReason =
            `Signup stopped responding for ${Math.round(silentMs / 60000)} minutes. The browser was closed so the task can retry.`;
          emitTestLog({
            source: 'outlook-backend',
            event: 'watchdog.abort',
            taskId: task.id,
            slotIndex,
            retailer: task.retailer || (isIcloudHmeTask ? 'icloud-hme' : 'outlook'),
            email: task.email,
            data: { kind: 'silence', silentMs, message: watchdogState.stoppedReason }
          });
          try { controller.abort(); } catch { /* ignore */ }
        } else if (totalMs > totalLimitMs) {
          watchdogState.stoppedReason =
            `Signup exceeded ${Math.round(totalLimitMs / 60000)} minutes. The browser was closed so the task can retry.`;
          emitTestLog({
            source: 'outlook-backend',
            event: 'watchdog.abort',
            taskId: task.id,
            slotIndex,
            retailer: task.retailer || (isIcloudHmeTask ? 'icloud-hme' : 'outlook'),
            email: task.email,
            data: { kind: 'total_limit', totalMs, message: watchdogState.stoppedReason }
          });
          try { controller.abort(); } catch { /* ignore */ }
        }
      }, 30_000);
      if (typeof watchdog.unref === 'function') watchdog.unref();
      // A user stop already reports its own terminal progress ('stopped' / 'completed').
      // Without this flag the aborted runner's then()/catch() handlers reported a second,
      // contradictory terminal event ('failed: Task was stopped by user.'), which made the
      // queue log the task as an unclassified failure and could schedule a phantom retry.
      const progressState = { terminalReported: false };
      let activeProxyId;
      let launchProxy = typeof task.proxy === 'string' && task.proxy.trim() ? task.proxy.trim() : undefined;
      const scopeUsedProxyIds = activeProxyIds(taskScope);
      const scopeUsedProxyLines = activeProxyLines(taskScope);
      const scopeUsedProxySlash24 = activeProxySlash24(taskScope);
      const allUsedProxyIds = activeProxyIds();
      const allUsedProxyLines = activeProxyLines();
      if (launchProxy || task.proxyGroupId) {
        let pSettings = null;
        try {
          // NOTE: startSignupTask is already inside serialize() — never call serialize() re-entrantly here!
          pSettings = await readProxies();
        } catch {
          pSettings = proxySettingsCache;
        }
        const entries = Array.isArray(pSettings?.entries) ? pSettings.entries : [];
        const scopedEntries = task.proxyGroupId
          ? entries.filter(entry => entry.groupId === task.proxyGroupId)
          : entries;
        const pickUnusedProxyEntry = pool => {
          // Strongest preference: a different /24 than every running slot in this scope AND not
          // exactly in use anywhere. A same-/24 exit reads as one bot-farm burst to the risk gate.
          const preferred = pool.find(entry => {
            if (allUsedProxyIds.has(entry.id)) return false;
            const formatted = formatProxyEntryLine(entry);
            if (!formatted) return false;
            const slash24 = proxySlash24(formatted);
            if (slash24 && scopeUsedProxySlash24.has(slash24)) return false;
            return !allUsedProxyLines.has(normalizeProxyLineKey(formatted));
          });
          if (preferred) return preferred;
          return pool.find(entry => {
            if (scopeUsedProxyIds.has(entry.id)) return false;
            const formatted = formatProxyEntryLine(entry);
            return formatted && !scopeUsedProxyLines.has(normalizeProxyLineKey(formatted));
          });
        };
        if (launchProxy) {
          const matched = findMatchingGroupProxy(scopedEntries, launchProxy) || findMatchingGroupProxy(entries, launchProxy);
          activeProxyId = matched?.id;
          const lineKey = normalizeProxyLineKey(launchProxy);
          const launchSlash24 = proxySlash24(launchProxy);
          const collides = (activeProxyId && scopeUsedProxyIds.has(activeProxyId)) || (lineKey && scopeUsedProxyLines.has(lineKey)) || (launchSlash24 && scopeUsedProxySlash24.has(launchSlash24));
          if (collides) {
            const candidatePool = task.proxyGroupId ? scopedEntries : [];
            const alternate = pickUnusedProxyEntry(candidatePool);
            if (alternate) {
              const previousProxy = launchProxy;
              launchProxy = formatProxyEntryLine(alternate);
              activeProxyId = alternate.id;
              emitTestLog({
                source: 'outlook-backend',
                event: 'proxy.collision_rotated',
                taskId: task.id,
                slotIndex,
                retailer: task.retailer || (isIcloudHmeTask ? 'icloud-hme' : 'outlook'),
                email: task.email,
                data: {
                  requestedProxy: redactProxyLine(previousProxy),
                  proxy: redactProxyLine(launchProxy),
                  proxyGroupId: task.proxyGroupId
                }
              });
            } else {
              emitTestLog({
                source: 'outlook-backend',
                event: 'proxy.collision_blocked',
                taskId: task.id,
                slotIndex,
                retailer: task.retailer || (isIcloudHmeTask ? 'icloud-hme' : 'outlook'),
                email: task.email,
                data: {
                  requestedProxy: redactProxyLine(launchProxy),
                  proxyGroupId: task.proxyGroupId || null
                }
              });
              closeOtpServer();
              clearInterval(watchdog);
              throw new OutlookError('That proxy is currently in use by another running browser slot. Assign a different proxy or a group with at least 2 proxies.');
            }
          }
        } else if (task.proxyGroupId && scopedEntries.length) {
          const available = pickUnusedProxyEntry(scopedEntries);
          if (available) {
            launchProxy = formatProxyEntryLine(available);
            activeProxyId = available.id;
          } else if (scopeActiveCount > 0) {
            closeOtpServer();
            clearInterval(watchdog);
            throw new OutlookError('All proxies in the selected proxy group are currently in use by another running browser slot.');
          }
        }
      }

      const launchTask = { ...task, slotIndex, scope: taskScope, ...(launchProxy !== undefined ? { proxy: launchProxy } : {}) };
      let resolveExit;
      const exitPromise = new Promise(resolve => { resolveExit = resolve; });
      const activeEntry = {
        controller,
        slotIndex,
        scope: taskScope,
        status: 'Starting browser...',
        accountCreated: false,
        closeOtpServer,
        clearWatchdog: () => clearInterval(watchdog),
        reportTaskCompletion,
        progressState,
        proxyId: activeProxyId,
        proxyLine: launchProxy,
        exitPromise
      };
      activeSignupTasks.set(task.id, activeEntry);
      emitTestLog({
        source: 'outlook-backend',
        event: 'slot.allocated',
        taskId: task.id,
        slotIndex,
        retailer: task.retailer || (isIcloudHmeTask ? 'icloud-hme' : 'outlook'),
        email: task.email,
        data: {
          activeCount: activeSignupTasks.size,
          proxy: redactProxyLine(launchProxy || ''),
          proxyGroupId: task.proxyGroupId || null,
          hasImap: Boolean(imap),
          hasOtpEndpoint: Boolean(otpEndpoint),
          hasSmsEndpoint: Boolean(smsEndpoint),
          headless: task.headless,
          browserType: task.browserType || 'camoucat'
        }
      });

      if (onSignupProgress) {
        onSignupProgress({
          taskId: task.id,
          slotIndex,
          stage: 'starting',
          message: isIcloudHmeTask
            ? `Starting Apple Hide My Email for ${task.email}`
            : isPokemonCenterTask
              ? `Queued ${retailerLabel} email updates signup for ${task.email}`
              : isRetailerTask
                ? `Queued ${retailerLabel} signup for ${task.email}${otpEndpoint ? ' (Connected Outlook)' : imap ? ` (IMAP: ${imap.email})` : ''}${smsBridge ? ` | SMS: ${smsBridge.providerName}` : ''}`
                : `Queued signup for ${task.email}${imap ? ` (IMAP: ${imap.email})` : ' (manual verification)'}`,
          timestamp: new Date().toISOString()
        });
      }

      const runner = typeof signupTaskRunner === 'function'
        ? signupTaskRunner
        : isIcloudHmeTask ? runIcloudHmeTask : isPokemonCenterTask ? runPokemonCenterSignupTask : isPbandaiTask ? runPbandaiSignupTask : isRiotTask ? runRiotSignupTask : isToppsTask ? runToppsSignupTask : isTargetTask ? runTargetSignupTask : isWalmartTask ? runWalmartSignupTask : runSignupTask;
      void runner({
        task: launchTask,
        slotIndex,
        imap,
        otpEndpoint,
        smsEndpoint,
        runtimeDir: join(dirname(storePath), 'signup-runtime'),
        profileBaseDir: dirname(storePath),
        signal: controller.signal,
        onRegisterControls: controls => {
          const current = activeSignupTasks.get(task.id);
          if (current) {
            current.showBrowser = controls.showBrowser;
            current.submitCode = controls.submitCode;
          }
        },
        onStatus: status => {
          const current = activeSignupTasks.get(task.id);
          watchdogState.lastProgressAt = Date.now();
          if (current) {
            current.status = status.message;
            if (!isIcloudHmeTask && (status.stage === 'account_created' || status.stage === 'completed')) {
              current.accountCreated = true;
            }
          }
          if (isIcloudHmeTask && status.createdEmail?.id) {
            void reportCreationStat({ eventId: status.createdEmail.id, type: 'icloud' });
          }
          if (onSignupProgress) {
            onSignupProgress({
              taskId: task.id,
              slotIndex,
              stage: status.stage,
              message: status.message,
              timestamp: status.timestamp || new Date().toISOString(),
              ...(status.credentials ? { credentials: status.credentials } : {}),
              ...(status.createdEmail ? { createdEmail: status.createdEmail } : {}),
              ...(status.code ? { code: status.code } : {})
            });
          }
        }
      }).then(() => {
        closeOtpServer();
        clearInterval(watchdog);
        activeSignupTasks.delete(task.id);
        resolveExit();
        reportTaskCompletion();
        if (onSignupProgress && !progressState.terminalReported) {
          progressState.terminalReported = true;
          onSignupProgress({
            taskId: task.id,
            slotIndex,
            stage: isIcloudHmeTask ? 'stopped' : 'completed',
            message: isIcloudHmeTask
              ? 'Apple Hide My Email session stopped.'
              : isRetailerTask
                ? `${retailerLabel} account creation completed!`
                : 'Account creation completed!',
            status: isIcloudHmeTask ? 'stopped' : 'completed',
            timestamp: new Date().toISOString()
          });
        }
      }).catch(err => {
        closeOtpServer();
        clearInterval(watchdog);
        const current = activeSignupTasks.get(task.id);
        const alreadyCreated = Boolean(current?.accountCreated);
        activeSignupTasks.delete(task.id);
        resolveExit();
        // A watchdog stop is not a user stop: report it as a retryable timeout so the queue
        // tries again instead of parking the task as terminally stopped.
        const watchedStop = watchdogState.stoppedReason;
        const failureMessage = watchedStop || err.message || 'Signup failed';
        const failureCode = watchedStop ? 'timeout' : err?.code;
        // Which session shape the failed attempt presented ('strict' by default). The queue needs
        // it to decide whether the next attempt would still look like the same device.
        const failureIsolation = watchedStop ? undefined : err?.isolation;
        if (onSignupProgress && !progressState.terminalReported) {
          if (alreadyCreated) {
            reportTaskCompletion();
            progressState.terminalReported = true;
            onSignupProgress({
              taskId: task.id,
              slotIndex,
              stage: 'completed',
              message: 'Account was created before browser closed. Marked as completed.',
              status: 'completed',
              timestamp: new Date().toISOString()
            });
          } else {
            progressState.terminalReported = true;
            onSignupProgress({
              taskId: task.id,
              slotIndex,
              stage: 'failed',
              message: failureMessage,
              status: 'failed',
              timestamp: new Date().toISOString(),
              ...(failureCode ? { code: failureCode } : {}),
              ...(failureIsolation ? { isolation: failureIsolation } : {})
            });
          }
        }
      });

      return { started: true, taskId: task.id, slotIndex, ...(launchProxy ? { proxy: launchProxy } : {}) };
    }),
    stopSignupTask: async input => {
      const taskId = input?.taskId;
      const active = activeSignupTasks.get(taskId);
      if (active) {
        const stopStartedAt = Date.now();
        const alreadyCreated = Boolean(active.accountCreated);
        const slotIndex = active.slotIndex;
        emitTestLog({
          source: 'outlook-backend',
          event: 'slot.stop_requested',
          taskId,
          slotIndex,
          data: { alreadyCreated, remainingActive: activeSignupTasks.size }
        });
        // Mark the terminal event as reported before aborting so the runner's then()/catch()
        // handlers do not emit a second, contradictory terminal status for this stop.
        if (active.progressState) active.progressState.terminalReported = true;
        active.clearWatchdog?.();
        active.closeOtpServer?.();
        active.controller.abort();
        // Await child exit / process-tree kill (bounded at 5s) before releasing the slot,
        // proxy lock, or persistent profile cookies.
        if (active.exitPromise) {
          let waitTimer;
          await Promise.race([
            active.exitPromise,
            new Promise(resolve => {
              waitTimer = setTimeout(resolve, 5000);
              if (typeof waitTimer.unref === 'function') waitTimer.unref();
            })
          ]);
          clearTimeout(waitTimer);
        }
        activeSignupTasks.delete(taskId);
        emitTestLog({
          source: 'outlook-backend',
          event: 'slot.stop_completed',
          taskId,
          slotIndex,
          durationMs: Date.now() - stopStartedAt,
          data: { alreadyCreated, remainingActive: activeSignupTasks.size }
        });
        if (alreadyCreated) active.reportTaskCompletion?.();
        if (onSignupProgress) {
          onSignupProgress(alreadyCreated
            ? { taskId, slotIndex, stage: 'completed', message: 'Stopped after account creation succeeded. Marked as completed.', status: 'completed', timestamp: new Date().toISOString() }
            : { taskId, slotIndex, stage: 'stopped', message: 'Task was stopped by user.', status: 'stopped', timestamp: new Date().toISOString() });
        }
        return { stopped: true };
      }
      return { stopped: false };
    },
    signupTaskStatus: input => {
      const taskId = input?.taskId;
      const active = activeSignupTasks.get(taskId);
      if (!active) return { running: false };
      return { running: true, status: active.status, slotIndex: active.slotIndex };
    },
    activeSignupTaskCount: () => activeSignupTasks.size,
    stopAllSignupTasks: async () => {
      const pendingExits = [];
      for (const [taskId, active] of activeSignupTasks.entries()) {
        if (active.progressState) active.progressState.terminalReported = true;
        try { active.clearWatchdog?.(); } catch { /* ignore */ }
        try { active.closeOtpServer?.(); } catch { /* ignore */ }
        try { active.controller.abort(); } catch { /* ignore */ }
        if (active.exitPromise) {
          pendingExits.push(active.exitPromise.catch(() => {}));
        }
        activeSignupTasks.delete(taskId);
      }
      if (pendingExits.length) {
        let timer;
        await Promise.race([
          Promise.all(pendingExits),
          new Promise(resolve => {
            timer = setTimeout(resolve, 5000);
            if (typeof timer.unref === 'function') timer.unref();
          })
        ]);
        clearTimeout(timer);
      }
    },
    showSignupBrowser: async input => {
      const taskId = input?.taskId;
      const active = activeSignupTasks.get(taskId);
      if (!active || typeof active.showBrowser !== 'function') {
        return { shown: false };
      }
      const shown = await active.showBrowser();
      return { shown: Boolean(shown) };
    },
    submitSignupCode: async input => {
      const taskId = input?.taskId;
      const code = input?.code;
      const active = activeSignupTasks.get(taskId);
      if (!active || typeof active.submitCode !== 'function') {
        return { submitted: false };
      }
      const submitted = await active.submitCode(code);
      return { submitted: Boolean(submitted) };
    },
    clearIcloudCookies: async input => {
      const accountId = input?.accountId;
      if (!accountId || typeof accountId !== 'string') {
        throw new OutlookError('Missing iCloud account ID.');
      }
      if (activeSignupTasks.has(accountId)) {
        throw new OutlookError('Stop this Apple Hide My Email task before clearing its cookies.');
      }
      return clearIcloudProfileCookies(dirname(storePath), accountId);
    },
    getGroupProxyLines: input => serialize(async () => {
      const groupId = typeof input === 'string' ? input : input?.groupId;
      const excludeActive = typeof input === 'object' && input !== null && input.excludeActive === true;
      const scopeFilter = typeof input === 'object' && input !== null && typeof input.scope === 'string' && input.scope.trim()
        ? resolveSignupScope({ scope: input.scope })
        : undefined;
      const settings = await readProxies();
      const usedIds = excludeActive ? activeProxyIds(scopeFilter) : null;
      const usedLines = excludeActive ? activeProxyLines(scopeFilter) : null;
      const usedSlash24 = excludeActive ? activeProxySlash24(scopeFilter) : null;
      const entries = (groupId ? settings.entries.filter(e => e.groupId === groupId) : settings.entries)
        .filter(e => !usedIds || !usedIds.has(e.id));
      return entries
        .map(formatProxyEntryLine)
        .filter(line => {
          if (!line) return false;
          if (usedLines && usedLines.has(normalizeProxyLineKey(line))) return false;
          if (usedSlash24) {
            const slash24 = proxySlash24(line);
            if (slash24 && usedSlash24.has(slash24)) return false;
          }
          return true;
        });
    }),
    loadCreatorSecrets: () => serialize(async () => readCreatorSecretsStore()),
    saveCreatorSecrets: input => serialize(async () => {
      const store = await readCreatorSecretsStore();
      const next = input?.replaceAll && typeof input.replaceAll === 'object' ? {} : { ...store.entries };
      const source = input?.replaceAll && typeof input.replaceAll === 'object' ? input.replaceAll : input?.upsert;
      if (source && typeof source === 'object') {
        for (const [key, val] of Object.entries(source)) {
          if (typeof key !== 'string' || !key.trim() || key.length > 200) continue;
          const clean = sanitizeCreatorSecretRecord(val);
          if (clean) next[key] = clean;
          else delete next[key];
        }
      }
      if (Array.isArray(input?.removeIds)) {
        for (const key of input.removeIds) {
          if (typeof key === 'string') delete next[key];
        }
      }
      const keys = Object.keys(next);
      if (keys.length > 10_000) {
        throw new OutlookError('Creator secret storage reached its safety limit.');
      }
      await writeEncrypted(creatorSecretsPath, { version: 1, entries: next });
      return { count: keys.length };
    }),
    copyProxies: input => serialize(async () => {
      const settings = await readProxies();
      let entries;
      if (Array.isArray(input?.ids) && input.ids.length) {
        const ids = new Set(proxyIds(input.ids, settings));
        entries = settings.entries.filter(entry => ids.has(entry.id));
      } else if (typeof input?.groupId === 'string' && input.groupId) {
        entries = settings.entries.filter(entry => entry.groupId === input.groupId);
      } else {
        entries = settings.entries;
      }
      if (!entries.length) throw new OutlookError('There are no saved proxies to copy.');
      const text = entries.map(formatProxyEntryLine).filter(Boolean).join('\n');
      if (copyToClipboard) copyToClipboard(text);
      return { count: entries.length };
    }),
    exportProxies: input => serialize(async () => {
      if (!saveProxyExport) throw new OutlookError('Proxy export is available in the desktop app.');
      const settings = await readProxies();
      let entries;
      if (Array.isArray(input?.ids) && input.ids.length) {
        const ids = new Set(proxyIds(input.ids, settings));
        entries = settings.entries.filter(entry => ids.has(entry.id));
      } else if (typeof input?.groupId === 'string' && input.groupId) {
        entries = settings.entries.filter(entry => entry.groupId === input.groupId);
      } else {
        entries = settings.entries;
      }
      if (!entries.length) throw new OutlookError('There are no saved proxies to export.');
      const text = entries.map(formatProxyEntryLine).filter(Boolean).join('\n') + '\n';
      const saved = await saveProxyExport(text);
      return { cancelled: !saved, count: saved ? entries.length : 0 };
    }),
    getProxyForEdit: input => serialize(async () => {
      const settings = await readProxies();
      const entry = settings.entries.find(item => item.id === input?.id);
      if (!entry) throw new OutlookError('This saved proxy is no longer available.');
      return { id: entry.id, line: formatProxyEntryLine(entry), groupId: entry.groupId };
    }),
    updateProxy: input => serialize(async () => {
      const settings = await readProxies();
      const id = input?.id;
      const existing = settings.entries.find(item => item.id === id);
      if (!existing) throw new OutlookError('This saved proxy is no longer available.');
      protectProxies([id]);
      const line = String(input?.line ?? '').trim();
      const parsed = parseProxy(line);
      if (!parsed) throw new OutlookError('Invalid proxy format or unsupported authentication.');
      const targetGroupId = typeof input?.groupId === 'string' && input.groupId ? input.groupId : existing.groupId;
      if (!settings.groups.some(group => group.id === targetGroupId)) {
        throw new OutlookError('Choose a saved proxy group.');
      }
      const others = settings.entries.filter(item => item.id !== id);
      if (others.some(item => isSameProxyEntry(item, parsed, targetGroupId))) {
        throw new OutlookError('An identical proxy is already saved in that group.');
      }
      const assigned = Object.entries(settings.assignments || {}).filter(([, proxyId]) => proxyId === id);
      checkProxyChange(assigned.map(([accId]) => accId));
      const connections = { ...settings.connections };
      if (targetGroupId !== existing.groupId) {
        for (const [accId] of assigned) connections[accId] = { mode: 'group', groupId: targetGroupId };
      }
      const entries = settings.entries.map(item => item.id === id ? { ...item, ...parsed, groupId: targetGroupId } : item);
      await saveProxies({ ...settings, entries, connections });
      for (const [accId] of assigned) discardSession(accId);
      for (const [accId, retained] of retainedSessions) if (retained.proxyId === id) discardSession(accId);
      return proxyView();
    }),
    bulkUpdateProxies: input => serialize(async () => {
      const settings = await readProxies();
      const ids = proxyIds(input?.ids, settings);
      protectProxies(ids);
      const idSet = new Set(ids);
      const assigned = Object.entries(settings.assignments || {}).filter(([, proxyId]) => idSet.has(proxyId));
      checkProxyChange(assigned.map(([accId]) => accId));
      const nextScheme = typeof input?.scheme === 'string' && input.scheme ? input.scheme.toLowerCase() : '';
      if (nextScheme && !['http:', 'https:', 'socks5:'].includes(nextScheme)) {
        throw new OutlookError('Choose a valid protocol (HTTP, HTTPS, or SOCKS5).');
      }
      const clearAuth = input?.clearAuth === true;
      const updateAuth = !clearAuth && (typeof input?.username === 'string' || typeof input?.password === 'string') &&
        ((input?.username ?? '').length > 0 || (input?.password ?? '').length > 0);
      const nextUser = updateAuth ? String(input?.username ?? '') : '';
      const nextPass = updateAuth ? String(input?.password ?? '') : '';
      if (updateAuth && (!nextUser || !nextPass || /[\u0000-\u001f\u007f]/.test(nextUser + nextPass))) {
        throw new OutlookError('Enter both username and password (without control characters).');
      }
      let updated = 0;
      let skipped = 0;
      const nextEntries = [...settings.entries];
      for (let i = 0; i < nextEntries.length; i++) {
        const entry = nextEntries[i];
        if (!idSet.has(entry.id)) continue;
        const server = nextScheme ? entry.server.replace(/^[a-z0-9]+:\/\//i, `${nextScheme}//`) : entry.server;
        const username = clearAuth ? '' : updateAuth ? nextUser : entry.username;
        const password = clearAuth ? '' : updateAuth ? nextPass : entry.password;
        if (server.startsWith('socks5://') && username) {
          skipped++;
          continue;
        }
        const candidate = { server, username, password };
        const duplicate = nextEntries.some((other, idx) => idx !== i && isSameProxyEntry(other, candidate, entry.groupId));
        if (duplicate) {
          skipped++;
          continue;
        }
        nextEntries[i] = { ...entry, ...candidate };
        updated++;
      }
      await saveProxies({ ...settings, entries: nextEntries });
      for (const [accId] of assigned) discardSession(accId);
      for (const [accId, retained] of retainedSessions) if (idSet.has(retained.proxyId)) discardSession(accId);
      return { ...await proxyView(), updated, skipped };
    }),
    createProxyGroup: name => serialize(async () => {
      const settings = await readProxies();
      name = proxyGroupName(name, settings);
      settings.groups.push({ id: randomUUID(), name });
      await saveProxies(settings);
      return proxyView();
    }),
    renameProxyGroup: input => serialize(async () => {
      const settings = await readProxies();
      const group = settings.groups.find(group => group.id === input?.id);
      if (!group) throw new OutlookError('This proxy group is no longer available.');
      group.name = proxyGroupName(input.name, settings, group.id);
      await saveProxies(settings);
      return proxyView();
    }),
    importProxies: input => serialize(async () => {
      const text = typeof input === 'string' ? input : input?.text;
      if (typeof text !== 'string' || text.length > 256_000 || text.split(/\r\n|\n|\r/).length > 1000) {
        throw new OutlookError('Import up to 1,000 proxy lines at a time.');
      }
      const settings = await readProxies();
      let groupId = typeof input === 'object' ? input?.groupId : settings.groups[0]?.id;
      if (typeof input === 'string' && !groupId) {
        const group = { id: randomUUID(), name: 'TB Deleted' };
        settings.groups.push(group);
        groupId = group.id;
      }
      if (!settings.groups.some(group => group.id === groupId)) throw new OutlookError('Choose a saved proxy group for this import.');
      const { entries, issues, added } = importProxies(text, settings.entries, groupId);
      await saveProxies({ ...settings, entries });
      return { ...await proxyView(), issues, added };
    }),
    moveProxies: input => serialize(async () => {
      const settings = await readProxies();
      const ids = proxyIds(input?.ids, settings);
      protectProxies(ids);
      if (!settings.groups.some(group => group.id === input.groupId)) throw new OutlookError('Choose a saved destination group.');
      const assigned = Object.entries(settings.assignments || {}).filter(([, proxyId]) => ids.includes(proxyId));
      checkProxyChange(assigned.map(([id]) => id));
      // Moving a proxy carries its sticky assignments into the destination group.
      const connections = { ...settings.connections };
      for (const [id] of assigned) connections[id] = { mode: 'group', groupId: input.groupId };
      const entries = settings.entries.map(entry => ids.includes(entry.id) ? { ...entry, groupId: input.groupId } : entry);
      await saveProxies({ ...settings, entries, connections });
      for (const [id] of assigned) discardSession(id);
      return proxyView();
    }),
    deleteProxyGroup: input => serialize(async () => {
      const settings = await readProxies();
      await checkProxyReview(input?.revision);
      if (!settings.groups.some(group => group.id === input?.id)) throw new OutlookError('This proxy group is no longer available.');
      const entriesInGroup = settings.entries.filter(entry => entry.groupId === input.id);
      const accounts = await readAccounts();
      const affected = accounts.filter(account => accountConnection(account)?.groupId === input.id);
      protectProxies(entriesInGroup.map(entry => entry.id));
      checkProxyChange(affected.map(account => account.id));
      const destination = input.moveTo;
      if (destination && (destination === input.id || !settings.groups.some(group => group.id === destination))) {
        throw new OutlookError('Choose a different saved group.');
      }
      if (!destination && input.removeProxies !== true) throw new OutlookError('Choose whether to move or remove this group’s proxies.');
      const connections = { ...settings.connections };
      if (destination) for (const account of affected) connections[account.id] = { mode: 'group', groupId: destination };
      const entries = destination ? settings.entries.map(entry => entry.groupId === input.id ? { ...entry, groupId: destination } : entry)
        : settings.entries.filter(entry => entry.groupId !== input.id);
      const updated = { ...settings, entries, connections, groups: settings.groups.filter(group => group.id !== input.id) };
      await saveProxies(updated);
      for (const account of affected) discardSession(account.id);
      for (const [id, retained] of retainedSessions) if (entriesInGroup.some(entry => entry.id === retained.proxyId)) discardSession(id);
      return proxyView();
    }),
    removeProxy: id => serialize(async () => removeProxyEntries([id])),
    removeProxies: input => serialize(async () => removeProxyEntries(input?.ids, input?.revision)),
    setProxyConnection: input => serialize(() => changeConnection(input)),
    rotateProxies: input => serialize(() => changeConnection(input, true)),
    rotateProxy: id => serialize(async () => { await changeConnection({ ids: [id] }, true); return true; }),
    resetLoginTask: id => {
      if (connecting?.accountId === id) throw new OutlookError('Stop this account’s Login Task before resetting it.');
      discardSession(id);
      return true;
    },
    showLoginTask: ({ id, attemptId } = {}) => {
      if (!connecting?.managed || connecting.accountId !== id || connecting.attemptId !== attemptId ||
          connecting.controller.signal.aborted || !connecting.awaitingCallback) {
        throw new OutlookError('This Login Task no longer has a running browser.');
      }
      connecting.showWindow = true;
      connecting.session?.show();
      return true;
    },
    previewImport: input => serialize(async () => {
      const rows = importRows(input, await readAccounts());
      return rows.map(publicImportRow);
    }),
    importAccounts: input => serialize(async () => {
      const accounts = await readAccounts();
      const rows = importRows(input, accounts);
      const links = input?.backupLinks ?? {};
      if (typeof links !== 'object' || Array.isArray(links) || Object.keys(links).length > 500 ||
          Object.entries(links).some(([line, id]) => !/^[1-9]\d*$/.test(line) || typeof id !== 'string' || id.length > 256)) {
        throw new OutlookError('Choose a valid backup inbox for each Outlook row.');
      }
      const valid = rows.filter(row => !row.issue);
      const connections = input?.proxyConnections ?? {};
      if (typeof connections !== 'object' || Array.isArray(connections) || Object.keys(connections).length > 500 ||
          Object.keys(connections).some(line => !/^[1-9]\d*$/.test(line))) {
        throw new OutlookError('Choose a valid Outlook browser connection for each row.');
      }
      const proxies = await readProxies();
      for (const row of valid) {
        if (row.provider === 'outlook') {
          try { row.proxyConnection = validateConnection(connections[row.line] ?? { mode: 'direct' }, proxies); }
          catch (error) { row.proxyIssue = error.message; }
        } else if (connections[row.line]) row.proxyIssue = 'Proxy choices apply only to Outlook browser sign-in.';
        const id = links[row.line];
        if (!id) continue;
        const backup = accounts.find(item => item.id === id);
        if (row.provider !== 'outlook') {
          row.backupIssue = 'Only Outlook accounts can have a backup inbox link.';
        } else if (!backup || !['gmail', 'icloud', 'custom'].includes(backup.provider) ||
            !backup.imapReady || !backup.server || !backup.password) {
          row.backupIssue = 'This backup inbox is unavailable. Choose a connected IMAP inbox or leave it unlinked.';
        } else {
          row.backupAccountId = id;
        }
      }
      if (valid.some(row => row.backupIssue || row.proxyIssue)) {
        return { accounts: accounts.map(publicAccount), added: 0, rows: rows.map(publicImportRow) };
      }
      const preferredProxies = input?.preferredProxies ?? {};
      const added = valid.map(({ line, email, provider, backupEmail, backupAccountId, server, password, outlookPassword, proxyConnection }) => ({
        account: { id: randomUUID(), email, provider, backupEmail, backupAccountId, server, password, outlookPassword, proxyConnection },
        preferredProxy: typeof preferredProxies[line] === 'string' ? preferredProxies[line] : undefined
      }));
      const addedAccounts = added.map(item => item.account);
      const updated = [...accounts, ...addedAccounts];
      if (addedAccounts.length) {
        await saveAccounts(updated);
        const latestProxies = await readProxies();
        let assignmentsChanged = false;
        const nextAssignments = { ...latestProxies.assignments };
        for (const { account: item, preferredProxy } of added) {
          if (!preferredProxy || item.proxyConnection?.mode !== 'group') continue;
          const candidates = latestProxies.entries.filter(entry => entry.groupId === item.proxyConnection.groupId);
          const matched = findMatchingGroupProxy(candidates, preferredProxy);
          if (matched) {
            nextAssignments[item.id] = matched.id;
            assignmentsChanged = true;
          }
        }
        if (assignmentsChanged) await saveProxies({ ...latestProxies, assignments: nextAssignments });
      }
      return { accounts: updated.map(publicAccount), added: addedAccounts.length, rows: rows.map(publicImportRow) };
    }),
    saveLoginPassword: input => serialize(async () => {
      if (!openLoginTask) throw new OutlookError('The Login Task is available in the desktop app.');
      const accounts = await readAccounts();
      const account = accountById(accounts, input?.id);
      if (!isOutlook(account) || typeof input.password !== 'string' || input.password.length > 4096) {
        throw new OutlookError('Enter the Outlook sign-in password.');
      }
      account.outlookPassword = input.password || undefined;
      await saveAccounts(accounts);
      return publicAccount(account);
    }),
    loginTaskStatus: attemptId => loginTaskProgress?.attemptId === attemptId ? loginTaskProgress : null,
    updateImap: input => serialize(async () => {
      const accounts = await readAccounts();
      const account = accountById(accounts, input?.id);
      if (isOutlook(account)) throw new OutlookError('Select an IMAP account to edit.');
      if (typeof input.password !== 'string' || input.password.length > 4096) {
        throw new OutlookError('Enter a valid app password or IMAP password.');
      }
      const server = account.provider === 'custom' ? customServer(input.server) : account.server;
      if (!server) throw new OutlookError('Set a valid IMAP server, port, and encryption.');
      const password = account.provider === 'custom' ? input.password.trim() : input.password.replace(/\s/g, '');
      if ((password && password !== account.password) || !sameImapServer(server, account.server)) {
        account.server = server;
        if (password) account.password = password;
        account.imapReady = false;
        await saveAccounts(accounts);
      }
      return publicAccount(account);
    }),
    setBackup: input => serialize(async () => {
      const accounts = await readAccounts();
      const account = accountById(accounts, input?.id);
      if (!isOutlook(account)) throw new OutlookError('Select an Outlook account to set its backup inbox.');
      const backupEmail = typeof input.backupEmail === 'string' ? input.backupEmail.trim() : '';
      if (backupEmail && !isEmail(backupEmail)) throw new OutlookError('Enter a valid backup email.');
      if (input.backupAccountId) {
        const backup = accountById(accounts, input.backupAccountId);
        if (isOutlook(backup)) throw new OutlookError('Select a Gmail, iCloud, or Custom IMAP inbox.');
      }
      account.backupEmail = backupEmail;
      account.backupAccountId = input.backupAccountId || undefined;
      await saveAccounts(accounts);
      return publicAccount(account);
    }),
    linkBackupInbox: input => serialize(async () => {
      const accounts = await readAccounts();
      const ids = input?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500) {
        throw new OutlookError('Select the Outlook accounts to update.');
      }
      const backup = accountById(accounts, input.backupAccountId);
      if (isOutlook(backup)) throw new OutlookError('Select a Gmail, iCloud, or Custom IMAP inbox.');
      const selected = [...new Set(ids)].map(id => accountById(accounts, id));
      if (selected.some(account => !isOutlook(account))) throw new OutlookError('Only Outlook rows have backup inboxes.');
      for (const account of selected) account.backupAccountId = backup.id;
      await saveAccounts(accounts);
      return selected.map(publicAccount);
    }),
    cancelConnect: input => {
      if (!connecting || connecting.committing ||
          (input?.attemptId !== undefined && connecting.attemptId !== input.attemptId)) return false;
      connecting.controller.abort(new OutlookError('Microsoft sign-in was stopped.'));
      return true;
    },
    respondToTestEmail,
    deleteMessage,
    async refreshMessageMove(input) {
      validateMessageInput(input);
      const record = messageMoves.get(JSON.stringify([input.id, input.messageId]));
      if (record?.pending) throw new OutlookError('The message move is still in progress.');
      // A truncated inbox page alone cannot prove a message is gone. Check its exact provider ID as well.
      const page = await service.inboxPage({ id: input.id });
      if (record && ['moved', 'missing'].includes(record.result.status)) return { ...page, result: record.result };
      const account = await messageAccount(input.id, input.messageId);
      const present = isOutlook(account) ? await outlookMessagePresent(input.id, input.messageId)
        : await probeImapMessage(account, input.messageId, ImapClient);
      const result = !present
        ? { status: 'missing', message: 'A fresh provider check shows this message is no longer in the originating inbox.', retryAllowed: false }
        : { status: 'failed', message: 'The refreshed inbox still contains this message. You can confirm a new move attempt.', retryAllowed: true };
      if (record) record.result = result;
      return { ...page, result };
    },
    async connect({ id, chooseAccount, showWindow, attemptId = randomUUID() } = {}) {
      if (closing || connecting || mailboxConsent) throw new OutlookError('Microsoft sign-in is already open in your browser.');
      const controller = new AbortController();
      const browserLifetime = new AbortController();
      const attempt = { controller, committing: false, accountId: id, attemptId, showWindow: showWindow === true,
        managed: !!(id && chooseAccount !== true && openLoginTask), awaitingCallback: true };
      connecting = attempt;
      const { signal } = controller;
      loginTaskProgress = { accountId: id, attemptId, state: 'running', wait: 'Preparing Microsoft sign-in…',
        browserActive: attempt.managed };
      const updateProgress = update => { loginTaskProgress = { ...loginTaskProgress, ...update }; };
      let completedAccountId;
      try {
        const initialAccounts = await serialize(readAccounts);
        const expected = id === undefined ? undefined : accountById(initialAccounts, id);
        if (expected && !isOutlook(expected)) throw new OutlookError('Select an Outlook account to sign in.');
        await checkStorage();
        const useTask = !!(expected && chooseAccount !== true && openLoginTask);
        if (!useTask && expected && accountConnection(expected).mode === 'group') {
          throw new OutlookError('A regular browser cannot enforce this proxy group. Use the Outlook Login Task or explicitly choose Direct connection first.');
        }
        let choice;
        if (useTask) {
          choice = await serialize(async () => {
            const settings = await readProxies();
            signal.throwIfAborted();
            const validated = validateConnection(accountConnection(expected), settings);
            if (validated.mode === 'group') {
              const candidates = settings.entries.filter(item => item.groupId === validated.groupId);
              if (!candidates.length) throw new OutlookError('This proxy group is empty. Add or move proxies into it before signing in.');
            } else {
              attempt.proxyId = undefined;
              const retained = takeSession(id);
              if (retained && retained.proxyId === undefined && !retained.session.closed) attempt.session = retained.session;
              else retained?.session.close();
            }
            return validated;
          });
        }
        updateProgress({ wait: useTask ? (choice?.mode === 'group' ? 'Starting the Outlook Login Task through the proxy group…' : 'Starting the Outlook Login Task with Direct connection — this computer’s network…') : 'Follow any prompts in your browser.' });
        const backup = initialAccounts.find(account => account.id === expected?.backupAccountId && !isOutlook(account));
        const backupEmail = expected?.backupEmail || backup?.email;
        const sharedBackup = !!backupEmail && initialAccounts.some(account => account.id !== id && isOutlook(account) &&
          emailKey(account.backupEmail || (account.backupAccountId === backup?.id ? backup?.email : '') || '') === emailKey(backupEmail));
        const openBrowser = useTask ? async (url, browserSignal, waitForOwner) => {
          if (choice?.mode !== 'group') {
            try {
              await openLoginTask({
                url, signal: browserSignal, session: attempt.session,
                onSession: session => {
                  if (browserSignal.aborted || closing) { session.close(); return; }
                  attempt.session = session;
                  if (attempt.showWindow) session.show();
                },
                login: {
                  email: expected.email, password: expected.outlookPassword, backupEmail, sharedBackup, proxy: undefined,
                  showWindow: attempt.showWindow,
                  automaticConsent: completeOutlookSetup ? 'setup' : 'read',
                  backup: backup && { email: backup.email, password: backup.password, server: backup.server }
                },
                onStatus: ({ wait, lastCompleted, manual }) => {
                  if (connecting !== attempt || !attempt.awaitingCallback || signal.aborted) return;
                  if (manual) waitForOwner();
                  updateProgress({ ...(wait && { wait }), ...(lastCompleted && { lastCompleted }),
                    ...(manual && { manual: true }) });
                }
              });
            } catch (error) {
              throw error instanceof OutlookError ? error : new OutlookError(error.message);
            }
            return;
          }

          const triedIds = new Set();
          const failures = [];
          for (let attemptIndex = 0; attemptIndex < MAX_LOGIN_PROXY_ATTEMPTS; attemptIndex++) {
            const picked = await serialize(async () => {
              const settings = await readProxies();
              signal.throwIfAborted();
              browserSignal.throwIfAborted();
              const candidates = settings.entries.filter(item => item.groupId === choice.groupId);
              if (!candidates.length) throw new OutlookError('This proxy group is empty. Add or move proxies into it before signing in.');
              let entry;
              if (attemptIndex === 0) {
                const assigned = settings.assignments?.[id];
                const existing = candidates.find(item => item.id === assigned);
                if (existing && ((proxyCooldowns.get(existing.id) ?? 0) <= Date.now() ||
                    !candidates.some(item => item.id !== existing.id && (proxyCooldowns.get(item.id) ?? 0) <= Date.now()))) {
                  entry = existing;
                }
              }
              if (!entry) entry = pickGroupProxy(candidates, triedIds);
              if (!entry) return null;
              triedIds.add(entry.id);
              attempt.proxyId = entry.id;
              const retained = takeSession(id);
              if (attemptIndex === 0 && retained && retained.proxyId === entry.id && !retained.session.closed) {
                attempt.session = retained.session;
              } else {
                retained?.session.close();
                attempt.session?.close();
                attempt.session = undefined;
              }
              return { entry, proxy: browserProxy(entry), totalCandidates: candidates.length };
            });
            if (!picked) break;
            const endpointLabel = redactProxyEndpoint(picked.entry);
            updateProgress({
              wait: attemptIndex === 0
                ? `Starting the Outlook Login Task through proxy ${endpointLabel}…`
                : `Proxy ${failures.at(-1).label} failed — retrying with proxy ${endpointLabel} (attempt ${attemptIndex + 1}/${Math.min(MAX_LOGIN_PROXY_ATTEMPTS, picked.totalCandidates)})…`
            });
            try {
              await openLoginTask({
                url, signal: browserSignal, session: attempt.session,
                onSession: session => {
                  if (browserSignal.aborted || closing) { session.close(); return; }
                  attempt.session = session;
                  if (attempt.showWindow) session.show();
                },
                login: {
                  email: expected.email, password: expected.outlookPassword, backupEmail, sharedBackup, proxy: picked.proxy,
                  showWindow: attempt.showWindow,
                  automaticConsent: completeOutlookSetup ? 'setup' : 'read',
                  backup: backup && { email: backup.email, password: backup.password, server: backup.server }
                },
                onStatus: ({ wait, lastCompleted, manual }) => {
                  if (connecting !== attempt || !attempt.awaitingCallback || signal.aborted) return;
                  if (manual) waitForOwner();
                  updateProgress({ ...(wait && { wait }), ...(lastCompleted && { lastCompleted }),
                    ...(manual && { manual: true }) });
                }
              });
              proxyCooldowns.delete(picked.entry.id);
              await serialize(async () => {
                const latest = await readProxies();
                if (latest.entries.some(item => item.id === picked.entry.id) && latest.assignments?.[id] !== picked.entry.id) {
                  await saveProxies({ ...latest, assignments: { ...latest.assignments, [id]: picked.entry.id } });
                }
              });
              return;
            } catch (error) {
              if (signal.aborted || browserSignal.aborted) throw error;
              if (!isProxyConnectionError(error)) {
                proxyCooldowns.delete(picked.entry.id);
                await serialize(async () => {
                  const latest = await readProxies();
                  if (latest.entries.some(item => item.id === picked.entry.id) && latest.assignments?.[id] !== picked.entry.id) {
                    await saveProxies({ ...latest, assignments: { ...latest.assignments, [id]: picked.entry.id } });
                  }
                });
                throw error instanceof OutlookError ? error : new OutlookError(error.message);
              }
              attempt.session?.close();
              attempt.session = undefined;
              proxyCooldowns.set(picked.entry.id, Date.now() + PROXY_FAILURE_COOLDOWN_MS);
              failures.push({ id: picked.entry.id, label: endpointLabel, reason: extractProxyFailureReason(error) });
            }
          }
          attempt.proxyId = undefined;
          await serialize(async () => {
            const latest = await readProxies();
            const currentAssigned = latest.assignments?.[id];
            if (currentAssigned && (triedIds.has(currentAssigned) || !latest.entries.some(item => item.id === currentAssigned && item.groupId === choice.groupId))) {
              const nextAssignments = { ...latest.assignments };
              delete nextAssignments[id];
              await saveProxies({ ...latest, assignments: nextAssignments });
            }
          });
          throw new OutlookError(formatProxyFailureMessage(failures));
        } : openExternal;
        // Leave time for Microsoft's prompts and callback around the five-minute inbox check.
        const grant = await authorize(openBrowser, expected?.email, signal, browserLifetime.signal, {
          chooseAccount: chooseAccount === true, timeoutMs: useTask ? loginTaskTimeoutMs : undefined, ownerWaitMs,
          scope: completeOutlookSetup ? SETUP_SCOPE : SCOPE
        });
        attempt.awaitingCallback = false;
        signal.throwIfAborted();
        updateProgress({ lastCompleted: 'Microsoft returned to Habibi Cart.', wait: 'Exchanging the authorization code…',
          manual: false, browserActive: false });
        const token = await tokenRequest(fetch, grant, AbortSignal.any([signal, AbortSignal.timeout(20_000)]), completeOutlookSetup ? SETUP_SCOPE : SCOPE);
        signal.throwIfAborted();
        if (typeof token.refresh_token !== 'string' || !token.refresh_token) {
          throw new OutlookError('Microsoft did not grant offline access. Reconnect and review the requested permissions.');
        }
        if (completeOutlookSetup && (!grantsPermission(token, MOVE_PERMISSION) || !grantsPermission(token, TEST_SEND_SCOPE) ||
            !grantsPermission(token, 'https://graph.microsoft.com/Mail.Read'))) {
          throw new OutlookError('Microsoft did not grant deletion and test-email access. Approve both to finish Outlook setup.');
        }
        updateProgress({ lastCompleted: 'Authorization code exchanged.', wait: 'Checking the Outlook mailbox identity…' });
        const profile = await graphRequest(fetch, '/me', token.access_token,
          { $select: 'id,mail,userPrincipalName' }, AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
        signal.throwIfAborted();
        const email = profile.mail || profile.userPrincipalName;
        if (typeof profile.id !== 'string' || !profile.id || typeof email !== 'string' || !email) {
          throw new OutlookError('Microsoft did not return a mailbox address for this account.');
        }
        const addresses = [profile.mail, profile.userPrincipalName].filter(address => typeof address === 'string').map(emailKey);
        const matchesIdentity = item => isOutlook(item) && (item.graphId === profile.id || item.id === profile.id);
        const matchesAddress = item => isOutlook(item) && addresses.includes(emailKey(item.email));
        const connected = await serialize(async () => {
          signal.throwIfAborted();
          const accounts = await readAccounts();
          const current = expected && accountById(accounts, id);
          const matches = accounts.find(matchesIdentity);
          const existing = current ?? matches ?? accounts.find(matchesAddress);
          if (!useTask && existing && accountConnection(existing).mode === 'group') {
            throw new OutlookError('This account uses a proxy group. Use its managed Login Task or explicitly choose Direct connection before regular-browser sign-in.');
          }
          const initial = expected ?? initialAccounts.find(matchesIdentity) ?? initialAccounts.find(matchesAddress);
          if (!isDeepStrictEqual(existing, initial)) {
            throw new OutlookError('This Outlook account changed during sign-in. Start sign-in again.');
          }
          if (expected && !addresses.includes(emailKey(expected.email)) && matches?.id !== id) {
            throw new OutlookError('Microsoft returned a different mailbox. Use Choose Microsoft account and select the address on this row.');
          }
          if (expected && matches && matches.id !== id) {
            throw new OutlookError('This Microsoft mailbox is already connected on another row. Use that row for this mailbox.');
          }
          if (!existing && accounts.some(item => emailKey(item.email) === emailKey(email))) {
            throw new OutlookError('This email is already saved as an IMAP account.');
          }
          updateProgress({ lastCompleted: 'Outlook mailbox identity verified.', wait: 'Saving the mailbox connection…' });
          const account = {
            ...existing, id: existing?.id ?? profile.id, provider: 'outlook',
            email: existing?.email ?? email, graphId: profile.id,
            refreshToken: token.refresh_token, needsSignIn: false
          };
          if (completeOutlookSetup) account.deleteAuthorization = {
            refreshToken: token.refresh_token, graphId: profile.id, testSendApproved: true
          };
          const firstConnection = !existing?.refreshToken && !existing?.testEmail;
          if (firstConnection) {
            const recipient = account.backupEmail;
            account.testEmail = isTestRecipient(recipient) ? { attemptId, recipient, state: 'offered' } : {
              attemptId, state: 'skipped', message: typeof recipient === 'string' && recipient.trim()
                ? 'The saved backup email address is invalid.'
                : 'No backup email address is configured.'
            };
          }
          const updated = existing ? accounts.map(item => item.id === account.id ? account : item) : [...accounts, account];
          await saveAccounts(updated, () => {
            // The rename is the commit point. Cancellation can still win during encryption or staging.
            signal.throwIfAborted();
            attempt.committing = true;
          });
          if (firstConnection && account.testEmail.state === 'offered') liveTests.set(account.id, attemptId);
          return publicAccount(account);
        });
        completedAccountId = connected.id;
        await orders.enrollConnectedAccount(connected.id).catch(() => {});
        if (completeOutlookSetup) {
          updateProgress({ lastCompleted: 'Mailbox and deletion access verified.', wait: 'Sending the first-connection test email…' });
          connected.testEmail = await finishSetupTestEmail(connected.id, attempt);
          Object.assign(connected, await serialize(async () => publicAccount(accountById(await readAccounts(), connected.id))));
        }
        updateProgress({ state: 'succeeded', lastCompleted: completeOutlookSetup
          ? connected.testEmail?.state !== 'accepted' ? 'Outlook connected. Test email needs attention.' : 'Outlook setup complete.'
          : 'Outlook mailbox connected.', wait: undefined });
        return connected;
      } catch (error) {
        const failure = signal.aborted ? signal.reason : error;
        updateProgress({
          state: signal.aborted ? 'stopped' : 'failed',
          manual: false,
          browserActive: false,
          wait: undefined,
          error: failure instanceof OutlookError ? failure.message : 'Could not complete the email account request. Try again shortly.'
        });
        throw failure;
      } finally {
        browserLifetime.abort();
        if (completedAccountId) discardSession(completedAccountId);
        if (attempt.session) {
          if (completedAccountId || closing || attempt.discardSession) attempt.session.close();
          else retainSession(id, attempt.proxyId, attempt.session);
        }
        connecting = undefined;
      }
    },
    async inbox(id) {
      return (await service.inboxPage({ id })).messages;
    },
    async inboxPage(input) {
      if (typeof input?.id !== 'string' || (input.cursor != null && typeof input.cursor !== 'string' && (typeof input.cursor !== 'object' || typeof input.cursor.validity !== 'string' || !Number.isInteger(input.cursor.before))) || (typeof input.cursor === 'string' && input.cursor.length > 16_000)) throw new OutlookError('Refresh this inbox before loading more messages.');
      const { id, cursor } = input;
      const account = await serialize(async () => accountById(await readAccounts(), id));
      if (!isOutlook(account)) {
        let messages;
        try { messages = await listImapPage(account, cursor, ImapClient); }
        catch (error) {
          if (error.authenticationFailed) {
            await serialize(async () => {
              const accounts = await readAccounts();
              const current = accounts.find(item => item.id === id && item.password === account.password && sameImapServer(item.server, account.server));
              if (current?.imapReady) {
                current.imapReady = false;
                await saveAccounts(accounts);
              }
            });
            throw new OutlookError('The IMAP server rejected the login. Check the app password and server settings.');
          }
          throw new OutlookError('Could not open the IMAP inbox. Check the server, port, encryption, and network.');
        }
        if (!account.imapReady) {
          await serialize(async () => {
            const accounts = await readAccounts();
            const current = accounts.find(item => item.id === id && item.password === account.password && sameImapServer(item.server, account.server));
            if (!current || current.imapReady) return;
            current.imapReady = true;
            await saveAccounts(accounts);
          });
          await orders.enrollConnectedAccount(id).catch(() => {});
        }
        if (cursor == null) void orders.ordersInboxRefreshed(id).catch(() => {});
        return messages;
      }
      try {
        const result = await withGraph(id, token => graphInboxPage((endpoint, params, headers) => graphRequest(fetch, endpoint, token, params, undefined, headers), cursor));
        if (cursor == null) void orders.ordersInboxRefreshed(id).catch(() => {});
        return result;
      }
      catch (error) { if (error instanceof OutlookError) throw error; throw new OutlookError('Could not load this inbox page. Refresh the inbox and try again.'); }
    },
    async readMessage(input) {
      const account = await serialize(async () => accountById(await readAccounts(), input?.id));
      if (!isOutlook(account)) return service.readImapMessage(input);
      try { return await withGraph(account.id, token => graphInboxMessage((endpoint, params, headers) => graphRequest(fetch, endpoint, token, params, undefined, headers), input.messageId)); }
      catch (error) { if (error instanceof OutlookError) throw error; throw new OutlookError('Could not read this message. Refresh the inbox and try again.'); }
    },
    async readImapMessage(input) {
      const account = await serialize(async () => accountById(await readAccounts(), input?.id));
      if (isOutlook(account) || typeof input.messageId !== 'string' || !/^\d{1,20}:[1-9]\d{0,9}$/.test(input.messageId)) {
        throw new OutlookError('Select a message from an IMAP inbox.');
      }
      let text;
      try { text = await readImap(account, input.messageId, ImapClient); }
      catch { throw new OutlookError('Could not read this IMAP message. Refresh the inbox and try again.'); }
      if (text === null) throw new OutlookError('This message changed or was removed. Refresh the inbox.');
      return text;
    },
    async sendTestEmail(input) {
      const id = input?.id;
      const account = await serialize(async () => accountById(await readAccounts(), id));
      if (!isOutlook(account)) {
        throw new OutlookError('Test email sending is currently available for connected Outlook mailboxes only.');
      }
      if (!account.refreshToken || account.needsSignIn) {
        throw new OutlookError('Connect this Outlook account before sending a test email.');
      }
      if (!isTestRecipient(account.backupEmail)) {
        throw new OutlookError('Add a valid backup email address under Edit account before sending a test email.');
      }
      if (!account.deleteAuthorization?.refreshToken || !account.deleteAuthorization.testSendApproved || account.deleteAuthorization.needsSignIn) {
        throw new OutlookError('Finish Outlook setup first to enable Microsoft send permission for this mailbox.');
      }
      const recipient = account.backupEmail;
      const attemptId = randomUUID();
      const outcome = await withGraph(account.id, token => sendTestMail(fetch, token, recipient, testMailTimeoutMs), 'send');
      return await serialize(async () => {
        const accounts = await readAccounts();
        const current = accounts.find(item => item.id === account.id);
        if (!current) return null;
        current.testEmail = { attemptId, recipient, ...outcome };
        await saveAccounts(accounts);
        return testEmailView(current);
      });
    },
    async setMessagesRead(input) {
      const id = input?.id;
      const isRead = input?.isRead;
      const messageIds = Array.isArray(input?.messageIds)
        ? [...new Set(input.messageIds.filter(mid => typeof mid === 'string' && mid.length > 0 && mid.length <= 512))].slice(0, 100)
        : [];
      if (typeof isRead !== 'boolean' || !messageIds.length) {
        throw new OutlookError('Choose at least one message and a read state.');
      }
      const account = await serialize(async () => accountById(await readAccounts(), id));
      if (!isOutlook(account)) {
        try {
          return await setImapMessagesRead(account, messageIds, isRead, ImapClient);
        } catch {
          return { synced: false, updated: [], failed: messageIds, reason: 'imap-error' };
        }
      }
      if (!account.refreshToken || account.needsSignIn) {
        return { synced: false, updated: [], failed: messageIds, reason: 'disconnected' };
      }
      if (!account.deleteAuthorization?.refreshToken || account.deleteAuthorization.needsSignIn) {
        return { synced: false, updated: [], failed: [], reason: 'local-only' };
      }
      const updated = [];
      const failed = [];
      try {
        await withGraph(account.id, async token => {
          for (const mid of messageIds) {
            try {
              const response = await fetch(`${GRAPH}/me/messages/${encodeURIComponent(mid)}`, {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...immutableIds },
                redirect: 'error',
                signal: AbortSignal.timeout(15_000),
                body: JSON.stringify({ isRead })
              });
              if (response.ok) updated.push(mid);
              else failed.push(mid);
            } catch {
              failed.push(mid);
            }
          }
        }, true);
        return { synced: true, updated, failed };
      } catch {
        return { synced: false, updated, failed: messageIds.filter(mid => !updated.includes(mid)), reason: 'graph-error' };
      }
    },
    disconnect: id => serialize(async () => {
      if (movingAccounts.has(id)) throw new OutlookError('Finish the message move before removing this account.');
      return removeAccounts(await readAccounts(), new Set([id]));
    }),
    disconnectMany: input => serialize(async () => {
      if (!Array.isArray(input?.ids) || !input.ids.length || input.ids.some(id => typeof id !== 'string' || !id)) {
        throw new OutlookError('Select the accounts to remove.');
      }
      const accounts = await readAccounts();
      const ids = new Set(input.ids);
      const selected = [...ids].map(id => accountById(accounts, id));
      if (selected.some(account => movingAccounts.has(account.id))) {
        throw new OutlookError('A selected account has a message move in progress. Review the selection again.');
      }
      if (connecting) {
        const active = accounts.find(account => account.id === connecting.accountId);
        if (ids.has(active?.id) || ids.has(active?.backupAccountId) ||
            (connecting.accountId === undefined && selected.some(isOutlook))) {
          throw new OutlookError('A selected account is in use by Microsoft sign-in. Review the selection again.');
        }
      }
      if (selected.some(account => ['authorizing', 'sending'].includes(testEmailView(account)?.state))) {
        throw new OutlookError('A selected account has a test email in progress. Review the selection again.');
      }
      const links = accounts.filter(account => !ids.has(account.id) && ids.has(account.backupAccountId));
      if (!Array.isArray(input.links) || input.links.length !== links.length || links.some(account =>
        !input.links.some(link => link?.accountId === account.id && link.backupAccountId === account.backupAccountId))) {
        throw new OutlookError('Backup inbox links changed. Review the removal again.');
      }
      return removeAccounts(accounts, ids);
    })
  };
  return service;
}

module.exports = { createOutlook, OutlookError };
