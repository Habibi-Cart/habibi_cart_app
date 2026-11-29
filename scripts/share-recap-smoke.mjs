import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

// This isolated UI fixture uses the actual dialog, reporting model and PNG renderer.
// It never opens the user's profile or changes real orders.
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'build/share-approved-qa');
await mkdir(output, { recursive: true });
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';
const photoPaths = ['build/unova-catalog.jpg', 'build/kinghabibi-test/assets/tin.jpg', 'build/kinghabibi-test/assets/binder.jpg'];
const photos = process.env.HABIBI_SHARE_REAL_PHOTOS === '1'
  ? await Promise.all(photoPaths.map(async file => 'data:image/jpeg;base64,' + (await readFile(path.join(root, file))).toString('base64')))
  : [pixel, pixel, pixel];
const specs = [
  { name: 'Pokémon Trading Card Game: Unova Heavy Hitters Premium Collection', qty: 4, cents: 7999, photo: photos[0] },
  { name: 'Pokémon Trading Card Game: 30th Celebration Tin 4pk (Sylveon or Greninja) · Styles May Vary', qty: 6, cents: 2499, photo: photos[1] },
  { name: 'Pokémon Trading Card Game: 30th Celebration Binder Collection', qty: 12, cents: 3999, photo: photos[2] },
  { name: 'Pokémon Trading Card Game: 30th Celebration Tin 4pk — example variant', qty: 3, cents: 2499, photo: photos[1] },
  { name: 'Pokémon Trading Card Game: Unova Heavy Hitters — example variant', qty: 2, cents: 7999, photo: photos[0] },
  { name: 'Sixth product included in recap', qty: 1, cents: 100, photo: photos[0] },
  { name: 'Seventh product on the next page', qty: 1, cents: 100, photo: photos[1] },
];
function ordersFor(items) {
  const records = specs.slice(0, items).flatMap((spec, i) => Array.from({ length: spec.qty }, (_, j) => ({
    id: `fixture-${i}-${j}`, key: `fixture-${i}-${j}`, retailer: 'Target', orderNumber: `private-${i}-${j}`, status: 'ordered', partial: false,
    checkoutOutcome: 'succeeded', checkoutEvidence: 'email', checkoutAt: '2026-11-13', orderedAt: '2026-11-13',
    amount: { cents: spec.cents, currency: 'USD' }, products: [{ name: spec.name, sku: 'fixture-sku-' + i, quantity: 1, unitPrice: { cents: spec.cents, currency: 'USD' }, photo: spec.photo }],
    packages: [], issues: [], needsReview: false, fingerprint: `fixture-${i}-${j}`, sources: [],
  })));
  records.push(...Array.from({ length: 9 }, (_, i) => ({
    ...records[0], id: 'failed-' + i, key: 'failed-' + i, fingerprint: 'failed-' + i, products: [],
    status: 'declined', checkoutOutcome: 'declined', declinedAt: '2026-11-13',
  })));
  return records;
}
const html = `<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module">
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { DashboardShareDialog } from '/src/components/orders/DashboardShareDialog.tsx';
  import '/src/index.css';
  import '/src/components/orders/dashboard.css';
  let root = createRoot(document.getElementById('root'));
  const fillText = CanvasRenderingContext2D.prototype.fillText, drawImage = CanvasRenderingContext2D.prototype.drawImage, roundRect = CanvasRenderingContext2D.prototype.roundRect;
  window.recapText = []; window.recapImages = []; window.recapArtwork = []; window.recapRetailers = []; window.recapRenders = 0; window.recapRects = []; window.recapLabels = [];
  CanvasRenderingContext2D.prototype.fillText = function(text,...args) {
    const m=this.measureText(text), [x,y]=args;
    window.recapLabels.push({text,left:x-m.actualBoundingBoxLeft,right:x+m.actualBoundingBoxRight,top:y-m.actualBoundingBoxAscent,bottom:y+m.actualBoundingBoxDescent});
    window.recapText.push(text); return fillText.call(this,text,...args);
  };
  CanvasRenderingContext2D.prototype.roundRect = function(...args) {window.recapRects.push(args);return roundRect.call(this,...args);};
  CanvasRenderingContext2D.prototype.drawImage = function(image,...args) {
    if(image.src?.endsWith('/assets/dashboard-icon.png')){window.recapText=[];window.recapImages=[];window.recapArtwork=[];window.recapRetailers=[];window.recapRects=[];window.recapLabels=[];window.recapRenders++;}
    if(image.src?.endsWith('/assets/dashboard/recap-metric-art-v3.svg')) window.recapArtwork.push(args.slice(0,4));
    if(image.src?.includes('/assets/retailers/')) window.recapRetailers.push({src:image.src,args});
    window.recapImages.push(image.src); return drawImage.call(this,image,...args);
  };
  let current;
  const render = () => flushSync(()=>root.render(React.createElement(DashboardShareDialog,{orders:current,initialRange:{preset:'day',from:'2026-11-13',to:'2026-11-13'},theme:'dark',onClose:()=>root.render(null)})));
  window.mountRecap = orders => {current=orders;render();};
  window.refreshFixture = () => {current=structuredClone(current);render();};
  window.fixtureReady = true;
</script></body></html>`;
let browser;
const server = await createServer({ root, cacheDir: path.join(root, 'build/share-smoke-cache'), optimizeDeps: { entries: ['index.html'] }, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, plugins: [{
  name: 'isolated-recap-test', configureServer(vite) {
    vite.middlewares.use('/__recap-test', async (_request, response, next) => {
      try { response.setHeader('Content-Type', 'text/html'); response.end(await vite.transformIndexHtml('/__recap-test', html)); } catch (error) { next(error); }
    });
  },
}] });
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1672, height: 941 }, acceptDownloads: true });
  page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0] + '__recap-test', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.fixtureReady);
  await page.evaluate(records => window.mountRecap(records), ordersFor(3));
  const dialog = page.getByRole('dialog', { name: 'Share Dashboard', exact: true });
  const preview = dialog.getByRole('img', { name: 'Dashboard share preview' });
  const name = dialog.getByLabel('Display name', { exact: true });
  const save = dialog.getByRole('button', { name: 'Save Image', exact: true });
  async function ready() { await save.waitFor(); await page.waitForFunction(() => !document.querySelector('.nd-share-primary')?.disabled && document.querySelector('.nd-share-preview img')?.complete); }
  await ready(); await name.fill('KINGHABIBI'); await ready();
  async function exportBytes() {
    return Buffer.from(await preview.evaluate(async image => {
      const blob = await (await fetch(image.src)).blob();
      return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]); reader.readAsDataURL(blob); });
    }), 'base64');
  }
  async function capture(name) {
    await ready(); const bytes = await exportBytes();
    await writeFile(path.join(output, name + '-recap.png'), bytes);
    await page.screenshot({ path: path.join(output, name + '-dialog.png') });
    return bytes;
  }
  const dark = await capture('dark-three');
  assert.deepEqual([dark.readUInt32BE(16), dark.readUInt32BE(20)], [2526, 1600]);
  const text = await page.evaluate(() => window.recapText);
  for (const value of ['31 orders', 'Nov 13, 2026', 'KINGHABIBI', 'Successful checkouts', '22', 'Failed orders', '9', 'Success rate', '71.0%', 'Total spent', '$950', '22 Items', '22 Total Items', 'Top item', '#2', '#3']) assert.ok(text.includes(value), 'PNG contains ' + value);
  assert.ok(text.indexOf('12×') < text.indexOf('6×') && text.indexOf('6×') < text.indexOf('4×'), 'Items are drawn in descending quantity order');
  assert.ok(!text.some(value => /All retailers|private-|USD/.test(value)), 'No filter label, private order identifiers or currency code in the recap');
  assert.ok((await page.evaluate(() => window.recapImages)).some(src => src?.endsWith('/assets/dashboard-icon.png')), 'The PNG contains the original bundled logo asset');
  const retailerLogos = await page.evaluate(() => window.recapRetailers);
  assert.equal(retailerLogos.length, 3);
  assert.ok(retailerLogos.every(logo => logo.src.endsWith('/assets/retailers/target.png')), 'Every product retains its retailer logo');
  assert.ok((await page.evaluate(() => window.recapImages)).some(src => src?.endsWith('/assets/dashboard/warehouse-night-v2.png')), 'Dark recap uses the original dark banner');
  console.log('PASS: Three-product sample renders the original logo, 22/9 outcomes, $950 and descending quantities.');
  const renders = await page.evaluate(() => window.recapRenders);
  await page.evaluate(() => window.refreshFixture()); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.recapRenders), renders, 'An unchanged inbox refresh does not regenerate the image');
  await dialog.getByRole('button', { name: 'Light share theme' }).click(); await capture('light-three');
  assert.ok((await page.evaluate(() => window.recapImages)).some(src => src?.endsWith('/assets/dashboard/warehouse-day-v2.png')), 'Light recap uses the original light banner');
  const anonymous = dialog.getByRole('switch', { name: 'Share anonymously' });
  await anonymous.check(); await ready();
  assert.ok(!(await page.evaluate(() => window.recapText)).includes('KINGHABIBI'));
  assert.ok(!(await page.evaluate(() => window.recapText)).includes('All retailers'));
  assert.equal(await name.inputValue(), 'KINGHABIBI', 'Name stays editable when hidden');
  await anonymous.uncheck(); await ready();
  await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  await page.evaluate(records => window.mountRecap(records), ordersFor(7)); await ready();
  assert.equal(await name.inputValue(), 'KINGHABIBI', 'An explicitly entered name is remembered');
  const five = await capture('dark-five');
  assert.deepEqual([five.readUInt32BE(16), five.readUInt32BE(20)], [2526, 1600]);
  const fiveText = await page.evaluate(() => window.recapText);
  assert.deepEqual(fiveText.filter(value => /^\d+×$/.test(value)), ['12×', '6×', '4×', '3×', '2×', '1×']);
  assert.ok(fiveText.includes('Page 1 of 2'));
  await dialog.getByRole('button', { name: 'Next page', exact: true }).click(); await ready();
  const nextText = await page.evaluate(() => window.recapText);
  assert.deepEqual(nextText.filter(value => /^\d+×$/.test(value)), ['1×']);
  assert.ok(nextText.includes('Page 2 of 2')); assert.ok(nextText.includes('29 Items'));
  assert.ok(nextText.includes('#7') && !nextText.includes('Top item'), 'A later-page product is not mislabeled as the top item.');
  const nextBytes = await exportBytes();
  const downloadEvent = page.waitForEvent('download'); await save.click(); const downloaded = await downloadEvent;
  assert.match(downloaded.suggestedFilename(), /page-2\.png$/);
  assert.deepEqual(await readFile(await downloaded.path()), nextBytes, 'Save exports the currently selected page');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      write: async items => { const blob = await items[0].getType('image/png'); window.copiedRecap = await new Promise(resolve => {const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(blob);}); },
    } });
  });
  await dialog.getByRole('button', { name: 'Copy Image', exact: true }).click();
  await page.waitForFunction(() => typeof window.copiedRecap === 'string');
  assert.deepEqual(Buffer.from(await page.evaluate(() => window.copiedRecap), 'base64'), nextBytes, 'Copy exports the exact preview PNG bytes');
  await dialog.getByRole('button', { name: 'Previous page', exact: true }).click(); await ready();
  await page.setViewportSize({ width: 1024, height: 700 });
  for (const theme of ['dark', 'light']) {
    await dialog.getByRole('button', { name: theme === 'dark' ? 'Dark share theme' : 'Light share theme' }).click();
    await capture(theme + '-five-compact');
    const fit = await dialog.evaluate(element => {
      const d = element.getBoundingClientRect(), buttons = [...element.querySelectorAll('.nd-share-footer button')].map(button => button.getBoundingClientRect());
      const panes = [element, ...element.querySelectorAll('.nd-share-body, .nd-share-preview, .nd-share-preview-image, .nd-share-settings')];
      const close = element.querySelector('.nd-share-close').getBoundingClientRect();
      const closeTarget = document.elementFromPoint(close.x + close.width / 2, close.y + close.height / 2)?.closest('.nd-share-close');
      return !!closeTarget && panes.every(pane => pane.scrollHeight <= pane.clientHeight + 1) && d.bottom <= innerHeight && d.top >= 0 && buttons.every(b => b.top >= d.top && b.bottom <= d.bottom && b.right <= d.right);
    });
    assert.equal(fit, true, theme + ': no scrolling, center of Close is clickable and export buttons fit at 1024×700');
  }
  await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  await page.evaluate(records => window.mountRecap(records), ordersFor(6)); await ready();
  await page.setViewportSize({ width: 1672, height: 941 });
  await dialog.getByLabel('Share period', { exact: true }).selectOption('custom');
  await dialog.getByLabel('Share start date', { exact: true }).fill('2026-10-15');
  await dialog.getByLabel('Share end date', { exact: true }).fill('2026-11-13'); await ready();
  await dialog.getByRole('button', { name: 'Light share theme' }).click();
  await capture('light-six');
  await dialog.getByRole('button', { name: 'Dark share theme' }).click(); await capture('dark-six');
  const capped = await exportBytes(), cappedText = await page.evaluate(() => window.recapText);
  assert.deepEqual([capped.readUInt32BE(16), capped.readUInt32BE(20)], [2526, 1600], 'Six products use the featured card and ranked list');
  assert.deepEqual(cappedText.filter(value => /^\d+×$/.test(value)), ['12×', '6×', '4×', '3×', '2×', '1×']);
  assert.ok(cappedText.some(value => /Sixth product/.test(value)));
  assert.ok(!cappedText.some(value => /^Page /.test(value)));
  assert.ok(cappedText.includes('28 Items') && cappedText.includes('28 Total Items'), 'Overall totals still include all products');
  await dialog.getByLabel('Share period', { exact: true }).selectOption('all'); await ready();
  assert.ok((await page.evaluate(() => window.recapText)).includes('All saved history'), 'Date preset filter is preserved');
  await dialog.getByLabel('Share retailer', { exact: true }).selectOption('Target'); await ready();
  assert.equal((await page.evaluate(() => window.recapText)).filter(value => /^\d+×$/.test(value)).length, 6, 'Retailer filtering retains matching products');
  await dialog.getByLabel('Share period', { exact: true }).selectOption('custom');
  await dialog.getByLabel('Share start date', { exact: true }).fill('2026-11-14');
  await dialog.getByLabel('Share end date', { exact: true }).fill('2026-11-13');
  assert.equal(await save.isDisabled(), true, 'Invalid ranges cannot export stale results');
  await dialog.getByLabel('Share start date', { exact: true }).fill('2026-11-13'); await ready();
  await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  const manuallyPriced = ordersFor(3);
  manuallyPriced.find(order => order.products[0]?.sku === 'fixture-sku-2').manualDetails = { amount: { cents: 4799, currency: 'USD' }, packages: [] };
  await page.evaluate(records => window.mountRecap(records), manuallyPriced); await ready();
  assert.ok((await dialog.locator('figcaption').textContent()).includes('$39.99 each'), 'Existing unit-price data is preserved in the accessible recap');
  const manualItem = manuallyPriced.find(order => order.products[0]?.sku === 'fixture-sku-2').products[0];
  manualItem.unitPrice = { cents: 4799, currency: 'USD' }; manualItem.priceSource = 'manual';
  await page.evaluate(records => window.mountRecap(records), manuallyPriced); await ready();
  const manualText = await page.evaluate(() => window.recapText);
  assert.ok((await dialog.locator('figcaption').textContent()).includes('$47.99 each'), 'An explicit manual unit price still wins over an extracted unit price');
  assert.ok(!manualText.some(value => /recorded|price unavailable/i.test(value)));
  await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  for (const length of [1, 2, 3, 4, 5, 6]) {
    await page.evaluate(records => window.mountRecap(records), ordersFor(length)); await ready();
    for (const theme of ['dark', 'light']) {
      await dialog.getByRole('button', { name: theme === 'dark' ? 'Dark share theme' : 'Light share theme' }).click();
      await capture(theme + '-layout-' + length);
      const layout = await page.evaluate(() => ({ text: window.recapText, labels: window.recapLabels, cards: window.recapRects.filter(r=>r[1]===529 && r[3]===244) }));
      assert.equal(layout.cards.length, length <= 3 ? length : 1, length + ': adaptive product card count');
      const expectedWidth = length <= 3 ? (1199 - 16 * (length - 1)) / length : 480;
      assert.ok(layout.cards.every(r=>Math.abs(r[2]-expectedWidth)<.01), length + ': card widths match the selected layout');
      assert.ok(layout.text.includes('Top item'), 'The top product keeps its gold crown badge.');
      for (let rank=2;rank<=length;rank++) assert.ok(layout.text.includes(length<=3?'#'+rank:String(rank)), 'Every product retains its rank.');
      for (const label of layout.labels) assert.ok(label.left >= 0 && label.right <= 1263 && label.top >= 0 && label.bottom <= 800, 'PNG text stays inside the image: '+JSON.stringify(label));
    }
    await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  }
  await page.evaluate(records => window.mountRecap(records), []); await ready();
  const empty = await page.evaluate(() => window.recapText);
  assert.ok(empty.includes('0 Items') && empty.includes('0 Total Items'));
  assert.ok(empty.includes('No item details recorded for this selection.') && !empty.includes('Top item'));
  await dialog.getByRole('button', { name: 'Close share dashboard' }).click();
  const currencies = ordersFor(2);
  currencies[0].amount.currency = 'EUR';
  currencies[0].products[0].photo = 'data:image/png;base64,invalid';
  await page.evaluate(records => window.mountRecap(records), currencies); await ready();
  const currencyText = await page.evaluate(() => window.recapText);
  assert.ok(currencyText.some(text => text.startsWith('€')) && currencyText.some(text => text.startsWith('$')), 'Currencies remain separate in the spent card.');
  assert.equal(await save.isDisabled(), false, 'An unavailable product image does not prevent export.');
  assert.deepEqual(errors, []);
  console.log('PASS: Adaptive layouts for one through six products in both themes; Items labels; sorted pages and global ranks; identical preview/save/copy bytes; full totals, privacy, filters and compact dialog fit.');
  console.log('Visual artifacts: ' + output);
} finally { await browser?.close(); await server.close(); }
