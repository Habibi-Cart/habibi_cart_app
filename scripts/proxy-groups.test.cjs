const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, writeFile, rm, realpath, readdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createOutlook } = require('../desktop/outlook.cjs');
const { createSignInFixture, accounts } = require('./email-sign-in-fixture.cjs');

const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  getSelectedStorageBackend: () => 'test',
  encryptStringAsync: async value => Buffer.from('fixture-encrypted:' + value),
  decryptStringAsync: async value => ({ result: value.toString().slice('fixture-encrypted:'.length) })
};
const legacyProxies = count => ({ entries: Array.from({ length: count }, (_, i) => ({
  id: `proxy-${i}`, server: `http://proxy-${i}.example.test:8080`, username: `fixture-user-${i}`, password: `fixture-secret-${i}`
})), assignments: { b: 'proxy-0', orphan: 'proxy-2' } });
async function setup(t, seed = legacyProxies(3), options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'habibi-proxy-groups-'));
  const storePath = path.join(directory, 'accounts.enc');
  const proxyPath = path.join(directory, 'email-proxies.enc');
  const write = async (file, value) => writeFile(file, await safeStorage.encryptStringAsync(JSON.stringify(value)));
  const read = async file => JSON.parse((await safeStorage.decryptStringAsync(await readFile(file))).result);
  await write(storePath, accounts);
  if (seed) await write(proxyPath, seed);
  const fixture = createSignInFixture();
  const services = [];
  const make = (extra = {}) => { const service = createOutlook({ storePath, safeStorage, ...fixture.options, ...options, ...extra }); services.push(service); return service; };
  t.after(async () => {
    services.forEach(service => service.closeLoginTasks());
    const target = await realpath(directory);
    assert.equal(path.dirname(target), await realpath(tmpdir()));
    assert.ok(path.basename(target).startsWith('habibi-proxy-groups-'));
    await rm(target, { recursive: true, force: true });
  });
  return { service: make(), make, fixture, proxyPath, storePath, directory, saved: () => read(proxyPath) };
}
async function stopped(service, fixture, id = 'b', attemptId = 'fixture-attempt') {
  const attempt = fixture.begin();
  const pending = assert.rejects(service.connect({ id, attemptId }), /Synthetic Microsoft prompt/);
  await attempt.opened;
  attempt.failBrowser();
  await pending;
  return attempt;
}

test('atomic migration preserves 307 exact proxy records, credentials, assignments and account bytes across repeated startup', async t => {
  const seed = legacyProxies(307);
  const { service, make, saved, proxyPath, storePath, directory } = await setup(t, seed);
  const originalAccounts = await readFile(storePath);
  const view = await service.listProxies();
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].name, 'TB Deleted');
  assert.equal(view.groups[0].count, 307);
  const after = await saved();
  assert.deepEqual(after.entries.map(({ groupId, ...entry }) => entry), seed.entries);
  assert.deepEqual(after.assignments, seed.assignments);
  assert.ok(after.entries.every(entry => entry.groupId === view.groups[0].id));
  assert.deepEqual(await readFile(storePath), originalAccounts);
  assert.doesNotMatch(JSON.stringify(view), /fixture-secret|fixture-user/);
  const committed = await readFile(proxyPath);
  for (let i = 0; i < 3; i++) assert.deepEqual(await make().listProxies(), view);
  assert.deepEqual(await readFile(proxyPath), committed);
  assert.deepEqual((await readdir(directory)).sort(), ['accounts.enc', 'email-proxies.enc']);
  const assigned = (await service.list()).find(account => account.id === 'b');
  assert.deepEqual(assigned.proxyConnection, { mode: 'group', groupId: view.groups[0].id });
  await service.renameProxyGroup({ id: view.groups[0].id, name: 'Ordinary group' });
  assert.equal((await make().listProxies()).groups[0].name, 'Ordinary group');
});

test('failed encrypted migration never replaces the source file and can be retried', async t => {
  const { make, service, proxyPath, directory } = await setup(t);
  const original = await readFile(proxyPath);
  const blocked = make({ safeStorage: { ...safeStorage, encryptStringAsync: async () => { throw new Error('fixture encryption unavailable'); } } });
  await assert.rejects(blocked.listProxies(), /fixture encryption/);
  assert.deepEqual(await readFile(proxyPath), original);
  assert.equal((await readdir(directory)).some(file => file.endsWith('.tmp')), false);
  assert.equal((await service.listProxies()).groups[0].count, 3);
});

test('group names, imports, selected moves and group-only removal preserve sticky assignment IDs', async t => {
  const { service, make, saved } = await setup(t);
  const original = await service.listProxies();
  const oldGroup = original.groups[0].id;
  const created = await service.createProxyGroup('Pilot');
  const pilot = created.groups.find(group => group.name === 'Pilot').id;
  await assert.rejects(service.createProxyGroup(' pilot '), /already exists/);
  await assert.rejects(service.renameProxyGroup({ id: pilot, name: 'TB Deleted' }), /already exists/);
  const imported = await service.importProxies({ groupId: pilot,
    text: 'pilot.example.test:8080:fixture:password\nnot a proxy\nproxy-0.example.test:8080:fixture-user-0:other\npilot.example.test:8080:fixture:password' });
  // Same proxy is allowed in a different group (line 3), while identical duplicates inside the same group (line 4) are skipped.
  assert.equal(imported.added, 2);
  assert.deepEqual(imported.issues.map(issue => issue.line), [2, 4]);
  assert.doesNotMatch(JSON.stringify(imported), /password|fixture-user/);
  await assert.rejects(service.importProxies({ text: 'safe.example.test:8080', groupId: 'removed-group' }), /saved proxy group/);
  const moved = await service.moveProxies({ ids: ['proxy-0', 'proxy-1'], groupId: pilot });
  assert.equal(moved.groups.find(group => group.id === pilot).count, 4);
  assert.equal((await saved()).assignments.b, 'proxy-0');
  assert.equal((await make().list()).find(account => account.id === 'b').proxyConnection.groupId, pilot);
  const deleted = await service.deleteProxyGroup({ id: pilot, moveTo: oldGroup, revision: moved.revision });
  assert.equal(deleted.groups.length, 1);
  assert.equal(deleted.proxies.length, 5);
  assert.equal((await saved()).assignments.b, 'proxy-0');
  assert.equal((await service.list()).find(account => account.id === 'b').proxyConnection.groupId, oldGroup);
});

test('Direct defaults, group assignments, fresh requests, retained retries, Reset and next-proxy rotation', async t => {
  const { service, make, fixture, saved } = await setup(t);
  const group = (await service.listProxies()).groups[0].id;
  const { accounts: imported } = await service.importAccounts({ provider: 'outlook', single: { email: 'new@outlook.com', password: '' } });
  const added = imported.find(account => account.email === 'new@outlook.com');
  assert.equal(added.proxyConnection.mode, 'direct');
  const direct = await stopped(service, fixture, added.id, 'direct');
  assert.equal(direct.proxy, undefined);
  await service.setProxyConnection({ ids: [added.id], connection: { mode: 'group', groupId: group } });
  assert.equal(direct.session.closed, true);
  const first = await stopped(service, fixture, added.id, 'first');
  const retry = await stopped(service, fixture, added.id, 'retry');
  assert.equal(first.proxy, retry.proxy);
  assert.equal(first.session, retry.session);
  assert.notEqual((await first.opened).searchParams.get('state'), (await retry.opened).searchParams.get('state'));
  const assigned = (await saved()).assignments[added.id];
  service.resetLoginTask(added.id);
  assert.equal(retry.session.closed, true);
  assert.equal((await saved()).assignments[added.id], assigned);
  const reset = await stopped(service, fixture, added.id, 'reset');
  assert.equal(reset.proxy, first.proxy);
  await service.rotateProxies({ ids: [added.id] });
  assert.equal(reset.session.closed, true);
  const rotated = await stopped(service, fixture, added.id, 'rotated');
  assert.notEqual(rotated.proxy, first.proxy);
  await assert.rejects(service.connect({ id: added.id, chooseAccount: true }), /regular browser cannot enforce/);
  await service.setProxyConnection({ ids: [added.id], connection: { mode: 'direct' } });
  assert.equal(rotated.session.closed, true);
  assert.equal((await saved()).assignments[added.id], undefined);
  assert.equal((await make().list()).find(account => account.id === added.id).proxyConnection.mode, 'direct');
  assert.equal((await saved()).assignments.b, 'proxy-0', 'unrelated assignment unchanged');
});

test('bulk choices save per row and reject stale groups and non-Outlook choices atomically', async t => {
  const { service, make } = await setup(t);
  const group = (await service.listProxies()).groups[0].id;
  const request = { provider: 'outlook', text: 'one@outlook.com\ntwo@outlook.com\nthree@outlook.com',
    proxyConnections: { 1: { mode: 'group', groupId: group }, 2: { mode: 'direct' }, 3: { mode: 'group', groupId: group } } };
  const rejected = await service.importAccounts({ ...request, proxyConnections: { ...request.proxyConnections, 3: { mode: 'group', groupId: 'removed' } } });
  assert.equal(rejected.added, 0);
  assert.match(rejected.rows[2].proxyIssue, /unavailable/);
  assert.equal((await service.importAccounts(request)).added, 3);
  const reopened = await make().list();
  assert.equal(reopened.find(account => account.email === 'one@outlook.com').proxyConnection.groupId, group);
  assert.equal(reopened.find(account => account.email === 'two@outlook.com').proxyConnection.mode, 'direct');
  const imap = await service.importAccounts({ provider: 'gmail', single: { email: 'fixture@gmail.com', password: 'fixture' } });
  const gmail = imap.accounts.find(account => account.provider === 'gmail');
  await assert.rejects(service.setProxyConnection({ ids: ['b', gmail.id], connection: { mode: 'direct' } }), /only to Outlook/);
  assert.equal((await service.list()).find(account => account.id === 'b').proxyConnection.groupId, group);
});

test('rotation distributes new assignments within the chosen group without duplicate picks on a round', async t => {
  const { service, fixture, saved } = await setup(t);
  const group = (await service.listProxies()).groups[0].id;
  const added = await service.importAccounts({ provider: 'outlook', text: 'one@outlook.com\ntwo@outlook.com\nthree@outlook.com',
    proxyConnections: Object.fromEntries([1, 2, 3].map(line => [line, { mode: 'group', groupId: group }])) });
  const rows = added.accounts.filter(account => ['one@outlook.com', 'two@outlook.com', 'three@outlook.com'].includes(account.email));
  for (const row of rows) await stopped(service, fixture, row.id, row.id);
  const assignments = (await saved()).assignments;
  assert.equal(new Set(rows.map(row => assignments[row.id])).size, 3);
});

test('empty groups, missing proxies, deleted groups and proxy failures never fall back to Direct', async t => {
  const { service, make, fixture } = await setup(t);
  const initial = await service.listProxies();
  const empty = (await service.createProxyGroup('Empty')).groups.find(group => group.name === 'Empty').id;
  await service.setProxyConnection({ ids: ['b'], connection: { mode: 'group', groupId: empty } });
  await assert.rejects(service.connect({ id: 'b' }), /group is empty/);
  await assert.rejects(service.rotateProxy('b'), /group is empty/);
  await service.setProxyConnection({ ids: ['b'], connection: { mode: 'group', groupId: initial.groups[0].id } });
  await stopped(service, fixture);
  const current = await service.listProxies();
  const assigned = current.proxies.find(proxy => proxy.accounts.some(account => account.id === 'b'));
  await service.removeProxies({ ids: [assigned.id], revision: current.revision });
  // Auto-recovers to a remaining proxy in the group instead of forcing manual rotation.
  const recovered = await stopped(service, fixture);
  assert.notEqual(recovered.proxy, assigned.server);
  const triedServers = [];
  const failing = make({ openLoginTask: async ({ login }) => {
    triedServers.push(login.proxy?.server);
    throw new Error('net::ERR_PROXY_CONNECTION_FAILED');
  } });
  await assert.rejects(failing.connect({ id: 'b' }), /assigned proxy connection failed after 2 attempts.*ERR_PROXY_CONNECTION_FAILED.*Direct connection was not used/);
  assert.equal(triedServers.length, 2, 'Should try both remaining distinct proxies in the group and never go Direct');
  assert.ok(triedServers.every(Boolean));
  const group = initial.groups[0].id;
  await service.deleteProxyGroup({ id: group, removeProxies: true });
  assert.equal((await make().listProxies()).groups.some(item => item.id === group), false);
  await assert.rejects(service.connect({ id: 'b' }), /group is unavailable/);
});

test('Inbox Connect rotates up to 3 proxies on tunnel failure, rolls back dead assignments, preserves preferred creation IP, and never locks out a single gateway', async t => {
  const { make, saved } = await setup(t, legacyProxies(4));
  const baseService = make();
  const groupId = (await baseService.listProxies()).groups[0].id;

  // 1. Create -> Connect IP continuity via preferredProxies
  const imported = await baseService.importAccounts({
    provider: 'outlook',
    single: { email: 'created@outlook.com', password: 'pw', backupEmail: 'b@example.test' },
    proxyConnections: { 1: { mode: 'group', groupId } },
    preferredProxies: { 1: 'proxy-2.example.test:8080:fixture-user-2:fixture-secret-2' }
  });
  const createdAcc = imported.accounts.find(a => a.email === 'created@outlook.com');
  assert.equal((await saved()).assignments[createdAcc.id], 'proxy-2');

  // 2. 3-attempt failover: proxy-2 and proxy-3 fail with tunnel error -> 3rd attempt succeeds and updates sticky assignment!
  const attempted = [];
  const failoverService = make({
    openLoginTask: async ({ login }) => {
      attempted.push(login.proxy?.server);
      if (attempted.length < 3) {
        const err = new Error('The proxy picked for this task could not reach Microsoft (ERR_TUNNEL_CONNECTION_FAILED).');
        err.code = 'PROXY_CONNECTION_FAILED';
        err.proxyErrorCode = 'ERR_TUNNEL_CONNECTION_FAILED';
        throw err;
      }
      throw new Error('Synthetic Microsoft prompt after proxy succeeded');
    }
  });
  await assert.rejects(failoverService.connect({ id: createdAcc.id }), /Synthetic Microsoft prompt/);
  assert.equal(attempted.length, 3);
  assert.equal(attempted[0], 'http://proxy-2.example.test:8080', 'Starts with preferred creation proxy');
  assert.equal(new Set(attempted).size, 3, 'Each retry rotates to a distinct proxy');
  const workingServer = attempted[2];
  const workingId = (await baseService.listProxies()).proxies.find(p => p.server === workingServer).id;
  assert.equal((await saved()).assignments[createdAcc.id], workingId, 'Persists the working 3rd proxy, not the dead 1st proxy');

  // 3. Total failure across all 3 attempts rolls back assignment so the account is not stuck on a dead proxy.
  const allDeadAttempts = [];
  const allDeadService = make({
    openLoginTask: async ({ login }) => {
      allDeadAttempts.push(login.proxy?.server);
      throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED');
    }
  });
  await assert.rejects(
    allDeadService.connect({ id: createdAcc.id }),
    /assigned proxy connection failed after 3 attempts.*ERR_TUNNEL_CONNECTION_FAILED.*Direct connection was not used/
  );
  assert.equal(allDeadAttempts.length, 3);
  assert.equal((await saved()).assignments[createdAcc.id], undefined, 'Dead assignment is rolled back');

  // 4. Single-entry rotating residential gateway group is never locked out after a transient failure.
  const resiGroup = (await baseService.createProxyGroup('Resi Gateway')).groups.find(g => g.name === 'Resi Gateway').id;
  await baseService.importProxies({ groupId: resiGroup, text: 'gateway.example.test:5555:resiuser:resipass' });
  await baseService.setProxyConnection({ ids: [createdAcc.id], connection: { mode: 'group', groupId: resiGroup } });
  let gatewayCalls = 0;
  const gatewayService = make({
    openLoginTask: async ({ login }) => {
      gatewayCalls++;
      assert.equal(login.proxy?.server, 'http://gateway.example.test:5555');
      if (gatewayCalls === 1) throw new Error('net::ERR_PROXY_CONNECTION_FAILED');
      throw new Error('Gateway recovered on next connect');
    }
  });
  await assert.rejects(gatewayService.connect({ id: createdAcc.id }), /gateway\.example\.test:5555: ERR_PROXY_CONNECTION_FAILED/);
  await assert.rejects(gatewayService.connect({ id: createdAcc.id }), /Gateway recovered on next connect/);
  assert.equal(gatewayCalls, 2);
});

test('running tasks reject proxy changes and removal while another account remains editable; cancellation cannot save', async t => {
  const { service, fixture, saved } = await setup(t);
  const initial = await service.listProxies();
  const attempt = fixture.begin();
  const pending = service.connect({ id: 'b', attemptId: 'running' });
  const stoppedResult = assert.rejects(pending, /sign-in was stopped/);
  await attempt.opened;
  const before = await saved();
  const group = initial.groups[0].id;
  const operations = [
    () => service.setProxyConnection({ ids: ['b'], connection: { mode: 'direct' } }),
    () => service.rotateProxies({ ids: ['b'] }),
    () => service.removeProxy('proxy-0'),
    () => service.moveProxies({ ids: ['proxy-0'], groupId: group }),
    () => service.deleteProxyGroup({ id: group, removeProxies: true })
  ];
  for (const operation of operations) await assert.rejects(operation(), /Stop/);
  assert.throws(() => service.resetLoginTask('b'), /Stop/);
  assert.deepEqual(await saved(), before);
  await service.setProxyConnection({ ids: ['a'], connection: { mode: 'direct' } });
  assert.equal((await service.inbox('a'))[0].id, 'a-1');
  await attempt.callback();
  await attempt.tokenStarted;
  service.cancelConnect({ attemptId: 'running' });
  attempt.releaseToken(); attempt.releaseIdentity();
  await stoppedResult;
  assert.equal((await service.list()).find(account => account.id === 'b').connected, false);
});

test('stale destructive reviews cannot remove newly affected assignments or imported accounts', async t => {
  const { service } = await setup(t);
  const view = await service.listProxies();
  await service.importAccounts({ provider: 'outlook', single: { email: 'later@outlook.com', password: '' },
    proxyConnections: { 1: { mode: 'group', groupId: view.groups[0].id } } });
  await assert.rejects(service.deleteProxyGroup({ id: view.groups[0].id, removeProxies: true, revision: view.revision }), /Review the updated/);
  await assert.rejects(service.removeProxies({ ids: ['proxy-0'], revision: view.revision }), /Review the updated/);
  assert.equal((await service.listProxies()).proxies.length, 3);
});


test('unidentified regular-browser sign-in must stop before changing account connection choices', async t => {
  const opened = Promise.withResolvers();
  const { service } = await setup(t, legacyProxies(3), { openExternal: async url => { opened.resolve(url); } });
  const pending = assert.rejects(service.connect({ attemptId: 'unidentified' }), /sign-in was stopped/);
  await opened.promise;
  await assert.rejects(service.setProxyConnection({ ids: ['b'], connection: { mode: 'direct' } }), /Stop the running/);
  service.cancelConnect({ attemptId: 'unidentified' });
  await pending;
});


test('ungrouped records added by an older app are migrated once without disturbing existing renamed groups', async t => {
  const { service, make, saved, proxyPath } = await setup(t);
  const original = await service.listProxies();
  await service.renameProxyGroup({ id: original.groups[0].id, name: 'Renamed ordinary group' });
  const legacyWrite = await saved();
  legacyWrite.entries.push({ id: 'legacy-addition', server: 'http://new.example.test:8080', username: 'fixture', password: 'fixture' });
  await writeFile(proxyPath, await safeStorage.encryptStringAsync(JSON.stringify(legacyWrite)));
  const migrated = await make().listProxies();
  assert.equal(migrated.groups.find(group => group.name === 'Renamed ordinary group').count, 3);
  assert.equal(migrated.groups.find(group => group.name === 'TB Deleted').count, 1);
  const records = (await saved()).entries;
  assert.deepEqual(records.slice(0, 3), legacyWrite.entries.slice(0, 3));
  assert.equal(records.at(-1).id, 'legacy-addition');
  assert.deepEqual(await make().listProxies(), migrated);
});

test('password-aware dedup allows rotating residential siblings, preserves https/socks5 schemes, supports copy/export/edit/bulk-edit, and surfaces broken references', async t => {
  let copiedText = '';
  let exportedText = '';
  const { service } = await setup(t, legacyProxies(1), {
    copyToClipboard: text => { copiedText = text; },
    saveProxyExport: async text => { exportedText = text; return true; }
  });
  const initial = await service.listProxies();
  const groupId = initial.groups[0].id;
  // Rotating residential siblings (same host/port/user, different password) both import; exact dup skipped; https/socks5 preserved
  const res = await service.importProxies({
    groupId,
    text: [
      'res.example.test:8000:user:session-1',
      'res.example.test:8000:user:session-2',
      'res.example.test:8000:user:session-1',
      'https://u:p@secure.example.test:443',
      'socks5://socks.example.test:1080'
    ].join('\n')
  });
  assert.equal(res.added, 4);
  assert.deepEqual(res.issues.map(i => i.line), [3]);
  const lines = await service.getGroupProxyLines(groupId);
  assert.ok(lines.includes('res.example.test:8000:user:session-1'));
  assert.ok(lines.includes('res.example.test:8000:user:session-2'));
  assert.ok(lines.includes('https://u:p@secure.example.test:443'), 'https scheme must be preserved');
  assert.ok(lines.includes('socks5://socks.example.test:1080'), 'socks5 scheme must be preserved');

  // Copy & Export keep credentials out of listProxies() while writing full lines
  const copyRes = await service.copyProxies({ groupId });
  assert.equal(copyRes.count, 5);
  assert.match(copiedText, /https:\/\/u:p@secure\.example\.test:443/);
  const exportRes = await service.exportProxies({ groupId });
  assert.equal(exportRes.cancelled, false);
  assert.equal(exportRes.count, 5);
  assert.match(exportedText, /socks5:\/\/socks\.example\.test:1080/);

  // Edit single proxy & bulk update protocol/auth
  const target = res.proxies.find(p => p.server === 'http://res.example.test:8000');
  const editable = await service.getProxyForEdit({ id: target.id });
  assert.match(editable.line, /^res\.example\.test:8000:user:session-/);
  const edited = await service.updateProxy({ id: target.id, line: 'https://newu:newp@res.example.test:8443', groupId });
  assert.ok(edited.proxies.some(p => p.id === target.id && p.server === 'https://res.example.test:8443'));

  const bulk = await service.bulkUpdateProxies({ ids: [target.id], clearAuth: true, scheme: 'socks5:' });
  assert.equal(bulk.updated, 1);
  assert.ok(bulk.proxies.some(p => p.id === target.id && p.server === 'socks5://res.example.test:8443' && !p.authenticated));

  // Deleting group with assigned Outlook accounts surfaces brokenAccounts for repair
  const afterDelete = await service.deleteProxyGroup({ id: groupId, removeProxies: true, revision: bulk.revision });
  assert.equal(afterDelete.brokenAccounts.length, 1);
  assert.equal(afterDelete.brokenAccounts[0].id, 'b');
});
