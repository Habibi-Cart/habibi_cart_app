import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const development = process.argv.includes('--dev');
const executablePath = path.resolve(development ? 'node_modules/electron/dist/electron.exe' : process.argv[2] || path.join(root, 'release/Habibi Cart-win32-x64/Habibi Cart.exe'));
const testDirectory = await mkdtemp(path.join(tmpdir(), 'habibi-j1gs-smoke-'));
const userData = path.join(testDirectory, 'profile');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let desktop;
let originalClipboard;
const errors = [];

async function until(check, label) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function launch() {
  desktop = await electron.launch({ executablePath, args: [...(development ? ['.'] : []), `--user-data-dir=${userData}`], env, timeout: 30000 });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()}: ${response.url()}`); });
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
  assert.equal(await page.getByRole('navigation', { name: 'Dashboard', exact: true })
    .getByRole('button', { name: 'Dashboard', exact: true }).getAttribute('aria-current'), 'page');
  assert.equal(page.url(), 'habibi://dashboard/');
  return page;
}

try {
  await access(executablePath);
  let page = await launch();
  // Dashboard is the startup view; the starter group remains accessible.
  await page.locator('nav').getByRole('button', { name: /^Groups/ }).click();
  await page.locator('main').getByText('Personal', { exact: true }).waitFor();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Groups 1', exact: true }).waitFor();
  assert.match(await page.locator('nav').getByRole('button', { name: /^Card Vault/ }).innerText(), /\b0\b/);
  assert.equal(await page.evaluate(() => typeof window.desktopApp.close), 'function');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), userData);
  const sidebarWidth = await page.locator('aside').evaluate(element => Math.round(element.getBoundingClientRect().width));
  assert.ok(sidebarWidth >= 200 && sidebarWidth <= 280, 'sidebar styles are applied');
  assert.equal(await desktop.evaluate(({ app }) => app.getName()), 'Habibi Cart');
  assert.match(await page.title(), /^Habibi Cart/);
  const artifactDirectory = process.env.HABIBI_TEST_ARTIFACTS || path.join(root, 'release');
  await mkdir(artifactDirectory, { recursive: true });
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
  await page.screenshot({ path: path.join(artifactDirectory, 'desktop-smoke.png') });
  console.log('PASS: desktop dashboard opens, styles load, and renderer is isolated.');

  await page.getByRole('button', { name: 'Maximize or restore' }).click();
  await until(() => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()), 'maximize');
  await page.getByRole('button', { name: 'Maximize or restore' }).click();
  await until(async () => !(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())), 'restore');
  await page.getByRole('button', { name: 'Minimize', exact: true }).click();
  await until(() => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), 'minimize');

  await new Promise((resolve, reject) => {
    const second = spawn(executablePath, [...(development ? ['.'] : []), `--user-data-dir=${userData}`], { env, windowsHide: true, stdio: 'ignore' });
    const timeout = setTimeout(() => { second.kill(); reject(new Error('Second instance did not exit')); }, 15000);
    second.once('error', error => { clearTimeout(timeout); reject(error); });
    second.once('exit', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error(`Second instance exited ${code}`)); });
  });
  await until(async () => !(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())), 'second launch restores original window');
  assert.equal((await desktop.windows()).length, 1);
  console.log('PASS: maximize, restore, minimize, and duplicate-launch handling.');

  await page.locator('nav').getByRole('button', { name: /^Groups/ }).click();
  await page.getByRole('button', { name: 'New Group', exact: true }).click();
  await page.getByPlaceholder('e.g. Nike SNKRS, Shopify EU, Target Drop 1').fill('Desktop persistence check');
  await page.getByRole('button', { name: 'Save Group', exact: true }).click();
  await page.locator('main').getByText('Desktop persistence check', { exact: true }).waitFor();

  const backupPath = path.join(testDirectory, 'backup.json');
  await desktop.evaluate(({ session }, destination) => {
    session.defaultSession.once('will-download', (_event, download) => download.setSavePath(destination));
  }, backupPath);
  await page.locator('aside').getByRole('button', { name: 'Settings & Backup', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Backup & data', exact: true }).click();
  await page.getByRole('button', { name: 'Download backup (JSON)', exact: true }).click();
  await until(async () => {
    try { return JSON.parse(await readFile(backupPath, 'utf8')).groups.some(group => group.name === 'Desktop persistence check'); }
    catch { return false; }
  }, 'backup download');

  originalClipboard = await desktop.evaluate(({ clipboard }) => clipboard.readText());
  await page.evaluate(() => navigator.clipboard.writeText('Habibi Cart desktop check'));
  assert.equal(await desktop.evaluate(({ clipboard }) => clipboard.readText()), 'Habibi Cart desktop check');
  await desktop.evaluate(({ clipboard }, previous) => clipboard.writeText(previous), originalClipboard);
  originalClipboard = undefined;
  console.log('PASS: create and save a group, download backup, and copy to clipboard.');

  // Light is the default, so toggling switches to dark, which must survive a restart.
  assert.equal(await page.locator('html').evaluate(element => element.classList.contains('dark')), false);
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('habibi-theme')), 'dark');

  await desktop.close();
  desktop = undefined;
  page = await launch();
  assert.equal(await page.locator('html').evaluate(element => element.classList.contains('dark')), true);
  await page.locator('nav').getByRole('button', { name: /^Groups/ }).click();
  await page.locator('main').getByText('Desktop persistence check', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  const closed = desktop.waitForEvent('close');
  await Promise.all([
    closed,
    page.getByRole('button', { name: 'Close', exact: true }).click({ noWaitAfter: true }).catch(error => {
      // Electron can exit before Playwright acknowledges the successful click.
      // The close event above still has to complete; other click errors fail.
      if (!error.message.includes('has been closed')) throw error;
    })
  ]);
  desktop = undefined;
  console.log('PASS: saved data survives restart and Close exits the application.');
} finally {
  if (desktop) {
    if (originalClipboard !== undefined) {
      await desktop.evaluate(({ clipboard }, previous) => clipboard.writeText(previous), originalClipboard).catch(() => {});
    }
    await desktop.close().catch(() => {});
  }
  const resolved = await realpath(testDirectory);
  if (path.dirname(resolved) !== await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-j1gs-smoke-')) {
    throw new Error('Refusing to delete a folder outside the isolated test directory');
  }
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
