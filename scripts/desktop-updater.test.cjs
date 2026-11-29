const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, readFile, rm, access } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { DesktopUpdater, hashFile, validateManifest, compareVersions } = require('../desktop/updater.cjs');

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'habibi-update-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resourcesPath = path.join(root, 'current/resources');
  const releaseDirectory = path.join(root, 'release');
  const source = path.join(releaseDirectory, 'Habibi Cart-win32-x64');
  await mkdir(resourcesPath, { recursive: true });
  await mkdir(path.join(source, 'resources'), { recursive: true });
  await writeFile(path.join(resourcesPath, 'update-config.json'), JSON.stringify({ releaseDirectory }));
  await writeFile(path.join(resourcesPath, 'build-info.json'), JSON.stringify({ buildId: '1'.repeat(32) }));
  await writeFile(path.join(source, 'resources/app.asar'), 'new app content');
  await writeFile(path.join(source, 'Habibi Cart.exe'), 'new exe content');
  const manifest = { schema: 1, version: '1.0.1', buildId: '2'.repeat(32), asarSha256: await hashFile(path.join(source, 'resources/app.asar')), exeSha256: await hashFile(path.join(source, 'Habibi Cart.exe')) };
  const feed = path.join(releaseDirectory, 'latest.json');
  await writeFile(feed, JSON.stringify(manifest));
  const installRoot = path.join(root, 'installed');
  const updater = new DesktopUpdater({ resourcesPath, installRoot, version: '1.0.1', shortcuts: [path.join(root, 'Desktop/Habibi Cart.lnk')], helperPath: path.resolve('desktop/apply-update.ps1') });
  return { root, updater, manifest, feed, resourcesPath, source, installRoot };
}

test('detects new builds even at the same version, and reports matching builds as current', async t => {
  const { updater, manifest, feed } = await fixture(t);
  assert.equal((await updater.check()).status, 'available');
  await writeFile(feed, JSON.stringify({ ...manifest, buildId: '1'.repeat(32) }));
  assert.equal((await updater.check()).status, 'current');
  assert.equal(updater.pending, null);
});

test('does not downgrade versions and compares versions numerically', async t => {
  const { updater, manifest, feed } = await fixture(t);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  await writeFile(feed, JSON.stringify({ ...manifest, version: '1.0.0' }));
  assert.equal((await updater.check()).status, 'current');
});

test('rejects damaged updates, invalid metadata, and missing sources with useful messages', async t => {
  const { updater, source, feed } = await fixture(t);
  await writeFile(path.join(source, 'Habibi Cart.exe'), 'corrupted');
  assert.match((await updater.check()).message, /incomplete or have changed/);
  await writeFile(feed, '{}');
  assert.match((await updater.check()).message, /invalid/);
  await rm(feed);
  assert.match((await updater.check()).message, /not found/);
  assert.throws(() => validateManifest({ schema: 1, version: '../bad' }));
});

test('stages a verified update alongside the running build and keeps its configured source', async t => {
  const { updater, resourcesPath, installRoot } = await fixture(t);
  assert.equal((await updater.check()).status, 'available');
  const staged = await updater.stage();
  const plan = JSON.parse(await readFile(staged.planFile, 'utf8'));
  assert.equal(path.dirname(plan.workingDirectory), installRoot);
  await access(plan.executable);
  await access(staged.helper);
  assert.equal(await readFile(path.join(plan.workingDirectory, 'resources/update-config.json'), 'utf8'), await readFile(path.join(resourcesPath, 'update-config.json'), 'utf8'));
  await assert.rejects(updater.stage(), /already/);
});

test('rechecks integrity immediately before installation and allows retry after failure', async t => {
  const { updater, source } = await fixture(t);
  await assert.rejects(updater.stage(), /Check for updates/);
  await updater.check();
  await writeFile(path.join(source, 'resources/app.asar'), 'changed since check');
  await assert.rejects(updater.stage(), /incomplete or have changed/);
  assert.equal(updater.busy, false);
});
