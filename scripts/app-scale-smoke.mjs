import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import * as asar from '@electron/asar';
import { benchmarkProfiles, benchmarkCard, benchmarkGroup } from './performance-fixture.mjs';

// All storage, mailbox data and orders are fictional and isolated from the installed app.
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-app-scale-'));
const profile = path.join(directory, 'profile');
const archive = process.env.HABIBI_TEST_ASAR;
const output = path.join(root, 'build/app-scale-qa');
const presets = [['compact', 'Compact', .9], ['default', 'Default', 1], ['comfortable', 'Comfortable', 1.15]];
const date = new Date().toISOString();
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';
const orders = Array.from({ length: 3 }, (_, i) => ({
  id: 'scale-order-' + i, key: 'scale-order-' + i, retailer: 'Target', orderNumber: 'SCALE000' + i,
  status: 'ordered', partial: false, checkoutOutcome: 'succeeded', checkoutEvidence: 'email',
  checkoutAt: date, orderedAt: date, firstSeenAt: date, lastSeenAt: date,
  amount: { cents: 2499 * (i + 1), currency: 'USD' },
  products: [{ name: 'Fictional sizing product ' + (i + 1), quantity: i + 1, photo: pixel, unitPrice: { cents: 2499, currency: 'USD' } }],
  packages: [], events: [], issues: [], needsReview: false, fingerprint: 'scale-' + i, sources: [],
  originalRecipient: 'recipient@example.test', recipientName: 'Sample Recipient', shippingAddress: '123 Test Lane, Sample City, NJ, 07004',
}));
const workspace = {
  version: 1, orders, settings: { accountIds: ['synthetic-mailbox'], days: 30, automatic: false }, checkpoints: {},
  sourceConflicts: [], scanCoverage: [], tracking: { automatic: false, refreshMinutes: 30, running: false },
};
let desktop, page, sharedChunk, passed = 0;
const errors = [];
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const nav = label => page.locator('aside').first().getByRole('button', { name: label, exact: true });
const zoom = () => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());

async function settleViewport() {
  const native = await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; return { size: window.getContentSize(), factor: window.webContents.getZoomFactor() }; });
  await page.waitForFunction(({ size, factor }) => Math.abs(innerWidth * factor - size[0]) < 2 && Math.abs(innerHeight * factor - size[1]) < 2, native);
  await settle();
}

async function capture(name) {
  const png = await desktop.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await writeFile(path.join(output, name), Buffer.from(png, 'base64'));
}

async function resize(width, height) {
  await desktop.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
  await settleViewport();
}

async function assertViewport(label) {
  const geometry = await page.evaluate(() => {
    const root = document.getElementById('root').firstElementChild.getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, root: { x: root.x, y: root.y, right: root.right, bottom: root.bottom }, scrollWidth: document.documentElement.scrollWidth };
  });
  assert.ok(geometry.root.x >= -1 && geometry.root.y >= -1, label + ': shell starts in viewport.');
  assert.ok(geometry.root.right <= geometry.width + 2 && geometry.root.bottom <= geometry.height + 2, label + ': shell fits viewport.');
  assert.ok(Math.abs(geometry.root.right - geometry.width) <= 2 && Math.abs(geometry.root.bottom - geometry.height) <= 2, label + ': shell fills the viewport without blank strips.');
  const physical = await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; return { size: window.getContentSize(), factor: window.webContents.getZoomFactor() }; });
  assert.ok(Math.abs(geometry.width * physical.factor - physical.size[0]) < 2 && Math.abs(geometry.height * physical.factor - physical.size[1]) < 2, label + ': native content size agrees with scaled CSS viewport.');
  assert.ok(geometry.scrollWidth <= geometry.width + 2, label + ': app has no horizontal page overflow.');
}

async function connectStore() {
  await page.evaluate(async chunk => {
    const exports = await import('habibi://dashboard/assets/' + chunk);
    window.scaleFixtureStore = Object.values(exports).find(value => typeof value === 'function' && value.getState && value.persist && Array.isArray(value.getState().profiles));
    if (!window.scaleFixtureStore) throw Error('The production profile store was not found.');
  }, sharedChunk);
}

async function launch() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, '--user-data-dir=' + profile], env, timeout: 30000 });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('main').waitFor(); await connectStore(); await settle();
}

async function choosePreset(id, label, factor) {
  await nav('Settings & Backup').click();
  const group = page.getByRole('radiogroup', { name: 'App size', exact: true });
  await group.getByRole('radio', { name: label, exact: true }).check();
  await page.waitForFunction(id => localStorage.getItem('habibi-app-size') === id, id);
  assert.ok(Math.abs(await zoom() - factor) < .00001, 'Desktop applies the ' + label + ' zoom factor.');
  assert.equal(await group.getByRole('radio', { name: label, exact: true }).isChecked(), true);
  await settleViewport();
}

try {
  await mkdir(profile); await mkdir(output, { recursive: true });
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-app-scale-fixture', version: '2.9.11', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const electron = require('electron');
    ${archive ? `electron.app.getAppPath = () => ${JSON.stringify(archive)};` : ''}
    // Offscreen windows keep screenshots reliable without disturbing the desktop.
    const NativeBrowserWindow = electron.BrowserWindow;
    function FixtureWindow(options) { return new NativeBrowserWindow({ ...options, show: false, webPreferences: { ...options.webPreferences, offscreen: true, backgroundThrottling: false } }); }
    FixtureWindow.prototype = NativeBrowserWindow.prototype;
    Object.setPrototypeOf(FixtureWindow, NativeBrowserWindow);
    NativeBrowserWindow.prototype.show = function() {};
    const facade = Object.create(electron);
    Object.defineProperty(facade, 'BrowserWindow', { value: FixtureWindow });
    const Module = require('node:module'), load = Module._load;
    Module._load = function(request, ...args) { return request === 'electron' ? facade : load.call(this, request, ...args); };
    const workspace = ${JSON.stringify(workspace)};
    ${archive ? `
    const handle = electron.ipcMain.handle.bind(electron.ipcMain);
    const fixtures = {
      'outlook:ordersList': () => structuredClone(workspace),
      'outlook:ordersStatus': () => ({ running: false, checked: 0, matched: 0, errors: [], runId: null }),
      'outlook:list': () => [],
    };
    electron.ipcMain.handle = (channel, listener) => handle(channel, fixtures[channel] ? async () => ({ value: fixtures[channel]() }) : listener);
    ` : `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    outlook.createOutlook = () => ({
      async listProxies() { return []; }, async resumeBridge() {}, closeBridge() {}, closeLoginTasks() {}, resumeOrders() {}, closeOrders() {},
      async list() { return []; }, async ordersList() { return structuredClone(workspace); },
      async ordersStatus() { return { running: false, checked: 0, matched: 0, errors: [], runId: null }; },
    });
    `}
    require(${JSON.stringify(path.join(archive || root, 'desktop/main.cjs'))});
  `);
  if (!archive) await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const assets = archive ? asar.listPackage(archive).map(entry => path.basename(entry)) : await readdir(path.join(directory, 'dist/assets'));
  sharedChunk = assets.find(name => /^jsx-runtime-.*\.js$/.test(name)); assert.ok(sharedChunk);
  await launch();
  assert.equal(await zoom(), 1, 'A new user starts at Default size.');
  await page.evaluate(({ profiles, card, group }) => {
    window.scaleFixtureStore.setState({ profiles, cards: [card], groups: [group], history: [], preview: null, activeTab: 'settings', filterGroupId: group.id,
      incompleteView: false, viewMode: 'table', selectedProfileIds: [], searchQuery: '', globalProfileSearch: '', filterStatus: 'all' });
    localStorage.setItem('habibi-whats-new-2.9.11', '1');
  }, { profiles: benchmarkProfiles(6), card: benchmarkCard, group: benchmarkGroup });

  await choosePreset('comfortable', 'Comfortable', 1.15);
  for (const width of [1120, 1121, 1400, 1401]) for (const height of [810, 811]) {
    await resize(width, height);
    const native = await desktop.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; return { size: window.getContentSize(), factor: window.webContents.getZoomFactor() }; });
    const expected = { width: native.size[0] <= 1120 ? 'narrow' : native.size[0] <= 1400 ? 'medium' : 'wide', short: native.size[1] <= 810 ? 'true' : 'false' };
    await page.waitForFunction(expected => document.documentElement.dataset.appLayoutWidth === expected.width && document.documentElement.dataset.appLayoutShort === expected.short, expected);
    const geometry = await page.evaluate(() => ({ css: [innerWidth, innerHeight], attrs: { width: document.documentElement.dataset.appLayoutWidth, short: document.documentElement.dataset.appLayoutShort } }));
    assert.ok(Math.abs(native.size[0] - width) <= 2 && Math.abs(native.size[1] - height) <= 2, 'Boundary fixture resizes within OS pixel-rounding tolerance.');
    assert.deepEqual(geometry.attrs, expected, 'Layout attributes match physical window thresholds at ' + width + '×' + height + '.');
    await assertViewport('Comfortable boundary ' + width + '×' + height);
    console.log('BOUNDARY: ' + JSON.stringify({ requested: [width, height], native: native.size, factor: native.factor, css: geometry.css, reconstructed: geometry.css.map(value => Math.round(value * native.factor)), attrs: geometry.attrs }));
    passed++;
  }

  const measurements = {};
  for (const [id, label, factor] of presets) {
    await resize(1400, 900); await choosePreset(id, label, factor);
    measurements[id] = await nav('Dashboard').evaluate((element, factor) => {
      const button = element.getBoundingClientRect(), icon = element.querySelector('svg').getBoundingClientRect();
      return { buttonHeight: button.height * factor, iconWidth: icon.width * factor, textSize: parseFloat(getComputedStyle(element).fontSize) * factor };
    }, factor);
    for (const [width, height] of [[1400, 900], [1024, 700]]) {
      await resize(width, height); await assertViewport(label + ' ' + width);
      for (const theme of ['light', 'dark']) {
        const dark = await page.locator('html').evaluate(element => element.classList.contains('dark'));
        if (dark !== (theme === 'dark')) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
        await page.getByRole('radiogroup', { name: 'App size', exact: true }).getByRole('radio', { name: label, exact: true }).scrollIntoViewIfNeeded();
        await assertViewport(label + ' ' + width + ' ' + theme);
        if (width === 1400) await capture(id + '-settings-' + theme + '.png');
      }
      await nav('Orders').click();
      await page.getByRole('button', { name: 'Table', exact: true }).click();
      await page.getByRole('button', { name: 'Target order SCALE0000', exact: true }).click();
      const drawer = page.getByRole('complementary', { name: 'Order details', exact: true }); await drawer.waitFor(); await settle();
      const columns = await page.evaluate(() => {
        const bounds = selector => { const b = document.querySelector(selector).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, right: b.right, bottom: b.bottom }; };
        return { table: bounds('.ord-table-panel'), drawer: bounds('.ord-drawer'), actions: bounds('.ord-table tbody .ord-actions-cell'), viewportWidth: innerWidth, viewportHeight: innerHeight };
      });
      assert.ok(columns.drawer.x > columns.table.x + columns.table.width - 2, label + ': order details stay beside the table at ' + width + '.');
      assert.ok(columns.drawer.right <= columns.viewportWidth + 2 && columns.drawer.bottom <= columns.viewportHeight + 2, label + ': order drawer stays in the window.');
      assert.ok(columns.actions.right <= columns.table.right + 2, label + ': right-side order actions remain visible.');
      await assertViewport(label + ' Orders ' + width);
      if (width === 1400) {
        const orderRow = page.getByRole('button', { name: 'Target order SCALE0000', exact: true });
        await page.evaluate(() => document.addEventListener('contextmenu', event => { window.scaleContextClick = { x: event.clientX, y: event.clientY }; }, { once: true, capture: true }));
        await orderRow.click({ button: 'right' });
        const menu = page.getByRole('menu'); await menu.waitFor();
        await menu.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {}))));
        const box = await menu.evaluate(element => { const bounds = element.getBoundingClientRect(); return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }; });
        const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 2 && box.y + box.height <= viewport.height + 2, label + ': order menu remains inside viewport.');
        const { x: clickX, y: clickY } = await page.evaluate(() => window.scaleContextClick);
        assert.ok(Math.min(Math.abs(box.x - clickX), Math.abs(box.x + box.width - clickX)) < 4 && Math.min(Math.abs(box.y - clickY), Math.abs(box.y + box.height - clickY)) < 4, label + ': order menu is anchored to the scaled pointer: ' + JSON.stringify({ box, clickX, clickY }));
        await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' });
        const handle = page.getByRole('separator', { name: 'Resize Order column', exact: true });
        const before = Number(await handle.getAttribute('aria-valuenow'));
        const minimum = Number(await handle.getAttribute('aria-valuemin'));
        const delta = before - minimum > 20 ? -16 : 16;
        const position = await handle.boundingBox();
        await page.mouse.move(position.x + position.width / 2, position.y + position.height / 2); await page.mouse.down();
        await page.mouse.move(position.x + position.width / 2 + delta, position.y + position.height / 2, { steps: 4 }); await page.mouse.up();
        await page.waitForFunction(before => Number(document.querySelector('[aria-label="Resize Order column"]').getAttribute('aria-valuenow')) !== before, before);
        const pinned = await page.locator('.ord-table tbody .ord-actions-cell').first().evaluate(element => {
          const bounds = element.getBoundingClientRect(), panel = element.closest('.ord-table-panel').getBoundingClientRect();
          return bounds.right <= panel.right + 2 && bounds.left >= panel.left;
        });
        assert.equal(pinned, true, label + ': pointer resizing preserves the pinned order action column.');
      }
      if (width === 1024) await capture(id + '-orders-minimum.png');

      await page.evaluate(() => window.scaleFixtureStore.getState().openEditProfile('bench-0'));
      const modal = page.getByRole('dialog', { name: 'Edit Profile', exact: true }); await modal.waitFor(); await settle();
      const modalBounds = await modal.locator(':scope > div').boundingBox();
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      assert.ok(modalBounds.x >= -1 && modalBounds.y >= -1 && modalBounds.x + modalBounds.width <= viewport.width + 2 && modalBounds.y + modalBounds.height <= viewport.height + 2, label + ': profile popup fits viewport.');
      const save = modal.getByRole('button', { name: 'Save Changes', exact: true }); await save.waitFor();
      const saveBounds = await save.boundingBox(); assert.ok(saveBounds.y + saveBounds.height <= viewport.height + 2, label + ': profile save remains visible.');
      await modal.getByRole('button', { name: 'Cancel', exact: true }).click(); await modal.waitFor({ state: 'hidden' });
      await nav('Settings & Backup').click();
      passed++;
    }
    await resize(1400, 900); await nav('Dashboard').click();
    await page.getByRole('button', { name: 'Share dashboard', exact: true }).click();
    const recap = page.getByRole('dialog', { name: 'Share Dashboard', exact: true });
    const preview = recap.getByRole('img', { name: 'Dashboard share preview', exact: true });
    await page.waitForFunction(() => document.querySelector('.nd-share-preview img')?.complete && !document.querySelector('.nd-share-primary')?.disabled);
    const dimensions = await preview.evaluate(image => [image.naturalWidth, image.naturalHeight]);
    assert.deepEqual(dimensions, [2526, 1600], label + ': sharing output retains its fixed resolution.');
    await recap.getByRole('button', { name: 'Close share dashboard', exact: true }).click();
    passed++;
  }
  const savedLibrary = await page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state.profiles);
  await desktop.close(); desktop = undefined; await launch();
  assert.ok(Math.abs(await zoom() - 1.15) < .00001, 'Saved Comfortable size applies after process restart.');
  assert.equal(await page.evaluate(() => localStorage.getItem('habibi-app-size')), 'comfortable');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state.profiles), savedLibrary, 'Appearance changes preserve all profile data.');
  await nav('Settings & Backup').click(); assert.equal(await page.getByRole('radio', { name: 'Comfortable', exact: true }).isChecked(), true);
  for (const key of ['buttonHeight', 'iconWidth', 'textSize']) {
    assert.ok(measurements.compact[key] < measurements.default[key] && measurements.default[key] < measurements.comfortable[key], 'Whole-app ' + key + ' scales consistently: ' + JSON.stringify(measurements));
  }
  assert.deepEqual(errors, []); passed++;
  console.log('PASS: ' + passed + ' app sizing scenarios; three presets scale text/buttons/icons, both themes, minimum-window Orders remain side by side, menus follow the pointer, column dragging preserves pinned Actions, modal actions fit, restart persists, fixed-resolution recap export, profile data unchanged.');
} catch (error) {
  if (desktop) await capture('failure.png').catch(() => {});
  throw error;
} finally {
  await desktop?.close();
  const target = await realpath(directory); assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-app-scale-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
