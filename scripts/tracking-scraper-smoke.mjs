import assert from 'node:assert/strict';
import { setOrderFilters } from './order-ui-helpers.mjs';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import parser from '../desktop/order-parser.cjs';
import fixture from './orders-fixture.cjs';
const root = process.cwd(), live = process.argv.includes('--live');
const folder = await mkdtemp(path.join(tmpdir(), 'habibi-scraper-ui-'));
const profile = path.join(folder, 'profile'), screenshots = path.join(root, 'build/scraper-review');
let desktop;
try {
  await mkdir(profile); await mkdir(screenshots, { recursive: true });
  const samples = live ? [['USPS', '9300120845500106853383'], ['FedEx', '879819995044'], ['UPS', '1Z12GG74YN15129596']]
    : [['USPS', '9400115901047177598206'], ['FedEx', '123456789012'], ['UPS', '1Z999AA10123456784']];
  const orders = samples.map(([carrier, tracking], index) => {
    const event = parser.parseOrderMessage({ id: 'receipt-' + index, accountId: 'a', from: 'orders@target.com', to: ['buyer@example.test'],
      receivedAt: '2026-10-01T12:00:00Z', subject: 'Order confirmation', body: `Order number: 8765432${index}\nOrder total: USD 129.99\nProduct: Example box Qty: 1` });
    const order = parser.buildOrder([event]); order.manualDetails = { packages: [{ carrier, tracking }] }; return order;
  });
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify({ version: 1, parserVersion: parser.PARSER_VERSION,
    settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders }));
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'habibi-scraper-ui-test', main: 'main.cjs' }));
  await writeFile(path.join(folder, 'main.cjs'), `
    const orders = require(${JSON.stringify(path.join(root, 'desktop/orders.cjs'))});
    const original = orders.createOrders;
    const reader = ${live ? `require(${JSON.stringify(path.join(root, 'desktop/tracking-scraper.cjs'))}).createScrapedTrackingReader({runtimePath:${JSON.stringify(path.join(root, 'desktop/tracking-runtime'))},browserDirectory:${JSON.stringify(path.join(root, 'build/scraper-evaluation/camoufox-browser'))}})`
      : `Object.assign(async ({carrier}) => ({status:carrier==='UPS'?'delivered':carrier==='USPS'?'in_transit':'out_for_delivery',latestEvent:carrier==='UPS'?'Delivered':carrier==='USPS'?'Arrived at facility':'Out for delivery',expectedDelivery:'2026-11-16'}),{prepare:async()=>{},status:()=>({available:true,state:'ready',carriers:['USPS','UPS','FedEx']})})`};
    orders.createOrders = options => original({...options,readScrapedTracking:reader});
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const createOutlook = outlook.createOutlook;
    outlook.createOutlook = options => createOutlook({...options,...require(${JSON.stringify(path.join(root, 'scripts/orders-fixture.cjs'))}).createOrdersFixture().options});
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(folder, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  desktop = await electron.launch({ executablePath, args: [folder, '--user-data-dir=' + profile], env });
  const page = await desktop.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 950));
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).getByRole('button', { name: 'Orders', exact: true }).click();
  const settings = page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name: 'Settings & Backup', exact: true });
  await settings.click();
  const timing = page.getByLabel('Refresh timing', { exact: true });
  await timing.selectOption('60');
  await page.getByRole('button', { name: 'Save timing', exact: true }).click();
  await page.getByText('Delivery refresh timing saved.', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(screenshots, 'day.png') });
  assert.equal((await page.evaluate(() => window.desktopApp.outlook.ordersList())).value.tracking.refreshMinutes, 60);
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).getByRole('button', { name: 'Orders', exact: true }).click();
  await page.locator('.ord-header-actions').getByRole('button', { name: 'Scan orders', exact: true }).click();
  const deadline = Date.now() + (live ? 180000 : 20000);
  let result;
  do {
    result = await page.evaluate(() => window.desktopApp.outlook.ordersList());
    if (!result.value.tracking.running && result.value.orders.every(o => o.packages[0].lastChecked)) break;
    if (result.value.tracking.error && !result.value.tracking.running) throw new Error(result.value.tracking.error);
    await page.waitForTimeout(250);
  } while (Date.now() < deadline);
  assert.ok(!result.value.tracking.running, 'Tracking completed before the deadline');
  console.log(JSON.stringify({tracking:result.value.tracking,parcels:result.value.orders.map(o=>o.packages)}));
  for (const order of result.value.orders) {
    assert.equal(order.packages[0].error, undefined, order.packages[0].error);
    console.log(JSON.stringify({ carrier: order.packages[0].carrier, status: order.packages[0].status, expectedDelivery: order.packages[0].expectedDelivery }));
    assert.equal(order.packages[0].status, order.packages[0].carrier === 'UPS' ? 'delivered' : !live && order.packages[0].carrier === 'USPS' ? 'in_transit' : 'out_for_delivery');
    assert.equal(order.status, order.packages[0].carrier === 'UPS' ? 'delivered' : 'shipped');
  }
  assert.equal(result.value.tracking.used, 0);
  await setOrderFilters(page.getByRole('main'), { status: 'shipped' });
  const table = page.getByRole('table', { name: 'Orders', exact: true });
  await table.locator('.ord-status').getByText(live ? 'Out for delivery' : 'In transit', { exact: true }).first().waitFor();
  await table.getByRole('button', { name: 'Target order 87654320', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Order details', exact: true });
  await drawer.locator('.ord-drawer-header .ord-status').getByText(live ? 'Out for delivery' : 'In transit', { exact: true }).waitFor();
  await drawer.getByRole('button', { name: 'Close order details', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await settings.click();
  await page.waitForFunction(() => document.querySelector('#delivery-refresh-timing')?.value === '60');
  assert.equal(await timing.inputValue(), '60');
  await page.screenshot({ path: path.join(screenshots, 'night.png') });
  assert.deepEqual(errors, []);
  console.log('PASS: free background tracking settings, isolated Electron worker, saved status and ETA, order categories, and day/night layout.' + (live ? ' Real carrier lookups passed.' : ' Fixture lookups only.'));
} catch (error) {
  await (await desktop?.firstWindow())?.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await desktop?.close();
  const resolved = await realpath(folder); assert.equal(path.dirname(resolved), await realpath(tmpdir()));
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
