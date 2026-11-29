import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, chromium } from 'playwright-core';
import updaterModule from '../desktop/updater.cjs';

const root = await mkdtemp(path.join(tmpdir(), 'habibi-update-smoke-'));
const project = path.resolve('.');
const release = path.join(root, 'release');
const original = path.join(root, 'original');
const candidate = path.join(release, 'Habibi Cart-win32-x64');
const installed = path.join(root, 'installed');
const userData = path.join(root, 'user-data');
const shortcuts = [path.join(root, 'Desktop/Habibi Cart.lnk'), path.join(root, 'Programs/Habibi Cart.lnk')];
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let desktop, newBrowser, newPage;
let passed = false;
const server = createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const runtimeErrors = [];
try {
  await mkdir(release, { recursive: true });
  await cp(path.join(project, 'release/Habibi Cart-win32-x64'), original, { recursive: true });
  await cp(original, candidate, { recursive: true });
  const originalInfo = JSON.parse(await readFile(path.join(original, 'resources/build-info.json'), 'utf8'));
  const buildId = originalInfo.buildId === 'f'.repeat(32) ? 'e'.repeat(32) : 'f'.repeat(32);
  await writeFile(path.join(candidate, 'resources/build-info.json'), JSON.stringify({ ...originalInfo, buildId }));
  await writeFile(path.join(original, 'resources/update-config.json'), JSON.stringify({ releaseDirectory: release }));
  const manifest = { schema: 1, version: originalInfo.version, buildId, asarSha256: await updaterModule.hashFile(path.join(candidate, 'resources/app.asar')), exeSha256: await updaterModule.hashFile(path.join(candidate, 'Habibi Cart.exe')) };
  await writeFile(path.join(release, 'latest.json'), JSON.stringify(manifest));
  desktop = await electron.launch({ executablePath: path.join(original, 'Habibi Cart.exe'), args: [`--user-data-dir=${userData}`], env });
  const page = await desktop.firstWindow();
  page.on('pageerror', error => runtimeErrors.push(error.message));
  page.setDefaultTimeout(60000);
  await page.locator('h1').waitFor();
  const button = page.locator('aside').getByRole('button', { name: 'Check for Updates', exact: true });
  await button.waitFor();
  assert.ok(await button.evaluate(e => e.getBoundingClientRect().bottom > window.innerHeight - 100));
  await page.evaluate(() => { localStorage.setItem('update-smoke-sentinel', 'profiles-preserved'); });
  // Redirect only this test process to temporary installation and shortcut directories.
  await desktop.evaluate(({ app, ipcMain }, options) => {
    const { DesktopUpdater } = process.mainModule.require(options.modulePath);
    const updater = new DesktopUpdater(options);
    ipcMain.removeHandler('updates:check'); ipcMain.removeHandler('updates:install');
    ipcMain.handle('updates:check', () => updater.check());
    ipcMain.handle('updates:install', async () => {
      const result = await updater.install();
      setTimeout(() => app.quit(), 800);
      return result;
    });
  }, { modulePath: path.join(project, 'desktop/updater.cjs'), resourcesPath: path.join(original, 'resources'), installRoot: installed, version: originalInfo.version, shortcuts, restartArgs: [`"--user-data-dir=${userData}"`, `--remote-debugging-port=${port}`] });
  await button.click();
  await page.getByText('Update installed. Restarting the app…', { exact: true }).waitFor();
  console.log('PASS: sidebar button checks and installs a verified update.');
  for (let attempt = 0; attempt < 100; attempt++) {
    try { newBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); break; } catch { await delay(300); }
  }
  assert.ok(newBrowser, 'updated app restarted');
  newPage = newBrowser.contexts()[0].pages()[0];
  await newPage.locator('h1').waitFor();
  assert.equal(await newPage.evaluate(() => localStorage.getItem('update-smoke-sentinel')), 'profiles-preserved');
  await newPage.locator('aside').getByRole('button', { name: 'Check for Updates', exact: true }).click();
  await newPage.getByText(`You're up to date (v${originalInfo.version}).`, { exact: true }).waitFor();
  for (const shortcut of shortcuts) {
    const data = await readFile(shortcut);
    assert.ok(data.includes(Buffer.from(installed, 'utf16le')), 'shortcut points at updated installation');
  }
  assert.deepEqual(runtimeErrors, []);
  passed = true;
  console.log('PASS: app restarts, saved data survives, shortcuts update, and the new build reports up to date.');
} finally {
  if (newPage) await newPage.evaluate(() => window.desktopApp.close()).catch(() => {});
  if (newBrowser) await newBrowser.close().catch(() => {});
  if (desktop) await desktop.close().catch(() => {});
  const resolved = await realpath(root), temp = await realpath(tmpdir());
  if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('habibi-update-smoke-')) throw new Error('Invalid test cleanup path');
  if (passed) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  else console.log('Test diagnostics: ' + root);
}

