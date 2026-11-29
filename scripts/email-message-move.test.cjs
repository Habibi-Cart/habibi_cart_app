const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readFile, rm, rmdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createOutlook } = require('../desktop/outlook.cjs');
const { createMessageMoveFixture, moveAccounts, safeStorage, targetId } = require('./email-message-move-fixture.cjs');

async function setup(t, accounts = moveAccounts, overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-message-move-'));
  const storePath = join(directory, 'accounts.enc');
  await writeFile(storePath, JSON.stringify(accounts));
  const fixture = createMessageMoveFixture();
  const service = createOutlook({ storePath, safeStorage, ...fixture.options, ...overrides });
  t.after(async () => {
    service.closeLoginTasks();
    await rm(storePath, { force: true });
    await rmdir(directory);
  });
  return { service, fixture, storePath, restart() {
    service.closeLoginTasks();
    const reopened = createOutlook({ storePath, safeStorage, ...fixture.options });
    t.after(() => reopened.closeLoginTasks());
    return reopened;
  } };
}

const outlookTarget = { id: 'a', messageId: targetId, requestId: 'selected-outlook' };
const imapTarget = { id: 'imap', messageId: '7:11', requestId: 'selected-imap' };

test('inbox pagination and full Outlook message reading use read access without mutation or extra consent', async t => {
  const { service, fixture } = await setup(t);
  for (let i = 0; i < 30; i++) fixture.messages.push({ id: `older-${i}`, account: 'a', parentFolderId: 'inbox-a', subject: `Older ${i}` });
  const first = await service.inboxPage({ id: 'a' }); assert.equal(first.messages.length, 25); assert.ok(first.nextCursor);
  const second = await service.inboxPage({ id: 'a', cursor: first.nextCursor }); assert.equal(second.messages.length, 7); assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.messages, ...second.messages].map(m => m.id)).size, 32);
  const body = await service.readMessage({ id: 'a', messageId: targetId }); assert.match(body, /full message text beyond/); assert.doesNotMatch(body, /img|never-load|<p>/);
  assert.deepEqual(fixture.events.graphMoves, []); assert.deepEqual(fixture.events.consentScopes, []);
  await assert.rejects(service.inboxPage({ id: 'a', cursor: first.nextCursor.replace('graph.microsoft.com', 'invalid.test') }), /load this inbox page/);
  await assert.rejects(service.readMessage({ id: 'b', messageId: targetId }));
  assert.deepEqual(fixture.events.unsafe, []);
});

test('IMAP older pages use stable UID boundaries, detect UIDVALIDITY changes and keep the mailbox read-only', async () => {
  const { listImapPage } = require('../desktop/email-imap.cjs');
  let validity = '7'; const uids = Array.from({ length: 60 }, (_, i) => i + 1), opens = [];
  class Client {
    constructor() { this.mailbox = { exists: uids.length, uidValidity: validity }; }
    on() {} close() {} async connect() {}
    async mailboxOpen(path, options) { assert.equal(path, 'INBOX'); opens.push(options); }
    async search(query, options) { assert.deepEqual(options, { uid: true }); const before = Number(query.uid.split(':')[1]); return uids.filter(uid => uid <= before); }
    async fetchAll(range, query, options) {
      const selected = Array.isArray(range) ? (assert.deepEqual(options, { uid: true }), range) : uids.slice(Number(range.split(':')[0]) - 1, Number(range.split(':')[1]));
      return selected.map(uid => ({ uid, envelope: { subject: `Message ${uid}` } }));
    }
  }
  const account = moveAccounts.find(a => a.id === 'imap'), first = await listImapPage(account, null, Client);
  assert.equal(first.messages.length, 25); assert.equal(first.nextCursor.before, 36);
  uids.splice(uids.indexOf(10), 1); uids.push(61);
  const second = await listImapPage(account, first.nextCursor, Client);
  assert.equal(second.messages.length, 25); assert.ok(second.messages.every(m => Number(m.id.split(':')[1]) < 36));
  const third = await listImapPage(account, second.nextCursor, Client); assert.equal(third.messages.length, 9); assert.equal(third.nextCursor, null);
  assert.equal(new Set([...first.messages, ...second.messages, ...third.messages].map(m => m.id)).size, 59);
  validity = '8'; await assert.rejects(listImapPage(account, first.nextCursor, Client), /Inbox changed/);
  assert.ok(opens.every(o => o.readOnly === true));
});

test('Outlook moves only the immutable message, with separate consent and duplicate protection', { timeout: 10_000 }, async t => {
  const { service, fixture } = await setup(t);
  const messages = await service.inbox('a');
  assert.deepEqual(messages.map(message => message.id), [targetId, 'unrelated-a']);
  const gate = fixture.hold();
  const pending = service.deleteMessage(outlookTarget);
  await gate.started;
  const duplicate = service.deleteMessage({ ...outlookTarget, requestId: 'repeat-click' });
  assert.deepEqual((await service.inbox('b')).map(message => message.id), ['unrelated-b']);
  await assert.rejects(service.disconnectMany({ ids: ['a'], links: [] }), /move in progress/);
  gate.release();
  assert.equal((await pending).status, 'moved');
  assert.equal((await duplicate).status, 'moved');
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'moved');
  assert.deepEqual(fixture.events.graphMoves, [targetId]);
  assert.deepEqual(fixture.events.consentScopes, ['offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite']);
  assert.deepEqual((await service.inbox('a')).map(message => message.id), ['unrelated-a']);
  assert.deepEqual((await service.inbox('b')).map(message => message.id), ['unrelated-b']);
  assert.equal((await service.list()).find(account => account.id === 'a').connected, true);
});

test('legacy Outlook connections verify the consent identity against their read connection', async t => {
  const legacy = moveAccounts.map(account => {
    const { graphId, ...fields } = account;
    return fields;
  });
  const { service, fixture } = await setup(t, legacy);
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'moved');
  assert.deepEqual(fixture.events.graphMoves, [targetId]);
});

test('declined, unavailable, limited or wrong-mailbox consent leaves Outlook messages readable', async t => {
  for (const consent of ['decline', 'unavailable', 'limited', 'wrong-account']) {
    await t.test(consent, async scenario => {
      const { service, fixture } = await setup(scenario);
      fixture.settings.consent = consent;
      const result = await service.deleteMessage(outlookTarget);
      assert.equal(result.status, consent === 'decline' ? 'declined' : 'unavailable');
      assert.equal(fixture.events.graphMoves.length, 0);
      assert.deepEqual((await service.inbox('a')).map(message => message.id), [targetId, 'unrelated-a']);
    });
  }
});

test('Outlook failure retains the message and uncertainty requires fresh exact-ID verification', async t => {
  for (const mode of ['failure', 'denied', 'unknown-gone', 'unknown-present']) {
    await t.test(mode, async scenario => {
      const { service, fixture } = await setup(scenario);
      fixture.settings.graphMove = mode;
      const result = await service.deleteMessage(outlookTarget);
      assert.equal(result.status, mode.startsWith('unknown') ? 'unknown' : mode === 'denied' ? 'unavailable' : 'failed');
      if (result.status === 'unknown') {
        assert.equal(result.retryAllowed, false);
        assert.equal((await service.deleteMessage({ ...outlookTarget, requestId: 'premature-retry' })).status, 'unknown');
        assert.equal(fixture.events.graphMoves.length, 1);
        fixture.settings.omitTarget = true;
        for (let n = 0; n < 25; n++) fixture.messages.push({ id: `older-${n}`, account: 'a', parentFolderId: 'inbox-a' });
        const checked = await service.refreshMessageMove(outlookTarget);
        assert.equal(checked.messages.length, 25);
        assert.deepEqual((await service.inboxPage({ id: 'a', cursor: checked.nextCursor })).messages.map(m => m.id), ['older-24']);
        assert.equal(checked.result.status, mode === 'unknown-gone' ? 'missing' : 'failed');
        assert.equal(checked.result.retryAllowed, mode === 'unknown-present');
        assert.ok(fixture.events.probes >= 3);
        if (checked.result.retryAllowed) {
          fixture.settings.graphMove = 'success';
          assert.equal((await service.deleteMessage({ ...outlookTarget, requestId: 'confirmed-retry' })).status, 'moved');
          assert.equal(fixture.events.graphMoves.length, 2);
        }
      }
    });
  }
});

test('failed refresh keeps uncertain moves blocked', async t => {
  const { service, fixture } = await setup(t);
  fixture.settings.graphMove = 'unknown-present';
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'unknown');
  fixture.settings.refreshFails = true;
  await assert.rejects(service.refreshMessageMove(outlookTarget), /Graph|check|refresh/i);
  assert.equal((await service.deleteMessage({ ...outlookTarget, requestId: 'retry' })).retryAllowed, false);
  assert.equal(fixture.events.graphMoves.length, 1);
});

test('IMAP moves one UID to discovered Trash and forbids unsafe fallbacks', async t => {
  const { service, fixture } = await setup(t);
  assert.deepEqual((await service.inbox('imap')).map(message => message.id), ['7:12', '7:11']);
  const gate = fixture.hold();
  const pending = service.deleteMessage(imapTarget);
  await gate.started;
  const duplicate = service.deleteMessage(imapTarget);
  gate.release();
  assert.equal((await pending).status, 'moved');
  assert.equal((await duplicate).status, 'moved');
  assert.deepEqual(fixture.events.imapMoves, [{ uid: '11', destination: 'Provider/Trash' }]);
  assert.deepEqual((await service.inbox('imap')).map(message => message.id), ['7:12']);
  assert.deepEqual(fixture.events.unsafe, []);
  assert.deepEqual(fixture.events.consentScopes, []);
});

test('IMAP missing MOVE, Trash, writable access, or a stable UID prevents a move', async t => {
  for (const [name, settings, status] of [
    ['no native MOVE', { moveSupport: false }, 'unavailable'],
    ['no Trash', { trash: false }, 'unavailable'],
    ['read-only inbox', { readOnly: true }, 'unavailable'],
    ['changed UIDVALIDITY', { uidValidity: 8n }, 'missing'],
    ['blocked fallback', { imapMove: 'fallback' }, 'unavailable']
  ]) {
    await t.test(name, async scenario => {
      const { service, fixture } = await setup(scenario);
      Object.assign(fixture.settings, settings);
      assert.equal((await service.deleteMessage(imapTarget)).status, status);
      assert.equal(fixture.imapMessages.size, 2);
      assert.deepEqual(fixture.events.imapMoves, []);
      assert.deepEqual(fixture.events.unsafe, []);
    });
  }
});

test('IMAP failure and uncertain outcomes preserve unrelated messages and require refresh before retry', async t => {
  for (const imapMove of ['failure', 'unknown-gone', 'unknown-present']) {
    await t.test(imapMove, async scenario => {
      const { service, fixture } = await setup(scenario);
      fixture.settings.imapMove = imapMove;
      const result = await service.deleteMessage(imapTarget);
      assert.equal(result.status, imapMove === 'failure' ? 'failed' : 'unknown');
      assert.ok(fixture.imapMessages.has(12));
      if (result.status === 'unknown') {
        assert.equal(result.retryAllowed, false);
        const checked = await service.refreshMessageMove(imapTarget);
        assert.equal(checked.result.status, imapMove === 'unknown-gone' ? 'missing' : 'failed');
        assert.equal(checked.result.retryAllowed, imapMove === 'unknown-present');
      } else assert.ok(fixture.imapMessages.has(11));
      assert.deepEqual(fixture.events.unsafe, []);
    });
  }
});

test('removing local accounts makes no provider mutations', async t => {
  const { service, fixture } = await setup(t);
  await service.disconnectMany({ ids: ['a', 'imap'], links: [] });
  assert.equal(fixture.messages.length, 3);
  assert.equal(fixture.imapMessages.size, 2);
  assert.deepEqual(fixture.events, { consentScopes: [], graphMoves: [], imapMoves: [], opens: [], probes: 0, unsafe: [], writeRefreshes: [] });
});

test('deletion authorization survives restart, rotates privately and renews silently without changing read access', async t => {
  const { service, fixture, storePath, restart } = await setup(t);
  fixture.settings.writeExpiresIn = 1;
  fixture.settings.rotateWriteToken = true;
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'moved');
  let stored = JSON.parse(await readFile(storePath, 'utf8'));
  assert.equal(stored[0].deleteAuthorization.refreshToken, 'fixture-write-refresh-1-a');
  assert.equal(stored[0].refreshToken, moveAccounts[0].refreshToken);
  assert.equal((await service.list())[0].deletionAccess, 'ready');
  assert.doesNotMatch(JSON.stringify(await service.list()), /fixture-write|deleteAuthorization/);
  const reopened = restart();
  assert.equal((await reopened.deleteMessage({ id: 'a', messageId: 'unrelated-a', requestId: 'after-restart' })).status, 'moved');
  assert.equal(fixture.events.consentScopes.length, 1);
  assert.equal(fixture.events.writeRefreshes.length, 2);
  stored = JSON.parse(await readFile(storePath, 'utf8'));
  assert.equal(stored[0].deleteAuthorization.refreshToken, 'fixture-write-refresh-2-a');
  assert.deepEqual(stored[1], moveAccounts[1]);
  assert.deepEqual(stored[2], moveAccounts[2]);
});

test('revoked or limited deletion access requires explicit renewal and never opens a browser automatically', async t => {
  for (const mode of ['revoked', 'limited', 'wrong-account']) await t.test(mode, async scenario => {
    const { service, fixture } = await setup(scenario);
    fixture.settings.writeExpiresIn = 1;
    assert.equal((await service.deleteMessage(outlookTarget)).status, 'moved');
    fixture.settings.writeRefresh = mode;
    const input = { id: 'a', messageId: 'unrelated-a', requestId: 'expired' };
    const denied = await service.deleteMessage(input);
    assert.equal(denied.action, 'authorize-deletion');
    assert.equal((await service.list())[0].deletionAccess, 'reconnect');
    assert.equal((await service.list())[0].connected, true);
    assert.equal((await service.inbox('a')).length, 1);
    assert.equal((await service.deleteMessage({ ...input, requestId: 'no-surprise-browser' })).action, 'authorize-deletion');
    assert.equal(fixture.events.consentScopes.length, 1);
    assert.equal(fixture.events.graphMoves.length, 1);
    fixture.settings.writeRefresh = 'success';
    assert.equal((await service.enableMessageDeletion({ id: 'a' })).deletionAccess, 'ready');
    assert.equal(fixture.events.graphMoves.length, 1);
    assert.equal((await service.deleteMessage({ ...input, requestId: 'approved-again' })).status, 'moved');
    assert.equal(fixture.events.consentScopes.length, 2);
  });
});

test('temporary refresh failure keeps permission reusable, and missing offline access never saves a grant', async t => {
  const { service, fixture, storePath } = await setup(t);
  fixture.settings.noOfflineToken = true;
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'unavailable');
  assert.equal(JSON.parse(await readFile(storePath, 'utf8'))[0].deleteAuthorization, undefined);
  fixture.settings.noOfflineToken = false;
  fixture.settings.writeRefresh = 'network';
  assert.equal((await service.deleteMessage({ ...outlookTarget, requestId: 'network-failure' })).status, 'failed');
  assert.equal((await service.list())[0].deletionAccess, 'ready');
  fixture.settings.writeRefresh = 'success';
  assert.equal((await service.deleteMessage({ ...outlookTarget, requestId: 'network-recovered' })).status, 'moved');
  assert.equal(fixture.events.consentScopes.length, 2);
});

test('cancelled deletion consent saves no grant, preserves the message and allows inbox refresh', async t => {
  const { service, fixture, storePath } = await setup(t);
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  fixture.onConsent = signal => new Promise(resolve => {
    signal.addEventListener('abort', resolve, { once: true });
    started();
  });
  const pending = service.deleteMessage(outlookTarget);
  await waiting;
  assert.equal((await service.inbox('b')).length, 1);
  await assert.rejects(service.disconnectMany({ ids: ['a'], links: [] }), /move in progress/);
  assert.equal(service.cancelDeletionAuthorization({ id: 'b' }), false);
  assert.equal(service.cancelDeletionAuthorization({ id: 'a' }), true);
  assert.equal((await pending).status, 'declined');
  assert.equal(JSON.parse(await readFile(storePath, 'utf8'))[0].deleteAuthorization, undefined);
  assert.deepEqual(fixture.events.graphMoves, []);
  assert.equal((await service.inbox('a')).length, 2);
});

test('Gmail, iCloud and custom IMAP use the same recoverable move without Microsoft consent', async t => {
  for (const provider of ['gmail', 'icloud', 'custom']) await t.test(provider, async scenario => {
    const accounts = moveAccounts.map(account => account.id === 'imap' ? { ...account, provider } : account);
    const { service, fixture } = await setup(scenario, accounts);
    fixture.settings.imapAuthFails = true;
    assert.equal((await service.deleteMessage(imapTarget)).action, 'edit-account');
    fixture.settings.imapAuthFails = false;
    assert.equal((await service.deleteMessage({ ...imapTarget, requestId: 'connection-repaired' })).status, 'moved');
    assert.deepEqual(fixture.events.consentScopes, []);
    assert.deepEqual(fixture.events.unsafe, []);
  });
});

test('two messages reuse valid deletion access without another consent or token renewal', async t => {
  const { service, fixture } = await setup(t);
  assert.equal((await service.deleteMessage(outlookTarget)).status, 'moved');
  assert.equal((await service.deleteMessage({ id: 'a', messageId: 'unrelated-a', requestId: 'second-message' })).status, 'moved');
  assert.equal(fixture.events.writeRefreshes.length, 1);
  assert.equal(fixture.events.consentScopes.length, 1);
  assert.deepEqual(fixture.events.graphMoves, [targetId, 'unrelated-a']);
});

test('late consent cannot restore a removed account or overwrite another account or a newer connection', async t => {
  for (const change of ['removed', 'connection', 'other-account']) await t.test(change, async scenario => {
    const { service, fixture, storePath } = await setup(scenario);
    fixture.onConsent = async () => {
      const records = JSON.parse(await readFile(storePath, 'utf8'));
      if (change === 'removed') records.splice(0, 1);
      else if (change === 'connection') records[0].graphId = 'new-graph-identity';
      else { records[0].backupEmail = 'new-backup@example.test'; records[1].outlookPassword = 'edited-other-account'; }
      await writeFile(storePath, JSON.stringify(records));
    };
    const result = await service.deleteMessage(outlookTarget);
    const saved = JSON.parse(await readFile(storePath, 'utf8'));
    if (change === 'removed') assert.equal(saved.some(account => account.id === 'a'), false);
    else if (change === 'connection') {
      assert.equal(saved[0].graphId, 'new-graph-identity');
      assert.equal(saved[0].deleteAuthorization, undefined);
    } else {
      assert.equal(result.status, 'moved');
      assert.equal(saved[0].backupEmail, 'new-backup@example.test');
      assert.equal(saved[1].outlookPassword, 'edited-other-account');
    }
    if (change !== 'other-account') assert.deepEqual(fixture.events.graphMoves, []);
  });
});

test('cancel before the encrypted save commits leaves deletion authorization unsaved', async t => {
  let encryptionStarted;
  let release;
  const started = new Promise(resolve => { encryptionStarted = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { service, fixture, storePath } = await setup(t, moveAccounts, { safeStorage: {
    ...safeStorage,
    async encryptStringAsync(value) {
      if (value.includes('deleteAuthorization')) { encryptionStarted(); await held; }
      return Buffer.from(value);
    }
  } });
  const pending = service.deleteMessage(outlookTarget);
  await started;
  assert.equal(service.cancelDeletionAuthorization({ id: 'a' }), true);
  release();
  assert.equal((await pending).status, 'declined');
  assert.equal(JSON.parse(await readFile(storePath, 'utf8'))[0].deleteAuthorization, undefined);
  assert.deepEqual(fixture.events.graphMoves, []);
});

test('immediate cancellation stops permission before any browser opens', async t => {
  const { service, fixture } = await setup(t);
  const pending = service.deleteMessage(outlookTarget);
  assert.equal(service.cancelDeletionAuthorization({ id: 'a' }), true);
  assert.equal((await pending).status, 'declined');
  assert.deepEqual(fixture.events.consentScopes, []);
  assert.deepEqual(fixture.events.graphMoves, []);
});
