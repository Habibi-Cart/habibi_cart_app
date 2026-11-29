const assert = require('node:assert/strict');
const { safeStorage } = require('./email-message-move-fixture.cjs');
const setupAccounts = [
  { id: 'a', provider: 'outlook', email: 'alpha@outlook.com', outlookPassword: 'fixture-password',
    backupEmail: 'recovery@example.test', backupAccountId: 'backup' },
  { id: 'b', provider: 'outlook', email: 'beta@outlook.com', graphId: 'graph-b', refreshToken: 'read-b' },
  { id: 'backup', provider: 'icloud', email: 'fixture@icloud.com', password: 'fixture-backup', imapReady: true,
    server: { host: 'imap.example.test', port: 993, security: 'tls' } }
];

function createSetupFixture() {
  const events = { launches: [], posts: [], moves: [], sessionsClosed: 0, refreshes: [] };
  const settings = { closed: false, decline: false, limited: false, wrongMailbox: false, sendStatus: 202 };
  const messages = new Set(['first', 'second']);
  const approval = Promise.withResolvers();
  const submission = Promise.withResolvers();
  let approvalHeld = false, sendHeld = false;
  class MockImap {
    mailbox = { exists: 0 };
    on() {} close() {} async connect() {} async mailboxOpen() {}
  }
  const fixture = { events, settings, messages,
    holdApproval() { approvalHeld = true; }, approve() { approval.resolve(); },
    holdSend() { sendHeld = true; }, finishSend() { submission.resolve(); }
  };
  fixture.options = {
    completeOutlookSetup: true, safeStorage, ImapClient: MockImap,
    async openExternal() { throw new Error('Setup must use the managed saved login.'); },
    async openLoginTask({ url, login, signal, onSession, onStatus }) {
      assert.equal(login.email, 'alpha@outlook.com');
      assert.equal(login.password, 'fixture-password');
      assert.equal(login.backupEmail, 'recovery@example.test');
      assert.equal(login.backup.password, 'fixture-backup');
      assert.equal(login.manualConsent, undefined);
      assert.equal(login.automaticConsent, 'setup');
      const authorization = new URL(url);
      assert.equal(authorization.searchParams.get('scope'),
        'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send');
      events.launches.push({ url, proxy: login.proxy, showWindow: login.showWindow, automaticConsent: login.automaticConsent });
      const session = { closed: false, close() { if (!this.closed) events.sessionsClosed++; this.closed = true; }, show() {} };
      onSession(session);
      onStatus({ lastCompleted: 'Saved login completed.', wait: approvalHeld
        ? 'Microsoft needs account verification. Complete it in the managed browser.'
        : 'Approving Habibi Cart’s Outlook permissions…', manual: approvalHeld });
      if (approvalHeld) await Promise.race([approval.promise, new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))]);
      if (signal.aborted) return;
      onStatus({ wait: 'Approving Habibi Cart’s Outlook permissions…', manual: false });
      if (settings.closed) { session.close(); throw new Error('The managed approval window was closed.'); }
      const redirect = new URL(authorization.searchParams.get('redirect_uri'));
      redirect.searchParams.set('state', authorization.searchParams.get('state'));
      redirect.searchParams.set(settings.decline ? 'error' : 'code', settings.decline ? 'access_denied' : 'fixture-code');
      const result = await fetch(redirect);
      assert.equal(result.status, 200);
      await result.text();
    },
    async fetch(href, config) {
      const url = new URL(href);
      if (url.pathname.endsWith('/token')) {
        if (config.body.get('grant_type') === 'refresh_token') events.refreshes.push(config.body.get('scope'));
        const id = config.body.get('refresh_token')?.endsWith('b') ? 'b' : 'a';
        return Response.json({ access_token: `fixture-access-${id}`, refresh_token: `setup-refresh-${id}`, expires_in: 3600,
          scope: settings.limited ? 'User.Read Mail.Read' : 'User.Read Mail.Read Mail.ReadWrite Mail.Send' });
      }
      const id = config.headers.Authorization.at(-1);
      if (url.pathname === '/v1.0/me') return Response.json({ id: settings.wrongMailbox ? 'wrong-mailbox' : `graph-${id}`,
        mail: settings.wrongMailbox ? 'other@outlook.com' : id === 'a' ? 'alpha@outlook.com' : 'beta@outlook.com' });
      if (url.pathname === '/v1.0/me/sendMail') {
        events.posts.push(JSON.parse(config.body));
        if (sendHeld) await submission.promise;
        return new Response(null, { status: settings.sendStatus });
      }
      if (url.pathname === '/v1.0/me/mailFolders/inbox') return Response.json({ id: `inbox-${id}` });
      if (url.pathname.startsWith('/v1.0/me/messages/')) {
        const messageId = decodeURIComponent(url.pathname.split('/').at(-1));
        return messages.has(messageId) ? Response.json({ id: messageId, parentFolderId: 'inbox-a' }) : new Response(null, { status: 404 });
      }
      if (url.pathname.endsWith('/move')) {
        const messageId = decodeURIComponent(url.pathname.split('/').at(-2));
        assert.equal(config.method, 'POST');
        assert.deepEqual(JSON.parse(config.body), { destinationId: 'deleteditems' });
        messages.delete(messageId); events.moves.push(messageId);
        return Response.json({ id: messageId }, { status: 201 });
      }
      assert.equal(url.pathname, '/v1.0/me/mailFolders/inbox/messages');
      return Response.json({ value: [...messages].map(messageId => ({ id: messageId, subject: `Synthetic ${messageId}` })) });
    }
  };
  return fixture;
}
module.exports = { createSetupFixture, setupAccounts };
