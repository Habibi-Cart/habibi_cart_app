const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');
const { ImapFlow } = require('imapflow');
const { createImapBridge } = require('../desktop/imap-bridge.cjs');

async function until(check) {
  const end = Date.now() + 5000;
  while (!(await check())) { if (Date.now() > end) throw new Error('Bridge update timed out'); await delay(20); }
}

test('connected inboxes join a running bridge and live exclusions keep the same connection, credentials, and retained message UIDs', async t => {
  const accounts = [{ id: 'a', email: 'a@example.test', connected: true }];
  let settings, failSave = false;
  const bridge = createImapBridge({ tlsPort: 0, refreshMs: 25,
    readSettings: async () => settings, saveSettings: async value => { if (failSave) throw new Error('Synthetic save failure'); settings = structuredClone(value); },
    listAccounts: async () => structuredClone(accounts),
    listMessages: async id => [{ key: id, date: '2026-11-15T12:00:00Z', subject: id, to: [{ address: id + '@example.test' }] }],
    readMessage: async row => Buffer.from('Subject: ' + row.accountId + '\r\n\r\nFixture mail\r\n')
  });
  let client;
  t.after(async () => { client?.close(); failSave = false; await bridge.stopBridge(); bridge.closeBridge(); });
  const config = await bridge.startBridge({ excludedAccountIds: [], allowPlain: false });
  await until(async () => (await bridge.bridgeStatus()).messages === 1);
  client = new ImapFlow({ host: config.host, port: config.tlsPort, secure: true, tls: { ca: config.certificate }, auth: { user: config.username, pass: config.password }, logger: false, disableAutoIdle: true });
  client.on('error', () => {});
  let closes = 0; client.on('close', () => closes++);
  await client.connect(); const mailbox = await client.mailboxOpen('INBOX');
  const firstUid = (await client.search({ to: 'a@example.test' }, { uid: true }))[0];
  accounts.push({ id: 'b', email: 'b@example.test', connected: true });
  // No status poll or settings screen is needed for the background refresh to discover an inbox.
  await until(async () => (await client.search({ to: 'b@example.test' }, { uid: true })).length === 1);
  const secondUid = (await client.search({ to: 'b@example.test' }, { uid: true }))[0];
  assert.ok(await client.fetchOne(secondUid, { source: true }, { uid: true }));
  await bridge.updateBridge({ excludedAccountIds: ['b'] });
  assert.deepEqual(await client.search({ to: 'b@example.test' }, { uid: true }), []);
  assert.equal(await client.fetchOne(secondUid, { envelope: true, source: true }, { uid: true }), false);
  assert.deepEqual(await client.search({ to: 'a@example.test' }, { uid: true }), [firstUid]);
  accounts.push({ id: 'c', email: 'c@example.test', connected: false });
  await delay(60);
  assert.deepEqual(await client.search({ to: 'c@example.test' }, { uid: true }), []);
  accounts[2].connected = true;
  await until(async () => (await client.search({ to: 'c@example.test' }, { uid: true })).length === 1);
  assert.deepEqual(await client.search({ to: 'b@example.test' }, { uid: true }), [], 'A manual exclusion stays excluded when another inbox connects');
  const current = await bridge.bridgeStatus();
  assert.equal(current.password, config.password); assert.equal(current.certificate, config.certificate); assert.equal(current.tlsPort, config.tlsPort);
  assert.equal(client.mailbox.uidValidity, mailbox.uidValidity); assert.equal(closes, 0);
  failSave = true;
  await assert.rejects(bridge.updateBridge({ excludedAccountIds: ['a', 'b'] }), /Synthetic save failure/);
  assert.deepEqual(await client.search({ to: 'a@example.test' }, { uid: true }), [firstUid]);
  failSave = false;
  await bridge.updateBridge({ excludedAccountIds: ['a', 'b', 'c'] });
  assert.deepEqual(await client.search({ all: true }, { uid: true }), []);
  assert.equal((await bridge.bridgeStatus()).running, true); assert.equal(closes, 0);
});

test('an excluded inbox cannot be repopulated by an older in-flight sync', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const accounts = ['a', 'b'].map(id => ({ id, email: id + '@example.test', connected: true }));
  let settings;
  const bridge = createImapBridge({ tlsPort: 0, refreshMs: 25, readSettings: async () => settings,
    saveSettings: async value => { settings = structuredClone(value); }, listAccounts: async () => accounts,
    listMessages: async id => { if (id === 'a') { started.resolve(); await release.promise; } return [{ key: id, date: '2026-11-15T12:00:00Z' }]; }, readMessage: async () => Buffer.from('fixture') });
  t.after(async () => { release.resolve(); await bridge.stopBridge(); bridge.closeBridge(); });
  await bridge.startBridge({ excludedAccountIds: [], allowPlain: false }); await started.promise;
  await bridge.updateBridge({ excludedAccountIds: ['a'] }); release.resolve();
  await until(async () => (await bridge.bridgeStatus()).messages === 1);
  const status = await bridge.bridgeStatus(); assert.deepEqual(status.accountIds, ['b']); assert.deepEqual(status.excludedAccountIds, ['a']);
  assert.equal(status.syncedAccounts, 1); assert.equal(status.messages, 1);
});

test('legacy fixed lists migrate to automatic inclusion, while new explicit exclusions survive restart', async t => {
  const accounts = ['a', 'b'].map(id => ({ id, email: id + '@example.test', connected: true }));
  let settings;
  const options = { tlsPort: 0, refreshMs: 25, readSettings: async () => structuredClone(settings),
    saveSettings: async value => { settings = structuredClone(value); }, listAccounts: async () => accounts,
    listMessages: async id => [{ key: id, date: '2026-11-15T12:00:00Z' }], readMessage: async () => Buffer.from('fixture') };
  const first = createImapBridge(options); const before = await first.startBridge({ accountIds: ['a'], allowPlain: false });
  await first.stopBridge(); first.closeBridge(); settings.enabled = true; delete settings.excludedAccountIds;
  const bridge = createImapBridge(options); t.after(async () => { await bridge.stopBridge(); bridge.closeBridge(); });
  await bridge.resumeBridge(); await until(async () => (await bridge.bridgeStatus()).messages === 2);
  assert.deepEqual(settings.excludedAccountIds, []); assert.equal((await bridge.bridgeStatus()).password, before.password);
  await bridge.updateBridge({ excludedAccountIds: ['b'] });
  accounts.push({ id: 'new', email: 'new@example.test', connected: true });
  await until(async () => (await bridge.bridgeStatus()).messages === 2);
  assert.deepEqual((await bridge.bridgeStatus()).accountIds, ['a', 'new']);
  bridge.closeBridge();
  const reopened = createImapBridge(options); t.after(async () => { await reopened.stopBridge(); reopened.closeBridge(); });
  await reopened.resumeBridge(); await until(async () => (await reopened.bridgeStatus()).messages === 2);
  assert.deepEqual((await reopened.bridgeStatus()).excludedAccountIds, ['b']);
  assert.equal((await reopened.bridgeStatus()).password, before.password);
});

test('a local bridge login searches and reads mail from multiple connected accounts', async () => {
  const first = { id: 'one', email: 'first@outlook.example', connected: true };
  const second = { id: 'two', email: 'second@icloud.example', connected: true };
  const excluded = { id: 'excluded', email: 'excluded@example.test', connected: true };
  const disconnected = { id: 'disconnected', email: 'disconnected@example.test', connected: false };
  const address = account => 'alias-' + account.email;
  let settings = null;
  const makeBridge = () => createImapBridge({
    tlsPort: 0, plainPort: 0,
    readSettings: async () => settings,
    saveSettings: async value => { settings = value; },
    listAccounts: async () => [first, second, excluded, disconnected],
    listMessages: async id => {
      assert.ok([first.id, second.id].includes(id));
      const account = id === first.id ? first : second;
      return [{
        key: 'same-id-across-mailboxes', date: new Date().toISOString(), subject: 'Fixture code',
        from: [{ address: 'sender@example.test' }], to: [{ address: address(account) }], seen: false
      }];
    },
    readMessage: async row => Buffer.from([
      'From: sender@example.test', 'To: ' + address(row.accountId === first.id ? first : second),
      'Subject: Fixture code', '', 'Example verification code 123456', ''
    ].join('\r\n'))
  });
  const bridge = makeBridge();
  const clients = [];
  async function connect(config, secure) {
    const client = new ImapFlow({
      host: config.host, port: secure ? config.tlsPort : config.plainPort, secure, doSTARTTLS: false,
      tls: secure ? { ca: config.certificate } : undefined,
      auth: { user: config.username, pass: config.password }, logger: false, disableAutoIdle: true,
      connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 5000
    });
    clients.push(client);
    client.on('error', () => {});
    await client.connect();
    return client;
  }
  try {
    const config = await bridge.startBridge({ accountIds: [first.id, second.id, disconnected.id], allowPlain: true });
    assert.equal(config.running, true, config.error);
    assert.deepEqual(config.accountIds, ['one', 'two']);
    for (let attempt = 0; attempt < 50 && (await bridge.bridgeStatus()).messages < 2; attempt++) await delay(20);
    assert.equal((await bridge.bridgeStatus()).messages, 2);
    await assert.rejects(connect({ ...config, password: 'incorrect' }, true));
    for (const secure of [true, false]) {
      const client = await connect(config, secure);
      const folders = await client.list();
      assert.deepEqual(folders.map(folder => folder.path), ['INBOX']);
      const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
      assert.equal(mailbox.readOnly, true);
      assert.equal(mailbox.exists, 2);
      const uids = await client.search({ to: address(second), seen: false }, { uid: true });
      assert.equal(uids.length, 1);
      const message = await client.fetchOne(uids[0], { envelope: true, source: true, uid: true }, { uid: true });
      assert.equal(message.envelope.to[0].address, address(second));
      assert.match(message.source.toString(), /^X-Habibi-Account: second@icloud\.example\r\n/);
      assert.match(message.source.toString(), /Example verification code 123456/);
      await client.logout();
    }
    const socket = createConnection({ host: config.host, port: config.plainPort });
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    async function command(tag, text) {
      socket.write(tag + ' ' + text + '\r\n');
      while (true) {
        const { value, done } = await lines.next();
        assert.equal(done, false);
        if (value.startsWith(tag + ' ')) return value;
      }
    }
    try {
      assert.match((await lines.next()).value, /^\* OK/);
      assert.match(await command('a', `LOGIN ${JSON.stringify(config.username)} ${JSON.stringify(config.password)}`), /^a OK/);
      assert.match(await command('b', 'SELECT INBOX'), /READ-ONLY/);
      for (const [tag, text] of [['c', 'STORE 1 +FLAGS (\\Deleted)'], ['d', 'UID MOVE 1 Trash'], ['e', 'EXPUNGE']]) {
        assert.match(await command(tag, text), new RegExp('^' + tag + ' NO '));
      }
      assert.equal((await bridge.bridgeStatus()).messages, 2);
    } finally {
      socket.destroy();
      await lines.return();
    }
    await bridge.stopBridge();
    assert.equal((await bridge.bridgeStatus()).running, false);
    const restarted = makeBridge();
    try {
      await restarted.resumeBridge();
      assert.equal((await restarted.bridgeStatus()).running, false);
      assert.equal((await restarted.bridgeStatus()).password, config.password);
    } finally { restarted.closeBridge(); }
  } finally {
    for (const client of clients) client.close();
    await bridge.stopBridge();
    bridge.closeBridge();
  }
});
