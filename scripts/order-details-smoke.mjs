import assert from 'node:assert/strict';
import { setOrderFilters } from './order-ui-helpers.mjs';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import parser from '../desktop/order-parser.cjs';
import fixture from './orders-fixture.cjs';

const root = process.cwd(), folder = await mkdtemp(path.join(tmpdir(), 'habibi-details-ui-'));
const profile = path.join(folder, 'profile');
let desktop;
try {
  await mkdir(profile);
  const event = parser.parseOrderMessage({ id: 'confirmation', accountId: 'a', from: 'orders@target.com', to: ['sample@example.test'], receivedAt: new Date().toISOString(), subject: 'Order confirmation', body: 'Order number: 12345678\nOrder total: USD 129.99\nProduct: Example Elite Trainer Box Qty: 2\nCustomer name: Alex Example\nShipping address: 1 Example St, Albany, NY 12207' });
  const order = parser.buildOrder([event], { assignment: { kind:'manual', profileName:'alex.example@outlook.com', profileGroupName:'Retail orders', name:'Alex Example', phone:'(202) 555-0149', cardBrand:'Amex', cardNickname:'Everyday card', cardLast4:'1111' } });
  const day = new Date(); day.setDate(day.getDate() + 3);
  const eta = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
  order.manualDetails = { packages: [{ carrier: 'USPS', tracking: '9400000000000000000001', expectedDelivery: eta }, { carrier: 'UPS', tracking: '1Z999AA10123456784' }], revision: 'initial' };
  const state = { version: 1, parserVersion: parser.PARSER_VERSION, settings: { accountIds: ['a'], days: 30, automatic: false }, checkpoints: {}, orders: [order], trackingAutomatic: false };
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify(state));
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'habibi-details-test', main: 'main.cjs' }));
  await writeFile(path.join(folder, 'main.cjs'), `const outlook=require(${JSON.stringify(path.join(root,'desktop/outlook.cjs'))}); const original=outlook.createOutlook; const fixture=require(${JSON.stringify(path.join(root,'scripts/orders-fixture.cjs'))}).createOrdersFixture(); const oldFetch=fixture.options.fetch; fixture.options.fetch=async(url,options)=>String(url).startsWith('https://target.scene7.com/')?new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6XcAAAAASUVORK5CYII=','base64')):new URL(url).pathname==='/v1.0/me/messages/confirmation'?Response.json({id:'confirmation',body:{content:'<img alt="Example Elite Trainer Box" src="https://target.scene7.com/is/image/Target/example">'}}):oldFetch(url,options); outlook.createOutlook=options=>original({...options,...fixture.options,readScrapedTracking:async()=>({status:'in_transit',expectedDelivery:${JSON.stringify(eta)},latestEvent:'Arrived at sorting facility'})});require(${JSON.stringify(path.join(root,'desktop/main.cjs'))});`);
  await build({ root, build: { outDir: path.join(folder, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  desktop = await electron.launch({ executablePath, args: [folder, '--user-data-dir=' + profile], env });
  const page = await desktop.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  const tracker = page.getByRole('region', { name: 'Delivery tracker', exact: true });
  await tracker.getByRole('button', { name: /Order #12345678.*Estimated/ }).click();
  const detail = page.getByRole('complementary', { name: 'Order details', exact: true });
  assert.equal(await detail.locator('.ord-detail-fold > details[open]').count(), 0, 'Source and extraction details start collapsed');
  await detail.getByText('Order totals & items', { exact: true }).click();
  await detail.getByRole('heading', { name: 'Example Elite Trainer Box', exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Add photo', exact: false }).count();
  await detail.getByRole('button', { name: 'Change photo for Example Elite Trainer Box', exact: true }).click();
  const photo = page.getByRole('dialog', { name: 'Product photo', exact: true });
  await photo.getByRole('button', { name: 'Find automatically', exact: true }).click();
  try { await photo.getByRole('img', { name: 'Example Elite Trainer Box', exact: true }).waitFor(); }
  catch (error) { console.log('Photo dialog:', await photo.innerText()); throw error; }
  assert.equal(await photo.getByLabel('Product photo link', { exact: true }).inputValue(), '', 'Automatic recovery requires no pasted product link');
  await photo.getByText('Choose a different image (optional)', { exact: true }).click();
  await photo.getByLabel('Upload product photo', { exact: true }).setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6XcAAAAASUVORK5CYII=', 'base64') });
  await photo.getByRole('button', { name: 'Save photo', exact: true }).click();
  await photo.waitFor({ state: 'hidden' });
  await detail.getByRole('img', { name: 'Example Elite Trainer Box', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to Dashboard', exact: true }).click();
  const products = page.getByRole('region', { name: 'Most ordered products', exact: true });
  await products.getByText('2×', { exact: true }).waitFor();
  await products.getByRole('img', { name: 'Example Elite Trainer Box', exact: true }).waitFor();
  await tracker.getByRole('button', { name: /Order #12345678.*Estimated/ }).click();
  await detail.getByRole('button', { name: 'Refresh tracking', exact: true }).last().click();
  const trackingDeadline = Date.now() + 5000;
  while (!(await page.evaluate(() => window.desktopApp.outlook.ordersList())).value.orders[0].packages[1].expectedDelivery) {
    if (Date.now() > trackingDeadline) throw new Error('Synthetic tracking did not finish');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await detail.getByRole('button', { name: 'Edit shipment', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit price, tracking and notes', exact: true });
  assert.equal(await edit.getByLabel('Item 1 price each', { exact: true }).inputValue(), '');
  await edit.getByLabel('Item 1 price each', { exact: true }).fill('64.99');
  assert.equal(await edit.getByLabel('Package 1 expected delivery', { exact: true }).getAttribute('type'), 'date');
  await edit.getByLabel('Package 1 expected delivery', { exact: true }).fill('2027-01-12');
  await edit.getByLabel('Package 1 status', { exact: true }).selectOption('delivered');
  await edit.getByLabel('Package 2 status', { exact: true }).selectOption('out_for_delivery');
  await edit.getByRole('button', { name: 'Save manual details', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  await detail.getByText('Out for delivery', { exact: true }).first().waitFor();
  let saved = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.orders[0].status, 'shipped', 'One delivered package does not complete the order');
  assert.equal(saved.value.orders[0].products[0].unitPrice.cents, 6499, 'Item price edits feed the public order used by the recap');
  assert.equal(saved.value.orders[0].products[0].priceSource, 'manual');
  assert.equal(saved.value.orders[0].amount.cents, 12999, 'Unit-price edits do not overwrite the order total');
  if (!await detail.locator('.ord-detail-fold > details[open]').count()) await detail.getByText('Order totals & items', { exact: true }).click();
  await detail.getByText('$64.99 each · Manual', { exact: true }).waitFor();
  assert.equal(saved.value.orders[0].manualDetails.packages[0].expectedDelivery, '2027-01-12');
  assert.equal(saved.value.orders[0].manualDetails.packages[1].expectedDelivery, undefined, 'Saving other edits does not freeze a carrier estimate as a manual date');
  assert.equal(saved.value.orders[0].packages[1].expectedDelivery, eta);
  await detail.getByRole('button', { name: 'Edit recipient assignment', exact: true }).click();
  const assignment = page.getByRole('dialog', { name: 'Assign profile or details', exact: true });
  await assignment.waitFor();
  await assignment.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await mkdir(path.join(root, 'build/order-details-review'), { recursive: true });
  await detail.locator('.ord-drawer-body').evaluate(element => { element.scrollTop = 0; });
  assert.ok(await detail.locator('.ord-drawer-body').evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Order cards do not overflow horizontally');
  assert.equal(await detail.locator('.ord-detail-metrics svg').count(), 3);
  assert.ok(await detail.locator('.ord-carrier-mark img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0)), 'Carrier icons are bundled and load');

  await page.screenshot({ path: path.join(root,'build/order-details-review/day.png') });
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await page.screenshot({ path: path.join(root,'build/order-details-review/night.png') });
  for (const theme of ['day', 'night']) {
    const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    if (dark !== (theme === 'night')) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
    assert.ok(await detail.locator('.ord-drawer-body').evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Cards fit the minimum window in ' + theme);
    const footer = await detail.locator('.ord-drawer-footer').boundingBox();
    assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= await page.evaluate(() => innerHeight), 'Actions stay visible at minimum size');
    await page.screenshot({path:path.join(root,'build/order-details-review/minimum-'+theme+'.png')});
  }
  await detail.getByRole('button', { name: 'Edit shipment', exact: true }).click();
  await edit.getByLabel('Package 2 status', { exact: true }).selectOption('delivered');
  await edit.getByRole('button', { name: 'Save manual details', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });
  saved = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.orders[0].status, 'delivered');
  await nav.getByRole('button', { name: 'Dashboard', exact: true }).click();
  // A package completed today stays visible in the refreshed Dashboard tracker
  // instead of disappearing into the empty state.
  await tracker.getByText('Delivered today', { exact: true }).first().waitFor();
  await page.reload();
  await nav.getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(page.getByRole('main'), { status: 'delivered' });
  await page.locator('main .ord-timeline-row, main .ord-table tbody tr').first().click();
  await detail.getByText('Order totals & items', { exact: true }).click();
  await detail.getByRole('img', { name: 'Example Elite Trainer Box', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: Dashboard order link and return, persistent photo upload and dashboard reuse, calendar dates, independent parcel statuses, delivery aggregation, and both themes.');
} finally {
  await desktop?.close();
  const target = await realpath(folder); assert.equal(path.dirname(target), await realpath(tmpdir()));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
