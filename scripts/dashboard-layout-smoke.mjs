import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { setOrderDates, setOrderFilters } from './order-ui-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-dashboard-layout-'));
const profile = path.join(directory, 'profile');
const archive = process.env.HABIBI_TEST_ASAR;
const output = path.join(root, 'build/dashboard-layout-qa');
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';
const now = new Date().toISOString();
const day = offset => { const date = new Date(); date.setDate(date.getDate() + offset); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); };
const base = (id, status, products = [], packages = []) => ({ id, key: id, retailer: 'Target', orderNumber: '91200390000000' + id.length, status,
  partial: false, checkoutOutcome: 'succeeded', checkoutEvidence: 'email', checkoutAt: now, orderedAt: now, firstSeenAt: now, lastSeenAt: now,
  amount: { cents: 6396, currency: 'USD' }, products, packages, events: [], issues: [], needsReview: false, fingerprint: id, sources: [] });
const product = (name, quantity) => ({ name, quantity, photo: pixel, unitPrice: { cents: 3499, currency: 'USD' } });
const orders = [
  base('booster', 'delivered', [product('Pokemon TCG: Mega Evolution-Delta Reign Booster Bundle', 100)]),
  { ...base('trainer', 'shipped', [product('Pokémon Trading Card Game: Mega Evolution— Delta Reign Elite Trainer Box', 18)], [{ tracking: '1ZTEST000000000001', carrier: 'UPS', expectedDelivery: day(3) }, { tracking: '1ZTEST000000000005', carrier: 'USPS', expectedDelivery: day(4) }, { tracking: '1ZTEST000000000006', carrier: 'FedEx', expectedDelivery: 'By end of day' }]), shippingAddress: '123 Sample Road, Wayne, NJ 07470' },
  base('keyboard', 'ordered', [product('Clickeez Series 3 Keyboard Mega Pack Toy', 2)]),
  base('past-eta', 'shipped', [], [{ tracking: '1ZTEST000000000002', carrier: 'UPS', expectedDelivery: day(-3) }]),
  base('no-eta', 'shipped', [], [{ tracking: '1ZTEST000000000003', carrier: 'UPS' }]),
  base('unrecorded', 'shipped'),
  base('done', 'delivered', [], [{ tracking: '1ZTEST000000000004', status: 'delivered', carrier: 'UPS', expectedDelivery: day(1) }]),
  { ...base('canceled-one', 'canceled'), canceledAt: now },
  { ...base('canceled-two', 'canceled'), canceledAt: now },
  { ...base('older-canceled', 'canceled'), checkoutAt: day(-45), orderedAt: day(-45), canceledAt: now },
  { ...base('declined', 'declined'), checkoutOutcome: 'declined', declinedAt: now, attempt: true },
];
const workspace = { version: 1, orders, settings: { accountIds: ['synthetic'], days: 30, automatic: false }, checkpoints: {}, sourceConflicts: [], scanCoverage: [], tracking: { automatic: false, refreshMinutes: 30, running: false } };
let desktop, page;
const errors = [];
const nav = label => page.locator('aside').getByRole('button', { name: label, exact: true });
const dashboard = () => page.getByRole('region', { name: 'Dashboard workspace', exact: true });
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function resize(width, height, factor) {
  const native = await desktop.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows()[0]; window.setContentSize(...size); return window.getContentSize(); }, [width, height]);
  await page.waitForFunction(({ width, height, factor }) => Math.abs(innerWidth * factor - width) < 2 && Math.abs(innerHeight * factor - height) < 2, { width: native[0], height: native[1], factor });
  await settle();
}
async function capture(name) {
  await settle();
  const png = await desktop.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await writeFile(path.join(output, name), Buffer.from(png, 'base64'));
}

try {
  await mkdir(profile); await mkdir(output, { recursive: true });
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-dashboard-layout-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const electron = require('electron');
    ${archive ? `electron.app.getAppPath = () => ${JSON.stringify(archive)};` : ''}
    const NativeWindow = electron.BrowserWindow;
    function FixtureWindow(options) { return new NativeWindow({ ...options, show: false, webPreferences: { ...options.webPreferences, offscreen: true, backgroundThrottling: false } }); }
    Object.setPrototypeOf(FixtureWindow, NativeWindow); FixtureWindow.prototype = NativeWindow.prototype;
    NativeWindow.prototype.show = function() {};
    const facade = Object.create(electron);
    Object.defineProperty(facade, 'BrowserWindow', { value: FixtureWindow });
    const Module = require('node:module'), load = Module._load;
    Module._load = function(request, ...args) { return request === 'electron' ? facade : load.call(this, request, ...args); };
    const workspace = ${JSON.stringify(workspace)};
    globalThis.dashboardFixture = { workspace, reads: 0, statusReads: 0, pending: 0, peak: 0, delay: 0 };
    const readOrders = async () => {
      const fixture = globalThis.dashboardFixture;
      fixture.reads++;
      fixture.pending++;
      fixture.peak = Math.max(fixture.peak, fixture.pending);
      try {
        if (fixture.delay) await new Promise(resolve => setTimeout(resolve, fixture.delay));
        return structuredClone(workspace);
      } finally { fixture.pending--; }
    };
    const readStatus = () => {
      globalThis.dashboardFixture.statusReads++;
      return { running: false, checked: 0, matched: 0, errors: [] };
    };
    ${archive ? `
      const handle = electron.ipcMain.handle.bind(electron.ipcMain);
      const fixtures = { 'outlook:ordersList': readOrders, 'outlook:ordersStatus': readStatus, 'outlook:list': () => [] };
      electron.ipcMain.handle = (channel, listener) => handle(channel, fixtures[channel] ? async () => ({ value: await fixtures[channel]() }) : listener);
    ` : `
      const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
      outlook.createOutlook = () => ({ async listProxies() { return []; }, async resumeBridge() {}, closeBridge() {}, closeLoginTasks() {}, resumeOrders() {}, closeOrders() {}, async list() { return []; }, async ordersList() { return readOrders(); }, async ordersStatus() { return readStatus(); } });
    `}
    require(${JSON.stringify(path.join(archive || root, 'desktop/main.cjs'))});
  `);
  if (!archive) await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, '--user-data-dir=' + profile], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow(); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  await dashboard().getByText('100×', { exact: true }).waitFor();
  let checked = 0;
  for (const [preset, label, factor] of [['default', 'Default', 1], ['compact', 'Compact', .9], ['comfortable', 'Comfortable', 1.15]]) {
    await nav('Settings & Backup').click();
    await page.getByRole('radio', { name: label, exact: true }).check();
    if (preset !== 'default') await page.waitForFunction(preset => localStorage.getItem('habibi-app-size') === preset, preset);
    await nav('Dashboard').click(); await dashboard().getByText('100×', { exact: true }).waitFor();
    for (const [width, height] of [[1400, 900], [2200, 800], [1920, 1080], [1024, 700]]) {
      await resize(width, height, factor);
      for (const dark of [false, true]) {
        if (await page.locator('html').evaluate(element => element.classList.contains('dark')) !== dark) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
        await settle();
        const geometry = await dashboard().evaluate(element => {
          const rect = el => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom }; };
          const products = [...element.querySelectorAll('.nd-products li')].map(li => { const title = li.querySelector('div > span'); return { row: rect(li), photo: rect(li.querySelector('.ord-product-photo')), title: rect(title), titleClipped: title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1, retailer: rect(li.querySelector('small')), quantity: rect(li.querySelector('strong')) }; });
          const cards = [...element.querySelectorAll('.nd-products,.nd-delivery-tracker')].map(card => ({ card: rect(card), last: rect(card.querySelector('li:last-child')), link: rect(card.querySelector('.nd-card-link')), heading: rect(card.querySelector('.nd-card-heading')) }));
          const stats = [...element.querySelectorAll('.nd-stat')].map(card => ({ card: rect(card), content: rect(card.querySelector('.nd-stat-content')) }));
          const ranks = [...element.querySelectorAll('.nd-product-rank')].map(rank => ({ circle: rect(rank), number: rect(rank.firstElementChild), lineHeight: getComputedStyle(rank.firstElementChild).lineHeight }));
          const progress = { card: rect(element.querySelector('.nd-progress')), labels: [...element.querySelectorAll('.nd-progress-legend li')].map(rect) };
          const period = element.querySelector('.nd-period select'), periodBox = period.getBoundingClientRect();
          const periodReachable = document.elementFromPoint((periodBox.left + periodBox.right) / 2, (periodBox.top + periodBox.bottom) / 2) === period;
          return { products, cards, stats, ranks, progress, periodReachable, width: element.clientWidth, font: getComputedStyle(element.querySelector('.nd-products li > div > span')).fontSize, text: element.textContent, scroll: element.scrollHeight - element.clientHeight, horizontal: element.scrollWidth - element.clientWidth };
        });
        for (const row of geometry.products) {
          for (const key of ['photo', 'title', 'retailer', 'quantity']) assert.ok(row[key].top >= row.row.top - 1 && row[key].bottom <= row.row.bottom + 1, `${preset} ${width}×${height}: ${key} fits its product row: ${JSON.stringify(row)}`);
          assert.ok(row.title.bottom <= row.retailer.top + 1, 'Product name and retailer never overlap.');
          assert.ok(row.title.right <= row.quantity.left + 1, 'Product text never overlaps quantity.');
          assert.ok(row.quantity.right <= row.row.right + 1, 'Product quantity stays inside its row.');
        }
        for (const card of geometry.cards) {
          assert.ok(card.last.bottom <= card.card.bottom, `${preset} ${width}: list content fits its card.`);
          assert.ok(card.link.top >= card.heading.top - 1 && card.link.bottom <= card.heading.bottom + 1, 'View all stays in the card heading.');
        }
        for (const stat of geometry.stats) assert.ok(stat.content.bottom <= stat.card.bottom - 2, `${preset} ${width}: summary content fits: ${JSON.stringify(stat)}`);
        for (const { circle, number } of geometry.ranks) {
          assert.ok(Math.abs(circle.left + circle.right - number.left - number.right) <= 1, 'Rank number is horizontally centered.');
          assert.ok(Math.abs(circle.top + circle.bottom - number.top - number.bottom) <= 1, 'Rank number is vertically centered.');
        }
        assert.equal(geometry.stats.length, 3, 'Three summary cards match the approved layout.');
        if (geometry.width > 710) {
          assert.ok(geometry.stats.every(stat => stat.card.top === geometry.stats[0].card.top), 'Summary cards share one row.');
          assert.equal(geometry.cards[0].card.top, geometry.cards[1].card.top, 'Products and deliveries stay beside each other.');
        }
        assert.ok(geometry.horizontal <= 1, 'Dashboard has no horizontal overflow.');
        assert.ok(geometry.periodReachable, 'The banner never covers the date selector.');
        for (const label of geometry.progress.labels) assert.ok(label.bottom <= geometry.progress.card.bottom - 2, `${preset} ${width}: progress labels fit.`);
        assert.equal(geometry.font, '13px', 'Maximizing the window does not enlarge product text.');
        if (preset === 'default' && width === 1400) assert.ok(geometry.products.every(row => !row.titleClipped), 'The full sample product titles fit in two lines at normal size.');
        assert.doesNotMatch(geometry.text, /Saved email and Discord evidence|Saved delivery estimates|Originally ordered units|without an ETA/);
        if (preset === 'default' && width !== 1024) assert.ok(geometry.scroll <= 2, `${width}×${height}: normal dashboard fits vertically (${geometry.scroll}px overflow).`);
        if (preset === 'default' && [1400, 2200].includes(width)) await capture(`${width}-${dark ? 'dark' : 'light'}.png`);
        checked++;
      }
    }
  }
  await resize(1400, 900, 1.15);
  await page.evaluate(() => { window.dashboardMutations = 0; window.dashboardObserver = new MutationObserver(records => window.dashboardMutations += records.length); window.dashboardObserver.observe(document.querySelector('.neon-dashboard'), { childList: true, characterData: true, subtree: true }); });
  const reads = await desktop.evaluate(() => globalThis.dashboardFixture.reads);
  await desktop.evaluate(async (_electron, reads) => { while (globalThis.dashboardFixture.reads < reads + 2) await new Promise(resolve => setTimeout(resolve, 50)); }, reads);
  assert.equal(await page.evaluate(() => window.dashboardMutations), 0, 'Unchanged background polls leave dashboard content untouched.');
  await desktop.evaluate(() => { globalThis.dashboardFixture.workspace.orders[0].products[0].quantity = 101; });
  await dashboard().getByText('101×', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => window.dashboardMutations) > 0, 'Live nested product updates still reach the dashboard.');
  await page.evaluate(() => window.dashboardObserver.disconnect());
  assert.match(await dashboard().locator('.nd-confirmed.nd-stat .nd-stat-value').innerText(), /^9$/);
  assert.match(await dashboard().locator('.nd-canceled.nd-stat .nd-stat-value').innerText(), /^3$/);
  assert.match(await dashboard().locator('.nd-retained .nd-stat-value').innerText(), /^77.8%$/);
  assert.match(await dashboard().locator('.nd-progress-total').innerText(), /7 active.*of 9 checkouts/s);
  assert.match(await dashboard().locator('.nd-delivery-address').first().innerText(), /123 Sample Road/);
  assert.equal(await dashboard().locator('.nd-delivery-date-text').count(), 1, 'Unparsed estimates get an ETA badge, not an invented date.');
  await dashboard().getByRole('button', { name: 'Share dashboard', exact: true }).click();
  const share = page.getByRole('dialog', { name: 'Share Dashboard', exact: true });
  const sharePreview = share.getByRole('img', { name: 'Dashboard share preview' });
  await sharePreview.waitFor();
  assert.deepEqual(await sharePreview.evaluate(async image => { await image.decode(); return [image.naturalWidth, image.naturalHeight]; }), [2526, 1600], 'The desktop app renders the updated recap image.');
  await share.getByRole('button', { name: 'Save Image', exact: true }).waitFor({ state: 'visible' });
  await share.getByRole('button', { name: 'Close share dashboard', exact: true }).click();
  await dashboard().getByRole('combobox', { name: 'Report date range', exact: true }).selectOption('custom');
  await dashboard().getByLabel('Report start date', { exact: true }).fill(day(2));
  await dashboard().getByRole('alert').filter({ hasText: 'Choose a valid start and end date.' }).waitFor();
  await dashboard().getByRole('combobox', { name: 'Report date range', exact: true }).selectOption('last30');
  await desktop.evaluate((_electron, today) => {
    const orders = globalThis.dashboardFixture.workspace.orders;
    const trainer = orders.find(order => order.id === 'trainer');
    trainer.recipientName = 'Avery Brooks';
    trainer.packages.forEach(parcel => { parcel.status = 'in_transit'; });
    trainer.packages.push(...Array.from({ length: 4 }, (_, index) => ({
      tracking: '9400000000000000000743' + index, carrier: 'USPS', status: index < 2 ? 'out_for_delivery' : 'in_transit',
      expectedDelivery: today,
    })));
    orders.find(order => order.id === 'past-eta').packages[0].status = 'in_transit';
    const delivered = orders.find(order => order.id === 'done').packages[0];
    delivered.deliveredAt = today;
    orders.find(order => order.id === 'done').packages.push({
      tracking: '1ZTEST000000000009', carrier: 'UPS', status: 'delivered', statusSource: 'carrier', lastChecked: today,
    });
    orders.find(order => order.id === 'booster').manualDetails = { shippingStatus: 'delivered', packages: [], updatedAt: today };
  }, day(0));
  await dashboard().getByRole('button', { name: 'View all deliveries', exact: true }).click();
  const calendar = page.getByRole('region', { name: 'Delivery calendar', exact: true });
  const dayPanel = page.getByRole('region', { name: /^Deliveries for / });
  await dayPanel.getByText('7 deliveries', { exact: true }).waitFor();
  const todayCell = calendar.locator('[aria-current="date"]');
  assert.match(await todayCell.getAttribute('aria-label'), /In transit 2, Out for delivery 2, Delivered 3 \(includes confirmation dates\)/);
  assert.equal(await dayPanel.getByRole('article').count(), 4);
  assert.ok(await dayPanel.getByText('Avery Brooks', { exact: true }).first().isVisible());
  const parcel = dayPanel.getByRole('article').first();
  await parcel.getByText('123 Sample Road, Wayne, NJ 07470', { exact: true }).waitFor();
  await parcel.getByText('USPS:', { exact: true }).waitFor();
  await parcel.getByText('Target', { exact: true }).waitFor();
  await parcel.getByText('Pokémon Trading Card Game: Mega Evolution— Delta Reign Elite Trainer Box', { exact: true }).waitFor();
  for (const dark of [false, true]) {
    if (await page.locator('html').evaluate(element => element.classList.contains('dark')) !== dark) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    const geometry = await calendar.evaluate(element => {
      const body = element.getBoundingClientRect(), detail = element.nextElementSibling.getBoundingClientRect();
      const footer = element.querySelector('footer').getBoundingClientRect();
      return { beside: body.top === detail.top && body.right < detail.left, footer: footer.bottom <= innerHeight };
    });
    assert.deepEqual(geometry, { beside: true, footer: true }, 'Calendar and day cards fit side by side with their shortcuts below.');
    await capture('delivery-tracker-' + (dark ? 'dark' : 'light') + '.png');
  }
  await dayPanel.getByRole('button', { name: 'Next delivery page', exact: true }).click();
  const completed = dayPanel.getByRole('region', { name: 'Delivered', exact: true });
  await completed.getByText('Carrier confirmed delivery', { exact: true }).waitFor();
  await completed.getByText('Saved as delivered', { exact: true }).waitFor();
  assert.equal(await completed.getByRole('article').count(), 3);
  const month = await calendar.getByRole('heading', { level: 2 }).innerText();
  await calendar.getByRole('button', { name: 'Next month', exact: true }).click();
  assert.notEqual(await calendar.getByRole('heading', { level: 2 }).innerText(), month);
  await calendar.getByRole('button', { name: 'Previous month', exact: true }).click();
  await calendar.getByRole('heading', { name: month, exact: true }).waitFor();
  await calendar.getByRole('button', { name: 'No delivery date 1', exact: true }).click();
  await page.getByRole('region', { name: 'Parcels without a delivery date' }).getByText('1ZTEST000000000006', { exact: true }).waitFor();
  await todayCell.focus();
  await todayCell.press('ArrowRight');
  assert.notEqual(await todayCell.getAttribute('aria-pressed'), 'true');
  await todayCell.click();
  await dayPanel.getByRole('button', { name: /^Avery Brooks, view Target order / }).first().click();
  const main = page.getByRole('main');
  const rows = () => main.locator('.ord-timeline-row');
  await main.getByRole('complementary', { name: 'Order details' }).getByRole('region', { name: 'Shipping', exact: true }).waitFor();
  assert.equal(await rows().count(), 1);
  const tabs = main.getByRole('navigation', { name: 'Orders views', exact: true });
  await tabs.getByRole('button', { name: 'Delivery Tracker', exact: true }).click();
  await calendar.getByRole('button', { name: 'View all 2 delivered orders', exact: true }).click();
  await main.getByText('Showing 1–2 of 2 orders', { exact: true }).waitFor();
  assert.equal(await rows().locator('.ord-status').filter({ hasText: /^Delivered$/ }).count(), 2);
  await main.getByRole('button', { name: 'Order date range, All time', exact: true }).waitFor();
  await tabs.getByRole('button', { name: 'Delivery Tracker', exact: true }).click();
  await calendar.getByRole('button', { name: 'Awaiting shipment 1', exact: true }).click();
  await main.getByLabel('Orders timeline', { exact: true }).waitFor();
  assert.equal(await rows().count(), 1, 'The footer leads to the order with a saved tracking number and no status.');
  await rows().getByText('Target · #' + orders.find(order => order.id === 'no-eta').orderNumber, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to Dashboard', exact: true }).click();
  await dashboard().getByRole('button', { name: 'View all orders', exact: true }).click();
  await page.getByText('From report: Dashboard active orders · 7 saved orders', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.ord-timeline-row').length === 7);
  assert.equal(await rows().count(), 7, 'Most Ordered contains only currently retained successful checkouts.');

  const range = () => page.getByRole('main').getByLabel('Report date range', { exact: true });
  const back = () => page.getByRole('button', { name: 'Back to Dashboard', exact: true }).click();
  await back();
  await range().selectOption('today');
  await nav('Orders').click();
  const orderDate = () => main.getByRole('button', { name: /^Order date range,/ });
  await orderDate().filter({ hasText: 'Today' }).waitFor();
  await setOrderFilters(main, { status: 'all' });
  assert.equal(await rows().count(), 11, 'Orders placed earlier but canceled today are included by their cancellation date.');
  await nav('Dashboard').click();
  await range().waitFor();
  assert.equal(await range().inputValue(), 'today');
  await nav('Orders').click();
  await orderDate().filter({ hasText: 'Today' }).waitFor();
  await setOrderDates(main, 'Past two weeks');
  await main.getByRole('button', { name: 'Confirmed (7)', exact: true }).click();
  assert.equal(await rows().count(), 7, 'Confirmed uses the active subset of the historical Dashboard checkouts.');
  assert.equal(await rows().getByText('Canceled', { exact: true }).count(), 0, 'Canceled orders are not active confirmations.');
  await main.getByRole('button', { name: 'Canceled (3)', exact: true }).click();
  assert.equal(await rows().count(), 3, 'The cancellation date, not purchase date, determines membership in the cancellation report.');
  assert.equal(await rows().getByText('Canceled', { exact: true }).count(), 3);
  await main.getByRole('button', { name: 'Declined (1)', exact: true }).click();
  assert.equal(await rows().count(), 1);
  assert.equal(await rows().getByText('Declined', { exact: true }).count(), 1);
  await nav('Dashboard').click();
  await range().waitFor();
  assert.equal(await range().inputValue(), 'last14', 'Changing the Orders date also changes Dashboard.');
  await dashboard().getByRole('button', { name: 'View all deliveries', exact: true }).click();
  await calendar.waitFor();
  await dayPanel.getByText('7 deliveries', { exact: true }).waitFor();
  await back();
  await range().waitFor();
  assert.equal(await range().inputValue(), 'last14', 'Calendar navigation keeps the shared order date range intact.');
  await page.evaluate(() => {
    const interval = window.setInterval;
    window.setInterval = (callback, delay, ...args) => interval(callback, delay === 5000 ? 75 : delay, ...args);
  });
  await nav('Orders').click();
  await main.getByLabel('Orders timeline', { exact: true }).waitFor();
  const beforeTracking = await desktop.evaluate(() => {
    const fixture = globalThis.dashboardFixture;
    fixture.delay = 220;
    fixture.peak = fixture.pending;
    return { reads: fixture.reads, statusReads: fixture.statusReads };
  });
  await main.getByRole('navigation', { name: 'Orders views', exact: true }).getByRole('button', { name: 'Delivery Tracker', exact: true }).click();
  await dayPanel.getByText('7 deliveries', { exact: true }).waitFor();
  const trackingPolls = await desktop.evaluate(async (_electron, start) => {
    const fixture = globalThis.dashboardFixture;
    const deadline = Date.now() + 20_000;
    while ((fixture.reads < start.reads + 3 || fixture.pending) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    return { refreshed: fixture.reads >= start.reads + 3, peak: fixture.peak, balanced: fixture.reads - start.reads === fixture.statusReads - start.statusReads };
  }, beforeTracking);
  assert.deepEqual(trackingPolls, { refreshed: true, peak: 1, balanced: true }, 'Tracker shares a single Orders polling loop.');
  assert.deepEqual(errors, []);
  console.log(`PASS: ${checked} dashboard layouts, shared date filters, Orders outcomes, calendar navigation and parcel cards, Share preview, and non-overlapping background refreshes.`);
} catch (error) {
  if (desktop) await capture('failure.png').catch(() => {});
  throw error;
} finally {
  await desktop?.close();
  const target = await realpath(directory); assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-dashboard-layout-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
