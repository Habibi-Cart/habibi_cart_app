const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, writeFile, rm, realpath } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createOutlook } = require('../desktop/outlook.cjs');
const { parseImport } = require('../desktop/email-import.cjs');
const { createSetupFixture, setupAccounts } = require('./outlook-setup-fixture.cjs');

async function setup(t, records = setupAccounts) {
  const directory = await mkdtemp(path.join(tmpdir(), 'habibi-unified-setup-'));
  const storePath = path.join(directory, 'accounts.enc');
  await writeFile(storePath, JSON.stringify(records));
  const fixture = createSetupFixture();
  const service = createOutlook({ storePath, ...fixture.options });
  t.after(async () => {
    service.closeLoginTasks();
    const target = await realpath(directory);
    assert.equal(path.dirname(target), await realpath(tmpdir()));
    assert.ok(path.basename(target).startsWith('habibi-unified-setup-'));
    await rm(target, { recursive: true, force: true });
  });
  return { service, fixture, storePath };
}

test('one saved-login setup grants deletion and sends exactly one first-connection test email', async t => {
  const { service, fixture, storePath } = await setup(t);
  const connected = await service.connect({ id: 'a', attemptId: 'setup-a' });
  assert.equal(connected.connected, true);
  assert.equal(connected.deletionAccess, 'ready');
  assert.equal(connected.testEmail.state, 'accepted');
  assert.equal(connected.outlookSetupComplete, true);
  assert.equal(connected.outlookSetupAccessReady, true);
  assert.equal(fixture.events.launches.length, 1);
  assert.equal(fixture.events.launches[0].automaticConsent, 'setup');
  assert.equal(service.loginTaskStatus('setup-a').manual, false);
  assert.equal(fixture.events.sessionsClosed, 1);
  assert.equal(fixture.events.posts.length, 1);
  assert.deepEqual(fixture.events.posts[0].message.toRecipients, [{ emailAddress: { address: 'recovery@example.test' } }]);
  assert.equal(fixture.events.posts[0].message.subject, 'Habibi Cart test email');
  assert.equal((await service.deleteMessage({ id: 'a', messageId: 'first', requestId: 'first-delete' })).status, 'moved');
  assert.equal((await service.deleteMessage({ id: 'a', messageId: 'second', requestId: 'second-delete' })).status, 'moved');
  assert.equal(fixture.events.launches.length, 1);
  const records = JSON.parse(await readFile(storePath, 'utf8'));
  assert.equal(records[0].deleteAuthorization.testSendApproved, true);
  assert.deepEqual(records[1], setupAccounts[1]);
  assert.deepEqual(records[2], setupAccounts[2]);
  assert.doesNotMatch(JSON.stringify(await service.list()), /setup-refresh|fixture-password|deleteAuthorization/);
  await service.connect({ id: 'a', attemptId: 'reconnect-a' });
  assert.equal(fixture.events.posts.length, 1);
});

test('browser close and refused or incomplete permissions leave no saved setup and release the next attempt', async t => {
  for (const mode of ['closed', 'decline', 'limited', 'wrongMailbox']) await t.test(mode, async scenario => {
    const { service, fixture, storePath } = await setup(scenario);
    fixture.settings[mode] = true;
    await assert.rejects(service.connect({ id: 'a' }));
    assert.equal(JSON.parse(await readFile(storePath, 'utf8'))[0].refreshToken, undefined);
    assert.equal(service.mailboxAuthorizationStatus(), null);
    assert.deepEqual(fixture.events.posts, []);
    fixture.settings[mode] = false;
    assert.equal((await service.connect({ id: 'a' })).testEmail.state, 'accepted');
  });
});

test('an existing read-only account upgrades with saved credentials and no second sign-in for its test email', async t => {
  const existing = setupAccounts.map(account => account.id === 'a' ? { ...account, graphId: 'graph-a', refreshToken: 'read-a' } : account);
  const { service, fixture } = await setup(t, existing);
  const result = await service.enableMessageDeletion({ id: 'a' });
  assert.equal(result.deletionAccess, 'ready');
  assert.equal(result.testEmail.state, 'accepted');
  assert.equal(fixture.events.launches.length, 1);
  assert.equal(fixture.events.posts.length, 1);
  assert.equal(fixture.events.launches[0].automaticConsent, 'setup');
  assert.equal(fixture.events.launches[0].showWindow, false);
  assert.deepEqual(fixture.events.moves, []);
});

test('a fresh app session reuses saved authorization for reading and deletion without reopening setup or resending its test', async t => {
  const { service, fixture, storePath } = await setup(t);
  await service.connect({ id: 'a', attemptId: 'initial-setup' });
  service.closeLoginTasks();
  const reopened = createOutlook({ storePath, ...fixture.options });
  t.after(() => reopened.closeLoginTasks());
  assert.equal((await reopened.inbox('a')).length, 2);
  assert.equal((await reopened.deleteMessage({ id: 'a', messageId: 'first', requestId: 'after-restart' })).status, 'moved');
  assert.equal(fixture.events.launches.length, 1, 'Only the first setup opens sign-in');
  assert.equal(fixture.events.posts.length, 1, 'The one-time test is not sent again');
  assert.ok(fixture.events.refreshes.some(scope => scope.includes('/Mail.Read')));
  assert.ok(fixture.events.refreshes.some(scope => scope.includes('/Mail.ReadWrite')));
});

test('setup sending does not lock inbox refresh and a rejected test email is reported without retrying', async t => {
  const { service, fixture } = await setup(t);
  fixture.holdSend();
  fixture.settings.sendStatus = 403;
  const pending = service.connect({ id: 'a', attemptId: 'send-failed' });
  while (!fixture.events.posts.length) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await service.inbox('b')).length, 2);
  fixture.finishSend();
  const result = await pending;
  assert.equal(result.connected, true);
  assert.equal(result.testEmail.state, 'skipped');
  assert.equal(result.outlookSetupComplete, true);
  assert.match(service.loginTaskStatus('send-failed').lastCompleted, /needs attention/);
  await service.inbox('a');
  assert.equal(fixture.events.posts.length, 1);
});

test('saved read and deletion access complete setup independently of test email outcomes', async t => {
  for (const state of ['failed', 'skipped', 'unknown', 'sending', 'absent']) await t.test(state, async scenario => {
    const records = setupAccounts.map(account => account.id !== 'a' ? account : { ...account,
      graphId: 'graph-a', refreshToken: 'read-a',
      deleteAuthorization: { graphId: 'graph-a', refreshToken: 'write-a' },
      ...(state === 'absent' ? {} : { testEmail: { attemptId: 'saved-test', state, recipient: 'recovery@example.test' } })
    });
    const { service, fixture, storePath } = await setup(scenario, records);
    const before = await readFile(storePath);
    const account = (await service.list()).find(item => item.id === 'a');
    assert.equal(account.connected, true);
    assert.equal(account.deletionAccess, 'ready');
    assert.equal(account.outlookSetupComplete, true);
    assert.equal(account.outlookSetupAccessReady, true);
    assert.deepEqual(await readFile(storePath), before);
    assert.equal(fixture.events.launches.length, 0);
    assert.equal(fixture.events.posts.length, 0);
  });
  for (const change of [{ needsSignIn: true }, { deleteAuthorization: undefined },
    { deleteAuthorization: { graphId: 'graph-a', refreshToken: 'write-a', needsSignIn: true } }]) {
    const records = setupAccounts.map(account => account.id !== 'a' ? account : { ...account,
      graphId: 'graph-a', refreshToken: 'read-a', deleteAuthorization: { graphId: 'graph-a', refreshToken: 'write-a' }, ...change
    });
    const { service } = await setup(t, records);
    assert.equal((await service.list()).find(item => item.id === 'a').outlookSetupComplete, false);
  }
});

test('new Outlook imports require credentials while legacy parser callers remain supported', () => {
  const rows = parseImport({ provider: 'outlook', useOutlookPasswords: true, requireOutlookCredentials: true,
    text: 'one@outlook.com::backup@example.test\ntwo@outlook.com:password\nthree@outlook.com:password:backup@example.test' }, []);
  assert.match(rows[0].issue, /password is required/);
  assert.match(rows[1].issue, /backup email address is required/);
  assert.equal(rows[2].issue, undefined);
  assert.equal(parseImport({ provider: 'outlook', text: 'legacy@outlook.com' }, [])[0].issue, undefined);
});

test('managed approval can be cancelled from any inbox and stale cancellation cannot stop its replacement', async t => {
  const existing = setupAccounts.map(account => account.id === 'a' ? { ...account, graphId: 'graph-a', refreshToken: 'read-a' } : account);
  const { service, fixture } = await setup(t, existing);
  fixture.holdApproval();
  const pending = service.enableMessageDeletion({ id: 'a' });
  const expires = Date.now() + 5000;
  while (!service.mailboxAuthorizationStatus()?.manual) {
    if (Date.now() > expires) throw new Error('Managed approval did not start');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const approval = service.mailboxAuthorizationStatus();
  assert.equal(approval.accountId, 'a');
  assert.equal(approval.kind, 'setup');
  assert.equal(approval.managed, true);
  assert.doesNotMatch(JSON.stringify(approval), /fixture-password|fixture-backup|setup-refresh/);
  assert.equal((await service.inbox('b')).length, 2);
  await assert.rejects(service.setProxyConnection({ ids: ['a'], connection: { mode: 'direct' } }), /Cancel the Microsoft approval/);
  assert.equal(service.cancelMailboxAuthorization({ requestId: 'stale-id' }), false);
  assert.equal(service.cancelMailboxAuthorization({ requestId: approval.requestId }), true);
  await assert.rejects(pending, /declined or cancelled/);
  assert.equal(service.mailboxAuthorizationStatus(), null);
  const retry = service.enableMessageDeletion({ id: 'a' });
  while (!service.mailboxAuthorizationStatus()?.manual) await new Promise(resolve => setTimeout(resolve, 10));
  assert.notEqual(service.mailboxAuthorizationStatus().requestId, approval.requestId);
  assert.equal(service.cancelMailboxAuthorization({ requestId: approval.requestId }), false);
  fixture.approve();
  assert.equal((await retry).testEmail.state, 'accepted');
  assert.equal(service.mailboxAuthorizationStatus(), null);
});

test('an abandoned pre-dispatch test resumes once after setup, while a missing saved password opens no browser', async t => {
  const existing = setupAccounts.map(account => account.id === 'a' ? { ...account, graphId: 'graph-a', refreshToken: 'read-a',
    testEmail: { attemptId: 'abandoned', recipient: 'recovery@example.test', state: 'authorizing' } } : account);
  const { service, fixture } = await setup(t, existing);
  assert.equal((await service.enableMessageDeletion({ id: 'a' })).testEmail.state, 'accepted');
  assert.equal(fixture.events.launches.length, 1);
  assert.equal(fixture.events.posts.length, 1);
  const noPassword = existing.map(account => account.id === 'a' ? { ...account, outlookPassword: undefined } : account);
  const other = await setup(t, noPassword);
  const result = await other.service.deleteMessage({ id: 'a', messageId: 'first', requestId: 'missing-login' });
  assert.equal(result.action, 'edit-account');
  assert.match(result.message, /No login password is saved/);
  assert.deepEqual(other.fixture.events.launches, []);
  assert.equal(other.service.mailboxAuthorizationStatus(), null);
});
