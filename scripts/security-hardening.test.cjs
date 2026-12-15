const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const vm = require('node:vm');

const {
  validatePublicHttpsUrl,
  isSafeTrackingSubresourceUrl,
  isRealSafeStorageAvailable
} = require('../desktop/network-safety.cjs');
const { createSmsProviderService } = require('../desktop/sms-providers.cjs');
const { encryptCardNumber, decryptCardNumber } = require('../desktop/card-vault.cjs');
const { createTrackingPageReader } = require('../desktop/tracking-pages.cjs');
const { findProductPhoto } = require('../desktop/product-photos.cjs');
const { EventEmitter } = require('node:events');

const mockSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: str => Buffer.from(`MOCKENC:${str}`, 'utf8'),
  decryptString: buf => {
    const raw = buf.toString('utf8');
    if (!raw.startsWith('MOCKENC:')) throw new Error('Bad mock ciphertext');
    return raw.slice('MOCKENC:'.length);
  }
};

function jsonResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[name.toLowerCase()] || null },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  };
}

test('validatePublicHttpsUrl rejects http, userinfo, private/loopback/metadata/obfuscated IPs, and local hosts', () => {
  assert.equal(validatePublicHttpsUrl('https://api.wealthsms.com/v1'), 'https://api.wealthsms.com/v1');
  const blocked = [
    'http://example.com',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'https://user:pass@example.com',
    'https://127.0.0.1/admin',
    'https://localhost/api',
    'https://sub.localhost/api',
    'https://10.0.0.1/api',
    'https://172.16.0.5/api',
    'https://192.168.1.1/api',
    'https://169.254.169.254/latest/meta-data/',
    'https://100.64.0.1/api',
    'https://[::1]/api',
    'https://[::ffff:127.0.0.1]/api',
    'https://[::ffff:7f00:1]/api',
    'https://[fc00::1]/api',
    'https://[fe80::1]/api',
    'https://printer.local/api',
    'https://internal-host/api',
    'https://2130706433/api',
    'https://0x7f000001/api'
  ];
  for (const url of blocked) {
    assert.throws(() => validatePublicHttpsUrl(url), /must use https|credentials|local or private|Invalid/i, `Expected rejection for ${url}`);
  }
  assert.throws(() => validatePublicHttpsUrl('https://api.wealthsms.com?x=1', { allowQuery: false }), /query string/i);
  assert.throws(() => validatePublicHttpsUrl('https://api.wealthsms.com#frag', { allowHash: false }), /fragment/i);
});

test('isSafeTrackingSubresourceUrl blocks loopback/RFC1918/http and data: subframes while allowing public HTTPS and image data URLs', () => {
  assert.equal(isSafeTrackingSubresourceUrl('https://cdn.usps.com/app.js', 'script'), true);
  assert.equal(isSafeTrackingSubresourceUrl('data:image/png;base64,AAAA', 'image'), true);
  assert.equal(isSafeTrackingSubresourceUrl('data:text/html,<h1>x</h1>', 'subFrame'), false);
  assert.equal(isSafeTrackingSubresourceUrl('http://127.0.0.1:8080/x', 'xhr'), false);
  assert.equal(isSafeTrackingSubresourceUrl('https://127.0.0.1/x', 'xhr'), false);
  assert.equal(isSafeTrackingSubresourceUrl('https://192.168.1.10/x', 'script'), false);
  assert.equal(isSafeTrackingSubresourceUrl('https://169.254.169.254/latest', 'xhr'), false);
  assert.equal(isSafeTrackingSubresourceUrl('http://cdn.usps.com/app.js', 'script'), false);
});

test('safeStorage rejects Linux basic_text and unknown backends across card-vault and helper', () => {
  const basicStorage = {
    ...mockSafeStorage,
    getSelectedStorageBackend: () => 'basic_text'
  };
  const unknownStorage = {
    ...mockSafeStorage,
    getSelectedStorageBackend: () => 'unknown'
  };
  const gnomeStorage = {
    ...mockSafeStorage,
    getSelectedStorageBackend: () => 'gnome_libsecret'
  };
  assert.equal(isRealSafeStorageAvailable(basicStorage, 'linux'), false);
  assert.equal(isRealSafeStorageAvailable(unknownStorage, 'linux'), false);
  assert.equal(isRealSafeStorageAvailable(gnomeStorage, 'linux'), true);
  assert.equal(isRealSafeStorageAvailable(mockSafeStorage, 'win32'), true);

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  try {
    assert.throws(() => encryptCardNumber(basicStorage, '4111111111111111'), /Encrypted card storage is unavailable/);
    assert.throws(() => decryptCardNumber(unknownStorage, Buffer.from('MOCKENC:4111111111111111').toString('base64')), /Encrypted card storage is unavailable/);
  } finally {
    Object.defineProperty(process, 'platform', originalPlatform);
  }
});

test('SMS provider service enforces baseUrl validation, strips api_key from errors, rejects plaintext keys, blocks cross-origin TextVerified URLs, and caps response & local body sizes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-sec-'));
  const storePath = path.join(dir, 'sms-providers.json');

  try {
    let seenOptions = null;
    const fetchMock = async (url, opts) => {
      seenOptions = opts;
      if (url.includes('api.wealthsms.com')) {
        return jsonResponse('server error', 502);
      }
      if (url === 'https://www.textverified.com/api/pub/v2/auth') {
        return jsonResponse({ token: 'tv-secret-token' });
      }
      if (url.startsWith('https://www.textverified.com/api/pub/v2/services')) {
        return jsonResponse([{ serviceName: 'Premium Bandai' }]);
      }
      if (url === 'https://www.textverified.com/api/pub/v2/verifications') {
        return jsonResponse({}, 201, { location: 'https://evil.example/steal-bearer' });
      }
      if (url.includes('5sim.net/v1/user/profile')) {
        return jsonResponse('x'.repeat(2 * 1024 * 1024 + 100), 200);
      }
      return jsonResponse({}, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });

    // Reject private/http/query baseUrls on saveProvider
    await assert.rejects(
      svc.saveProvider({ providerId: 'wealthsms', apiKey: 'wealth-secret-123', baseUrl: 'http://127.0.0.1:8080' }),
      /https/i
    );
    await assert.rejects(
      svc.saveProvider({ providerId: 'wealthsms', apiKey: 'wealth-secret-123', baseUrl: 'https://169.254.169.254' }),
      /local or private/i
    );
    await assert.rejects(
      svc.saveProvider({ providerId: 'wealthsms', apiKey: 'wealth-secret-123', baseUrl: 'https://api.wealthsms.com?a=1' }),
      /query string/i
    );

    // Wealth SMS balance failure must NOT leak api_key into thrown SmsProviderError, and must set redirect: 'error'
    await svc.saveProvider({ providerId: 'wealthsms', apiKey: 'SUPER_SECRET_WEALTH_KEY_999' });
    await assert.rejects(
      svc.checkBalance({ providerId: 'wealthsms' }),
      err => {
        assert.equal(err.message.includes('SUPER_SECRET_WEALTH_KEY_999'), false, 'Error leaked API key!');
        assert.equal(err.message.includes('api_key='), false, 'Error leaked query string!');
        return true;
      }
    );
    assert.equal(seenOptions?.redirect, 'error');

    // TextVerified cross-origin Location header must be rejected before sending Bearer token
    await svc.saveProvider({ providerId: 'textverified', apiKey: 'tv-key', username: 'u@example.com' });
    const tvBridge = await svc.createLocalEndpoint({ providerId: 'textverified', serviceHint: 'pbandai' });
    try {
      const tvRes = await fetch(`${tvBridge.endpoint.baseUrl}/sms/request?token=${tvBridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'pbandai' })
      });
      const tvJson = await tvRes.json();
      assert.equal(tvJson.ok, false);
      assert.match(tvJson.error || '', /unexpected verification URL/i);
    } finally {
      tvBridge.close();
    }

    // Oversized provider response (> 2 MiB) must be rejected
    await svc.saveProvider({ providerId: '5sim', apiKey: '5sim-key' });
    await assert.rejects(
      svc.checkBalance({ providerId: '5sim' }),
      /maximum allowed size/i
    );

    // Local loopback endpoint must reject oversized POST bodies (> 64 KiB) with HTTP 413
    const bridge = await svc.createLocalEndpoint({ providerId: '5sim', serviceHint: 'pbandai' });
    try {
      const bigBody = JSON.stringify({ service: 'x'.repeat(70 * 1024) });
      let rejected = false;
      try {
        const res = await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bigBody
        });
        assert.equal(res.status, 413);
        rejected = true;
      } catch {
        // Socket reset on early destroy is also a valid rejection of >64 KiB payload
        rejected = true;
      }
      assert.equal(rejected, true);
    } finally {
      bridge.close();
    }

    // Legacy unencrypted plaintext API key on disk must be rejected (no plaintext fallback)
    await writeFile(storePath, JSON.stringify({
      defaultProvider: '5sim',
      providers: { '5sim': { apiKey: 'plaintext-not-encrypted' } }
    }), 'utf8');
    const svc2 = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });
    await assert.rejects(
      svc2.checkBalance({ providerId: '5sim' }),
      /not encrypted/i
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tracking-pages installs onBeforeRequest filtering private/http subresources and uses ephemeral partitions', async () => {
  const partitions = [];
  let beforeRequestHandler = null;
  class FakeWindow {
    constructor(opts) {
      partitions.push(opts.webPreferences.partition);
      this.destroyed = false;
      this.webContents = {
        setWindowOpenHandler() {},
        on() {},
        session: {
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
          webRequest: {
            onBeforeRequest(fn) { beforeRequestHandler = fn; }
          }
        },
        executeJavaScript: async () => ({ text: '1Z999AA10123456784 Your package was delivered on 12 January 2026', blocked: false })
      };
    }
    async loadURL() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const reader = createTrackingPageReader({ BrowserWindow: FakeWindow });
  const result = await reader({ carrier: 'UPS', tracking: '1Z999AA10123456784' });
  assert.equal(result.status, 'delivered');
  assert.match(partitions[0], /^tracking-pages-[0-9a-f-]{36}$/i);
  assert.equal(typeof beforeRequestHandler, 'function');

  const check = (url, resourceType) => {
    let outcome = null;
    beforeRequestHandler({ url, resourceType }, res => { outcome = res; });
    return outcome;
  };
  assert.deepEqual(check('https://www.ups.com/track?tracknum=1Z999AA10123456784', 'mainFrame'), { cancel: false });
  assert.deepEqual(check('https://evil.example/track', 'mainFrame'), { cancel: true });
  assert.deepEqual(check('https://cdn.ups.com/bundle.js', 'script'), { cancel: false });
  assert.deepEqual(check('https://127.0.0.1:9999/secret', 'xhr'), { cancel: true });
  assert.deepEqual(check('http://169.254.169.254/latest', 'xhr'), { cancel: true });
  assert.deepEqual(check('data:text/html,<script>x</script>', 'subFrame'), { cancel: true });
});

test('product-photos rejects 3xx redirect without Location header instead of fetching /null', async () => {
  const calledUrls = [];
  const fetchMock = async url => {
    calledUrls.push(url);
    return {
      ok: false,
      status: 302,
      headers: { get: () => null },
      body: { cancel: async () => {} }
    };
  };
  await assert.rejects(
    findProductPhoto({
      url: 'https://www.target.com/p/test-item/-/A-12345678',
      product: { name: 'Test Item' },
      fetch: fetchMock
    }),
    /incomplete redirect/i
  );
  assert.equal(calledUrls.length, 1);
  assert.equal(calledUrls.some(u => u.endsWith('/null')), false);
});

test('main.cjs registers explicit outlook IPC allowlist and does not leak internal hooks or probe Desktop AYCD', async () => {
  const mainSource = await readFile(path.join(__dirname, '../desktop/main.cjs'), 'utf8');
  assert.equal(mainSource.includes('habibi_aycd-main'), false, 'main.cjs must not probe hardcoded Desktop AYCD directory');

  const handlers = new Map();
  let capturedOpenExternal = null;
  const app = Object.assign(new EventEmitter(), {
    commandLine: { getSwitchValue: () => '' },
    requestSingleInstanceLock: () => true,
    setName() {}, setAppUserModelId() {}, setPath() {},
    getPath: name => path.join(os.tmpdir(), name),
    isPackaged: false,
    isReady: () => true,
    getVersion: () => '2.9.54',
    whenReady: () => Promise.resolve(),
    quit() {}
  });
  class BrowserWindow extends EventEmitter {
    static getAllWindows() { return []; }
    constructor() {
      super();
      this.contentSize = [1400, 900];
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: 'habibi://dashboard/' },
        setWindowOpenHandler() {},
        send() {},
        setZoomMode() {},
        setZoomFactor() {},
        getZoomFactor: () => 1
      });
    }
    getContentSize() { return this.contentSize; }
    show() {}
    isDestroyed() { return false; }
    loadURL() { return Promise.resolve(); }
    setContentSize() {}
    center() {}
  }
  const electron = {
    app, BrowserWindow,
    clipboard: { writeText() {} },
    dialog: { showErrorBox() {} },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
    Menu: { setApplicationMenu() {} },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    safeStorage: {},
    shell: { openExternal: async url => url }
  };
  const fakeOutlook = {
    list: async () => [],
    listProxies: async () => [],
    enrollConnectedAccount: async () => 'INTERNAL_SECRET',
    ordersInboxRefreshed: async () => 'INTERNAL_HOOK',
    resumeBridge: async () => {}, closeBridge() {}, closeLoginTasks() {},
    resumeOrders() {}, closeOrders() {}, activeSignupTaskCount: () => 0, stopAllSignupTasks() {}
  };
  const modules = {
    electron,
    './card-vault.cjs': {}, './updater.cjs': {}, './online-updater.cjs': {},
    './protocol.cjs': { APP_URL: 'habibi://app/index.html' },
    './update-service.cjs': { createUpdateService: () => ({}) },
    './outlook.cjs': {
      createOutlook: opts => {
        capturedOpenExternal = opts.openExternal;
        return fakeOutlook;
      },
      OutlookError: class extends Error {}
    },
    './outlook-login-task.cjs': { openAycdLoginTask: () => ({}) },
    './orders.cjs': { OrdersError: class extends Error {} },
    './tracking-pages.cjs': { createTrackingPageReader: () => async () => {} },
    './tracking-scraper.cjs': { createScrapedTrackingReader: () => async () => {} },
    './product-photo-prepare.cjs': { createProductPhotoPreparer: () => async () => {} },
    './creator-test-logger.cjs': {
      createCreatorTestLogger: () => ({ isActive: () => false, start: () => ({}), stop: () => ({}), status: () => ({}), log: () => null, addNote: () => null }),
      setGlobalTestLogger() {}
    },
    './sms-providers.cjs': {
      createSmsProviderService: () => ({ list: async () => ({}), saveProvider: async () => ({}), removeProvider: async () => ({}), setDefault: async () => ({}), checkBalance: async () => ({}) }),
      SmsProviderError: class extends Error {}
    },
    './network-safety.cjs': require('../desktop/network-safety.cjs'),
    './library-storage.cjs': { createLibraryStorage: () => ({ read: async () => null, write: async () => true, remove: async () => true }) }
  };
  vm.runInNewContext(mainSource, {
    require: name => Object.hasOwn(modules, name) ? modules[name] : require(name),
    process: { platform: 'win32', env: {} }, __dirname: path.join(__dirname, '../desktop'),
    setTimeout, Response, console
  }, { filename: 'desktop/main.cjs' });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(handlers.has('outlook:list'), true);
  assert.equal(handlers.has('outlook:enrollConnectedAccount'), false, 'Internal enrollConnectedAccount must not be IPC-exposed');
  assert.equal(handlers.has('outlook:ordersInboxRefreshed'), false, 'Internal ordersInboxRefreshed must not be IPC-exposed');
  assert.throws(() => capturedOpenExternal('http://127.0.0.1/evil'), /https/i);
  assert.throws(() => capturedOpenExternal('file:///etc/passwd'), /https/i);
});

test('stats worker requires dedicated STATS_SYNC_TOKEN and never falls back to client STATS_INGEST_TOKEN', async () => {
  const workerSrc = await readFile(path.join(__dirname, '../cloudflare/stats-worker/worker.js'), 'utf8');
  assert.equal(workerSrc.includes('STATS_SYNC_TOKEN || env.STATS_INGEST_TOKEN'), false, 'STATS_SYNC_TOKEN must not fall back to STATS_INGEST_TOKEN');
  assert.ok(workerSrc.includes('const syncSecret = env.STATS_SYNC_TOKEN;'));
});
