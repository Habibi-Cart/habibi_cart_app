const assert = require('node:assert/strict');
const { OutlookError } = require('../desktop/outlook.cjs');

const accounts = [
  { id: 'a', email: 'alpha@example.test', refreshToken: 'fixture-refresh-a' },
  { id: 'b', email: 'beta@example.test', provider: 'outlook' }
];
const proxies = { assignments: { b: 'fixture-proxy' }, entries: [{ id: 'fixture-proxy', server: 'http://proxy.example.test:8080' }] };

async function finishCallback(authorization, error) {
  const redirect = new URL(authorization.searchParams.get('redirect_uri'));
  redirect.searchParams.set('state', authorization.searchParams.get('state'));
  redirect.searchParams.set(error ? 'error' : 'code', error || 'synthetic-code');
  const response = await fetch(redirect);
  assert.equal(response.status, 200);
  await response.text();
}

function createSignInFixture() {
  let attempt;
  let consent;
  const reads = new Map();
  const testRequests = { authorizations: [], posts: [], tokenScopes: [] };
  const beginTestConsent = ({ scope = 'User.Read Mail.Send', tokenError, mailboxId = 'fixture-graph-b' } = {}) => {
    const opened = Promise.withResolvers();
    const submitted = Promise.withResolvers();
    const sendResult = Promise.withResolvers();
    consent = {
      opened: opened.promise, submitted: submitted.promise, finishSend: sendResult.resolve,
      open(authorization) {
        opened.resolve(authorization);
      },
      async callback(error) { await finishCallback(await opened.promise, error); },
      exchange() {
        if (tokenError) return Response.json({ error: tokenError }, { status: 400 });
        return Response.json({ access_token: 'fixture-test-mail-access', scope });
      },
      profile() { return Response.json({ id: mailboxId }); },
      async send(request, signal) {
        submitted.resolve(request);
        const cancelled = Promise.withResolvers();
        const abort = () => cancelled.reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        try {
          return new Response(null, { status: await Promise.race([sendResult.promise, cancelled.promise]) });
        } finally {
          signal.removeEventListener('abort', abort);
        }
      }
    };
    return consent;
  };
  const begin = () => {
    const opened = Promise.withResolvers();
    const browser = Promise.withResolvers();
    const tokenStarted = Promise.withResolvers();
    const token = Promise.withResolvers();
    const identityStarted = Promise.withResolvers();
    const identity = Promise.withResolvers();
    attempt = {
      opened: opened.promise, tokenStarted: tokenStarted.promise, identityStarted: identityStarted.promise,
      releaseToken: token.resolve, releaseIdentity: identity.resolve,
      failBrowser: () => browser.resolve('Synthetic Microsoft prompt stopped the task.'),
      handoff() {
        this.session.show();
        this.report({ manual: true, wait: 'Finish the synthetic owner prompt in the managed browser.' });
      },
      async open(url, onStatus) {
        this.report = onStatus;
        this.report?.({ lastCompleted: 'Backup email request sent.' });
        this.report?.({ wait: 'Waiting for the synthetic Microsoft callback…' });
        opened.resolve(new URL(url));
        const failure = await browser.promise;
        if (failure) throw new OutlookError(failure);
      },
      async callback() {
        await finishCallback(await opened.promise);
        browser.resolve();
      },
      async exchange() {
        tokenStarted.resolve();
        await token.promise;
        return Response.json({ access_token: 'fixture-access-b', refresh_token: 'fixture-refresh-b' });
      },
      async profile() {
        identityStarted.resolve();
        await identity.promise;
        return Response.json({ id: 'fixture-graph-b', mail: accounts[1].email });
      }
    };
    return attempt;
  };
  return {
    begin, beginTestConsent, testRequests,
    options: {
      completeOutlookSetup: false,
      openExternal(href) {
        const authorization = new URL(href);
        if (authorization.searchParams.get('scope').includes('/Mail.Send')) {
          testRequests.authorizations.push(authorization.href);
          return consent.open(authorization);
        }
        return attempt.open(href);
      },
      openLoginTask: ({ url, signal, onStatus, session, onSession, login }) => {
        const current = attempt;
        current.session = session ?? {
          shows: 0, closed: false,
          show() { this.shows++; },
          close() { this.closed = true; }
        };
        current.proxy = login.proxy?.server;
        onSession(current.session);
        const opened = current.open(url, onStatus);
        signal.addEventListener('abort', () => current.failBrowser(), { once: true });
        return opened;
      },
      async fetch(url, config) {
        const pathname = new URL(url).pathname;
        if (pathname.endsWith('/token')) {
          const scope = config.body.get('scope');
          testRequests.tokenScopes.push(scope);
          if (scope.includes('/Mail.Send')) {
            assert.equal(config.body.get('grant_type'), 'authorization_code');
            return consent.exchange();
          }
          if (config.body.get('grant_type') === 'authorization_code') return attempt.exchange();
          const refreshToken = config.body.get('refresh_token');
          assert.match(refreshToken, /^fixture-refresh-(a|a-rotated|b)$/);
          const account = refreshToken === 'fixture-refresh-b' ? 'b' : 'a';
          return Response.json({ access_token: `fixture-access-${account}`, expires_in: 3600,
            ...(account === 'a' && { refresh_token: 'fixture-refresh-a-rotated' }) });
        }
        if (pathname === '/v1.0/me/sendMail') {
          const request = { method: config.method, authorization: config.headers.Authorization, ...JSON.parse(config.body) };
          testRequests.posts.push(request);
          return consent.send(request, config.signal);
        }
        if (pathname === '/v1.0/me' && config.headers.Authorization === 'Bearer fixture-test-mail-access') return consent.profile();
        if (pathname === '/v1.0/me') return attempt.profile();
        assert.equal(pathname, '/v1.0/me/mailFolders/inbox/messages');
        const account = config.headers.Authorization.at(-1);
        assert.match(account, /^[ab]$/);
        const count = (reads.get(account) ?? 0) + 1;
        reads.set(account, count);
        return Response.json({ value: [{ id: `${account}-${count}`, subject: `Synthetic inbox ${account.toUpperCase()} · ${count}` }] });
      }
    }
  };
}

module.exports = { accounts, proxies, createSignInFixture };
