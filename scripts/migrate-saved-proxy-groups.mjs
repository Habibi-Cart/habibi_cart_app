// Explicitly authorized maintenance entry point. Uses the updated app's normal
// main process, native Electron safeStorage and actual legacy user-data path.
// Rendering is suppressed and all provider/Bridge operations are blocked.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

if (process.argv.slice(2).join(' ') !== '--apply') throw new Error('Use --apply only when migration of the real saved proxy list is authorized.');
const root = fileURLToPath(new URL('../', import.meta.url));
const profile = path.join(process.env.APPDATA, 'Build-A-Habibi');
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-saved-proxy-migration-'));
let desktop;
try {
  await mkdir(path.join(directory, 'dist'));
  await writeFile(path.join(directory, 'dist/index.html'), '<!doctype html><title>Habibi proxy group migration</title><p>Verifying saved proxy preservation. No sign-in or provider operations.</p>');
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-saved-proxy-migration', version: '2.4.0', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const { app, BrowserWindow } = require('electron');
    // Run normal main-process startup without loading the user's Chromium session.
    // No renderer, cached navigation, inbox auto-load or synchronous load-error dialog.
    BrowserWindow.prototype.loadURL = async function(url) {
      if (url !== 'habibi://dashboard/') throw new Error('Unexpected maintenance navigation.');
    };
    app.commandLine.appendSwitch('disable-background-networking');
    const { readFile } = require('node:fs/promises');
    const path = require('node:path');
    const { isDeepStrictEqual } = require('node:util');
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const originalCreate = outlook.createOutlook;
    const report = Promise.withResolvers();
    globalThis.proxyMigrationReport = report.promise;
    const block = async () => { throw new Error('Provider operations are disabled during saved proxy migration.'); };
    outlook.createOutlook = options => {
      const service = originalCreate({ ...options, fetch: block, openLoginTask: block, openExternal: block });
      const file = path.join(path.dirname(options.storePath), 'email-proxies.enc');
      let once;
      async function runMigration() {
        if (path.dirname(options.storePath) !== ${JSON.stringify(profile)}) throw new Error('Unexpected saved profile path.');
        const decrypt = async bytes => {
          const result = await options.safeStorage.decryptStringAsync(bytes);
          if (result.isTemporarilyUnavailable || typeof result.result !== 'string') throw new Error('Native secure storage is unavailable.');
          return JSON.parse(result.result);
        };
        const beforeBytes = await readFile(file);
        const before = await decrypt(beforeBytes);
        const accountBefore = await readFile(options.storePath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        const view = await service.listProxies(); // Normal automatic migration, serialized encrypted-file rename.
        const afterBytes = await readFile(file);
        const after = await decrypt(afterBytes);
        const accountAfter = await readFile(options.storePath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        const group = after.groups.filter(group => group.name === 'TB Deleted');
        const ungrouped = before.entries.filter(entry => !entry.groupId).length;
        const recordsPreserved = before.entries.length === after.entries.length && before.entries.every((entry, index) => {
          const { groupId, ...original } = entry;
          const { groupId: actualGroup, ...actual } = after.entries[index];
          return isDeepStrictEqual(original, actual) && (groupId ? actualGroup === groupId : group.length === 1 && actualGroup === group[0].id);
        });
        const assignmentsPreserved = isDeepStrictEqual(before.assignments, after.assignments);
        const accountStoreUnchanged = isDeepStrictEqual(accountBefore, accountAfter);
        const otherFieldsPreserved = Object.keys(before).filter(key => !['entries', 'groups', 'groupVersion', 'revision'].includes(key))
          .every(key => isDeepStrictEqual(before[key], after[key]));
        if (!recordsPreserved || !assignmentsPreserved || !accountStoreUnchanged || !otherFieldsPreserved ||
            new Set(after.entries.map(entry => entry.id)).size !== after.entries.length ||
            new Set(after.groups.map(group => group.id)).size !== after.groups.length) {
          throw new Error('Saved proxy preservation verification failed. No details are emitted.');
        }
        report.resolve({ status: ungrouped ? 'migrated' : 'already-migrated', savedProxyCount: after.entries.length,
          movedUngroupedCount: ungrouped, tbDeletedCount: group.length === 1 ? after.entries.filter(entry => entry.groupId === group[0].id).length : 0,
          recordsIncludingIdsServersAndCredentialsPreserved: recordsPreserved, assignmentsPreserved, accountStoreUnchanged,
          encryptedFileUnchangedOnRepeatedStartup: ungrouped ? null : beforeBytes.equals(afterBytes) });
        return view;
      }
      return { ...service, resumeBridge: async () => {}, listProxies: () => {
        once ||= runMigration().catch(() => { report.reject(new Error('Saved proxy migration failed; inspect storage availability without logging its contents.')); throw new Error('Saved proxy migration failed.'); });
        return once;
      } };
    };
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  const reports = [];
  for (let run = 0; run < 2; run++) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory], env });
    assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
    const report = await desktop.evaluate(() => globalThis.proxyMigrationReport);
    reports.push(report);
    await desktop.close(); desktop = undefined;
  }
  assert.equal(reports[1].status, 'already-migrated');
  assert.equal(reports[1].encryptedFileUnchangedOnRepeatedStartup, true);
  assert.equal(reports[0].savedProxyCount, reports[1].savedProxyCount);
  assert.equal(reports[0].tbDeletedCount, reports[1].tbDeletedCount);
  console.log(JSON.stringify({ ...reports[0], repeatedNormalStartupVerified: true, encryptedFileUnchangedOnRepeatedStartup: true }));
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-saved-proxy-migration-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
