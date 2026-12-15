const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, rm, rmdir, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { createOutlook, OutlookError } = require('../desktop/outlook.cjs');
const { openAycdLoginTask } = require('../desktop/outlook-login-task.cjs');
const { parseImport } = require('../desktop/email-import.cjs');
const { importProxies, publicProxySettings, browserProxy } = require('../desktop/proxy-settings.cjs');
const { accounts: signInAccounts, proxies, createSignInFixture } = require('./email-sign-in-fixture.cjs');

const input = {
  provider: 'auto',
  custom: { host: 'imap.example.test', port: 143, security: 'starttls' },
  text: [
    'new@outlook.com:discard-this:alias@gmail.com',
    'backup@gmail.com:abcd efgh',
    'custom@example.test:contains:colon:',
    'NEW@outlook.com',
    'invalid',
    'missing@icloud.com'
  ].join('\r\n')
};

test('refreshing a selected Outlook inbox also imports its shipment evidence without another Scan click', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-inbox-order-refresh-'));
  const storePath = join(directory, 'accounts.enc');
  await writeFile(storePath, JSON.stringify([{ id: 'mailbox', email: 'buyer@outlook.com', provider: 'outlook', refreshToken: 'fixture-token' }]));
  let scans = 0;
  const message = { id: 'shipment', subject: 'Your order arrives today! Order #123-456', from: { emailAddress: { address: 'orders@oe.target.com' } },
    toRecipients: [{ emailAddress: { address: 'buyer@outlook.com' } }], receivedDateTime: new Date().toISOString(),
    body: { contentType: 'text', content: 'Order #123-456\nGood news — your order is out for delivery and will arrive today!' } };
  const service = createOutlook({ storePath, safeStorage: {
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async value => Buffer.from(value), decryptStringAsync: async value => ({ result: value.toString() }),
  }, openExternal: async () => assert.fail('No sign-in needed'), fetch: async (url, options) => {
    if (String(url).endsWith('/token')) return Response.json({ access_token: 'fixture-access', expires_in: 3600 });
    const href = new URL(url);
    assert.match(href.hostname, /^graph\.microsoft\.com$/);
    if (href.searchParams.has('$filter')) scans++;
    return Response.json({ value: [message] });
  } });
  try {
    await service.inboxPage({ id: 'mailbox' });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(scans, 0, 'Mailboxes not selected for order scans stay excluded');
    await service.ordersConfigure({ accountIds: ['mailbox'], days: 7, automatic: false });
    assert.equal((await service.inboxPage({ id: 'mailbox' })).messages[0].subject, message.subject);
    let workspace;
    for (let n = 0; n < 100; n++) {
      workspace = await service.ordersList();
      if (workspace.orders.length && !service.ordersStatus().running) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(scans, 1);
    assert.equal(workspace.orders.length, 1); assert.equal(workspace.orders[0].status, 'shipped');
    assert.equal(workspace.orders[0].sources[0].subject, message.subject);
  } finally {
    service.closeOrders(); service.closeLoginTasks();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('mixed imports retain only provider-appropriate credentials', () => {
  const rows = parseImport(input, []);
  assert.equal(rows[0].password, undefined);
  assert.equal(rows[0].outlookPassword, undefined);
  assert.equal(parseImport({ ...input, useOutlookPasswords: true }, [])[0].outlookPassword, 'discard-this');
  assert.equal(rows[0].backupEmail, 'alias@gmail.com');
  assert.equal(rows[1].password, 'abcdefgh');
  assert.equal(rows[2].password, 'contains:colon');
  assert.deepEqual(rows[2].server, input.custom);
  assert.ok(rows.slice(3).every(row => row.issue));
  const badHost = parseImport({ ...input, custom: { ...input.custom, host: 'https://imap.example.test' } }, []);
  assert.match(badHost[2].issue, /valid Custom IMAP server/);
});

test('proxy imports validate settings, normalize endpoints and keep credentials private', () => {
  const { entries, issues, added } = importProxies([
    'proxy.example.test:8080:user:p:a:ss',
    'http://user:p%3Aa%3Ass@proxy.example.test:8080',
    'socks5://u:p@proxy.example.test:1080',
    'https://second.example.test:443',
    'http://user:different-session@proxy.example.test:8080'
  ].join('\n'), []);
  assert.equal(added, 3);
  assert.deepEqual(issues.map(issue => issue.line), [2, 3]);
  const settings = { entries, defaultId: entries[0].id };
  assert.doesNotMatch(JSON.stringify(publicProxySettings(settings)), /user|p:a:ss|different-session/);
  assert.deepEqual(browserProxy(entries[0]), {
    server: 'http://proxy.example.test:8080', username: 'user', password: 'p:a:ss', bypass: 'localhost,127.0.0.1,[::1]'
  });
  assert.equal(Object.hasOwn(publicProxySettings(settings), 'defaultId'), false);
});

test('rotating a proxy reserves a different entry for that Outlook account only', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-proxy-rotation-'));
  const storePath = join(directory, 'accounts.enc');
  const proxyPath = join(directory, 'email-proxies.enc');
  const attempted = [];
  const service = createOutlook({
    storePath,
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'test',
      encryptStringAsync: async value => Buffer.from(value),
      decryptStringAsync: async value => ({ result: value.toString() })
    },
    async openLoginTask({ login }) {
      attempted.push(login.proxy.server);
      throw new OutlookError('Fixture stopped before opening a browser.');
    }
  });

  try {
    const { accounts: [first, second] } = await service.importAccounts({
      provider: 'outlook', text: 'first@outlook.com\nsecond@outlook.com'
    });
    await assert.rejects(service.rotateProxy(first.id), /Choose a proxy group/);
    const importedProxies = await service.importProxies('one.example.test:8080\ntwo.example.test:8080\nthree.example.test:8080');
    await service.setProxyConnection({ ids: [first.id, second.id], connection: { mode: 'group', groupId: importedProxies.groups[0].id } });
    await assert.rejects(service.connect({ id: first.id }), /Fixture stopped/);
    await service.rotateProxy(first.id);
    await assert.rejects(service.connect({ id: second.id }), /Fixture stopped/);
    await assert.rejects(service.connect({ id: first.id }), /Fixture stopped/);
    assert.equal(new Set(attempted).size, 3);
  } finally {
    await rm(storePath, { force: true });
    await rm(proxyPath, { force: true });
    await rmdir(directory);
  }
});

test('legacy Outlook survives migration and imported accounts connect through their assigned provider', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-email-test-'));
  const storePath = join(directory, 'accounts.enc');
  const proxyPath = join(directory, 'email-proxies.enc');
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async value => Buffer.from(value),
    decryptStringAsync: async value => ({ result: value.toString() })
  };
  let authorization;
  let responseEmail = 'wrong@outlook.com';
  let expectedPrompt = 'select_account';
  let pendingOnly = false;
  let browserOpened;
  let taskBrowserSignal;
  let expectedTaskPassword = 'task-test-only';
  const usedProxies = [];
  class TestImap {
    constructor(options) {
      assert.equal(options.host, 'imap.gmail.com');
      assert.equal(options.secure, true);
      assert.equal(options.logger, false);
      assert.equal(options.auth.pass, 'abcdefgh');
      this.mailbox = { uidValidity: 8n, exists: 1 };
    }
    on() {}
    close() {}
    async connect() {}
    async mailboxOpen(name, options) {
      assert.equal(name, 'INBOX');
      assert.equal(options.readOnly, true);
    }
    async fetchAll() {
      return [{ uid: 12, envelope: { subject: 'Test verification', to: [{ address: 'alias@gmail.com' }] } }];
    }
    async fetchOne(uid) {
      assert.equal(uid, 12);
      return { bodyStructure: { type: 'text/html' } };
    }
    async download() {
      return { content: Readable.from([Buffer.from('<p>Verification code <strong>123456</strong></p>')]) };
    }
  }
  const options = {
    storePath, safeStorage, ImapClient: TestImap,
    async openExternal(href) {
      authorization = new URL(href);
      assert.equal(authorization.searchParams.get('login_hint'), 'new@outlook.com');
      assert.equal(authorization.searchParams.get('prompt'), expectedPrompt);
      const redirect = new URL(authorization.searchParams.get('redirect_uri'));
      if (pendingOnly) { browserOpened(redirect); return; }
      redirect.searchParams.set('state', 'wrong');
      redirect.searchParams.set('code', 'test-code');
      assert.equal((await fetch(redirect)).status, 404);
      redirect.searchParams.set('state', authorization.searchParams.get('state'));
      const callback = await fetch(redirect);
      assert.equal(callback.status, 200);
      assert.match(await callback.text(), /<title>Outlook sign-in · Habibi Cart<\/title>/);
    },
    async fetch(target, config) {
      if (String(target).endsWith('/token')) {
        if (config.body.get('grant_type') === 'authorization_code') {
          if (taskBrowserSignal) assert.equal(taskBrowserSignal.aborted, false);
          const proof = createHash('sha256').update(config.body.get('code_verifier')).digest('base64url');
          assert.equal(proof, authorization.searchParams.get('code_challenge'));
        } else {
          assert.equal(config.body.get('refresh_token'), 'legacy-token');
        }
        return Response.json({ access_token: 'access', refresh_token: 'new-refresh' });
      }
      if (new URL(target).pathname === '/v1.0/me') return Response.json({ id: 'new-graph-id', mail: responseEmail });
      return Response.json({ value: [] });
    }
  };
  options.openLoginTask = async ({ url, login, signal, onStatus }) => {
    assert.equal(login.email, 'new@outlook.com');
    assert.equal(login.password, expectedTaskPassword);
    assert.equal(login.backupEmail, 'alias@gmail.com');
    assert.equal(login.backup.email, 'backup@gmail.com');
    assert.equal(login.backup.password, 'abcdefgh');
    assert.ok(['http://test-proxy.example.test:8080', 'http://second-proxy.example.test:9090'].includes(login.proxy?.server));
    assert.equal(login.proxy?.password, 'proxy-secret');
    usedProxies.push(login.proxy.server);
    taskBrowserSignal = signal;
    onStatus({ wait: 'Test task' });
    await options.openExternal(url);
  };

  try {
    await writeFile(storePath, JSON.stringify([{ id: 'legacy', email: 'old@outlook.com', refreshToken: 'legacy-token' }]));
    const service = createOutlook(options);
    assert.equal((await service.list())[0].connected, true);
    assert.deepEqual(await service.inbox('legacy'), []);
    assert.doesNotMatch(JSON.stringify(await service.previewImport(input)), /discard-this|abcdefgh|contains:colon/);
    const result = await service.importAccounts(input);
    assert.equal(result.added, 3);
    assert.equal((await service.importAccounts(input)).added, 0);
    const outlook = result.accounts.find(account => account.email === 'new@outlook.com');
    const gmail = result.accounts.find(account => account.provider === 'gmail');
    assert.doesNotMatch(await readFile(storePath, 'utf8'), /discard-this/);
    await service.linkBackupInbox({ ids: ['legacy', outlook.id], backupAccountId: gmail.id });

    await assert.rejects(service.connect({ id: outlook.id, chooseAccount: true }), /different mailbox/);
    assert.equal((await service.list()).find(account => account.id === outlook.id).connected, false);
    responseEmail = outlook.email;
    expectedPrompt = 'select_account';
    const connected = await service.connect({ id: outlook.id, chooseAccount: true });
    assert.equal(connected.id, outlook.id);
    assert.equal(connected.backupAccountId, gmail.id);
    assert.equal(connected.connected, true);
    assert.doesNotMatch(JSON.stringify(connected), /new-refresh/);
    pendingOnly = true;
    const opened = new Promise(resolve => { browserOpened = resolve; });
    const signingIn = service.connect({ id: outlook.id, chooseAccount: true });
    const cancelled = assert.rejects(signingIn, /sign-in was stopped/);
    await opened;
    service.cancelConnect();
    await cancelled;
    const configured = await service.saveLoginPassword({ id: outlook.id, password: 'task-test-only' });
    assert.equal(configured.hasLoginPassword, true);
    assert.doesNotMatch(JSON.stringify(configured), /task-test-only/);

    const proxies = await service.importProxies([
      'test-proxy.example.test:8080:test-user:proxy-secret',
      'second-proxy.example.test:9090:test-user:proxy-secret'
    ].join('\n'));
    await service.setProxyConnection({ ids: [outlook.id], connection: { mode: 'group', groupId: proxies.groups[0].id } });
    const proxyId = proxies.proxies[0].id;
    assert.doesNotMatch(JSON.stringify(proxies), /test-user|proxy-secret/);
    pendingOnly = false;
    expectedPrompt = null;
    const viaTask = await service.connect({ id: outlook.id });
    assert.equal(viaTask.connected, true);
    assert.equal(taskBrowserSignal.aborted, true);
    await service.connect({ id: outlook.id });
    assert.equal(new Set(usedProxies).size, 1);
    await service.saveLoginPassword({ id: outlook.id, password: '' });
    expectedTaskPassword = undefined;
    assert.equal((await service.connect({ id: outlook.id })).connected, true);
    assert.equal((await service.removeProxy(proxyId)).proxies.length, 1);
    const restarted = createOutlook(options);
    const messages = await restarted.inbox(gmail.id);
    assert.equal(messages[0].id, '8:12');
    assert.deepEqual(messages[0].to, ['alias@gmail.com']);
    assert.equal(await restarted.readImapMessage({ id: gmail.id, messageId: '8:12' }), 'Verification code 123456');
    await assert.rejects(restarted.readImapMessage({ id: gmail.id, messageId: '7:12' }), /message changed/);
    assert.equal((await restarted.updateImap({ id: gmail.id, password: '' })).connected, true);
    const edited = await restarted.updateImap({ id: gmail.id, password: 'new app password' });
    assert.equal(edited.id, gmail.id);
    assert.equal(edited.connected, false);
    assert.doesNotMatch(JSON.stringify(edited), /newapppassword/);
    assert.equal((await restarted.list()).find(account => account.id === outlook.id).backupAccountId, gmail.id);
    await assert.rejects(restarted.updateImap({ id: outlook.id, password: 'invalid' }), /Select an IMAP account/);
    const remaining = await restarted.disconnect(gmail.id);
    assert.ok(remaining.every(account => !account.backupAccountId));
    assert.ok(remaining.find(account => account.id === outlook.id).connected);
  } finally {
    await rm(storePath, { force: true });
    await rm(proxyPath, { force: true });
    await rmdir(directory);
  }
});

async function signInService(t, encryptStringAsync = async value => Buffer.from(value), options = {}, initialAccounts = signInAccounts) {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-email-sign-in-'));
  const storePath = join(directory, 'outlook-accounts.enc');
  const proxyPath = join(directory, 'email-proxies.enc');
  t.after(async () => {
    await rm(storePath, { force: true });
    await rm(proxyPath, { force: true });
    await rmdir(directory);
  });
  await writeFile(storePath, JSON.stringify(initialAccounts));
  await writeFile(proxyPath, JSON.stringify(proxies));
  const fixture = createSignInFixture();
  const makeService = () => createOutlook({
    storePath, ...fixture.options, ...options,
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'test',
      decryptStringAsync: async data => ({ result: data.toString() }),
      encryptStringAsync
    }
  });
  const service = makeService();
  t.after(() => service.closeLoginTasks());
  return { service, fixture, makeService, saved: async () => JSON.parse(await readFile(storePath, 'utf8')) };
}

test('another Outlook inbox can refresh through all three sign-in waits', { timeout: 10_000 }, async t => {
  const { service, fixture, saved } = await signInService(t);
  const attempt = fixture.begin();
  const connecting = service.connect({ id: 'b', attemptId: 'first' });
  await attempt.opened;
  await assert.rejects(service.connect({ id: 'b', attemptId: 'duplicate' }), /already open/);
  assert.equal(service.loginTaskStatus('duplicate'), null);
  assert.equal(service.loginTaskStatus('first').lastCompleted, 'Backup email request sent.');
  assert.equal((await service.inbox('a'))[0].id, 'a-1', 'refresh during browser callback wait');

  await attempt.callback();
  await attempt.tokenStarted;
  assert.match(service.loginTaskStatus('first').wait, /Exchanging/);
  attempt.report({ wait: 'Late browser status' });
  assert.match(service.loginTaskStatus('first').wait, /Exchanging/);
  assert.equal((await service.inbox('a'))[0].id, 'a-2', 'refresh during token exchange wait');

  attempt.releaseToken();
  await attempt.identityStarted;
  assert.match(service.loginTaskStatus('first').wait, /mailbox identity/);
  assert.equal((await service.inbox('a'))[0].id, 'a-3', 'refresh during mailbox identity wait');

  attempt.releaseIdentity();
  assert.equal((await connecting).connected, true);
  assert.equal(service.loginTaskStatus('first').state, 'succeeded');
  const [a, b] = await saved();
  assert.equal(a.refreshToken, 'fixture-refresh-a-rotated');
  assert.equal(b.refreshToken, 'fixture-refresh-b');
  assert.equal(b.graphId, 'fixture-graph-b');
});

test('a sign-in cannot save over edits or restore a removed row', { timeout: 10_000 }, async t => {
  const { service, fixture, saved } = await signInService(t);
  for (const id of ['b', undefined]) {
    const attempt = fixture.begin();
    const connecting = service.connect({ id });
    await attempt.callback();
    await attempt.tokenStarted;
    attempt.releaseToken();
    await attempt.identityStarted;
    if (id) await service.setBackup({ id, backupEmail: 'updated@example.test' });
    else await service.disconnect('b');
    attempt.releaseIdentity();
    await assert.rejects(connecting, /changed during sign-in/);
    const b = (await saved()).find(account => account.id === 'b');
    if (id) {
      assert.equal(b.backupEmail, 'updated@example.test');
      assert.equal(b.refreshToken, undefined);
    } else {
      assert.equal(b, undefined);
      assert.equal((await saved()).length, 1);
    }
  }
});

test('cancelling before commit keeps the stored account and ignores earlier progress', { timeout: 10_000 }, async t => {
  const encrypting = Promise.withResolvers();
  const finishEncryption = Promise.withResolvers();
  const { service, fixture, saved } = await signInService(t, async value => {
    const data = JSON.parse(value);
    if (Array.isArray(data) && data.some(account => account.id === 'b' && account.refreshToken)) {
      encrypting.resolve();
      await finishEncryption.promise;
    }
    return Buffer.from(value);
  });
  const first = fixture.begin();
  const stopped = service.connect({ id: 'b', attemptId: 'stopped' });
  await first.opened;
  assert.equal(service.cancelConnect(), true);
  await assert.rejects(stopped, /sign-in was stopped/);
  assert.deepEqual(service.loginTaskStatus('stopped'), {
    accountId: 'b', attemptId: 'stopped', state: 'stopped', wait: undefined,
    lastCompleted: 'Backup email request sent.', error: 'Microsoft sign-in was stopped.', browserActive: false, manual: false
  });

  const second = fixture.begin();
  const connecting = service.connect({ id: 'b', attemptId: 'retry' });
  await second.opened;
  first.report({ lastCompleted: 'Late previous attempt', wait: 'Late previous wait' });
  assert.equal(service.loginTaskStatus('stopped'), null);
  assert.equal(service.loginTaskStatus('retry').lastCompleted, 'Backup email request sent.');
  await second.callback();
  second.releaseToken();
  second.releaseIdentity();
  await encrypting.promise;
  assert.equal(service.cancelConnect(), true);
  finishEncryption.resolve();
  await assert.rejects(connecting, /sign-in was stopped/);
  assert.deepEqual(await saved(), signInAccounts);
});

test('show, retry, reset, rotate and removed proxies are isolated by account', { timeout: 10_000 }, async t => {
  const { service, fixture, makeService } = await signInService(t);
  await service.importProxies('alternate.example.test:9090');
  const { accounts: [other] } = await service.importAccounts({ provider: 'outlook', text: 'other@example.test' });
  async function open(id, attemptId, currentService = service) {
    const attempt = fixture.begin();
    const pending = assert.rejects(currentService.connect({ id, attemptId }), /Synthetic Microsoft prompt/);
    const authorization = await attempt.opened;
    return { attempt, pending, authorization };
  }
  async function end({ attempt, pending }) {
    attempt.failBrowser();
    await pending;
  }

  const first = await open('b', 'first');
  assert.equal(service.showLoginTask({ id: 'b', attemptId: 'first' }), true);
  assert.equal(first.attempt.session.shows, 1);
  assert.equal(await first.attempt.opened, first.authorization);
  assert.throws(() => service.showLoginTask({ id: other.id, attemptId: 'first' }), /no longer/);
  await end(first);
  const independent = await open(other.id, 'independent');
  await end(independent);
  assert.notEqual(independent.attempt.session, first.attempt.session);
  const retry = await open('b', 'retry');
  assert.equal(retry.attempt.session, first.attempt.session);
  assert.equal(retry.attempt.proxy, first.attempt.proxy);
  for (const parameter of ['state', 'code_challenge']) {
    assert.notEqual(retry.authorization.searchParams.get(parameter), first.authorization.searchParams.get(parameter));
  }
  assert.throws(() => service.showLoginTask({ id: 'b', attemptId: 'first' }), /no longer/);
  await end(retry);

  service.resetLoginTask('b');
  assert.equal(retry.attempt.session.closed, true);
  assert.equal(independent.attempt.session.closed, false);
  const reset = await open('b', 'after-reset');
  assert.notEqual(reset.attempt.session, retry.attempt.session);
  assert.equal(reset.attempt.proxy, first.attempt.proxy);
  await end(reset);
  await service.rotateProxy('b');
  assert.equal(reset.attempt.session.closed, true);
  const rotated = await open('b', 'after-rotate');
  assert.notEqual(rotated.attempt.proxy, reset.attempt.proxy);
  assert.notEqual(rotated.attempt.session, reset.attempt.session);
  await end(rotated);
  const assigned = (await service.listProxies()).proxies.find(item => item.server === rotated.attempt.proxy);
  await service.removeProxy(assigned.id);
  assert.equal(rotated.attempt.session.closed, true);
  // Removing the previously assigned proxy automatically rotates to a remaining proxy in the group.
  const recovered = await open('b', 'after-remove');
  assert.notEqual(recovered.attempt.proxy, rotated.attempt.proxy);
  await end(recovered);
  service.closeLoginTasks();
  assert.equal(independent.attempt.session.closed, true);
  const restarted = makeService();
  t.after(() => restarted.closeLoginTasks());
  const reopened = await open('b', 'reopened', restarted);
  assert.equal(reopened.attempt.proxy, recovered.attempt.proxy);
  assert.notEqual(reopened.attempt.session, recovered.attempt.session);
  await end(reopened);
});

test('owner handoff preserves the callback and expiry releases failed sessions', { timeout: 10_000 }, async t => {
  const { service, fixture, makeService } = await signInService(t, undefined, {
    retainedSessionMs: 30, loginTaskTimeoutMs: 180, ownerWaitMs: 450
  });
  const timedOut = fixture.begin();
  const waiting = assert.rejects(service.connect({ id: 'b', attemptId: 'timeout' }), /callback timed out/);
  await timedOut.opened;
  await waiting;
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(timedOut.session.closed, true);

  const expired = fixture.begin();
  const manualTimeout = assert.rejects(service.connect({ id: 'b', attemptId: 'expired' }), /manual sign-in wait expired/);
  await expired.opened;
  expired.handoff();
  await manualTimeout;
  assert.equal(service.loginTaskStatus('expired').manual, false);

  const owner = fixture.begin();
  const connecting = service.connect({ id: 'b', attemptId: 'owner' });
  await owner.opened;
  const shows = owner.session.shows;
  owner.handoff();
  assert.equal(service.loginTaskStatus('owner').manual, true);
  assert.equal(owner.session.shows, shows + 1);
  await new Promise(resolve => setTimeout(resolve, 220));
  await owner.callback();
  owner.releaseToken();
  owner.releaseIdentity();
  assert.equal((await connecting).connected, true);
  assert.equal(owner.session.closed, true);
  assert.equal(service.loginTaskStatus('owner').state, 'succeeded');
  const reopened = makeService();
  t.after(() => reopened.closeLoginTasks());
  assert.equal((await reopened.inbox('b'))[0].id, 'b-1');
});

test('the Windows Python worker reads the packaged source over its command pipe', {
  skip: process.platform !== 'win32', timeout: 10_000
}, async () => {
  let session;
  await assert.rejects(openAycdLoginTask({
    aycdDirectory: join(__dirname, 'nonexistent-aycd-fixture'),
    url: 'https://login.live.com/',
    signal: new AbortController().signal,
    login: { showWindow: false },
    onSession: worker => { session = worker; },
    onStatus: () => assert.fail('No browser should launch without the helper fixture.')
  }), /Could not load the AYCD Login Task/);
  assert.equal(session.closed, true);
});

test('explicit provider import supports single and pasted accounts for all four providers', () => {
  const custom = { host: 'imap.example.test', port: 143, security: 'starttls' };
  const cases = [
    ['outlook', 'one@outlook.com', 'fixture:outlook', 'recovery@example.test'],
    ['gmail', 'one@googlemail.com', 'fixture app password'],
    ['icloud', 'one@me.com', 'fixture-app-password'],
    ['custom', 'one@example.test', 'fixture:imap:']
  ];
  for (const [provider, email, password, backupEmail] of cases) {
    const options = { provider, custom, useOutlookPasswords: true };
    const [single] = parseImport({ ...options, single: { email, password, backupEmail } }, []);
    const [pasted] = parseImport({
      ...options, text: [email, password, backupEmail].filter(value => value !== undefined).join(':')
    }, []);
    assert.deepEqual(single, pasted);
    assert.equal(single.issue, undefined);
    assert.equal(single.provider, provider);
    assert.equal(single.outlookPassword ?? single.password, provider === 'gmail' ? 'fixtureapppassword' : password);
    if (provider === 'custom') assert.deepEqual(single.server, custom);
  }
  const outlook = parseImport({ provider: 'outlook', text: [
    'one@outlook.com:fixture-outlook:recovery@example.test',
    'two@hotmail.com::recovery@example.test',
    'three@outlook.com'
  ].join('\n') }, []);
  assert.ok(outlook.every(row => !row.issue && !row.outlookPassword));
  assert.deepEqual(outlook.map(row => row.backupEmail), ['recovery@example.test', 'recovery@example.test', '']);
});

test('explicit provider reports incompatible, missing, invalid and duplicate rows without reclassifying them', () => {
  const gmail = parseImport({ provider: 'gmail', text: [
    'wrong@outlook.com:fixture', '', 'broken:fixture', 'missing@gmail.com',
    'extra@gmail.com:fixture:unexpected@example.test', 'used@gmail.com:fixture',
    'new@gmail.com:fixture', 'NEW@gmail.com:fixture'
  ].join('\n') }, [{ email: 'USED@gmail.com' }]);
  assert.deepEqual(gmail.map(row => row.line), [1, 3, 4, 5, 6, 7, 8]);
  assert.match(gmail[0].issue, /gmail\.com or googlemail\.com/);
  assert.equal(gmail[0].provider, 'gmail');
  assert.match(gmail[1].issue, /valid email address/);
  assert.match(gmail[2].issue, /app password/);
  assert.match(gmail[3].issue, /app password/);
  assert.match(gmail[4].issue, /already/);
  assert.equal(gmail[5].issue, undefined);
  assert.match(gmail[6].issue, /already/);
  assert.match(parseImport({ provider: 'icloud', text: 'wrong@gmail.com:fixture' }, [])[0].issue, /icloud\.com/);
  assert.match(parseImport({ provider: 'outlook', text: 'wrong@icloud.com' }, [])[0].issue, /Microsoft mailbox/);
  assert.match(parseImport({ provider: 'outlook', text: 'valid@outlook.com::bad' }, [])[0].issue, /backup email/);
  assert.match(parseImport({ provider: 'custom', single: { email: 'valid@example.test', password: 'fixture' } }, [])[0].issue, /server/);
});

test('import saves independent Outlook recovery addresses and validated inbox links across reopening', { timeout: 10_000 }, async t => {
  const gmail = {
    id: 'gmail-backup', email: 'inbox@gmail.com', provider: 'gmail', imapReady: true, password: 'fixture-gmail',
    server: { host: 'imap.gmail.com', port: 993, security: 'tls' }
  };
  const icloud = {
    id: 'icloud-backup', email: 'inbox@icloud.com', provider: 'icloud', imapReady: true, password: 'fixture-icloud',
    server: { host: 'imap.mail.me.com', port: 993, security: 'tls' }
  };
  const pending = { ...gmail, id: 'pending-backup', email: 'pending@gmail.com', imapReady: false };
  const removable = { ...icloud, id: 'removed-backup', email: 'removable@icloud.com' };
  let loginRequest;
  const { service, makeService, saved } = await signInService(t, undefined, {
    async openLoginTask({ login }) {
      loginRequest = login;
      throw new OutlookError('Synthetic task stopped after receiving import settings.');
    }
  }, [...signInAccounts, gmail, icloud, pending, removable]);
  const request = {
    provider: 'outlook',
    text: [
      'shared-one@outlook.com:fixture-secret:alias@example.test',
      '',
      'override@outlook.com::other-alias@example.test',
      'shared-two@outlook.com',
      'unlinked@outlook.com::alone@example.test',
      'shared-one@outlook.com:duplicate-fixture'
    ].join('\n'),
    useOutlookPasswords: true,
    backupLinks: { 1: gmail.id, 3: icloud.id, 4: gmail.id }
  };
  const preview = await service.previewImport(request);
  assert.match(preview.at(-1).issue, /already/);
  assert.doesNotMatch(JSON.stringify(preview), /fixture-secret|duplicate-fixture/);
  await service.disconnect(removable.id);
  for (const ineligible of [removable.id, pending.id, 'a']) {
    const rejected = await service.importAccounts({ ...request, backupLinks: { ...request.backupLinks, 3: ineligible } });
    assert.equal(rejected.added, 0);
    assert.match(rejected.rows.find(row => row.line === 3).backupIssue, /unavailable/);
    assert.doesNotMatch(JSON.stringify(rejected), /fixture-secret|duplicate-fixture|fixture-gmail|fixture-icloud/);
    assert.equal((await saved()).some(account => account.email === 'shared-one@outlook.com'), false);
  }
  const added = await service.importAccounts(request);
  assert.equal(added.added, 4);
  const single = await service.importAccounts({ provider: 'outlook',
    single: { email: 'single@outlook.com', backupEmail: 'single-alias@example.test' },
    backupLinks: { 1: icloud.id }
  });
  assert.equal(single.added, 1);
  const reopened = makeService();
  t.after(() => reopened.closeLoginTasks());
  const byEmail = new Map((await reopened.list()).map(account => [account.email, account]));
  assert.equal(byEmail.get('shared-one@outlook.com').backupAccountId, gmail.id);
  assert.equal(byEmail.get('override@outlook.com').backupAccountId, icloud.id);
  assert.equal(byEmail.get('shared-two@outlook.com').backupAccountId, gmail.id);
  assert.equal(byEmail.get('unlinked@outlook.com').backupAccountId, undefined);
  assert.equal(byEmail.get('unlinked@outlook.com').backupEmail, 'alone@example.test');
  assert.equal(byEmail.get('single@outlook.com').backupAccountId, icloud.id);
  const first = byEmail.get('shared-one@outlook.com');
  await assert.rejects(reopened.connect({ id: first.id }), /Synthetic task stopped/);
  assert.equal(loginRequest.backupEmail, 'alias@example.test');
  assert.equal(loginRequest.backup.email, gmail.email);
  assert.deepEqual(loginRequest.backup.server, gmail.server);
});

const testBackupAddress = 'Recovery+Test@example.test';
const testBackupInbox = {
  id: 'test-backup', email: 'linked@gmail.com', provider: 'gmail', imapReady: true, password: 'fixture-imap',
  server: { host: 'imap.gmail.com', port: 993, security: 'tls' }
};

async function connectTestAccount(service, fixture, attemptId = 'test-connection') {
  const attempt = fixture.begin();
  const connecting = service.connect({ id: 'b', attemptId });
  assert.doesNotMatch((await attempt.opened).searchParams.get('scope'), /Mail\.Send/);
  await attempt.callback();
  attempt.releaseToken();
  attempt.releaseIdentity();
  return connecting;
}

function testMailService(t, backupEmail, options = {}, otherAccounts = []) {
  return signInService(t, undefined, options, [
    signInAccounts[0], { ...signInAccounts[1], backupEmail, backupAccountId: testBackupInbox.id },
    testBackupInbox, ...otherAccounts
  ]);
}

const allowTest = { id: 'b', attemptId: 'test-connection', allow: true };

test('a newly saved Outlook connection offers one optional send to the exact backup address', { timeout: 10_000 }, async t => {
  const { service, fixture, saved, makeService } = await testMailService(t, testBackupAddress);
  const connected = await connectTestAccount(service, fixture);
  assert.equal(connected.connected, true);
  assert.equal(connected.testEmail.state, 'offered');
  assert.equal(connected.testEmail.recipient, testBackupAddress);
  assert.equal((await saved()).find(account => account.id === 'b').refreshToken, 'fixture-refresh-b');
  assert.deepEqual(fixture.testRequests.authorizations, []);
  assert.deepEqual(fixture.testRequests.posts, []);
  assert.equal((await service.inbox('b'))[0].id, 'b-1');

  const consent = fixture.beginTestConsent();
  const sending = service.respondToTestEmail(allowTest);
  const url = await consent.opened;
  assert.deepEqual(url.searchParams.get('scope').split(' '), [
    'https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/Mail.Send'
  ]);
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  assert.equal((await service.respondToTestEmail(allowTest)).state, 'authorizing');
  assert.equal((await service.inbox('a'))[0].id, 'a-1');
  assert.equal((await service.inbox('b'))[0].id, 'b-2');
  assert.equal(fixture.testRequests.posts.length, 0);
  await consent.callback();
  const submitted = await consent.submitted;
  assert.deepEqual(submitted, {
    method: 'POST', authorization: 'Bearer fixture-test-mail-access',
    message: {
      subject: connected.testEmail.subject,
      body: { contentType: 'Text', content: connected.testEmail.body },
      toRecipients: [{ emailAddress: { address: testBackupAddress } }]
    }
  });
  assert.match(submitted.message.subject, /Habibi Cart/);
  assert.equal((await saved()).find(account => account.id === 'b').testEmail.state, 'sending');
  assert.equal((await service.respondToTestEmail(allowTest)).state, 'sending');
  assert.equal((await service.inbox('b'))[0].id, 'b-3');
  consent.finishSend(202);
  const accepted = await sending;
  assert.equal(accepted.state, 'accepted');
  assert.match(accepted.message, /Delivery is unconfirmed/);
  assert.deepEqual(await service.respondToTestEmail(allowTest), accepted);
  assert.equal(fixture.testRequests.posts.length, 1);

  const restarted = makeService();
  t.after(() => restarted.closeLoginTasks());
  assert.equal((await restarted.list()).find(account => account.id === 'b').testEmail.state, 'accepted');
  assert.equal((await restarted.inbox('b'))[0].id, 'b-4');
  assert.equal(fixture.testRequests.tokenScopes.filter(scope => scope.includes('/Mail.Send')).length, 1);
  assert.equal(fixture.testRequests.posts.length, 1);
  const reconnected = await connectTestAccount(restarted, fixture, 'later-connection');
  assert.deepEqual(reconnected.testEmail, accepted);
  assert.equal((await restarted.respondToTestEmail({ ...allowTest, attemptId: 'later-connection' })).state, 'accepted');
  assert.equal(fixture.testRequests.posts.length, 1);
});

test('skip, consent refusal, missing scope and different identities leave read access intact', { timeout: 10_000 }, async t => {
  const cases = [
    ['in-app skip', { allow: false }, {}, undefined, /You skipped/],
    ['declined in Microsoft', { allow: true }, {}, 'access_denied', /declined or cancelled/],
    ['unavailable scope', { allow: true }, { tokenError: 'invalid_scope' }, undefined, /unavailable/],
    ['limited token', { allow: true }, { scope: 'User.Read Mail.Read' }, undefined, /unavailable/],
    ['wrong mailbox', { allow: true }, { mailboxId: 'different-fixture-mailbox' }, undefined, /unavailable/]
  ];
  for (const [label, choice, consentOptions, callbackError, message] of cases) {
    await t.test(label, async scenario => {
      const { service, fixture, saved } = await testMailService(scenario, testBackupAddress);
      await connectTestAccount(service, fixture);
      const consent = fixture.beginTestConsent(consentOptions);
      const pending = service.respondToTestEmail({ ...allowTest, ...choice });
      if (choice.allow) await consent.callback(callbackError);
      const outcome = await pending;
      assert.equal(outcome.state, 'skipped');
      assert.match(outcome.message, message);
      assert.equal((await service.inbox('b'))[0].id, 'b-1');
      assert.equal((await saved()).find(account => account.id === 'b').refreshToken, 'fixture-refresh-b');
      assert.equal(fixture.testRequests.posts.length, 0);
      assert.equal(fixture.testRequests.authorizations.length, choice.allow ? 1 : 0);
    });
  }
});

test('missing or invalid backup addresses and cancelled or failed sign-in never offer a send', { timeout: 10_000 }, async t => {
  for (const [label, backupEmail, message] of [
    ['blank address with an IMAP link', undefined, /No backup email/],
    ['invalid saved address', 'invalid-address', /invalid/],
    ['invalid domain in a saved address', 'recipient@invalid-.example.test', /invalid/]
  ]) {
    await t.test(label, async scenario => {
      const { service, fixture } = await testMailService(scenario, backupEmail);
      const connected = await connectTestAccount(service, fixture);
      assert.equal(connected.testEmail.state, 'skipped');
      assert.match(connected.testEmail.message, message);
      assert.equal((await service.respondToTestEmail(allowTest)).state, 'skipped');
      assert.equal(fixture.testRequests.authorizations.length, 0);
      assert.equal(fixture.testRequests.posts.length, 0);
    });
  }
  const { service, fixture } = await testMailService(t, testBackupAddress);
  for (const cancel of [true, false]) {
    const attempt = fixture.begin();
    const rejected = assert.rejects(service.connect({ id: 'b', attemptId: 'test-connection' }), /stopped/);
    await attempt.opened;
    if (cancel) service.cancelConnect();
    else attempt.failBrowser();
    await rejected;
    assert.equal(await service.respondToTestEmail(allowTest), null);
  }
  assert.equal(fixture.testRequests.authorizations.length, 0);
  assert.equal(fixture.testRequests.posts.length, 0);
});

test('send rejection or ambiguous acceptance is terminal and never retried', { timeout: 10_000 }, async t => {
  for (const [status, expected] of [[400, 'failed'], [403, 'skipped'], [504, 'unknown'], [undefined, 'unknown']]) {
    await t.test(status ? `HTTP ${status}` : 'client timeout after submission', async scenario => {
      const { service, fixture, makeService } = await testMailService(scenario, testBackupAddress, {
        testMailTimeoutMs: status ? 20_000 : 40
      });
      await connectTestAccount(service, fixture);
      const consent = fixture.beginTestConsent();
      const pending = service.respondToTestEmail(allowTest);
      await consent.callback();
      await consent.submitted;
      if (status) consent.finishSend(status);
      const keepAlive = setTimeout(() => {}, 500);
      let outcome;
      try { outcome = await pending; }
      finally { clearTimeout(keepAlive); }
      assert.equal(outcome.state, expected);
      if (expected === 'unknown') assert.match(outcome.message, /acceptance is unknown/);
      assert.equal((await service.respondToTestEmail(allowTest)).state, expected);
      assert.equal((await service.inbox('b'))[0].id, 'b-1');
      const restarted = makeService();
      scenario.after(() => restarted.closeLoginTasks());
      assert.equal((await restarted.list()).find(account => account.id === 'b').testEmail.state, expected);
      assert.equal(fixture.testRequests.posts.length, 1);
    });
  }
});

test('reopening an untouched offer or changing the backup address never dispatches a test', { timeout: 10_000 }, async t => {
  class EmptyImap {
    mailbox = { exists: 0 };
    on() {}
    async connect() {}
    async mailboxOpen() {}
    close() {}
  }
  const { service, fixture, makeService } = await testMailService(t, testBackupAddress, { ImapClient: EmptyImap }, [
    { ...testBackupInbox, id: 'icloud-fixture', provider: 'icloud', email: 'linked@icloud.com' },
    { ...testBackupInbox, id: 'custom-fixture', provider: 'custom', email: 'linked@example.test' }
  ]);
  await connectTestAccount(service, fixture);
  const restarted = makeService();
  t.after(() => restarted.closeLoginTasks());
  assert.equal((await restarted.respondToTestEmail(allowTest)).state, 'skipped');
  assert.equal((await restarted.inbox('b'))[0].id, 'b-1');
  for (const id of [testBackupInbox.id, 'icloud-fixture', 'custom-fixture']) {
    assert.deepEqual(await restarted.inbox(id), []);
    assert.equal(await restarted.respondToTestEmail({ ...allowTest, id }), null);
  }
  const consent = fixture.beginTestConsent();
  const pending = service.respondToTestEmail(allowTest);
  await consent.opened;
  await service.setBackup({ id: 'b', backupEmail: 'changed@example.test', backupAccountId: testBackupInbox.id });
  await consent.callback();
  assert.match((await pending).message, /changed before/);
  assert.equal(fixture.testRequests.authorizations.length, 1);
  assert.equal(fixture.testRequests.posts.length, 0);
});

test('reviewed bulk removal is atomic, local, and protects the active sign-in and its backup', { timeout: 10_000 }, async t => {
  const protectedBackup = { ...testBackupInbox, id: 'protected-backup', email: 'protected@gmail.com' };
  const extra = { ...testBackupInbox, id: 'extra-inbox', email: 'extra@gmail.com' };
  const { service, fixture, saved } = await signInService(t, undefined, {}, [
    { ...signInAccounts[0], backupAccountId: testBackupInbox.id, backupEmail: testBackupAddress },
    { ...signInAccounts[1], backupAccountId: protectedBackup.id },
    testBackupInbox, protectedBackup, extra
  ]);
  const attempt = fixture.begin();
  const running = assert.rejects(service.connect({ id: 'b', attemptId: 'current' }), /sign-in was stopped/);
  await attempt.opened;
  assert.equal(service.cancelConnect({ attemptId: 'earlier' }), false);
  assert.equal(service.loginTaskStatus('current').state, 'running');
  await assert.rejects(service.disconnectMany({ ids: ['b', extra.id], links: [] }), /in use/);
  await assert.rejects(service.disconnectMany({ ids: [protectedBackup.id], links: [] }), /in use/);
  await assert.rejects(service.disconnectMany({ ids: [testBackupInbox.id, extra.id], links: [] }), /links changed/);
  assert.equal((await saved()).length, 5);

  const remaining = await service.disconnectMany({
    ids: [testBackupInbox.id, extra.id], links: [{ accountId: 'a', backupAccountId: testBackupInbox.id }]
  });
  assert.deepEqual(remaining.map(account => account.id), ['a', 'b', protectedBackup.id]);
  assert.equal(remaining[0].backupAccountId, undefined);
  assert.equal(remaining[0].backupEmail, testBackupAddress);
  assert.equal(remaining[1].backupAccountId, protectedBackup.id);
  assert.equal(service.loginTaskStatus('current').state, 'running');
  assert.deepEqual(fixture.testRequests, { authorizations: [], posts: [], tokenScopes: [] });
  assert.equal(service.cancelConnect({ attemptId: 'current' }), true);
  await running;
});

test('IMAP reader decodes non-UTF-8 charsets and falls back from text/plain HTML stubs to text/html', async () => {
  const { readImap, setImapMessagesRead, decodePartBuffer } = require('../desktop/email-imap.cjs');
  // Windows-1252: Pok\xe9mon \x92 smart apostrophe
  const win1252Buf = Buffer.from([0x50, 0x6f, 0x6b, 0xe9, 0x6d, 0x6f, 0x6e, 0x20, 0x92, 0x73]);
  assert.equal(decodePartBuffer(win1252Buf, 'iso-8859-1'), 'Pokémon ’s');

  const flagOps = [];
  class StubImap {
    constructor() { this.mailbox = { uidValidity: 99, readOnly: false }; }
    on() {}
    async connect() {}
    close() {}
    async mailboxOpen(_path, opts) { this.mailbox.readOnly = !!opts?.readOnly; return this.mailbox; }
    async fetchOne() {
      return {
        bodyStructure: {
          childNodes: [
            { part: '1', type: 'text/plain', parameters: { charset: 'utf-8' } },
            { part: '2', type: 'text/html', parameters: { charset: 'iso-8859-1' } }
          ]
        }
      };
    }
    async download(_uid, part) {
      if (part === '1') {
        return { content: [Buffer.from('Please view this email in an HTML viewer.')] };
      }
      // HTML encoded in ISO-8859-1 with é (0xe9)
      return { content: [Buffer.concat([Buffer.from('<p>Your '), Buffer.from([0x50, 0x6f, 0x6b, 0xe9, 0x6d, 0x6f, 0x6e]), Buffer.from(' order is confirmed!</p>')])] };
    }
    async messageFlagsAdd(range, flags) { flagOps.push(['add', range, flags]); }
    async messageFlagsRemove(range, flags) { flagOps.push(['remove', range, flags]); }
  }

  const account = { email: 'user@example.test', password: 'pw', server: { host: 'imap.example.test', port: 993, security: 'tls' } };
  const text = await readImap(account, '99:42', StubImap);
  assert.match(text, /Your Pokémon order is confirmed!/);

  const readRes = await setImapMessagesRead(account, ['99:42', '99:43', '100:5'], true, StubImap);
  assert.equal(readRes.synced, true);
  assert.deepEqual(readRes.updated, ['99:42', '99:43']);
  assert.deepEqual(readRes.failed, ['100:5']);
  assert.deepEqual(flagOps, [['add', '42,43', ['\\Seen']]]);
});
