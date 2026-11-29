const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { OnlineDesktopUpdater } = require('../desktop/online-updater.cjs');

function fixture(version = '1.2.0') {
  const client = new EventEmitter();
  client.checkForUpdates = async () => ({ updateInfo: { version } });
  client.downloadUpdate = async () => ['verified-installer.exe'];
  client.installs = [];
  client.quitAndInstall = (...args) => client.installs.push(args);
  const progress = [];
  const updater = new OnlineDesktopUpdater({ updater: client, version: '1.1.0', onProgress: percent => progress.push(percent) });
  return { client, updater, progress };
}

test('checks stable versions without downloading, and refuses equal versions and downgrades', async () => {
  for (const version of ['1.1.0', '1.0.9']) {
    const { updater } = fixture(version);
    assert.equal((await updater.check()).status, 'current');
    await assert.rejects(updater.install(), /Check for updates/);
  }
  const { client, updater } = fixture();
  assert.equal(client.autoDownload, false);
  assert.equal(client.autoInstallOnAppQuit, false);
  assert.equal(client.allowDowngrade, false);
  assert.equal(client.allowPrerelease, false);
  assert.equal((await updater.check()).status, 'available');
  assert.equal(updater.downloaded, false);
  assert.deepEqual(client.installs, []);
});

test('only restarts after a verified download, and sends bounded progress', async () => {
  const { client, updater, progress } = fixture();
  assert.throws(() => updater.restart(), /verify/);
  await updater.check();
  client.emit('download-progress', { percent: 42.4 });
  client.emit('download-progress', { percent: 101 });
  assert.deepEqual(progress, [42, 100]);
  assert.equal((await updater.install()).status, 'installing');
  assert.equal((await updater.check()).status, 'error');
  updater.restart();
  assert.deepEqual(client.installs, [[true, true]]);
});

test('keeps the published beta label in the update message', async () => {
  const { client, updater } = fixture();
  client.checkForUpdates = async () => ({ updateInfo: { version: '2.6.0', releaseName: 'Habibi Cart v2.6 (Beta)' } });
  assert.equal((await updater.check()).message, 'Habibi Cart v2.6 (Beta) is available.');
});

test('checksum failures leave the running app untouched and allow retry', async () => {
  const { client, updater } = fixture();
  await updater.check();
  client.downloadUpdate = async () => { throw new Error('sha512 checksum mismatch'); };
  await assert.rejects(updater.install(), /could not be verified/);
  assert.equal(updater.busy, false);
  assert.throws(() => updater.restart(), /verify/);
  assert.deepEqual(client.installs, []);
  client.downloadUpdate = async () => ['verified.exe'];
  assert.equal((await updater.install()).status, 'installing');
});

test('failed rechecks clear pending updates and report first-release/offline errors', async () => {
  const { client, updater } = fixture();
  await updater.check();
  client.checkForUpdates = async () => { throw Object.assign(new Error('404'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }); };
  assert.match((await updater.check()).message, /No online release/);
  await assert.rejects(updater.install(), /Check for updates/);
  client.checkForUpdates = async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
  assert.match((await updater.check()).message, /internet connection/);
});

test('simultaneous checks and installs cannot replace an active download', async () => {
  const { client, updater } = fixture();
  let finish;
  client.checkForUpdates = () => new Promise(resolve => { finish = resolve; });
  const first = updater.check();
  assert.equal((await updater.check()).status, 'error');
  await assert.rejects(updater.install(), /already/);
  finish({ updateInfo: { version: '1.2.0' } });
  assert.equal((await first).status, 'available');
});
