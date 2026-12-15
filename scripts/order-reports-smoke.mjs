import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import fixture from './orders-fixture.cjs';
import menards from './menards-receipt-fixture.cjs';
import parser from '../desktop/order-parser.cjs';
import discord from '../desktop/order-discord.cjs';
const root = fileURLToPath(new URL('../', import.meta.url)), directory = await mkdtemp(path.join(tmpdir(), 'habibi-reports-ui-')), profile = path.join(directory, 'profile');
let desktop;
const errors = [];
try {
  await mkdir(profile);
  const receipt = parser.parseOrderMessage({ ...menards, accountId: 'a', originalRecipient: undefined });
  receipt.products.push({ name: 'Pokémon Display Booster Box', sku: 'DEMO-BOX', quantity: 6 }, { name: 'Pokémon Card Sleeves', sku: 'DEMO-SLEEVES', quantity: 3 });
  const target = parser.parseOrderMessage({ ...menards, id: 'target-order', from: 'orders@target.com', subject: 'Order confirmation', receivedAt: '2026-11-05T12:00:00Z', body: 'Order #: 123-456\nOrder total: USD 50.00\nProduct: Pokemon cards Qty: 2', accountId: 'a' });
  const cancel = parser.parseOrderMessage({ ...menards, id: 'target-cancel', from: 'orders@target.com', subject: 'Order canceled', body: 'Order #: 123-456\nReason: Item demand', receivedAt: '2026-11-06T12:00:00Z', accountId: 'a' });
  const channel = { id: '100000000000000001', guildId: '100000000000000002', name: 'declines' };
  const decline = discord.parseDiscordMessages({ id: discord.beforeTime(Date.parse('2026-11-06T13:00:00Z')), channel_id: channel.id, timestamp: '2026-11-06T13:00:00Z', author: { bot: true }, embeds: [{ title: 'Your card was declined', fields: [{ name: 'Site', value: 'Menards' }, { name: 'Profile', value: 'buyer@example.test' }] }] }, channel)[0];
  const assignment = { kind: 'profile', profileId: 'bob-one', profileName: 'Bob', profileGroupId: 'group-one', profileGroupName: 'Group one', name: 'Bob Fixture', email: 'buyer@example.test', phone: '5550101234', shippingAddress: '1 Test St, Apt 2', billingAddress: '1 Test St, Apt 2', cardId: 'card-one', cardNickname: 'Main card', cardLast4: '1234', cardholderName: 'Fixture' };
  const declineAssignment = { ...assignment, cardId: 'card-backup', cardNickname: 'Backup card', cardLast4: '8806', cardBrand: 'Amex' };
  const orders = [parser.buildOrder([receipt], { assignment }), parser.buildOrder([target, cancel], { assignment }), parser.buildOrder([decline], { assignment: declineAssignment })];
  const eta = new Date(); eta.setDate(eta.getDate() + 3);
  const etaDay = [eta.getFullYear(), String(eta.getMonth() + 1).padStart(2, '0'), String(eta.getDate()).padStart(2, '0')].join('-');
  const etaLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(eta);
  orders[0].manualDetails = { packages: [
    { carrier: 'UPS', tracking: '1Z999AA10123456784', expectedDelivery: etaDay },
    { carrier: 'USPS', tracking: '9400000000000000000001', expectedDelivery: '3–5 business days' },
  ] };
  const state = { version: 1, parserVersion: parser.PARSER_VERSION, settings: { accountIds: ['a'], days: 30, automatic: false }, checkpoints: { a: { historySince: '2026-10-09T00:00:00Z', lastScan: new Date().toISOString() } }, orders };
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify(state));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-reports-ui', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook=require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const {createOrdersFixture}=require(${JSON.stringify(path.join(root, 'scripts/orders-fixture.cjs'))});
    const create=outlook.createOutlook,fixture=globalThis.reportsFixture=createOrdersFixture();
    outlook.createOutlook=options=>{
      const service=create({...options,...fixture.options});
      return {...service,async ordersList(){
        const data=await service.ordersList();
        if(globalThis.forceDeliveryComplete) for(const order of data.orders) if(order.orderNumber==='MCOM39000001') {
          order.status='delivered';order.shippingStatusSource='carrier';
          order.packages=order.packages.map(parcel=>({...parcel,status:'delivered'}));
        }
        return data;
      }};
    };
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, `--user-data-dir=${profile}`], env });
  const page = await desktop.firstWindow(); page.setDefaultTimeout(12000); page.on('pageerror', e => errors.push(e.message));
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true }), main = page.getByRole('main');
  const dashboard = main.getByRole('region', { name: 'Dashboard workspace', exact: true });
  await dashboard.waitFor();
  assert.equal(await nav.getByRole('button', { name: 'Dashboard', exact: true }).getAttribute('aria-current'), 'page');
  await nav.getByRole('button', { name: 'Finance', exact: true }).waitFor();
  async function seedProfileGroups(count) {
    await page.evaluate(count => localStorage.setItem('profileforge_storage', JSON.stringify({
      version: 2, state: {
        activeTab: 'profiles', // Startup ignores any legacy saved tab.
        cards: [{ id: 'card-one', nickname: 'Main card', last4: '1234', brand: 'Amex', cardholderName: 'Fixture', expirationMonth: '10', expirationYear: '2030' }],
        groups: Array.from({ length: count }, (_, index) => ({ id: 'fixture-group-' + index, name: 'Fixture group ' + (index + 1), color: '#a855f7', createdAt: '2026-11-06T12:00:00Z' })),
      },
    })), count);
  }
  await seedProfileGroups(3);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await dashboard.waitFor();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  const confirmed = dashboard.getByRole('article', { name: 'Confirmed Orders', exact: true });
  const canceled = dashboard.getByRole('article', { name: 'Cancellations Reported', exact: true });
  const progress = dashboard.getByRole('region', { name: 'Order progress', exact: true });
  const retention = dashboard.getByRole('article', { name: 'Stick rate', exact: true });
  await confirmed.getByText('2', { exact: true }).waitFor();
  await progress.getByRole('listitem').filter({ hasText: 'Shipped' }).getByText('1', { exact: true }).waitFor();
  await retention.getByText('50%', { exact: true }).waitFor();
  assert.equal(await dashboard.getByRole('article').count(), 3);
  const shareButton = dashboard.getByRole('button', { name: 'Share dashboard', exact: true });
  await shareButton.waitFor();
  assert.equal(await dashboard.getByRole('button').count(), 5, 'Share, two delivery entries and both navigation shortcuts are actionable');
  assert.equal(await dashboard.getByRole('link').count(), 0);
  await confirmed.click();
  await dashboard.waitFor();
  const productSummary = dashboard.getByRole('region', { name: 'Most ordered products', exact: true });
  await productSummary.getByText('25×', { exact: true }).waitFor();
  assert.equal(await productSummary.getByRole('listitem').count(), 3);
  await productSummary.getByText('Pokemon TCG: Mega Evolution-Delta Reign Booster Bundle', { exact: true }).waitFor();
  const tracker = dashboard.getByRole('region', { name: 'Delivery tracker', exact: true });
  await tracker.getByRole('button', { name: `Order #MCOM39000001, Estimated ${etaLabel} · Menards · UPS`, exact: true }).waitFor();
  await tracker.locator('.nd-delivery-day').getByText(String(eta.getDate()), { exact: true }).waitFor();
  await tracker.getByRole('button', { name: /Order #MCOM39000001.*Estimated.*UPS/ }).waitFor();
  await tracker.getByRole('button', { name: /Order #MCOM39000001.*Estimated.*USPS/ }).waitFor();
  await tracker.getByText('3–5 business days', { exact: true }).waitFor();
  await tracker.getByRole('button', { name: /Order #MCOM39000001.*Estimated.*UPS/ }).click();
  await main.getByRole('button', { name: 'Confirmed (1)', exact: true }).waitFor();
  assert.equal(await main.getByRole('button', { name: 'Confirmed (1)', exact: true }).getAttribute('aria-pressed'), 'true');
  const deliveryRow = main.getByRole('table', { name: 'Orders', exact: true }).locator('tbody tr');
  assert.equal(await deliveryRow.count(), 1, 'The delivery link limits the list to the chosen order');
  assert.equal(await deliveryRow.getByRole('button', { name: 'Menards order MCOM39000001', exact: true }).getAttribute('aria-current'), 'true');
  assert.match(await deliveryRow.getAttribute('class'), /is-current/);
  const linkedDrawer = main.getByRole('complementary', { name: 'Order details', exact: true });
  await linkedDrawer.getByRole('region', { name: 'Shipping', exact: true }).waitFor();
  await desktop.evaluate(() => { globalThis.forceDeliveryComplete = true; });
  await main.getByRole('button', { name: 'Confirmed (1)', exact: true }).waitFor();
  assert.equal(await main.getByRole('button', { name: 'Confirmed (1)', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await deliveryRow.count(), 1);
  await linkedDrawer.locator('.ord-drawer-header .ord-status').getByText('Delivered', { exact: true }).waitFor();
  await desktop.evaluate(() => { globalThis.forceDeliveryComplete = false; });
  await main.getByRole('button', { name: 'Back to Dashboard', exact: true }).click();
  await tracker.waitFor();
  console.log('PASS: Delivery Tracker focuses one highlighted order, opens shipment details, and follows a refreshed Delivered status.');
  assert.equal(await dashboard.getByRole('region', { name: 'Order scan status', exact: true }).count(), 0);
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('day');
  await main.getByLabel('Report start date', { exact: true }).fill('2026-11-06');
  await confirmed.getByText('1', { exact: true }).waitFor();
  await canceled.getByText('1', { exact: true }).waitFor();
  await canceled.getByText('By cancellation date', { exact: true }).waitFor();
  assert.match(await progress.locator('.nd-progress-total').textContent(), /1 active\s*of 1 checkouts/);
  await retention.locator('.nd-stick-labels').getByText('0 canceled', { exact: true }).waitFor();
  await retention.getByText('100%', { exact: true }).waitFor();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  await confirmed.getByText('2', { exact: true }).waitFor();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('custom');
  await main.getByLabel('Report start date', { exact: true }).fill('2020-01-01');
  await tracker.getByRole('button', { name: `Order #MCOM39000001, Estimated ${etaLabel} · Menards · UPS`, exact: true }).waitFor();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  async function fitSidebar(label, groupCount = 3, groupsOverflow = false) {
    await page.getByRole('button', { name: `Groups ${groupCount}`, exact: true }).waitFor();
    const sidebar = page.locator('.hc-sidebar');
    const updates = sidebar.getByRole('button', { name: 'Check for Updates', exact: true });
    await updates.waitFor();
    assert.equal(await sidebar.getByRole('button', { name: 'Quality Reviewer', exact: true }).count(), 0);
    assert.equal(await page.locator('[data-reviewer-version]').count(), 0);
    assert.ok(await updates.evaluate(button => {
      const edge = button.closest('.hc-sidebar').getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return !button.closest('.hc-sidebar-scroll') && edge.bottom - box.bottom <= 10 && box.left - edge.left <= 20;
    }), label + ' updates are fixed to the bottom-left footer');
    const layout = await page.locator('.hc-sidebar-scroll').evaluate(el => {
      const box = el.getBoundingClientRect();
      const dashboard = el.querySelector('[aria-label="Dashboard"] button svg').getBoundingClientRect();
      const email = el.querySelector('[aria-label="Inboxes"] button svg').getBoundingClientRect();
      const tools = el.querySelector('[aria-label="Tools"]');
      const settings = el.querySelector('[aria-label="Settings"] button').getBoundingClientRect();
      const proxies = tools.querySelector('button:last-child').getBoundingClientRect();
      const groups = el.querySelector('.hc-nav-groups');
      return {
        outerOverflow: el.scrollHeight - el.clientHeight,
        groupsOverflow: groups.scrollHeight > groups.clientHeight + 1,
        iconOffset: email.left - dashboard.left,
        settingsGap: settings.top - proxies.bottom,
        fixedRowsVisible: [...el.querySelectorAll('button:not(.hc-nav-group)')].every(button => {
          const rect = button.getBoundingClientRect();
          return rect.top >= box.top && rect.bottom <= box.bottom + 1;
        }),
      };
    });
    assert.ok(layout.outerOverflow <= 1 && layout.fixedRowsVisible, label + ' sidebar links fit ' + JSON.stringify(layout));
    assert.equal(layout.groupsOverflow, groupsOverflow, label + ' group list scrolling');
    assert.ok(Math.abs(layout.iconOffset) <= 1, label + ' Emails aligns with Dashboard');
    assert.ok(layout.settingsGap > 0 && layout.settingsGap <= 20, label + ' Settings follows Proxies after the divider');
  }
  async function fitDashboard(label, theme) {
    await page.waitForFunction(theme => {
      const image = document.querySelector('.nd-hero-art');
      const icons = document.querySelectorAll('.nd-stat .nd-icon svg');
      return image?.complete && image.naturalWidth > 0 && image.currentSrc.includes(`warehouse-${theme}-v2.png`) &&
        icons.length === 3 && document.querySelectorAll('.nd-parcel-art').length === 0;
    }, theme);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await dashboard.evaluate(el => {
      const hero = el.querySelector('.nd-hero').getBoundingClientRect();
      const frame = el.querySelector('.nd-hero-frame').getBoundingClientRect();
      const art = el.querySelector('.nd-hero-art').getBoundingClientRect();
      const rect = el.getBoundingClientRect(), footer = el.querySelector('.nd-bottom-row').getBoundingClientRect();
      const subjectCenter = frame.left + frame.width / 2 + .175 * frame.height;
      const subjectHalfWidth = frame.height * 1.94;
      return { window: [innerWidth, innerHeight], overflowX: el.scrollWidth - el.clientWidth, overflowY: el.scrollHeight - el.clientHeight,
        footerBottom: footer.bottom - rect.bottom, frame: [frame.width, frame.height],
        subjectsVisible: subjectCenter - subjectHalfWidth >= hero.left && subjectCenter + subjectHalfWidth <= hero.right,
        rowsFit: [...el.querySelectorAll('.nd-products li, .nd-delivery-tracker li')].every(row => { const parent = row.closest('.nd-bottom-content').getBoundingClientRect(), box = row.getBoundingClientRect(); return box.top >= parent.top - 1 && box.bottom <= parent.bottom + 1; }),
        summariesFit: [...el.querySelectorAll('.nd-stat-caption, .nd-progress-legend')].every(child => { const parent = child.closest('.nd-panel').getBoundingClientRect(); return child.getBoundingClientRect().bottom <= parent.bottom - 5; }),
        rowContentsFit: [...el.querySelectorAll('.nd-products li, .nd-delivery-tracker li')].every(row => { const box = row.getBoundingClientRect(); return [...row.querySelectorAll('.ord-product-photo, .nd-products li > div, .nd-delivery-copy')].every(child => { const bounds = child.getBoundingClientRect(); return bounds.top >= box.top && bounds.bottom <= box.bottom; }); }),
        photosCentered: [...el.querySelectorAll('.nd-products .ord-product-photo')].every(photo => { const box = photo.getBoundingClientRect(), child = photo.firstElementChild.getBoundingClientRect(); return Math.abs((box.left + box.right - child.left - child.right) / 2) < 1 && Math.abs((box.top + box.bottom - child.top - child.bottom) / 2) < 1; }),
        imageHeight: art.height, bandOffset: frame.top - art.top, productRows: el.querySelectorAll('.nd-products li').length,
        retention: el.querySelector('.nd-stick-track')?.getAttribute('aria-label'),
        rowSpills: [...el.querySelectorAll('.nd-products li, .nd-delivery-tracker li')].flatMap(row => {
          const box = row.getBoundingClientRect();
          return [...row.querySelectorAll('.ord-product-photo, .nd-products li > div, .nd-delivery-copy')].flatMap(child => {
            const bounds = child.getBoundingClientRect();
            return bounds.top >= box.top && bounds.bottom <= box.bottom ? [] : [{ text: child.textContent?.slice(0, 100), rowHeight: box.height, childHeight: bounds.height, above: box.top - bounds.top, below: bounds.bottom - box.bottom }];
          });
        }),
        retainedShare: el.querySelector('.nd-stick-active')?.style.flexGrow,
        lostShare: el.querySelector('.nd-stick-lost')?.style.flexGrow };
    });
    if (layout.overflowX > 0 || layout.overflowY > 0 || layout.footerBottom > 1 || !layout.rowContentsFit) {
      await mkdir(path.join(root, 'build/audit-20261116'), { recursive: true });
      await page.screenshot({ path: path.join(root, 'build/audit-20261116/report-dashboard-fit-failure.png') });
    }
    assert.ok(layout.overflowX <= 0 && layout.overflowY <= 0 && layout.footerBottom <= 1, `${label} must fit on one page: ${JSON.stringify(layout)}`);
    assert.ok(layout.footerBottom >= -12, `${label} should use the available height: ${JSON.stringify(layout)}`);
    assert.ok(layout.subjectsVisible, 'The robot and truck stay inside the banner at both desktop sizes');
    assert.ok(Math.abs(layout.frame[0] / layout.frame[1] - 6) < .03, 'The scene preserves the source aspect ratio');
    assert.ok(Math.abs(layout.imageHeight - 2 * layout.frame[1]) < 1 && Math.abs(layout.bandOffset - layout.frame[1] / 2) < 1, 'The scene excludes the top and bottom trim');
    assert.ok(layout.frame[1] >= 100 && layout.frame[1] <= 165, 'The artwork stays legible within the responsive banner');
    assert.ok(layout.summariesFit && layout.rowsFit && layout.rowContentsFit && layout.photosCentered, 'Product and delivery rows fit their cards with centered photos: ' + JSON.stringify(layout));
    assert.equal(layout.productRows, 3, 'The photo summary keeps three product rows');
    assert.equal(layout.retention, '1 retained and 1 canceled out of 2 checkouts', 'The retention bar describes the actual checkout outcomes');
    assert.equal(layout.retainedShare, '1');
    assert.equal(layout.lostShare, '1');
    console.log(`Dashboard fit ${label}: ${layout.window.join('×')}, artwork ${layout.frame.map(Math.round).join('×')}, no scroll.`);
  }
  const toggleTheme = page.getByRole('button', { name: 'Toggle theme', exact: true });
  await fitDashboard('default window, day', 'day');
  await fitSidebar('default window, day');
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
  await page.waitForFunction(() => innerWidth <= 1030 && innerHeight <= 706);
  await fitDashboard('minimum window, day', 'day');
  await fitSidebar('minimum window, day');
  await toggleTheme.click();
  await fitDashboard('minimum window, night', 'night');
  await fitSidebar('minimum window, night');
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    globalThis.recapBlobs = new Map();
    URL.createObjectURL = function(blob) { const url = create.call(this, blob); globalThis.recapBlobs.set(url, blob); return url; };
  });
  await shareButton.click();
  const share = page.getByRole('dialog', { name: 'Share Dashboard', exact: true });
  const shareRetailer = share.getByRole('combobox', { name: 'Share retailer', exact: true });
  const sharePeriod = share.getByRole('combobox', { name: 'Share period', exact: true });
  const anonymous = share.getByRole('switch', { name: 'Share anonymously', exact: true });
  const preview = share.getByRole('img', { name: 'Dashboard share preview', exact: true });
  const shareCaption = share.locator('figcaption');
  await share.waitFor();
  const appTheme = await page.locator('html').getAttribute('class');
  assert.equal(await share.locator('header img:not(.nd-share-crown)').count(), 0, 'No extra brand logo above Share Dashboard');
  assert.equal(await share.locator('header .nd-share-crown').count(), 1, 'The approved decorative crown remains in the share module');
  async function checkShareTheme(theme) {
    const oldImage = await preview.getAttribute('src');
    await share.getByRole('button', { name: theme === 'light' ? 'Light share theme' : 'Dark share theme', exact: true }).click();
    await page.waitForFunction(({theme, oldImage}) => { const dialog = document.querySelector('.nd-share-dialog'); const image = dialog?.querySelector('.nd-share-preview img'); return dialog?.getAttribute('data-share-theme') === theme && image?.getAttribute('src') !== oldImage && image?.complete; }, {theme, oldImage});
    const pixel = await preview.evaluate(async image => { await image.decode(); const c = document.createElement('canvas'); c.width=image.naturalWidth;c.height=image.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(0,0,1,1).data]; });
    assert.ok(theme === 'light' ? pixel.slice(0,3).every(channel => channel > 210) : pixel.slice(0,3).every(channel => channel < 65), 'The saved image palette follows its theme: ' + pixel);
    const fit = await share.evaluate(dialog => { const box=dialog.getBoundingClientRect();return [...dialog.querySelectorAll('.nd-share-footer button')].every(button=>{const r=button.getBoundingClientRect();return r.bottom<=box.bottom && r.top>=box.top;}); });
    assert.equal(fit,true,'Share actions stay visible at the minimum window size');
    assert.equal(await page.locator('html').getAttribute('class'),appTheme,'Share themes do not change the app theme');
  }
  await checkShareTheme('light');
  await checkShareTheme('dark');
  assert.equal(await shareRetailer.inputValue(), '');
  assert.equal(await sharePeriod.inputValue(), 'all', 'Share starts with the Dashboard period');
  assert.equal(await anonymous.isChecked(), false);
  await share.getByLabel('Display name', { exact: true }).waitFor();
  await shareCaption.filter({ hasText: /3 total orders\. 1 successful checkouts\. 2 failed orders\. Success rate 33.3%\./i }).waitFor();
  await shareCaption.filter({ hasText: 'Shared anonymously.' }).waitFor();
  assert.match(await shareCaption.textContent(), /Total spent \$948\b/i,
    'The recap excludes the canceled Target checkout from spending, as Finance does');
  await shareRetailer.selectOption({ label: 'Target' });
  await shareCaption.filter({ hasText: /1 total orders\. 0 successful checkouts\. 1 failed orders\./i }).waitFor();
  await sharePeriod.selectOption('custom');
  await share.getByLabel('Share start date', { exact: true }).fill('2026-11-06');
  await share.getByLabel('Share end date', { exact: true }).fill('2026-11-06');
  await shareCaption.filter({ hasText: /0 total orders\. 0 successful checkouts\. 0 failed orders\./i }).waitFor();
  await shareRetailer.selectOption({ label: 'Menards' });
  await shareCaption.filter({ hasText: /2 total orders\. 1 successful checkouts\. 1 failed orders\. Success rate 50.0%\./i }).waitFor();
  const recap = await shareCaption.textContent();
  assert.match(recap, /Total spent \$948\b/i, 'The recap rounds retained spend to the nearest whole dollar for display');
  assert.match(recap, /34 Items ordered\./i);
  for (const [name, quantity] of [
    ['Pokemon TCG: Mega Evolution-Delta Reign Booster Bundle', 25],
    ['Pokémon Display Booster Box', 6],
    ['Pokémon Card Sleeves', 3]
  ]) {
    assert.ok(recap.includes(`${name} · Qty ${quantity}.`) || recap.includes(`${name} · Menards · Qty ${quantity}.`),
      `The recap lists ${quantity} units of ${name}`);
  }
  assert.doesNotMatch(recap, /\b(?:shipped|delivered|card declines|(?:order|checkout) progress)\b/i);
  await anonymous.uncheck();
  await share.getByLabel('Display name', { exact: true }).fill('Fixture Display Name');
  await shareCaption.filter({ hasText: 'Shared by Fixture Display Name.' }).waitFor();
  await anonymous.check();
  await shareCaption.filter({ hasText: 'Shared anonymously.' }).waitFor();
  assert.doesNotMatch(await shareCaption.textContent(), /Fixture Display Name|buyer@example\.test|Bob Fixture|Main card|1 Test St|MCOM39000001|1Z999AA10123456784/);

  const savedPng = path.join(directory, 'dashboard-share.png');
  await desktop.evaluate(({ session }, destination) => {
    globalThis.shareDownload = new Promise(resolve => {
      const deadline = setTimeout(() => resolve('timed out'), 8000);
      session.defaultSession.once('will-download', (_event, item) => {
        item.setSavePath(destination);
        item.once('done', (_event, state) => {
          clearTimeout(deadline);
          resolve(state);
        });
      });
    });
  }, savedPng);
  if (process.env.HABIBI_SHARE_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_SHARE_SCREENSHOT });
  await share.getByRole('button', { name: 'Save Image', exact: true }).click();
  assert.equal(await desktop.evaluate(() => globalThis.shareDownload), 'completed');
  const bytes = await readFile(savedPng);
  assert.deepEqual(bytes.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'), 'Saved file is a PNG');
  const dimensions = await preview.evaluate(async image => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  assert.deepEqual(dimensions, [2526, 1600], 'The share image uses the approved adaptive recap at twice the display resolution');
  if (process.env.HABIBI_SHARE_IMAGE) await writeFile(process.env.HABIBI_SHARE_IMAGE, bytes);
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], dimensions, 'Saved image matches preview dimensions');
  const previewHash = await preview.evaluate(async image => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await globalThis.recapBlobs.get(image.src).arrayBuffer()))));
  assert.deepEqual(Buffer.from(previewHash), createHash('sha256').update(bytes).digest(), 'Save uses the exact PNG shown in the preview');

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'write', {
      configurable: true,
      value: async ([item]) => {
        const png = await item.getType('image/png');
        globalThis.shareCopiedPng = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await png.arrayBuffer())));
      }
    });
  });
  try {
    await share.getByRole('button', { name: 'Copy Image', exact: true }).click();
    await page.waitForFunction(() => !!globalThis.shareCopiedPng);
    const copied = await page.evaluate(() => globalThis.shareCopiedPng);
    assert.deepEqual(Buffer.from(copied), createHash('sha256').update(bytes).digest(), 'Copy and Save use the same PNG');
  } finally {
    await page.evaluate(() => { delete navigator.clipboard.write; });
  }
  await page.keyboard.press('Escape');
  await share.waitFor({ state: 'hidden' });
  assert.equal(await dashboard.getByRole('combobox', { name: 'Report date range', exact: true }).inputValue(), 'all');
  await confirmed.getByText('2', { exact: true }).waitFor();
  console.log('PASS: Checkout recap scopes outcomes and retained spend by retailer and date, hides names on request, and previews, saves and copies the same PNG.');
  if (process.env.HABIBI_DASHBOARD_COMPACT_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_DASHBOARD_COMPACT_SCREENSHOT });
  await desktop.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window.isMaximized()) await new Promise(resolve => { window.once('maximize', resolve); window.maximize(); });
  });
  await page.waitForFunction(() => innerWidth > 1030);
  await fitDashboard('maximized, night', 'night');
  await dashboard.getByRole('article', { name: 'Stick rate', exact: true }).getByText('50%', { exact: true }).waitFor();
  if (process.env.HABIBI_DASHBOARD_DARK_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_DASHBOARD_DARK_SCREENSHOT });
  await toggleTheme.click();
  await fitDashboard('maximized, day', 'day');
  if (process.env.HABIBI_DASHBOARD_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_DASHBOARD_SCREENSHOT });
  if (process.env.HABIBI_SHARE_DAY_SCREENSHOT) {
    await shareButton.click();
    await share.getByRole('img', { name: 'Dashboard share preview', exact: true }).evaluate(async image => image.decode());
    await page.screenshot({ path: process.env.HABIBI_SHARE_DAY_SCREENSHOT });
    await share.getByRole('button', { name: 'Close share dashboard', exact: true }).click();
  }
  assert.equal(await desktop.evaluate(() => globalThis.reportsFixture.requests.length), 0, 'Viewing or clicking Dashboard must not scan/sign in');
  await nav.getByRole('button', { name: 'Finance', exact: true }).click();
  assert.equal(await main.getByText('Separate refund notices', { exact: true }).count(), 0);
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  const finance = main.getByRole('region', { name: 'Finance workspace', exact: true });
  await finance.getByRole('article', { name: 'Total spent', exact: true }).getByText('$948.44', { exact: true }).waitFor();
  const approved = finance.getByRole('button', { name: /^Fixture approved spend,/ });
  const declined = finance.getByRole('button', { name: 'Fixture declines, 1', exact: true });
  const holderName = finance.getByRole('button', { name: 'Select cardholder Fixture', exact: true });
  await holderName.click();
  assert.equal(await holderName.getAttribute('aria-pressed'),'true','Clicking the cardholder name selects its breakdown');
  await approved.click();
  const breakdown = finance.getByRole('region', { name: 'Fixture breakdown', exact: true });
  await breakdown.getByRole('button', { name: /Main card · •••• 1234/ }).waitFor();
  assert.equal(await breakdown.getByRole('button', { name: /Backup card/ }).count(), 0);
  const plot = finance.getByRole('slider', { name: 'Spending trend data points', exact: true });
  await plot.focus();
  assert.match(await plot.getAttribute('aria-valuetext'), /\$948\.44/);
  await finance.getByRole('combobox', { name: 'Report date range' }).selectOption('custom');
  await finance.getByLabel('Report start date', { exact: true }).fill('2026-11-01');
  await finance.getByLabel('Report end date', { exact: true }).fill('2026-11-08');
  await plot.locator('.sp-series').waitFor();
  await plot.press('End');
  assert.match(await plot.getAttribute('aria-valuetext'), /Nov 8 · \$0\.00/);
  await plot.press('ArrowLeft');
  await plot.press('ArrowLeft');
  assert.match(await plot.getAttribute('aria-valuetext'), /Nov 6 · \$948\.44/);
  assert.ok(await finance.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'Main Spending view fits at the desktop size');
  if (process.env.HABIBI_SPENDING_DAY_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_SPENDING_DAY_SCREENSHOT });
  await toggleTheme.click();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.sp-controls .ord-date-select select')).backgroundColor === 'rgb(14, 18, 39)');
  await declined.click();
  await holderName.press('Enter');
  await breakdown.getByRole('button', { name: /Backup card · •••• 8806/ }).waitFor();
  assert.equal(await breakdown.getByRole('button', { name: /Main card/ }).count(), 0);
  if (process.env.HABIBI_SPENDING_NIGHT_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_SPENDING_NIGHT_SCREENSHOT });
  const backupCard = breakdown.getByRole('button', { name: /Backup card · •••• 8806/ });
  await finance.getByText('Filters and more breakdowns', { exact: true }).click();
  await desktop.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.unmaximize();
    window.setContentSize(1024, 700);
  });
  await page.waitForFunction(() => innerWidth <= 1030 && innerHeight <= 706);
  await backupCard.scrollIntoViewIfNeeded();
  await finance.evaluate(el => { el.scrollTop = 120; });
  await backupCard.evaluate(el => el.focus({ preventScroll: true }));
  const scroll = await finance.evaluate(el => el.scrollTop);
  assert.ok(scroll > 0, 'Finance is scrolled before opening the selected card');
  await backupCard.press('Enter');
  await main.getByText(/From report: Backup card · •••• 8806 · declined · 1 saved order/).waitFor();
  const scan = main.getByRole('region', { name: 'Order scan status', exact: true });
  assert.equal(await scan.count(), 0, 'Healthy idle scans do not clutter the Orders header');
  await main.getByRole('button', { name: 'Back to Finance', exact: true }).click();
  await backupCard.waitFor();
  assert.equal(await breakdown.getByRole('button', { name: 'Declined', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await backupCard.evaluate(el => document.activeElement === el), true);
  assert.equal(await finance.evaluate(el => el.scrollTop), scroll);
  assert.equal(await finance.getByLabel('Report date range').inputValue(), 'custom');
  assert.equal(await finance.getByRole('region', { name: 'Order scan status', exact: true }).count(), 0);
  await main.getByRole('button', { name: 'Main card · •••• 1234', exact: true }).click();
  await main.getByText('Menards · MCOM39000001', { exact: true }).waitFor();
  await main.getByRole('combobox', { name: 'Finance breakdown' }).selectOption('category');
  await main.getByRole('button', { name: 'Pokémon', exact: true }).waitFor();
  const savedOrders = path.join(profile, 'email-orders.enc');
  const { photoAttempts, photoFailures, photoLookupVersion, ...savedReportState } = JSON.parse(await readFile(savedOrders, 'utf8'));
  assert.deepEqual(savedReportState, JSON.parse(JSON.stringify(state)), 'Reports leave orders and settings unchanged; only the product-photo cache may update');

  function analyzerOrder(index, failed = false, product = receipt.products[0].name) {
    const number = 'MCOM39001' + String(index).padStart(3, '0');
    const ship = (index + 40) + ' Lantern Way, Brookfield, MA, 01506, US';
    const billing = failed && index !== 11 || index === 4 ? '42 Juniper Walk, Apt 2, Brookfield, MA, 01506, US' : ship;
    const profile = { ...assignment, profileId: 'profile-' + index, profileName: 'Test profile ' + index,
      shippingAddress: ship, billingAddress: billing, shippingAddressType: failed ? 'apartment' : 'house',
      cardBrand: 'Visa', cardId: 'card-' + index, cardLast4: String(index).padStart(4, '0') };
    const event = { ...receipt, id: number, key: number, orderNumber: number, products: [{ name: product, quantity: 1 }],
      source: { ...receipt.source, messageId: number, text: number } };
    if (!failed) return parser.buildOrder([event], { assignment: profile });
    if (index === 15) return parser.buildOrder([{ ...decline, products: event.products }], { assignment: profile });
    const canceled = { ...event, id: number + '-cancel', occurredAt: '2026-11-06T15:00:00Z',
      kind: 'canceled', amount: undefined, products: [], cancellationReason: index <= 13 ? 'Quantity limit' : undefined,
      source: { ...event.source, messageId: number + '-cancel', subject: 'Order canceled', text: 'Canceled ' + number } };
    return parser.buildOrder([event, canceled], { assignment: profile });
  }
  const passing = [orders[0], ...[1, 2, 3, 4, 5].map(i => analyzerOrder(i))];
  const failing = [11, 12, 13, 14, 15, 16].map(i => analyzerOrder(i, true));
  const pending = analyzerOrder(20);
  pending.events[0].kind = 'pending_review'; pending.status = 'pending_review';
  const analyzerState = { ...state, orders: [...passing, ...failing, orders[1], pending, analyzerOrder(21, false, 'Different product')] };
  await writeFile(savedOrders, JSON.stringify(analyzerState));
  await nav.getByRole('button', { name: 'Checkout Analyzer', exact: true }).click();
  const analyzer = main.getByRole('region', { name: 'Checkout Analyzer workspace', exact: true });
  assert.equal(await main.getByRole('region', { name: 'Order scan status', exact: true }).count(), 0);
  const dates = analyzer.getByRole('combobox', { name: 'Report date range' });
  const passed = analyzer.getByRole('region', { name: 'Successful checkouts', exact: true });
  const failed = analyzer.getByRole('region', { name: 'Failed checkouts', exact: true });
  const compareButton = analyzer.getByRole('button', { name: 'Compare 10 checkouts', exact: true });
  await dates.selectOption('day');
  await analyzer.getByLabel('Report start date', { exact: true }).fill('2099-01-01');
  await passed.getByText('No successful checkouts match these filters.', { exact: true }).waitFor();
  assert.equal(await failed.getByRole('button', { name: /^Random 5/ }).isDisabled(), true);
  await analyzer.getByLabel('Report start date', { exact: true }).fill('2026-11-06');
  await analyzer.getByRole('combobox', { name: 'Analyzer retailer' }).selectOption('Menards');
  const productsFilter = analyzer.getByRole('combobox', { name: 'Analyzer product' });
  await productsFilter.selectOption({ label: 'Different product' });
  assert.equal(await passed.getByRole('checkbox').count(), 1);
  await productsFilter.selectOption({ label: receipt.products[0].name });
  await passed.getByText('0 of 5 selected', { exact: true }).waitFor();
  assert.equal(await passed.getByRole('checkbox').count(), 6);
  assert.equal(await failed.getByRole('checkbox').count(), 6);
  await analyzer.getByText(/1 pending or unresolved excluded/).waitFor();
  await passed.getByRole('button', { name: /^Random 5/ }).click();
  assert.equal(await passed.getByRole('checkbox', { checked: true }).count(), 5);
  assert.equal(await failed.getByRole('checkbox', { checked: true }).count(), 0);
  assert.equal(await compareButton.isDisabled(), true);
  await failed.getByRole('button', { name: /^Random 5/ }).click();
  assert.equal(await failed.getByRole('checkbox', { checked: true }).count(), 5);
  assert.equal(await compareButton.isEnabled(), true);
  await productsFilter.selectOption('');
  assert.equal(await passed.getByRole('checkbox', { checked: true }).count(), 0);
  assert.equal(await failed.getByRole('checkbox', { checked: true }).count(), 0);
  await productsFilter.selectOption({ label: receipt.products[0].name });
  for (const order of passing.slice(0, 5)) await passed.getByRole('checkbox', { name: new RegExp('#' + order.orderNumber + '$') }).check();
  assert.equal(await passed.getByRole('checkbox', { checked: false }).isDisabled(), true);
  for (const order of failing.slice(0, 4)) await failed.getByRole('checkbox', { name: new RegExp('#' + order.orderNumber + '$') }).check();
  await failed.getByRole('checkbox', { name: /declined attempt$/ }).check();
  await compareButton.click();
  const comparison = analyzer.getByRole('region', { name: 'Comparison summary', exact: true });
  const breakdownTable = analyzer.getByRole('region', { name: 'Pattern breakdown', exact: true });
  const match = breakdownTable.getByRole('row').filter({ hasText: 'Shipping and billing match' });
  assert.deepEqual(await match.getByRole('cell').allTextContents(), ['4 of 5', '1 of 5']);
  await comparison.getByText('Quantity limit', { exact: true }).waitFor();
  await comparison.getByText('Payment declined', { exact: true }).waitFor();
  const inspector = analyzer.getByRole('region', { name: 'Checkout details', exact: true });
  const inspect = inspector.getByRole('combobox', { name: 'Inspect a selected checkout', exact: true });
  await inspect.selectOption(failing[1].id);
  await inspector.getByText('52 Lantern Way, Brookfield, MA, 01506, US', { exact: true }).waitFor();
  await inspector.getByText('42 Juniper Walk, Apt 2, Brookfield, MA, 01506, US', { exact: true }).waitFor();
  await inspector.getByText('Visa •••• 0012', { exact: true }).waitFor();
  await inspector.getByText('Quantity limit · Email', { exact: true }).waitFor();
  assert.ok(await analyzer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Analyzer fits the minimum width');
  if (process.env.HABIBI_ANALYZER_NIGHT_SCREENSHOT) {
    await analyzer.evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: process.env.HABIBI_ANALYZER_NIGHT_SCREENSHOT });
  }
  await toggleTheme.click();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.ca-field')).backgroundColor === 'rgb(255, 255, 255)');
  assert.ok(await analyzer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Day theme also fits');
  if (process.env.HABIBI_ANALYZER_DAY_SCREENSHOT) {
    await analyzer.evaluate(el => { el.scrollTop = 0; });
    await page.screenshot({ path: process.env.HABIBI_ANALYZER_DAY_SCREENSHOT });
    await comparison.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: process.env.HABIBI_ANALYZER_DAY_SCREENSHOT.replace(/\.png$/, '-results.png') });
  }
  const first = passed.getByRole('checkbox', { name: /#MCOM39000001$/ });
  await first.uncheck();
  assert.equal(await compareButton.isDisabled(), true);
  assert.equal(await comparison.count(), 0);
  await first.check();
  await compareButton.click();
  await inspect.selectOption(orders[0].id);
  if (process.env.HABIBI_REPORTS_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_REPORTS_SCREENSHOT });
  const openOrder = inspector.getByRole('button', { name: 'Open order and source evidence', exact: true });
  await openOrder.click();
  const detail = main.getByRole('complementary', { name: 'Order details', exact: true });
  await detail.getByText(/Menards · Order #MCOM39000001/).waitFor();
  await detail.getByRole('heading', { name: 'Pokemon TCG: Mega Evolution-Delta Reign Booster Bundle', exact: true }).waitFor();
  await detail.locator('.ord-detail-metrics').getByText('$948.44', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Assign profile or details', exact: true }).click();
  const assign = page.getByRole('dialog', { name: 'Assign profile or details', exact: true });
  await assign.getByText(/5550101234/).waitFor();
  await assign.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await main.getByRole('button', { name: 'Back to Checkout Analyzer', exact: true }).click();
  await openOrder.waitFor();
  assert.equal(await inspect.inputValue(), orders[0].id);
  assert.equal(await openOrder.evaluate(el => document.activeElement === el), true);
  assert.equal(await passed.getByRole('checkbox', { checked: true }).count(), 5);
  assert.equal(await failed.getByRole('checkbox', { checked: true }).count(), 5);
  assert.equal(await desktop.evaluate(() => globalThis.reportsFixture.requests.length), 0);
  assert.deepEqual(JSON.parse(await readFile(savedOrders, 'utf8')), JSON.parse(JSON.stringify(analyzerState)), 'Reports and comparison are read-only');
  const update = await page.evaluate(({ id, assignment }) => window.desktopApp.outlook.ordersAssign({ id, assignment }), {
    id: orders[0].id, assignment: { ...assignment, billingAddress: '34 Other Rd, Brookfield, MA 01506' },
  });
  assert.equal(update.error, undefined);
  await analyzer.getByText(/^Saved checkout details changed\. Review your picks and compare again\./).waitFor();
  assert.equal(await comparison.count(), 0);
  await compareButton.click();
  await inspect.selectOption(orders[0].id);
  await inspector.getByText('34 Other Rd, Brookfield, MA 01506', { exact: true }).waitFor();
  await seedProfileGroups(25);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await fitSidebar('minimum window with 25 groups', 25, true);
  const updateButton = page.getByRole('button', { name: 'Check for Updates', exact: true });
  const updatePosition = await updateButton.boundingBox();
  await page.getByRole('button', { name: 'Fixture group 25 0', exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await page.locator('.hc-sidebar-scroll').evaluate(el => el.scrollTop), 0);
  assert.deepEqual(await updateButton.boundingBox(), updatePosition);
  const settings = page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name: 'Settings & Backup', exact: true });
  await settings.click();
  assert.equal(await settings.getAttribute('aria-current'), 'page');
  const services = main.getByRole('region', { name: 'Scanning and connections', exact: true });
  const timing = services.getByLabel('Refresh timing', { exact: true });
  await timing.selectOption('60');
  await services.getByRole('button', { name: 'Save timing', exact: true }).click();
  await services.getByText('Delivery refresh timing saved.', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.desktopApp.outlook.ordersList())).value.tracking.refreshMinutes, 60);
  await timing.selectOption('0');
  await services.getByRole('button', { name: 'Save timing', exact: true }).click();
  await services.getByRole('button', { name: 'Scan settings', exact: true }).click();
  const scanDialog = page.getByRole('dialog', { name: 'Scan settings', exact: true });
  await scanDialog.getByRole('button', { name: 'Select all', exact: true }).click();
  await scanDialog.getByText('3 of 3 connected inboxes selected', { exact: true }).waitFor();
  await scanDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await services.getByRole('button', { name: 'IMAP bridge settings', exact: true }).click();
  const bridge = page.getByRole('dialog', { name: 'IMAP bridge', exact: true });
  await bridge.getByText('Bridge stopped', { exact: true }).waitFor();
  await bridge.getByRole('button', { name: 'Start bridge', exact: true }).waitFor();
  await bridge.getByRole('tab', { name: /Shared inboxes/ }).click();
  await bridge.getByText('3 of 3 included', { exact: true }).waitFor();
  if (process.env.HABIBI_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_SETTINGS_SCREENSHOT });
  await bridge.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await nav.getByRole('button', { name: 'Orders', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: 'Delivery settings', exact: true }).count(), 0);
  assert.equal(await main.getByRole('button', { name: 'Scan settings', exact: true }).count(), 0);
  await main.locator('.ord-header-actions').getByRole('button', { name: 'Scan orders', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: Dashboard startup, Sidebar, Spending, Orders, Analyzer filters and 5+5 manual/random picks, findings, evidence, stale-result detection, and both themes.');
} finally {
  await desktop?.close(); const resolved = await realpath(directory); assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-reports-ui-'));
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
