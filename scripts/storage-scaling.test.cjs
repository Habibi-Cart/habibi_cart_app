const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');

const { createLibraryStorage, MAX_LIBRARY_BYTES } = require('../desktop/library-storage.cjs');
const { createOutlook } = require('../desktop/outlook.cjs');
const { importProxies, publicProxySettings } = require('../desktop/proxy-settings.cjs');

test('createLibraryStorage persists large libraries atomically, returns null on ENOENT, removes cleanly, and enforces 64 MB cap', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-lib-storage-'));
  const filePath = path.join(dir, 'profile-library.json');
  try {
    const store = createLibraryStorage(filePath);
    assert.equal(await store.read(), null);

    // Write a ~4 MB payload (exceeding typical localStorage quota)
    const bigPayload = JSON.stringify({ state: { profiles: Array.from({ length: 2200 }, (_, i) => ({ id: `p-${i}`, pad: 'x'.repeat(1800) })) }, version: 2 });
    assert.ok(bigPayload.length > 3.5 * 1024 * 1024);
    assert.equal(await store.write(bigPayload), true);
    assert.equal(await store.read(), bigPayload);

    // Concurrent writes serialize cleanly without clobbering
    await Promise.all([
      store.write('{"version":1}'),
      store.write('{"version":2}'),
      store.write('{"version":3}')
    ]);
    assert.equal(await store.read(), '{"version":3}');

    // Reject payloads exceeding 64 MB
    await assert.rejects(() => store.write('a'.repeat(MAX_LIBRARY_BYTES + 1)), /64 MB/);

    // Remove cleans up file
    assert.equal(await store.remove(), true);
    assert.equal(await store.read(), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('outlook readEncrypted caches identical ciphertext bytes across polls and invalidates on external disk modification', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-enc-cache-'));
  const storePath = path.join(dir, 'accounts.enc');
  const proxyPath = path.join(dir, 'email-proxies.enc');
  let decryptCalls = 0;

  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async str => Buffer.from(`ENC:${str}`, 'utf8'),
    decryptStringAsync: async buf => {
      decryptCalls += 1;
      const raw = buf.toString('utf8');
      return { result: raw.slice(4), isTemporarilyUnavailable: false, shouldReEncrypt: false };
    }
  };

  try {
    const outlook = createOutlook({ storePath, proxyPath, safeStorage });
    // Seed files via normal proxy group creation
    await outlook.createProxyGroup('Group A');
    const afterWriteDecrypts = decryptCalls;

    // 10 consecutive list/listProxies polls must hit byte-verified cache (0 extra decrypt calls)
    for (let i = 0; i < 10; i++) {
      await outlook.list();
      await outlook.listProxies();
    }
    assert.equal(decryptCalls, afterWriteDecrypts, 'Repeated idle polls should not re-run DPAPI decryption');

    // External disk overwrite must invalidate cache immediately
    const externalProxies = { entries: [], groups: [{ id: 'ext-1', name: 'External Group' }], groupVersion: 1, revision: 'ext-rev' };
    await writeFile(proxyPath, Buffer.from(`ENC:${JSON.stringify(externalProxies)}`, 'utf8'));
    const updated = await outlook.listProxies();
    assert.ok(updated.groups.some(g => g.name === 'External Group'));
    assert.equal(decryptCalls, afterWriteDecrypts + 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('proxy-settings importProxies and publicProxySettings scale linearly on 2,000 proxies', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `198.51.100.${(i % 250) + 1}:${10000 + i}:user${i}:pass${i}`).join('\n');
  const start = Date.now();
  const imported = importProxies(lines, [], 'grp-1');
  assert.equal(imported.added, 2000);
  assert.equal(imported.issues.length, 0);

  // Duplicate check stays fast and catches repeats
  const dup = importProxies('198.51.100.1:10000:user0:pass0\n198.51.100.2:10001:user1:pass1', imported.entries, 'grp-1');
  assert.equal(dup.added, 0);
  assert.equal(dup.issues.length, 2);

  const accounts = Array.from({ length: 500 }, (_, i) => ({
    id: `acc-${i}`,
    email: `u${i}@example.com`,
    proxyConnection: { mode: 'group', groupId: 'grp-1' }
  }));
  const assignments = Object.fromEntries(accounts.map((a, i) => [a.id, imported.entries[i].id]));
  const view = publicProxySettings(
    { entries: imported.entries, groups: [{ id: 'grp-1', name: 'ISP' }], assignments, revision: 'r1' },
    accounts,
    new Set([imported.entries[0].id])
  );
  const elapsed = Date.now() - start;
  assert.equal(view.groups[0].count, 2000);
  assert.equal(view.groupAccounts['grp-1'].length, 500);
  assert.equal(view.proxies[0].running, true);
  assert.equal(view.proxies[0].accounts.length, 1);
  assert.ok(elapsed < 1000, `2,000-proxy import + view took ${elapsed}ms`);
});
