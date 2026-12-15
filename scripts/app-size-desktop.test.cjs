const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const appUrl = 'habibi://dashboard/';
const mainSource = readFileSync(path.join(__dirname, '../desktop/main.cjs'), 'utf8');

async function fixture() {
  const handlers = new Map(), windows = [], bootErrors = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, setName() {}, setAppUserModelId() {}, setPath() {},
    getPath: name => path.join('C:/synthetic-app-size', name),
    commandLine: { getSwitchValue: () => '' }, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getVersion: () => '2.9.11', quit() {}, isReady: () => true
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.contentSize = [1400, 900]; windows.push(this);
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: appUrl }, factor: 1, modes: [], factors: [], sent: [],
        setWindowOpenHandler() {},
        send(...args) { this.sent.push(args); },
        setZoomMode(mode) { this.modes.push(mode); },
        setZoomFactor(factor) { if (this.failZoom) throw new Error('Internal failure details'); this.factor = factor; this.factors.push(factor); },
        getZoomFactor() { return this.factor; }
      });
    }
    loadURL() { return Promise.resolve(); }
    getContentSize() { return this.contentSize; }
    show() {} isDestroyed() { return false; }
  }
  const electron = {
    app, BrowserWindow, dialog: { showErrorBox: (...args) => bootErrors.push(args) },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on() {} },
    Menu: { setApplicationMenu() {} }, protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    safeStorage: {}, shell: {}
  };
  const service = {
    listProxies: async () => [], resumeBridge: async () => {}, closeBridge() {}, closeLoginTasks() {},
    resumeOrders() {}, closeOrders() {}, activeSignupTaskCount: () => 0, stopAllSignupTasks() {}
  };
  const modules = {
    electron,
    './card-vault.cjs': {}, './updater.cjs': {}, './online-updater.cjs': {},
    './protocol.cjs': { APP_URL: appUrl },
    './update-service.cjs': { createUpdateService: () => ({}) },
    './outlook.cjs': { createOutlook: () => service }, './outlook-login-task.cjs': {}, './orders.cjs': {},
    './tracking-pages.cjs': { createTrackingPageReader: () => async () => {} },
    './tracking-scraper.cjs': { createScrapedTrackingReader: () => async () => {} },
    './product-photo-prepare.cjs': { createProductPhotoPreparer: () => async () => {} },
    './creator-test-logger.cjs': {
      createCreatorTestLogger: () => ({
        isActive: () => false,
        start: () => ({ active: true }),
        stop: () => ({ active: false }),
        status: () => ({ active: false }),
        log: () => null,
        addNote: () => null
      }),
      setGlobalTestLogger() {}
    },
    './network-safety.cjs': require('../desktop/network-safety.cjs'),
    './library-storage.cjs': { createLibraryStorage: () => ({ read: async () => null, write: async () => true, remove: async () => true }) },
    './sms-providers.cjs': {
      createSmsProviderService: () => ({
        list: async () => ({ defaultProvider: null, providers: [] }),
        saveProvider: async () => ({}),
        removeProvider: async () => ({}),
        setDefault: async () => ({}),
        checkBalance: async () => ({})
      }),
      SmsProviderError: class extends Error {}
    }
  };
  vm.runInNewContext(mainSource, {
    require: name => Object.hasOwn(modules, name) ? modules[name] : require(name),
    process: { platform: 'win32', env: {} }, __dirname: path.join(__dirname, '../desktop'),
    setTimeout, Response, console
  }, { filename: 'desktop/main.cjs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(bootErrors, []);
  assert.equal(windows.length, 1);
  const window = windows[0];
  const invoke = (size, event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }) => handlers.get('appearance:setAppSize')(event, size);
  return { window, invoke, handlers, BrowserWindow };
}

test('native app sizing applies the three presets only to the isolated main window', async () => {
  const { window, invoke, BrowserWindow } = await fixture();
  const helper = new BrowserWindow({});
  assert.deepEqual(window.webContents.modes, ['isolated']);
  for (const [preset, factor] of [['compact', 0.9], ['default', 1], ['comfortable', 1.15]]) {
    const result = invoke(preset);
    assert.equal(result.value, factor);
    assert.equal(result.viewport.width, 1400);
    assert.equal(result.viewport.height, 900);
    assert.equal(window.webContents.getZoomFactor(), factor);
    assert.equal(helper.webContents.getZoomFactor(), 1);
  }
  assert.deepEqual(helper.webContents.modes, []);
  assert.deepEqual(helper.webContents.factors, []);
});

test('viewport notifications use authoritative main-window content size and never observe helpers', async () => {
  const { window, BrowserWindow } = await fixture();
  const helper = new BrowserWindow({});
  helper.contentSize = [800, 600];
  helper.emit('resize');
  assert.deepEqual(helper.webContents.sent, []);
  assert.deepEqual(window.webContents.sent, []);
  window.contentSize = [1024, 700];
  window.emit('resize');
  assert.equal(window.webContents.sent.length, 1);
  const [channel, viewport] = window.webContents.sent[0];
  assert.equal(channel, 'appearance:viewport');
  assert.equal(viewport.width, 1024);
  assert.equal(viewport.height, 700);
  assert.deepEqual(helper.webContents.sent, []);
});

test('size IPC rejects arbitrary numbers, coercions and prototype property names', async () => {
  const { window, invoke } = await fixture();
  for (const invalid of [undefined, null, false, 0.9, 1, 1.15, NaN, Infinity, {}, ['compact'], new String('compact'), '__proto__', 'constructor', 'DEFAULT', 'small']) {
    assert.equal(typeof invoke(invalid).error, 'string');
  }
  assert.deepEqual(window.webContents.factors, []);
});

test('size IPC refuses foreign windows, child frames, foreign URLs and closed windows', async () => {
  const { window, invoke } = await fixture();
  const contents = window.webContents;
  for (const event of [
    { sender: {}, senderFrame: contents.mainFrame },
    { sender: contents, senderFrame: { url: appUrl } },
    { sender: contents, senderFrame: null }
  ]) assert.throws(() => invoke('comfortable', event), /Invalid appearance request/);
  contents.mainFrame.url = 'https://example.test/';
  assert.throws(() => invoke('comfortable'), /Invalid appearance request/);
  contents.mainFrame.url = appUrl;
  window.emit('closed');
  assert.throws(() => invoke('comfortable'), /Invalid appearance request/);
  assert.deepEqual(contents.factors, []);
});

test('native sizing failures return recoverable feedback without exposing internal errors', async () => {
  const { window, invoke } = await fixture();
  window.webContents.failZoom = true;
  const result = invoke('comfortable');
  assert.match(result.error, /Could not change the app size/);
  assert.doesNotMatch(result.error, /Internal failure/);
  window.webContents.failZoom = false;
  assert.equal(invoke('default').value, 1);
});

test('preload exposes the narrow app-size invoke without renderer access to Electron', async () => {
  let bridge;
  const calls = [], listeners = new Map();
  const source = readFileSync(path.join(__dirname, '../desktop/preload.cjs'), 'utf8');
  vm.runInNewContext(source, {
    require: name => {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld: (name, api) => { assert.equal(name, 'desktopApp'); bridge = api; } }, ipcRenderer: {
        invoke: (...args) => { calls.push(args); return Promise.resolve({ value: 0.9 }); },
        on: (channel, handler) => listeners.set(channel, handler),
        removeListener: (channel, handler) => { assert.equal(listeners.get(channel), handler); listeners.delete(channel); }
      } };
    }, process: { platform: 'win32' }
  });
  assert.equal((await bridge.setAppSize('compact')).value, 0.9);
  assert.deepEqual(calls, [['appearance:setAppSize', 'compact']]);
  assert.equal(bridge.ipcRenderer, undefined);
  const received = [];
  const unsubscribe = bridge.onAppViewportChanged(value => received.push(value));
  const viewport = { width: 1400, height: 900 };
  listeners.get('appearance:viewport')({ syntheticPrivateEvent: true }, viewport);
  assert.deepEqual(received, [viewport]);
  unsubscribe();
  assert.equal(listeners.size, 0);
});
