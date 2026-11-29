import assert from 'node:assert/strict';
import { setOrderDates, setOrderFilters } from './order-ui-helpers.mjs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import parser from '../desktop/order-parser.cjs';
import release from '../src/data/releaseNotes.json' with { type: 'json' };

const executablePath = process.argv[2];
assert.ok(executablePath, 'Pass the installed executable path.');
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-reports-packaged-'));
const profile = path.join(directory, 'profile'), env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let desktop;
try {
  desktop = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await desktop.firstWindow(), errors = [];
  page.setDefaultTimeout(12_000); page.on('pageerror', e => errors.push(e.message));
  await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
  assert.equal(await page.locator('.hc-titlebar').getByText(release.label, { exact: true }).count(), 1);
  const legacy = await page.evaluate(version => {
    const saved = localStorage.getItem('profileforge_storage') || '{"state":{},"version":2}';
    localStorage.setItem('profileforge_storage', saved);
    localStorage.removeItem(`habibi-whats-new-${version}`);
    return saved;
  }, release.version);
  await page.reload();
  const whatsNew = page.getByRole('dialog', { name: `Habibi Cart ${release.label}` });
  await whatsNew.getByRole('button', { name: 'Go to Dashboard', exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('profileforge_storage')), legacy);
  await page.reload();
  await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
  assert.equal(await whatsNew.count(), 0);
  assert.equal(await page.locator('.hc-titlebar').getByText(/^\d+ profiles$/).count(), 0);
  assert.equal(await page.getByRole('navigation', { name: 'Dashboard', exact: true })
    .getByRole('button', { name: 'Dashboard', exact: true }).getAttribute('aria-current'), 'page');
  const event = n => parser.parseOrderMessage({ id: `synthetic-${n}`, accountId: 'synthetic', accountEmail: 'synthetic@example.test',
    from: 'orders@target.com', to: ['synthetic@example.test'], subject: 'Order confirmation', receivedAt: '2026-11-08T12:00:00Z',
    body: `Order #: 9000-${n}\nOrder total: USD 10.00\nProduct: Synthetic item Qty: 2` });
  const canceled = { ...event(2), id: 'synthetic-cancel', kind: 'canceled', cancellationReason: 'Synthetic item demand', occurredAt: '2026-11-08T13:00:00Z' };
  const orders = [parser.buildOrder([event(1)]), parser.buildOrder([event(2), canceled])];
  const state = { version: 1, parserVersion: parser.PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders,
    sourceConflicts: [{ sourceId: 'changed', orderId: orders[0].id, revision: 'synthetic', proposedOrderNumber: 'CHANGED-9000', source: event(1).source }] };
  async function saveEncrypted(records) {
    await desktop.evaluate(async ({ app, safeStorage }, records) => {
      const fs = process.getBuiltinModule('fs/promises'), path = process.getBuiltinModule('path');
      for (const [file, value] of Object.entries(records)) {
        await fs.writeFile(path.join(app.getPath('userData'), file), await safeStorage.encryptStringAsync(JSON.stringify(value)));
      }
    }, records);
  }
  await saveEncrypted({ 'email-orders.enc': state,
    'outlook-accounts.enc': [{ id: 'synthetic', email: 'synthetic@example.test', provider: 'outlook', needsSignIn: true }] });
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true }), main = page.getByRole('main');
  const sidebar = page.locator('.hc-sidebar-scroll');
  const emailLinks = sidebar.getByRole('navigation', { name: 'Inboxes', exact: true });
  assert.deepEqual(await emailLinks.locator('button > span').allTextContents(), ['Inboxes', 'Accounts', 'Card Vault', 'Saved Library']);
  const menu = await sidebar.locator('.hc-nav-item:not(.hc-nav-group)').allTextContents();
  assert.equal(menu[menu.indexOf('Proxies') + 1], 'Settings & Backup');
  assert.ok(await sidebar.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'Installed sidebar fits its viewport');
  assert.equal(await sidebar.getByRole('button', { name: 'Quality Reviewer', exact: true }).count(), 0);
  await page.locator('.hc-sidebar-footer').getByRole('button', { name: 'Check for Updates', exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  const dashboard = main.getByRole('region', { name: 'Dashboard workspace', exact: true });
  await dashboard.getByRole('article', { name: 'Confirmed Orders', exact: true }).getByText('2', { exact: true }).waitFor();
  await dashboard.getByRole('article', { name: 'Cancellations Reported', exact: true }).getByText('1', { exact: true }).waitFor();
  const retention = dashboard.getByRole('article', { name: 'Stick rate', exact: true });
  await retention.getByRole('img', { name: '1 retained and 1 canceled out of 2 checkouts', exact: true }).waitFor();
  await retention.getByText('50%', { exact: true }).waitFor();
  await dashboard.getByRole('region', { name: 'Delivery tracker', exact: true }).getByText('No upcoming delivery dates recorded.', { exact: true }).waitFor();
  assert.equal(await dashboard.getByRole('button').count(), 3, 'Share and the two list navigation actions are available');
  await dashboard.getByRole('button', { name: 'Share dashboard', exact: true }).click();
  const share = page.getByRole('dialog', { name: 'Share Dashboard', exact: true });
  await share.getByRole('img', { name: 'Dashboard share preview', exact: true }).waitFor();
  await share.locator('figcaption').filter({ hasText: /Success rate 50\.0%\. Total spent \$10\. 2 Items ordered\./ }).waitFor();
  assert.match(await share.locator('figcaption').textContent(), /Synthetic item · Target · Qty 2/);
  const anonymous = share.getByRole('switch', { name: 'Share anonymously', exact: true });
  assert.equal(await anonymous.isChecked(), false);
  await anonymous.check();
  await share.locator('figcaption').filter({ hasText: 'Shared anonymously.' }).waitFor();
  await share.getByRole('button', { name: 'Close share dashboard', exact: true }).click();
  assert.equal(await dashboard.getByRole('link').count(), 0);
  await page.waitForFunction(() => { const art = document.querySelector('.nd-hero-art'); return art?.naturalWidth > 0 && art.currentSrc.includes('warehouse-day-v2.png') && document.querySelectorAll('.nd-stat .nd-icon svg').length === 3; });
  const products = dashboard.getByRole('region', { name: 'Most ordered products', exact: true });
  await products.getByText('Synthetic item', { exact: true }).waitFor();
  await products.getByText('2×', { exact: true }).waitFor();
  assert.equal(await products.getByRole('listitem').count(), 1);
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await page.waitForFunction(() => { const art = document.querySelector('.nd-hero-art'); return art?.complete && art.naturalWidth > 0 && art.currentSrc.includes('warehouse-night-v2.png'); });
  assert.equal(await dashboard.evaluate(el => el.scrollHeight > el.clientHeight + 1), false);
  await retention.getByText('50%', { exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Finance', exact: true }).click();
  await main.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  const finance = main.getByRole('region', { name: 'Finance workspace', exact: true });
  await finance.getByRole('article', { name: 'Total spent', exact: true }).getByText('$10.00', { exact: true }).waitFor();
  await finance.getByRole('button', { name: /^Unassigned approved spend,/ }).click();
  await finance.getByRole('button', { name: /No assigned card/ }).click();
  await main.getByRole('region', { name: 'Orders workspace', exact: true }).waitFor();
  assert.equal(await main.getByRole('region', { name: 'Order scan status', exact: true }).count(), 0, 'Healthy idle scans keep the header quiet');
  await main.getByRole('button', { name: 'Back to Finance', exact: true }).click();
  await finance.getByRole('button', { name: /No assigned card/ }).waitFor();
  await finance.getByRole('button', { name: 'Unassigned declines, 0', exact: true }).click();
  await finance.getByText('No declines for this cardholder.', { exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(main, { status: 'all' });
  await main.getByText('Showing 1–2 of 2 orders', { exact: true }).waitFor();
  await main.getByRole('separator', { name: 'Resize Order column', exact: true }).waitFor();
  const iconFiles = ['target.png', 'menards.jpg', 'walmart.ico', 'pokemon-center.ico', 'academy.png', 'lowes.ico', 'gamestop.png', 'best-buy.ico', 'sams-club.ico', 'costco.ico'];
  await page.evaluate(async files => {
    await Promise.all(files.map(async file => {
      const image = new Image();
      image.src = '/assets/retailers/' + file;
      await image.decode();
    }));
  }, iconFiles);
  await main.getByText('1 changed source notifications need review', { exact: true }).waitFor();
  await setOrderDates(main, 'Custom dates', '2099-01-01');
  await main.getByText('0 orders', { exact: true }).waitFor();
  await nav.getByRole('button', { name: 'Checkout Analyzer', exact: true }).click();
  const analyzer = main.getByRole('region', { name: 'Checkout Analyzer workspace', exact: true });
  await analyzer.getByRole('combobox', { name: 'Report date range' }).selectOption('all');
  const successful = analyzer.getByRole('region', { name: 'Successful checkouts', exact: true });
  const failed = analyzer.getByRole('region', { name: 'Failed checkouts', exact: true });
  await successful.getByRole('checkbox').waitFor();
  await failed.getByRole('checkbox').waitFor();
  assert.equal(await successful.getByRole('button', { name: /^Random 5/ }).isDisabled(), true);
  assert.equal(await failed.getByRole('button', { name: /^Random 5/ }).isDisabled(), true);
  assert.equal(await analyzer.getByRole('button', { name: 'Compare 10 checkouts' }).isDisabled(), true);
  const sample = Array.from({ length: 10 }, (_, index) => {
    const placed = event(10 + index);
    const ship = (50 + index) + ' Lantern Way, Brookfield, MA 01506';
    const assignment = { kind: 'manual', shippingAddress: ship,
      billingAddress: index < 5 ? ship : '72 Juniper Walk, Brookfield, MA 01506', cardLast4: '4242' };
    const canceled = { ...placed, id: placed.id + '-cancel', kind: 'canceled', occurredAt: '2026-11-08T13:00:00Z',
      cancellationReason: 'Synthetic item demand', source: { ...placed.source, subject: 'Order canceled' } };
    return parser.buildOrder(index < 5 ? [placed] : [placed, canceled], { assignment });
  });
  await saveEncrypted({ 'email-orders.enc': { ...state, orders: sample } });
  await successful.getByRole('button', { name: /^Random 5/ }).click();
  await failed.getByRole('button', { name: /^Random 5/ }).click();
  await analyzer.getByRole('button', { name: 'Compare 10 checkouts' }).click();
  const findings = analyzer.getByRole('region', { name: 'Comparison summary', exact: true });
  await findings.getByText('Shipping and billing match', { exact: true }).waitFor();
  await findings.getByText('Synthetic item demand', { exact: true }).waitFor();
  if (process.env.HABIBI_EMAIL_REPORTS_SCREENSHOT) await page.screenshot({ path: process.env.HABIBI_EMAIL_REPORTS_SCREENSHOT });
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Inboxes' }).click();
  const emails = main.getByRole('region', { name: 'Inboxes workspace', exact: true });
  await emails.getByRole('button', { name: 'Import accounts', exact: true }).waitFor();
  const selectedInbox = emails.getByLabel('Current inbox', { exact: true }).locator('option:checked');
  await selectedInbox.filter({ hasText: 'synthetic@example.test' }).waitFor({ state: 'attached' });
  assert.equal(await selectedInbox.textContent(), 'synthetic@example.test');
  await emails.getByRole('button', { name: 'Open account', exact: true }).click();
  const accountView = main.getByRole('region', { name: 'Accounts workspace', exact: true });
  await accountView.getByRole('button', { name: 'synthetic@example.test Pending', exact: true }).waitFor();
  await accountView.getByRole('heading', { name: 'Email details', exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => ['inboxPage', 'readMessage', 'ordersDismissSourceConflict'].map(k => typeof window.desktopApp.outlook[k])), ['function', 'function', 'function']);
  await page.locator('.hc-sidebar').getByRole('button', { name: 'Proxies', exact: true }).click();
  const proxies = main.getByRole('region', { name: 'Proxies workspace', exact: true });
  await proxies.getByRole('button', { name: 'New Group', exact: true }).click();
  const group = page.getByRole('dialog', { name: 'New proxy group', exact: true });
  await group.getByLabel('Group name').fill('Synthetic proxy group');
  await group.getByRole('button', { name: 'Save group', exact: true }).click();
  await proxies.getByRole('button', { name: 'Import proxies', exact: true }).click();
  const proxyImport = page.getByRole('dialog', { name: 'Import proxies', exact: true });
  await proxyImport.getByLabel('Add proxies, one per line').fill('socks5://synthetic.example.test:1080');
  await proxyImport.getByRole('button', { name: 'Add proxies', exact: true }).click();
  await proxies.getByRole('table', { name: 'Saved proxies', exact: true }).getByText('synthetic.example.test:1080', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await desktop.close();
  desktop = await electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env });
  const reopened = await desktop.firstWindow();
  const startup = reopened.getByRole('region', { name: 'Dashboard workspace', exact: true });
  await startup.getByRole('combobox', { name: 'Report date range', exact: true }).selectOption('all');
  await startup.getByRole('article', { name: 'Confirmed Orders', exact: true }).getByText('10', { exact: true }).waitFor();
  console.log('PASS: installed Dashboard startup, pinned updates, Reviewer hidden, Proxies import, day/night reports, native encrypted fixtures, Orders, Finance and Emails.');
} finally {
  await desktop?.close();
  const resolved = await realpath(directory);
  assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-email-reports-packaged-'));
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
