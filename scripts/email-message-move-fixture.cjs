const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

const moveAccounts = [
  { id: 'a', email: 'alpha@example.test', provider: 'outlook', graphId: 'graph-a', refreshToken: 'fixture-refresh-a' },
  { id: 'b', email: 'beta@example.test', provider: 'outlook', graphId: 'graph-b', refreshToken: 'fixture-refresh-b' },
  { id: 'imap', email: 'imap@example.test', provider: 'custom', imapReady: true, password: 'fixture-imap',
    server: { host: 'imap.example.test', port: 993, security: 'tls' } }
];
const targetId = 'stable/a+1=';
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  getSelectedStorageBackend: () => 'test',
  encryptStringAsync: async value => Buffer.from(value),
  decryptStringAsync: async value => ({ result: value.toString() })
};

function createMessageMoveFixture() {
  const settings = {
    consent: 'grant', graphMove: 'success', imapMove: 'success',
    moveSupport: true, trash: true, uidValidity: 7n, readOnly: false, refreshFails: false, omitTarget: false,
    writeRefresh: 'success', writeExpiresIn: 3600, rotateWriteToken: false, noOfflineToken: false, imapAuthFails: false
  };
  const messages = [
    { id: targetId, account: 'a', parentFolderId: 'inbox-a', subject: 'Synthetic selected message' },
    { id: 'unrelated-a', account: 'a', parentFolderId: 'inbox-a', subject: 'Synthetic unrelated message' },
    { id: 'unrelated-b', account: 'b', parentFolderId: 'inbox-b', subject: 'Synthetic other mailbox message' }
  ];
  const imapMessages = new Map([[11, 'Synthetic IMAP selected'], [12, 'Synthetic IMAP unrelated']]);
  const events = { consentScopes: [], graphMoves: [], imapMoves: [], opens: [], probes: 0, unsafe: [], writeRefreshes: [] };
  let held;
  const fixture = {
    settings, events, messages, imapMessages,
    hold() {
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      held = { started, release };
      return { started: started.promise, release: release.resolve };
    },
    async pause() {
      if (!held) return;
      const gate = held;
      held = undefined;
      gate.started.resolve();
      await gate.release.promise;
    }
  };

  class MockImap {
    constructor() {
      this.capabilities = new Set(settings.moveSupport ? ['IMAP4rev1', 'MOVE'] : ['IMAP4rev1']);
      this.mailbox = { uidValidity: settings.uidValidity, exists: imapMessages.size, readOnly: false };
    }
    on() {}
    close() {}
    async connect() {
      if (settings.imapAuthFails) throw Object.assign(new Error('Synthetic login rejected'), { authenticationFailed: true });
    }
    async list() {
      return settings.trash ? [{ path: 'Provider/Trash', specialUse: '\\Trash', flags: new Set() }] : [];
    }
    async mailboxOpen(path, options) {
      assert.equal(path, 'INBOX');
      events.opens.push(options.readOnly);
      this.mailbox.readOnly = options.readOnly || settings.readOnly;
      return this.mailbox;
    }
    async fetchOne(uid, query, options) {
      assert.equal(options.uid, true);
      return imapMessages.has(uid) ? { uid, bodyStructure: { type: 'text/plain' } } : false;
    }
    async fetchAll() {
      if (settings.refreshFails) throw new Error('Synthetic refresh failed');
      return [...imapMessages].map(([uid, subject]) => ({ uid, envelope: { subject, from: [{ address: 'sender@example.test' }] } }));
    }
    async download() { return { content: Readable.from(['Synthetic preview']) }; }
    async messageMove(uid, destination, options) {
      assert.equal(typeof uid, 'string');
      assert.match(uid, /^\d+$/);
      assert.deepEqual(options, { uid: true });
      assert.equal(destination, 'Provider/Trash');
      if (settings.imapMove === 'fallback') return this.messageCopy(uid, destination, options);
      events.imapMoves.push({ uid, destination });
      await fixture.pause();
      if (settings.imapMove === 'failure') throw Object.assign(new Error('Synthetic NO'), { responseStatus: 'NO' });
      if (settings.imapMove === 'unknown-present') return false;
      imapMessages.delete(Number(uid));
      if (settings.imapMove === 'unknown-gone') throw new Error('Synthetic lost response');
      return { path: 'INBOX', destination };
    }
    unsafe(name) { events.unsafe.push(name); throw new Error('Unsafe provider operation in fixture'); }
    async messageCopy() { return this.unsafe('COPY'); }
    async messageDelete() { return this.unsafe('EXPUNGE'); }
    async messageFlagsAdd() { return this.unsafe('STORE'); }
    async mailboxClose() { return this.unsafe('CLOSE'); }
  }

  fixture.options = {
    completeOutlookSetup: false,
    openLoginTask: undefined,
    ImapClient: MockImap,
    async openExternal(href, signal) {
      const authorization = new URL(href);
      const scope = authorization.searchParams.get('scope');
      events.consentScopes.push(scope);
      assert.equal(scope, 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite');
      if (fixture.onConsent) await fixture.onConsent(signal);
      if (signal.aborted) return;
      const id = authorization.searchParams.get('login_hint') === 'beta@example.test' ? 'b' : 'a';
      const redirect = new URL(authorization.searchParams.get('redirect_uri'));
      redirect.searchParams.set('state', authorization.searchParams.get('state'));
      redirect.searchParams.set(settings.consent === 'decline' ? 'error' : 'code',
        settings.consent === 'decline' ? 'access_denied' : `fixture-code-${id}`);
      const response = await fetch(redirect);
      assert.equal(response.status, 200);
      await response.text();
    },
    async fetch(href, config) {
      const url = new URL(href);
      if (url.pathname.endsWith('/token')) {
        if (config.body.get('grant_type') === 'refresh_token') {
          const refresh = config.body.get('refresh_token');
          const id = refresh.at(-1);
          assert.ok(['a', 'b'].includes(id));
          if (refresh.startsWith('fixture-write-refresh-')) {
            assert.equal(config.body.get('scope'), 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite');
            events.writeRefreshes.push(refresh);
            if (settings.writeRefresh === 'revoked') return Response.json({ error: 'invalid_grant' }, { status: 400 });
            if (settings.writeRefresh === 'network') throw new Error('Synthetic temporary network failure');
            return Response.json({ access_token: `fixture-write-${id}`, expires_in: settings.writeExpiresIn,
              scope: settings.writeRefresh === 'limited' ? 'User.Read' : 'User.Read Mail.ReadWrite',
              ...(settings.rotateWriteToken && { refresh_token: `fixture-write-refresh-${events.writeRefreshes.length}-${id}` }) });
          }
          return Response.json({ access_token: `fixture-read-${id}`, expires_in: 3600 });
        }
        if (settings.consent === 'unavailable') return Response.json({ error: 'invalid_scope' }, { status: 400 });
        return Response.json({
          access_token: `fixture-write-${config.body.get('code').at(-1)}`,
          ...(!settings.noOfflineToken && { refresh_token: `fixture-write-refresh-${config.body.get('code').at(-1)}` }),
          expires_in: settings.writeExpiresIn,
          scope: settings.consent === 'limited' ? 'User.Read Mail.Read' : 'User.Read Mail.ReadWrite'
        });
      }
      const token = config.headers.Authorization;
      if (url.pathname === '/v1.0/me') {
        if (token.startsWith('Bearer fixture-read-')) return Response.json({ id: `graph-${token.at(-1)}` });
        assert.match(token, /^Bearer fixture-write-[ab]$/);
        return Response.json({ id: settings.consent === 'wrong-account' || settings.writeRefresh === 'wrong-account' ? 'graph-wrong' : `graph-${token.at(-1)}` });
      }
      if (url.pathname.endsWith('/move')) {
        assert.equal(config.method, 'POST');
        assert.match(token, /^Bearer fixture-write-[ab]$/);
        assert.equal(config.headers.Prefer, 'IdType="ImmutableId"');
        assert.deepEqual(JSON.parse(config.body), { destinationId: 'deleteditems' });
        const prefix = '/v1.0/me/mailFolders/inbox/messages/';
        assert.ok(url.pathname.startsWith(prefix));
        const id = decodeURIComponent(url.pathname.slice(prefix.length, -'/move'.length));
        events.graphMoves.push(id);
        await fixture.pause();
        if (settings.graphMove === 'failure') return new Response(null, { status: 400 });
        if (settings.graphMove === 'denied') return new Response(null, { status: 403 });
        if (settings.graphMove === 'unknown-present') throw new Error('Synthetic lost response');
        messages.find(message => message.id === id).parentFolderId = 'deleteditems-a';
        if (settings.graphMove === 'unknown-gone') throw new Error('Synthetic lost response');
        return Response.json({ id }, { status: 201 });
      }
      if (url.pathname === '/v1.0/me/mailFolders/inbox') {
        const id = token.at(-1);
        return Response.json({ id: `inbox-${id}` });
      }
      if (url.pathname.startsWith('/v1.0/me/messages/')) {
        events.probes++;
        if (settings.refreshFails) throw new Error('Synthetic probe failed');
        assert.equal(config.headers.Prefer, 'IdType="ImmutableId"');
        const id = decodeURIComponent(url.pathname.slice('/v1.0/me/messages/'.length));
        const message = messages.find(item => item.id === id && item.account === token.at(-1));
        return message ? Response.json(message) : new Response(null, { status: 404 });
      }
      if (url.pathname.startsWith('/v1.0/me/mailFolders/inbox/messages/')) {
        assert.ok(!config.method || config.method === 'GET');
        assert.match(config.headers.Prefer, /IdType="ImmutableId"/);
        const id = decodeURIComponent(url.pathname.slice('/v1.0/me/mailFolders/inbox/messages/'.length));
        const message = messages.find(m => m.id === id && m.account === token.at(-1) && m.parentFolderId === `inbox-${m.account}`);
        return message ? Response.json({ id, body: { contentType: 'html', content: '<p>Synthetic full message text beyond the preview.</p><img src="https://invalid.test/never-load.png">' } }) : new Response(null, { status: 404 });
      }
      assert.equal(url.pathname, '/v1.0/me/mailFolders/inbox/messages');
      assert.equal(config.headers.Prefer, 'IdType="ImmutableId"');
      if (settings.refreshFails) throw new Error('Synthetic refresh failed');
      const values = messages.filter(message =>
        message.account === token.at(-1) && message.parentFolderId === `inbox-${message.account}` &&
        !(settings.omitTarget && message.id === targetId));
      const skip = Number(url.searchParams.get('$skip') || 0);
      const next = new URL(url); next.searchParams.set('$skip', String(skip + 25));
      return Response.json({ value: values.slice(skip, skip + 25), ...(values.length > skip + 25 && { '@odata.nextLink': next.href }) });
    }
  };
  return fixture;
}

module.exports = { createMessageMoveFixture, moveAccounts, safeStorage, targetId };
