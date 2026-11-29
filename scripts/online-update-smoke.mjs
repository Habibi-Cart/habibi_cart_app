import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const { load, dump } = require('js-yaml');
const { extractFile } = require('@electron/asar');
const release = path.resolve(process.argv[2] || 'release/installer');
const installedRelease = path.resolve(process.argv[3] || release);
const installedApp = path.join(installedRelease, 'win-unpacked');
const installed = JSON.parse(extractFile(path.join(installedApp, 'resources/app.asar'), 'package.json'));
const metadata = load(await readFile(path.join(release, 'latest.yml'), 'utf8'));
const nextVersion = installed.version === metadata.version
  ? metadata.version.replace(/\d+$/, value => String(Number(value) + 1))
  : metadata.version;
const root = await mkdtemp(path.join(tmpdir(), 'habibi-online-smoke-'));
const appDirectory = path.join(root, 'app');
const userData = path.join(root, 'profile');
const installer = path.join(release, metadata.path);
let mode = 'current';
let passed = false;
let desktop;
let downloadRequests = 0;
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (pathname === '/latest.yml') {
    const data = structuredClone(metadata);
    data.version = mode === 'current' ? installed.version : nextVersion;
    if (mode === 'corrupt') data.sha512 = data.files[0].sha512 = Buffer.alloc(64).toString('base64');
    response.writeHead(200, { 'Content-Type': 'text/yaml', 'Cache-Control': 'no-store' });
    response.end(dump(data));
  } else if (pathname === `/${metadata.path}`) {
    downloadRequests++;
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': (await stat(installer)).size });
    createReadStream(installer).pipe(response);
  } else {
    response.writeHead(404); response.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  await cp(installedApp, appDirectory, { recursive: true });
  await mkdir(path.join(root, 'local'), { recursive: true });
  await writeFile(path.join(appDirectory, 'resources/app-update.yml'), dump({
    provider: 'generic', url: `http://127.0.0.1:${server.address().port}/`, updaterCacheDirName: 'test-update-cache'
  }));
  const env = { ...process.env, LOCALAPPDATA: path.join(root, 'local') };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({
    executablePath: path.join(appDirectory, `${installed.productName}.exe`),
    args: [`--user-data-dir=${userData}`], env
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(60000);
  await page.locator('h1').waitFor();
  await page.evaluate(() => localStorage.setItem('online-update-sentinel', 'saved-profiles'));
  if (installed.version === metadata.version) {
    mode = 'valid';
    await desktop.evaluate(({ dialog }) => {
      global.__originalUpdateDialog = dialog.showMessageBox;
      dialog.showMessageBox = async (_window, options) => {
        global.__startupUpdatePrompt = options;
        return { response: options.cancelId };
      };
    });
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await desktop.evaluate(() => Boolean(global.__startupUpdatePrompt))) break;
      await delay(100);
    }
    const startup = await desktop.evaluate(({ dialog }) => {
      dialog.showMessageBox = global.__originalUpdateDialog;
      return global.__startupUpdatePrompt;
    });
    assert.deepEqual(startup?.buttons, ['Update now', 'Download installer', 'Later']);
    assert.equal(downloadRequests, 0);
    mode = 'current';
    console.log('PASS: a newer release prompts on startup and Later leaves the app running.');
  }
  // Intercept the last installer handoff in this test process only. Never launch
  // NSIS, change registry entries/shortcuts, or overwrite the user's installation.
  await desktop.evaluate(({ app }) => {
    const cp = process.mainModule.require('node:child_process');
    const { EventEmitter } = process.mainModule.require('node:events');
    global.__originalSmokeSpawn = cp.spawn;
    global.__originalSmokeQuit = app.quit;
    cp.spawn = (command, args, options) => {
      if (!/\.exe$/i.test(command) || !command.includes('test-update-cache')) throw new Error(`Unexpected installer process: ${command}`);
      global.__smokeInstaller = { command, args };
      const child = new EventEmitter();
      child.pid = process.pid;
      child.unref = () => {};
      return child;
    };
    app.quit = () => { global.__smokeQuitRequested = true; };
  });
  const button = page.locator('aside').getByRole('button', { name: /^Check for Updates\b/ });
  await button.click();
  await page.getByText(`You're up to date (v${installed.version}).`, { exact: true }).waitFor();
  assert.equal(downloadRequests, 0);
  console.log('PASS: the bundled updater reads an online feed and skips the current version.');

  mode = 'corrupt';
  await button.click();
  await page.getByText('The update could not be verified. Please try again. Your current version has not changed.', { exact: true }).waitFor();
  assert.equal(await desktop.evaluate(() => global.__smokeInstaller), undefined);
  assert.equal(await desktop.evaluate(() => global.__smokeQuitRequested), undefined);
  console.log('PASS: a real installer download with a bad checksum is rejected without quitting.');

  mode = 'valid';
  await button.click();
  await page.getByText('Update downloaded and verified. Restarting the app…', { exact: true }).waitFor();
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await desktop.evaluate(() => Boolean(global.__smokeQuitRequested))) break;
    await delay(100);
  }
  const handoff = await desktop.evaluate(() => ({ installer: global.__smokeInstaller, quit: global.__smokeQuitRequested }));
  assert.equal(handoff.quit, true);
  assert.ok(handoff.installer.args.includes('/S'));
  assert.ok(handoff.installer.args.includes('--force-run'));
  assert.ok(handoff.installer.command.startsWith(path.join(root, 'local')));
  assert.equal(await page.evaluate(() => localStorage.getItem('online-update-sentinel')), 'saved-profiles');
  assert.ok(downloadRequests >= 2);
  passed = true;
  console.log('PASS: retry downloads and verifies the installer, preserves data, and hands off for silent installation/restart.');
} finally {
  if (desktop) {
    await desktop.evaluate(({ app }) => {
      if (global.__originalSmokeSpawn) process.mainModule.require('node:child_process').spawn = global.__originalSmokeSpawn;
      if (global.__originalSmokeQuit) app.quit = global.__originalSmokeQuit;
    }).catch(() => {});
    await desktop.close().catch(() => {});
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  const resolved = await realpath(root), temp = await realpath(tmpdir());
  if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('habibi-online-smoke-')) throw new Error('Unexpected smoke-test cleanup path.');
  if (passed) await rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  else console.log(`Test diagnostics: ${root}`);
}
