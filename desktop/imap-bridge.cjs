const { createServer } = require('node:net');
const { createServer: createTlsServer } = require('node:tls');
const { generateKeyPairSync, randomBytes, randomInt } = require('node:crypto');
const forge = require('node-forge');
const { attachClient } = require('./imap-bridge-protocol.cjs');

const host = '127.0.0.1';
const username = 'habibi@bridge.localhost';
const maxBytes = 2 * 1024 * 1024;

function createCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey);
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  const name = [{ name: 'commonName', value: 'Habibi Cart Local IMAP' }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: host }] }
  ]);
  cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  return { key: privateKey, cert: forge.pki.certificateToPem(cert), expiresAt: cert.validity.notAfter.toISOString() };
}

function createImapBridge({ readSettings, saveSettings, listAccounts, listMessages, readMessage, tlsPort = 993, plainPort = 1143, refreshMs = 12_000 }) {
  let settings;
  let initializing;
  let operations = Promise.resolve();
  let runtime;
  let error = '';
  let closed = false;

  function serialize(work) {
    const next = operations.then(work);
    operations = next.catch(() => {});
    return next;
  }

  async function load() {
    initializing ??= readSettings().then(async value => {
      if (value && !Array.isArray(value.excludedAccountIds)) {
        // Older bridges stored a fixed list and could miss inboxes added later.
        // Start automatic inclusion with all connected inboxes; new explicit exclusions persist.
        value = { ...value, excludedAccountIds: [] };
        await saveSettings(value);
      }
      settings = value;
    }).catch(error => {
      initializing = undefined;
      throw error;
    });
    await initializing;
  }

  function status() {
    return {
      running: Boolean(runtime), host, tlsPort: runtime?.tlsPort ?? tlsPort,
      plainPort: settings?.allowPlain ? runtime?.plainPort ?? plainPort : undefined,
      username, password: settings?.password, certificate: settings?.tls?.cert,
      accountIds: [...(runtime?.accountIds ?? settings?.accountIds ?? [])], excludedAccountIds: settings?.excludedAccountIds ?? [], allowPlain: settings?.allowPlain ?? false,
      syncedAccounts: runtime?.syncedAccounts ?? 0, unavailableAccounts: runtime?.unavailableAccounts ?? 0,
      messages: runtime?.rows.size ?? 0, lastSync: runtime?.lastSync, error
    };
  }

  const validIds = ids => Array.isArray(ids) && ids.length <= 500 && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 512);
  function membership(accounts, value = settings) {
    const excluded = new Set(value?.excludedAccountIds ?? []), previous = new Set(value?.accountIds ?? []);
    return accounts.filter(account => !excluded.has(account.id) && (account.connected || previous.has(account.id)));
  }
  function reconcile(accounts, value = runtime?.selection ?? settings) {
    const selected = membership(accounts, value);
    if (settings) settings.accountIds = selected.map(account => account.id);
    const active = runtime;
    if (!active) return false;
    active.selection = value;
    active.selection.accountIds = selected.map(account => account.id);
    const fingerprint = JSON.stringify(selected.map(account => [account.id, account.email, account.connected]));
    if (active.membership === fingerprint) return false;
    active.membership = fingerprint;
    active.generation++;
    active.accountIds = new Set(selected.map(account => account.id));
    active.connectedIds = new Set(selected.filter(account => account.connected).map(account => account.id));
    for (const [key, row] of active.rows) if (!active.connectedIds.has(row.accountId)) { active.rows.delete(key); active.raw.delete(key); }
    active.unavailableAccounts = active.accountIds.size - active.connectedIds.size;
    active.syncedAccounts = Math.min(active.syncedAccounts, active.connectedIds.size);
    return true;
  }
  function requestRefresh(active) {
    if (active !== runtime || closed) return;
    clearTimeout(active.timer);
    if (active.refreshing) { active.refreshAgain = true; return; }
    active.refreshing = refresh(active).finally(() => {
      active.refreshing = undefined;
      if (active !== runtime || closed) return;
      if (active.refreshAgain) { active.refreshAgain = false; requestRefresh(active); }
      else active.timer = setTimeout(() => requestRefresh(active), refreshMs);
    });
  }

  function stop() {
    const active = runtime;
    runtime = undefined;
    if (!active) return;
    clearTimeout(active.timer);
    for (const socket of active.sockets) socket.destroy();
    active.raw.clear();
    active.rows.clear();
    return Promise.all(active.servers.map(server => new Promise(resolve => server.close(resolve))));
  }

  async function refresh(active) {
    if (active !== runtime) return;
    active.syncedAccounts = 0;
    active.unavailableAccounts = 0;
    try {
      const before = active.generation;
      const all = await listAccounts();
      if (active !== runtime) return;
      if (active.generation !== before) { active.refreshAgain = true; return; }
      reconcile(all);
      const generation = active.generation;
      const accounts = all.filter(account => active.connectedIds.has(account.id));
      active.unavailableAccounts = active.accountIds.size - accounts.length;
      const available = new Set(accounts.map(account => account.id));
      for (const [key, row] of active.rows) if (!available.has(row.accountId)) active.rows.delete(key);
      let index = 0;
      async function worker() {
        while (active === runtime && active.generation === generation && index < accounts.length) {
          const account = accounts[index++];
          try {
            const messages = await listMessages(account.id);
            if (active !== runtime || active.generation !== generation) return;
            const present = new Set();
            for (const message of messages.sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
              const key = JSON.stringify([account.id, message.key]);
              present.add(key);
              const uid = active.rows.get(key)?.uid ?? active.nextUid++;
              active.rows.set(key, { ...message, key, uid, accountId: account.id, accountEmail: account.email });
            }
            for (const [key, row] of active.rows) {
              if (row.accountId === account.id && !present.has(key)) {
                active.rows.delete(key);
                active.raw.delete(key);
              }
            }
            active.syncedAccounts++;
          } catch {
            if (active !== runtime || active.generation !== generation) return;
            active.unavailableAccounts++;
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(accounts.length, 8) }, worker));
      if (active === runtime && active.generation === generation) active.lastSync = new Date().toISOString();
    } catch {
      active.unavailableAccounts = active.accountIds.size;
    }
  }

  async function launch(value) {
    const active = {
      sockets: new Set(), servers: [], rows: new Map(), raw: new Map(),
      selection: value, accountIds: new Set(value.accountIds), connectedIds: new Set(), generation: 0, syncedAccounts: 0, unavailableAccounts: 0, nextUid: 1
    };
    const view = {
      username, password: value.password, validity: randomInt(1, 2 ** 32),
      snapshot: () => [...active.rows.values()].sort((a, b) => a.uid - b.uid),
      nextUid: () => active.nextUid,
      async read(row) {
        if (runtime !== active || active.rows.get(row.key)?.uid !== row.uid) return null;
        const cached = active.raw.get(row.key);
        if (cached) return cached;
        const data = await readMessage(row, maxBytes);
        if (runtime !== active || active.rows.get(row.key)?.uid !== row.uid || !data) return null;
        const source = Buffer.concat([Buffer.from('X-Habibi-Account: ' + row.accountEmail.replace(/[\r\n]/g, '') + '\r\n'), data]);
        if (active.raw.size >= 16) active.raw.delete(active.raw.keys().next().value);
        active.raw.set(row.key, source);
        return source;
      }
    };
    const accept = socket => {
      if (runtime !== active || active.sockets.size > 16) { socket.destroy(); return; }
      attachClient(socket, view);
    };
    function listen(server, port) {
      server.on('connection', socket => {
        active.sockets.add(socket);
        socket.on('close', () => active.sockets.delete(socket));
      });
      server.maxConnections = 16;
      active.servers.push(server);
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
    }

    runtime = active;
    try {
      const tls = createTlsServer({ key: value.tls.key, cert: value.tls.cert, minVersion: 'TLSv1.2', handshakeTimeout: 10_000 }, accept);
      await listen(tls, tlsPort);
      active.tlsPort = tls.address().port;
      if (value.allowPlain) {
        const plain = createServer(accept);
        await listen(plain, plainPort);
        active.plainPort = plain.address().port;
      }
      if (closed) throw new Error('Bridge stopped');
      requestRefresh(active);
    } catch (err) {
      await stop();
      throw err;
    }
  }

  async function apply(value) {
    await stop();
    error = '';
    try { await launch(value); }
    catch (err) {
      error = err.code === 'EADDRINUSE' ? 'A local IMAP port is already in use.' : 'Could not start the local IMAP bridge.';
      return false;
    }
    return true;
  }

  return {
    bridgeStatus: () => serialize(async () => { await load(); if (reconcile(await listAccounts()) && runtime) requestRefresh(runtime); return status(); }),
    startBridge: input => serialize(async () => {
      await load();
      if (closed || !input || (input.excludedAccountIds !== undefined ? !validIds(input.excludedAccountIds) : !validIds(input.accountIds))) {
        error = 'Select at least one connected email account.';
        return status();
      }
      const accounts = await listAccounts(), connected = accounts.filter(account => account.connected);
      const excludedAccountIds = input.excludedAccountIds !== undefined ? [...new Set(input.excludedAccountIds)] : connected.filter(account => !input.accountIds.includes(account.id)).map(account => account.id);
      const accountIds = connected.filter(account => !excludedAccountIds.includes(account.id)).map(account => account.id);
      if (!accountIds.length) {
        error = 'Select at least one connected email account.';
        return status();
      }
      const value = {
        enabled: true, accountIds, excludedAccountIds, allowPlain: input.allowPlain === true,
        password: settings?.password ?? randomBytes(24).toString('base64url'),
        tls: (runtime && (input.allowPlain === true) === settings?.allowPlain) || Date.parse(settings?.tls?.expiresAt) > Date.now() ? settings.tls : createCertificate()
      };
      if (runtime && value.allowPlain === settings?.allowPlain) {
        await saveSettings(value); settings = value; reconcile(accounts, value); error = ''; requestRefresh(runtime); return status();
      }
      if (await apply(value)) {
        try { await saveSettings(value); }
        catch {
          await stop();
          error = 'Could not save the bridge settings securely.';
          return status();
        }
        settings = value;
      }
      return status();
    }),
    updateBridge: input => serialize(async () => {
      await load();
      if (closed || !input || Object.keys(input).some(key => key !== 'excludedAccountIds') || !validIds(input.excludedAccountIds)) throw new Error('Choose valid shared inboxes.');
      const value = { ...settings, enabled: settings?.enabled ?? false, excludedAccountIds: [...new Set(input.excludedAccountIds)] };
      value.accountIds = membership(await listAccounts(), value).map(account => account.id);
      await saveSettings(value); settings = value; error = '';
      reconcile(await listAccounts(), value);
      if (runtime) requestRefresh(runtime);
      return status();
    }),
    accountsChanged: () => {
      if (!runtime || closed) return;
      void serialize(async () => { if (runtime && reconcile(await listAccounts())) requestRefresh(runtime); }).catch(() => {});
    },
    stopBridge: () => serialize(async () => {
      await load();
      await stop();
      error = '';
      if (settings?.enabled) {
        const disabled = { ...settings, enabled: false };
        await saveSettings(disabled);
        settings = disabled;
      }
      return status();
    }),
    resumeBridge: () => serialize(async () => {
      await load();
      if (settings?.enabled && !runtime && !closed) await apply(settings);
    }),
    closeBridge: () => {
      closed = true;
      void stop();
    }
  };
}

module.exports = { createImapBridge };
