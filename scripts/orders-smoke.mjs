import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { setOrderDates, setOrderFilters } from './order-ui-helpers.mjs';
import fixture from './orders-fixture.cjs';
import parser from '../desktop/order-parser.cjs';
import menards from './menards-receipt-fixture.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-orders-ui-'));
const profile = path.join(directory, 'profile');
let desktop, page, main;
const errors = [];
async function expandDetail(detail) {
  for (const item of await detail.locator('.ord-detail-fold > details, .ord-review-note > details').all()) {
    if (await item.getAttribute('open') === null) await item.locator(':scope > summary').click();
  }
}
async function openScanSettings() {
  await page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name: 'Settings & Backup', exact: true }).click();
  await main.getByRole('button', { name: 'Scan settings', exact: true }).click();
}
async function saveScanAndReturn(dialog, scan = true) {
  await dialog.getByRole('button', { name: 'Save scan settings', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(main, { status: 'all' });
  if (scan) await main.getByRole('button', { name: 'Scan orders', exact: true }).click();
}
async function scanFinished(checked) {
  await page.waitForFunction(async expected => {
    const result = await window.desktopApp.outlook.ordersStatus();
    return !result.error && !result.value.running && result.value.checked === expected;
  }, checked);
}
async function launch() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, `--user-data-dir=${profile}`], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  // Keep the baseline deterministic when Windows clamps the initial app height
  // to a short monitor's work area. Narrow/short native bounds are tested below.
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  page = await desktop.firstWindow(); page.setDefaultTimeout(12_000);
  page.on('pageerror', e => errors.push(e.message)); main = page.getByRole('main');
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: /^Confirmed \(\d/ }).getAttribute('aria-pressed'), 'true');
  await setOrderFilters(main, { status: 'all' });
}
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-orders-ui', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const { createOrdersFixture } = require(${JSON.stringify(path.join(root, 'scripts/orders-fixture.cjs'))});
    const create = outlook.createOutlook; const fixture = globalThis.ordersFixture = createOrdersFixture();
    outlook.createOutlook = options => create({ ...options, ...fixture.options, readScrapedTracking: Object.assign(async () => ({ status: 'in_transit', latestEvent: 'Fixture carrier update' }), { prepare: async () => {} }) });
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  await launch();
  await main.getByRole('button', { name: 'Set up scanning', exact: true }).waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.ordersFixture.requests.length), 0);
  await page.evaluate(() => localStorage.setItem('profileforge_storage', JSON.stringify({ version: 2, state: { profiles: [{ id: 'profile1', profileName: 'Jane snapshot', groupId: 'personal', email: 'jane@example.test', shippingName: 'Jane Original', shippingFirstName: 'Jane', shippingLastName: 'Original', shippingAddress1: '1 Snapshot St', shippingCity: 'Test', shippingState: 'NY', shippingZip: '10001', shippingCountry: 'US', billingSameAsShipping: true, cardId: 'card1', cardNickname: 'My card', cardNumberLast4: '1234', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }], groups: [{ id: 'personal', name: 'Personal', color: '#6366f1' }], cards: [] } })));
  await page.evaluate(() => {
    const value = JSON.parse(localStorage.getItem('profileforge_storage'));
    value.state.groups.push({ id: 'target-test', name: 'Target group', color: '#22c55e' });
    const base = value.state.profiles[0];
    value.state.profiles.push(
      { ...base, id: 'bob-personal', profileName: 'Bob', email: 'bob@example.test', shippingAddress1: '11 Personal St', cardNickname: 'Personal card', cardNumberLast4: '1111' },
      { ...base, id: 'bob-target', profileName: 'Bob', email: 'bob@example.test', groupId: 'target-test', shippingAddress1: '22 Target St', cardId: 'target-card', cardNickname: 'Target card', cardNumberLast4: '2222' },
      { ...base, id: 'jane-target', groupId: 'target-test', shippingAddress1: '33 Other St', cardNumberLast4: '3333' }
    );
    value.state.profiles.push(
      { ...base, id: 'auto-jane', profileName: 'Auto Jane', email: 'jane-alias@example.test', groupId: 'target-test', cardNumberLast4: '5555' },
      { ...base, id: 'auto-other', profileName: 'Auto Other', email: 'other@example.test', groupId: 'target-test' },
      ...['one', 'two'].map(suffix => ({ ...base, id: `duplicate-${suffix}`, profileName: `Duplicate ${suffix}`, email: 'third@example.test', groupId: 'target-test' }))
    );
    localStorage.setItem('profileforge_storage', JSON.stringify(value));
  });
  await page.reload();
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  assert.equal(await main.getByRole('button', { name: /^Confirmed \(\d/ }).getAttribute('aria-pressed'), 'true');
  await setOrderFilters(main, { status: 'all' });
  await main.getByRole('button', { name: 'Set up scanning', exact: true }).click();
  await main.getByRole('button', { name: 'Scan settings', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Scan settings', exact: true });
  assert.equal(await setup.getByRole('checkbox', { checked: true }).count(), 0);
  await setup.getByRole('button', { name: 'Select all', exact: true }).click();
  assert.equal(await setup.getByRole('checkbox', { checked: true }).count(), 3);
  assert.equal(await setup.getByRole('checkbox', { name: /disconnected-fixture@outlook.com/ }).isChecked(), false);
  assert.equal(await setup.getByRole('checkbox', { name: /disconnected-fixture@outlook.com/ }).isDisabled(), true);
  await setup.getByText('3 of 3 connected inboxes selected', { exact: true }).waitFor();
  await setup.getByRole('button', { name: 'Clear selection', exact: true }).click();
  assert.equal(await setup.getByRole('checkbox', { checked: true }).count(), 0);
  await setup.getByRole('checkbox', { name: 'alpha@outlook.com', exact: true }).check();
  await saveScanAndReturn(setup);
  let row = main.getByRole('button', { name: 'Target order 123-456', exact: true });
  await row.waitFor(); await scanFinished(4);
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).locator('tbody tr').count(), 1);
  assert.equal(await main.getByRole('button', { name: /Needs Review/i }).count(), 0);
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).getByText(/Needs review/i).count(), 0);
  assert.equal(await main.getByRole('region', { name: 'Review note', exact: true }).count(), 0);
  await row.click();
  let detail = main.getByRole('complementary', { name: 'Order details' });
  await expandDetail(detail);
  await detail.getByRole('region', { name: 'Review note', exact: true }).getByRole('button', { name: 'Mark reviewed', exact: true }).waitFor();
  await detail.locator('.ord-detail-metrics').getByText('$129.99', { exact: true }).waitFor();
  await detail.getByText('jane-alias@example.test', { exact: true }).waitFor();
  await detail.getByText('Out of stock', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Open carrier website', exact: false }).click();
  assert.equal(await desktop.evaluate(() => globalThis.ordersFixture.urls.length), 1);
  await detail.getByRole('button', { name: 'Assign profile or details', exact: true }).click();
  const assign = page.getByRole('dialog', { name: 'Assign profile or details', exact: true });
  await assign.getByRole('textbox', { name: 'Search saved profiles' }).fill('Bob');
  await assign.getByRole('button', { name: 'Bob · bob@example.test · Personal', exact: true }).waitFor();
  await assign.getByRole('button', { name: 'Bob · bob@example.test · Target group', exact: true }).waitFor();
  await assign.getByRole('combobox', { name: 'Profile group', exact: true }).selectOption('target-test');
  assert.equal(await assign.getByRole('button', { name: 'Bob · bob@example.test · Personal', exact: true }).count(), 0);
  await assign.getByRole('button', { name: 'Bob · bob@example.test · Target group', exact: true }).click();
  await assign.getByText(/22 Target St/).waitFor();
  await assign.getByText(/•••• 2222/).waitFor();
  assert.equal(await assign.getByRole('textbox', { name: 'Shipping address', exact: true }).count(), 0);
  await assign.getByRole('button', { name: 'Manual entry', exact: true }).click();
  await assign.getByRole('textbox', { name: 'Shipping address', exact: true }).fill('99 Manual St');
  await assign.getByRole('button', { name: 'Saved profile', exact: true }).click();
  await assign.getByText(/22 Target St/).waitFor();
  await assign.getByRole('combobox', { name: 'Profile group', exact: true }).selectOption('personal');
  await assign.getByRole('button', { name: 'Bob · bob@example.test · Personal', exact: true }).click();
  await assign.getByText(/11 Personal St/).waitFor();
  await assign.getByText(/•••• 1111/).waitFor();
  await assign.getByRole('textbox', { name: 'Search saved profiles' }).fill('does-not-exist');
  await assign.getByText('No profiles match this group and search.', { exact: true }).waitFor();
  await assign.getByRole('textbox', { name: 'Search saved profiles' }).fill('Jane snapshot');
  await assign.getByRole('button', { name: 'Jane snapshot · jane@example.test · Personal', exact: true }).click();
  assert.equal(await assign.getByRole('button', { name: 'Jane snapshot · jane@example.test · Target group', exact: true }).count(), 0);
  await assign.getByRole('button', { name: 'Save assignment', exact: true }).click();
  await detail.getByText('Jane Original jane@example.test', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
  await setOrderFilters(main, { status: 'all' }); await row.click();
  await detail.getByText('Reviewed — original extraction notes', { exact: true }).waitFor();
  await detail.locator('summary').filter({ hasText: 'Thanks for shopping with us!' }).click();
  await detail.getByText(/Saved email text/).first().waitFor();
  await main.getByRole('button', { name: 'Scan orders', exact: true }).click();
  await scanFinished(4);
  const saved = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  assert.deepEqual(saved.settings.accountIds, ['a']); assert.equal(saved.orders.length, 1); assert.equal(saved.orders[0].events.length, 3);
  assert.equal(saved.orders[0].assignment.cardId, 'card1'); assert.equal(saved.orders[0].assignment.cardLast4, '1234');
  assert.equal(saved.orders[0].assignment.profileGroupId, 'personal'); assert.equal(saved.orders[0].assignment.profileGroupName, 'Personal');
  assert.equal(saved.orders[0].needsReview, false);
  await page.evaluate(() => { const value = JSON.parse(localStorage.getItem('profileforge_storage')); value.state.profiles[0].shippingName = 'Changed profile'; value.state.groups[0].name = 'Renamed group'; localStorage.setItem('profileforge_storage', JSON.stringify(value)); });
  await desktop.close(); desktop = undefined; await launch();
  row = main.getByRole('button', { name: 'Target order 123-456', exact: true });
  await row.waitFor(); await row.click();
  detail = main.getByRole('complementary', { name: 'Order details' });
  await expandDetail(detail);
  await detail.getByText('Jane Original jane@example.test', { exact: true }).waitFor();
  await detail.getByText(/^Jane snapshot · Personal · saved /).waitFor();
  await detail.getByRole('button', { name: 'Assign profile or details', exact: true }).click();
  const reopenedAssignment = page.getByRole('dialog', { name: 'Assign profile or details', exact: true });
  assert.equal(await reopenedAssignment.getByRole('combobox', { name: 'Profile group', exact: true }).inputValue(), 'personal');
  await reopenedAssignment.getByRole('button', { name: 'Close dialog', exact: true }).click();
  assert.equal(await desktop.evaluate(() => globalThis.ordersFixture.requests.length), 0, 'Automatic scanning was not enabled');
  assert.equal(await desktop.evaluate(() => globalThis.ordersFixture.discordRequests.length), 0, 'Discord is optional and off until configured');
  await main.getByRole('button', { name: 'Sources', exact: true }).click();
  await main.getByRole('group', { name: 'Order sources', exact: true }).getByRole('button', { name: 'Discord sources', exact: true }).click();
  let discord = page.getByRole('dialog', { name: 'Discord sources', exact: true });
  await discord.getByRole('textbox', { name: 'Discord channel IDs' }).fill('https://discord.com/channels/100000000000000002/100000000000000001');
  await discord.getByLabel('Discord bot token', { exact: true }).fill('synthetic.bot.token.only-123456');
  await discord.getByRole('checkbox', { name: 'Check for new Discord messages every minute while the app is open', exact: true }).uncheck();
  await desktop.evaluate(() => { globalThis.ordersFixture.discordIntent = false; });
  await discord.getByRole('button', { name: 'Save and scan Discord', exact: true }).click();
  await discord.getByRole('alert').filter({ hasText: 'Message Content Intent' }).waitFor();
  assert.equal(JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).discord, undefined);
  await desktop.evaluate(() => { globalThis.ordersFixture.discordIntent = true; });
  await discord.getByLabel('Discord bot token', { exact: true }).fill('synthetic.bot.token.only-123456');
  await discord.getByRole('button', { name: 'Save and scan Discord', exact: true }).click();
  await main.locator('.ord-pagination-summary').getByText('Showing 1–5 of 5 orders', { exact: true }).waitFor();
  await row.click();
  await detail.getByText('Email + Discord', { exact: true }).waitFor();
  await detail.getByText('Jane Original jane@example.test', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Review hold (1)', exact: true }).click();
  await main.getByRole('button', { name: 'Target order 999-111', exact: true }).click();
  await detail.getByText('Discord only · awaiting email', { exact: true }).waitFor();
  await detail.locator('summary').filter({ hasText: 'Successful Checkout (Review Hold)' }).click();
  await detail.getByRole('button', { name: 'Open Discord message', exact: false }).click();
  assert.ok((await desktop.evaluate(() => globalThis.ordersFixture.urls.at(-1))).startsWith('https://discord.com/channels/'));
  assert.equal(await detail.getByText(/discard-password|discard-user/).count(), 0);
  await main.getByRole('button', { name: 'Declined (3)', exact: true }).click();
  await main.getByRole('button', { name: 'Target order 999-222', exact: true }).waitFor();
  await main.getByRole('button', { name: 'Menards order declined attempt', exact: true }).click();
  await detail.getByText('Declined checkout attempt · no order ID issued', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Pokémon Center order declined attempt', exact: true }).waitFor();
  await setOrderFilters(main, { status: 'all' });
  await setOrderFilters(main, { source: 'matched' });
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).locator('tbody tr').count(), 1);
  const publicData = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.ok(!JSON.stringify(publicData).includes('synthetic.bot.token.only-123456'));
  const combined = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  assert.equal(combined.orders.length, 5); assert.equal(combined.orders.find(o => o.orderNumber === '123-456').events.length, 4);
  assert.ok(!JSON.stringify(combined).includes('discard-password'));
  await setOrderFilters(main, { source: 'all' });
  await main.getByRole('checkbox', { name: 'Select orders on this page', exact: true }).check();
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).locator('tbody').getByRole('checkbox', { checked: true }).count(), 5);
  await main.getByRole('button', { name: 'Declined (3)', exact: true }).click();
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).getByRole('checkbox', { checked: true }).count(), 0, 'Changing filters clears selection');
  await setOrderFilters(main, { status: 'all' });
  await main.getByRole('checkbox', { name: 'Select orders on this page', exact: true }).check();
  await main.getByRole('button', { name: 'Assign selected by group', exact: true }).click();
  const bulk = page.getByRole('dialog', { name: 'Assign selected by group', exact: true });
  await bulk.getByRole('combobox', { name: 'Bulk profile group' }).selectOption('target-test');
  await bulk.getByText('1 will be assigned · 4 skipped', { exact: true }).waitFor();
  await bulk.getByText('Already assigned — kept', { exact: true }).waitFor();
  await bulk.getByText('Multiple profiles share this email in this group', { exact: true }).waitFor();
  await bulk.getByRole('checkbox', { name: 'Replace existing assignments on selected orders' }).check();
  await bulk.getByText('2 will be assigned · 3 skipped', { exact: true }).waitFor();
  await bulk.getByRole('button', { name: 'Assign 2 matching orders', exact: true }).click();
  await main.getByRole('button', { name: 'Assign selected by group', exact: true }).waitFor({ state: 'hidden' });
  const assigned = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).orders;
  assert.equal(assigned.find(o => o.orderNumber === '123-456').assignment.profileId, 'auto-jane');
  assert.equal(assigned.find(o => o.orderNumber === '999-111').assignment.profileId, 'auto-other');
  assert.equal(assigned.find(o => o.orderNumber === '999-222').assignment, undefined);
  await row.click();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit price, tracking and notes', exact: true }).click();
  const manual = page.getByRole('dialog', { name: 'Edit price, tracking and notes', exact: true });
  await manual.getByRole('textbox', { name: 'Manual order total', exact: true }).fill('149.95');
  await manual.getByRole('button', { name: 'Add tracking number', exact: true }).click();
  await manual.getByRole('textbox', { name: 'Package 2 tracking number', exact: true }).fill('1Z999AA10123456785');
  await manual.getByLabel('Package 2 expected delivery', { exact: true }).fill('2027-01-12');
  await manual.getByRole('textbox', { name: 'Manual order notes', exact: true }).fill('Owner-entered total and parcel');
  await manual.getByRole('button', { name: 'Save manual details', exact: true }).click();
  await detail.getByText('Order amount: $149.95', { exact: true }).waitFor();
  await detail.getByText('Original email total $129.99', { exact: true }).waitFor();
  const shipping = detail.getByRole('region', { name: 'Shipping', exact: true });
  await shipping.getByText('1Z999AA10123456785', { exact: true }).waitFor();
  await detail.locator('.ord-drawer-header .ord-status').getByText('Shipped', { exact: true }).waitFor();
  await shipping.getByRole('button', { name: 'Mark delivered', exact: true }).click();
  await shipping.getByText('Marked delivered manually.', { exact: true }).waitFor();
  await detail.locator('.ord-drawer-header .ord-status').getByText('Delivered', { exact: true }).waitFor();
  await shipping.getByRole('button', { name: 'Clear manual shipping status', exact: true }).click();
  await detail.locator('.ord-drawer-header .ord-status').getByText('Shipped', { exact: true }).waitFor();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark delivered', exact: true }).click();
  await detail.locator('.ord-drawer-header .ord-status').getByText('Delivered', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Scan orders', exact: true }).click();
  await scanFinished(9);
  await detail.getByText('Owner-entered total and parcel', { exact: true }).waitFor();
  await desktop.close(); desktop = undefined; await launch();
  await main.locator('.ord-pagination-summary').getByText('Showing 1–5 of 5 orders', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Target order 123-456', exact: true }).click();
  detail = main.getByRole('complementary', { name: 'Order details' });
  await expandDetail(detail);
  await detail.getByText('Order amount: $149.95', { exact: true }).waitFor();
  await detail.getByText(/^Auto Jane · Target group · saved /).waitFor();
  await detail.getByText('Marked delivered manually.', { exact: true }).waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.ordersFixture.discordRequests.length), 0, 'Discord automatic scanning remains off after relaunch');
  await main.getByRole('button', { name: 'Sources', exact: true }).click();
  await main.getByRole('group', { name: 'Order sources', exact: true }).getByRole('button', { name: 'Discord sources', exact: true }).click();
  discord = page.getByRole('dialog', { name: 'Discord sources', exact: true });
  await discord.getByText('Saved bot: Order reader. Leave the token blank to keep it.', { exact: true }).waitFor();
  assert.equal(await discord.getByLabel('Discord bot token', { exact: true }).inputValue(), '');
  await discord.getByRole('button', { name: 'Disconnect Discord', exact: true }).click();
  await main.locator('.ord-pagination-summary').getByText('Showing 1–5 of 5 orders', { exact: true }).waitFor();
  assert.equal(JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).discord.token, undefined);
  await setOrderDates(main, 'Custom dates', '2099-01-01');
  await main.locator('.ord-pagination-summary').getByText('0 orders', { exact: true }).waitFor();
  assert.equal(await main.getByRole('table', { name: 'Orders', exact: true }).count(), 0);
  await setOrderDates(main, 'All time');
  await setOrderFilters(main, { source: 'matched' });
  await main.locator('.ord-pagination-summary').getByText('Showing 1–1 of 1 orders', { exact: true }).waitFor();
  await setOrderFilters(main, { source: 'all' });
  await main.getByRole('textbox', { name: 'Search orders' }).fill('999-111');
  await main.locator('.ord-pagination-summary').getByText('Showing 1–1 of 1 orders', { exact: true }).waitFor();
  await main.getByRole('textbox', { name: 'Search orders' }).fill('');
  const editedState = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  const original = editedState.orders[0], source = original.events[0].source;
  editedState.sourceConflicts = [{ sourceId: 'changed-notice', orderId: original.id, revision: 'fixture-revision', proposedOrderNumber: 'CHANGED-123', source }];
  editedState.checkpoints.a.error = 'Synthetic source failure';
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify(editedState));
  const emailsNav = page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Inboxes' });
  await emailsNav.click();
  const emailPane = main.getByRole('region', { name: 'Selected email account', exact: true });
  const inbox = emailPane.getByLabel('Current inbox', { exact: true });
  await inbox.selectOption('a');
  await emailPane.getByText('Setup needed', { exact: true }).waitFor();
  // Loading this inbox now automatically rescans it and clears a recovered failure.
  await page.waitForFunction(async () => {
    const result = await window.desktopApp.outlook.ordersList();
    const status = await window.desktopApp.outlook.ordersStatus();
    return !result.error && !status.value.running && !result.value.scanCoverage.find(source => source.id === 'a')?.error;
  });
  const recoveredState = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  recoveredState.checkpoints.a.error = 'Synthetic source failure';
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify(recoveredState));
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(main, { status: 'all' });
  await main.getByText('1 changed source notifications need review', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'Retry failed sources (1)', exact: true }).waitFor();
  await main.getByRole('button', { name: 'Keep original order and acknowledge', exact: true }).click();
  await main.getByText('1 changed source notifications need review', { exact: true }).waitFor({ state: 'hidden' });
  const savedAccounts = JSON.parse(await readFile(path.join(profile, 'outlook-accounts.enc'), 'utf8'));
  savedAccounts.find(a => a.id === 'a').needsSignIn = true;
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(savedAccounts));
  await emailsNav.click();
  await emailPane.getByText('Pending', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.desktopApp.outlook.list())).value.find(a => a.id === 'a').connected, false);
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(main, { status: 'all' });
  await openScanSettings();
  const scanSettings = page.getByRole('dialog', { name: 'Scan settings', exact: true });
  const offline = scanSettings.getByRole('checkbox', { name: 'alpha@outlook.com · Not connected', exact: true });
  assert.equal(await offline.isChecked(), true);
  await offline.uncheck();
  assert.equal(await offline.isDisabled(), true);
  await saveScanAndReturn(scanSettings, false);
  await scanSettings.waitFor({ state: 'hidden' });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).settings.accountIds, []);
  const paginated = Array.from({ length: 18 }, (_, index) => parser.buildOrder([parser.parseOrderMessage({
    ...menards, id: 'page-fixture-' + index, accountId: 'a',
    body: menards.body.replace('MCOM39000001', 'MCOM3910' + String(index).padStart(4, '0')),
  })]));
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify({
    ...editedState, orders: [...paginated, ...editedState.orders], sourceConflicts: [],
    settings: { accountIds: ['a'], days: 30, automatic: false },
    checkpoints: { a: { lastScan: new Date().toISOString() } },
  }));
  await page.getByRole('navigation', { name: 'Dashboard' }).getByRole('button', { name: 'Orders', exact: true }).click();
  await setOrderFilters(main, { status: 'all' });
  const table = main.getByRole('table', { name: 'Orders', exact: true });
  const rows = table.locator('tbody tr');
  await main.getByText('Showing 1–15 of 23 orders', { exact: true }).waitFor();
  assert.equal(await rows.count(), 15);
  await main.getByRole('checkbox', { name: 'Select orders on this page', exact: true }).check();
  await main.getByRole('button', { name: 'Next page', exact: true }).click();
  await main.getByText('Showing 16–23 of 23 orders', { exact: true }).waitFor();
  assert.equal(await rows.count(), 8);
  await main.getByText('15 selected', { exact: true }).waitFor();
  assert.equal(await rows.getByRole('checkbox', { checked: true }).count(), 0);
  await main.getByRole('button', { name: 'Select all matching', exact: true }).click();
  await main.getByText('23 selected', { exact: true }).waitFor();
  await setOrderFilters(main, { retailer: 'Menards' });
  await main.getByRole('button', { name: 'Assign selected by group', exact: true }).waitFor({ state: 'hidden' });
  await main.getByRole('button', { name: 'Page 1', exact: true }).waitFor();
  await setOrderFilters(main, { retailer: '' });
  const firstOrder = rows.first().getByRole('button', { name: / order / });
  await firstOrder.click();
  await main.getByRole('complementary', { name: 'Order details', exact: true }).waitFor();
  const rowFit = await table.evaluate(el => {
    const last = el.tBodies[0].lastElementChild.getBoundingClientRect();
    const viewport = el.parentElement.getBoundingClientRect();
    return { lastBottom: last.bottom, viewportBottom: viewport.bottom, rowHeight: last.height,
      windowWidth: innerWidth, windowHeight: innerHeight };
  });
  if (rowFit.lastBottom > rowFit.viewportBottom + 1) {
    await mkdir(path.join(root, 'build/audit-20261116'), { recursive: true });
    await page.screenshot({ path: path.join(root, 'build/audit-20261116/orders-row-fit-failure.png') });
  }
  assert.ok(rowFit.lastBottom <= rowFit.viewportBottom + 1, 'Fifteen rows fit in the default window with the drawer open: ' + JSON.stringify(rowFit));
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.ord-search input')).backgroundColor === 'rgb(12, 16, 34)');
  if (process.env.HABIBI_ORDERS_SCREENSHOT) {
    await page.screenshot({ path: path.join(path.dirname(process.env.HABIBI_ORDERS_SCREENSHOT), 'habibi-orders-redesign-night.png') });
    await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ord-search input')).backgroundColor === 'rgb(255, 255, 255)');
    await page.screenshot({ path: process.env.HABIBI_ORDERS_SCREENSHOT });
  }
  await main.getByRole('button', { name: 'Close order details', exact: true }).click();
  await rows.getByRole('checkbox', { name: /^Select Menards MCOM39100000 / }).check();
  await main.getByRole('button', { name: 'Next page', exact: true }).click();
  const secondBulkOrder = main.getByRole('button', { name: 'Menards order MCOM39100017', exact: true });
  await rows.getByRole('checkbox', { name: /^Select Menards MCOM39100017 / }).check();
  await secondBulkOrder.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Bulk edit price', exact: true }).click();
  const bulkPrice = page.getByRole('dialog', { name: 'Bulk edit price', exact: true });
  await bulkPrice.getByText('2 orders selected', { exact: true }).waitFor();
  const savePrices = bulkPrice.getByRole('button', { name: 'Update 2 order totals', exact: true });
  assert.ok(await savePrices.isDisabled());
  await bulkPrice.getByRole('textbox', { name: 'Total per order', exact: true }).fill('4000');
  await bulkPrice.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('JPY');
  await savePrices.click();
  await bulkPrice.waitFor({ state: 'hidden' });
  const afterPrices = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).orders;
  for (const number of ['MCOM39100000', 'MCOM39100017']) {
    const edited = afterPrices.find(order => order.orderNumber === number);
    assert.deepEqual(edited.manualDetails.amount, { cents: 400000, currency: 'JPY' });
    assert.equal(edited.amount.cents, 94844);
  }
  assert.equal(afterPrices.find(order => order.orderNumber === 'MCOM39100001').manualDetails, undefined);
  await secondBulkOrder.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit price, tracking and notes', exact: true }).click();
  const currencyEditor = page.getByRole('dialog', { name: 'Edit price, tracking and notes', exact: true });
  assert.equal(await currencyEditor.getByRole('combobox', { name: 'Manual currency', exact: true }).inputValue(), 'JPY');
  await currencyEditor.getByRole('button', { name: 'Cancel', exact: true }).click();

  const resizeHandle = column => main.getByRole('separator', { name: `Resize ${column} column`, exact: true });
  const widthOf = handle => handle.evaluate(el => Number(el.getAttribute('aria-valuenow')));
  const renderedWidth = handle => handle.evaluate(el => el.closest('th').getBoundingClientRect().width);
  const tableWidths = () => main.getByRole('table', { name: 'Orders', exact: true }).locator('thead th').evaluateAll(cells => cells.map(cell => Math.round(cell.getBoundingClientRect().width)));
  const assertPinnedActions = async (scrollRight = false) => {
    const orderViewport = main.getByLabel('Order table scroll area', { exact: true });
    const bounds = await orderViewport.evaluate(async (viewport, scrollRight) => {
      viewport.scrollLeft = scrollRight ? viewport.scrollWidth : 0;
      await new Promise(resolve => requestAnimationFrame(resolve));
      const right = viewport.getBoundingClientRect().left + viewport.clientWidth;
      return {
        overflow: viewport.scrollWidth > viewport.clientWidth,
        offsets: ['th', 'td'].flatMap(tag => {
          const action = viewport.querySelector(tag + '.ord-actions-cell').getBoundingClientRect();
          const status = viewport.querySelector(tag + '.ord-status-cell').getBoundingClientRect();
          return [action.right-right, status.right-action.left];
        }),
        widths: ['th', 'td'].map(tag=>viewport.querySelector(tag+'.ord-status-cell').getBoundingClientRect().width),
        unobscured: ['.ord-status-cell','.ord-actions-cell'].every(selector=>{
          const cell=viewport.querySelector('th'+selector),r=cell.getBoundingClientRect();
          return cell.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }),
      };
    }, scrollRight);
    assert.equal(bounds.overflow, false, 'The columns fit the list without horizontal scrolling');
    assert.ok(bounds.offsets.every(offset => Math.abs(offset) <= 1), 'Status and menu headers and cells stay together at the viewport edge');
    assert.ok(bounds.widths.every(width=>Math.abs(width-112)<=1),'Status retains its readable fixed width');
    assert.equal(bounds.unobscured,true,'Details never cover the pinned Status and menu columns');
  };
  const orderHandle = resizeHandle('Order');
  const retailerHandle = resizeHandle('Retailer');
  const initialOrderWidth = await widthOf(orderHandle);
  const defaultRetailerWidth = await widthOf(retailerHandle);
  const initialOrderRendered = await renderedWidth(orderHandle);
  const beforeDragWidths = await tableWidths();
  const grip = await orderHandle.boundingBox();
  assert.ok(grip && initialOrderWidth > 0, 'Order header provides a visible resize handle and its current width');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 20, grip.y + grip.height / 2, { steps: 4 });
  await page.waitForFunction(width => Number(document.querySelector('[aria-label="Resize Order column"]').getAttribute('aria-valuenow')) === width, initialOrderWidth + 20);
  const movedGrip = await orderHandle.boundingBox();
  assert.ok(Math.abs(movedGrip.x - grip.x - 20) <= 1, 'The divider follows the pointer exactly before either column reaches its minimum');
  await page.mouse.move(grip.x + grip.width / 2 + 60, grip.y + grip.height / 2, { steps: 6 });
  assert.ok(await renderedWidth(orderHandle) > initialOrderRendered, 'The dragged column previews its new width');
  await page.mouse.up();
  const resizedOrderWidth = await widthOf(orderHandle);
  assert.ok(resizedOrderWidth > initialOrderWidth, 'Dragging increases the announced width');
  assert.ok(await renderedWidth(orderHandle) > initialOrderRendered, 'Dragging widens the table column');
  const afterDragWidths = await tableWidths();
  assert.deepEqual(afterDragWidths.slice(3), beforeDragWidths.slice(3), 'Dragging Order only moves the Order/Date divider');
  await assertPinnedActions();
  await assertPinnedActions(true);

  const initialRetailerWidth = await widthOf(retailerHandle);
  const initialRetailerRendered = await renderedWidth(retailerHandle);
  assert.equal(await retailerHandle.evaluate(el => el.tabIndex), 0);
  await retailerHandle.press('ArrowRight');
  const resizedRetailerWidth = await widthOf(retailerHandle);
  assert.ok(resizedRetailerWidth > initialRetailerWidth, 'Right arrow increases the column width');
  assert.ok(await renderedWidth(retailerHandle) > initialRetailerRendered, 'Keyboard resizing widens the table column');
  await retailerHandle.press('ArrowLeft');
  assert.equal(await widthOf(retailerHandle), initialRetailerWidth);
  await retailerHandle.press('ArrowRight');
  const finalRenderedWidths = [await renderedWidth(orderHandle), await renderedWidth(retailerHandle)];

  await desktop.close(); desktop = undefined; await launch();
  await main.getByRole('table', { name: 'Orders', exact: true }).waitFor();
  assert.equal(await widthOf(resizeHandle('Order')), resizedOrderWidth);
  assert.equal(await widthOf(resizeHandle('Retailer')), resizedRetailerWidth);
  assert.deepEqual([await renderedWidth(resizeHandle('Order')), await renderedWidth(resizeHandle('Retailer'))], finalRenderedWidths);
  const resetWidths = main.getByRole('button', { name: 'Reset column widths', exact: true });
  await resetWidths.click();
  await resetWidths.waitFor({ state: 'hidden' });
  assert.equal(await widthOf(resizeHandle('Retailer')), defaultRetailerWidth);
  assert.notEqual(await widthOf(resizeHandle('Order')), resizedOrderWidth);
  await resizeHandle('Order').press('ArrowLeft');
  await assertPinnedActions();
  assert.equal(await renderedWidth(resizeHandle('Order')), await widthOf(resizeHandle('Order')));
  await resetWidths.click();
  await resetWidths.waitFor({ state: 'hidden' });
  const originalBounds=await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getBounds());
  const columnScreenshots = path.join(root, 'build/order-columns-review');
  await mkdir(columnScreenshots, { recursive: true });
  for (const width of [1024,1400,1900]) {
    await desktop.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setBounds({width,height:800}),width);
    await page.waitForTimeout(120);
    await assertPinnedActions();
    const fullWidths = await tableWidths();
    await main.getByRole('button',{name:'Menards order MCOM39100001',exact:true}).click();
    await page.waitForTimeout(120);
    await assertPinnedActions();
    const sideBySide = await main.locator('.ord-content').evaluate(content => {
      const table = content.querySelector('.ord-table-panel').getBoundingClientRect(), drawer = content.querySelector('.ord-drawer').getBoundingClientRect();
      return drawer.left >= table.right && Math.abs(drawer.top - table.top) <= 1;
    });
    assert.equal(sideBySide, true, 'Details stay beside the list at ' + width);
    const drawerFit = await main.getByRole('complementary', { name: 'Order details', exact: true }).evaluate(drawer => {
      const amount = drawer.querySelector('.ord-detail-metrics dd'), name = drawer.querySelector('.ord-detail-product-name');
      return { amountFits: amount.scrollWidth <= amount.clientWidth + 1 && amount.getBoundingClientRect().height <= parseFloat(getComputedStyle(amount).lineHeight) + 1, nameWidth: name.getBoundingClientRect().width };
    });
    assert.ok(drawerFit.amountFits, 'The compact detail pane keeps the amount on one readable line at ' + width);
    assert.ok(drawerFit.nameWidth >= 120, 'Product names retain usable space in the detail pane at ' + width);
    assert.equal(await resizeHandle('Total').count(), 0, 'The Items/Total boundary has one grip instead of overlapping handles');
    await page.screenshot({ path: path.join(columnScreenshots, 'details-' + width + '.png') });
    await resizeHandle('Items').press('End');
    await assertPinnedActions();
    const splitWidths = await tableWidths();
    await main.getByRole('button',{name:'Close order details',exact:true}).click();
    await page.waitForTimeout(120);
    assert.deepEqual(await tableWidths(), fullWidths, 'Closing details restores the main table widths at ' + width);
    await main.getByRole('button',{name:'Menards order MCOM39100001',exact:true}).click();
    await page.waitForTimeout(120);
    assert.deepEqual(await tableWidths(), splitWidths, 'The split view remembers its own widths at ' + width);
    await main.getByRole('button',{name:'Close order details',exact:true}).click();
    if (await resetWidths.count()) await resetWidths.click();
  }
  await desktop.evaluate(({BrowserWindow},bounds)=>BrowserWindow.getAllWindows()[0].setBounds(bounds),originalBounds);
  const stableWidths = await tableWidths(), viewport = main.getByLabel('Order table scroll area', { exact: true });
  const previousStyle = await viewport.getAttribute('style');
  await viewport.evaluate(element => { element.style.flex = 'none'; element.style.height = '80px'; });
  await assertPinnedActions();
  assert.deepEqual(await tableWidths(), stableWidths, 'A vertical scrollbar does not shift the columns');
  await viewport.evaluate((element, style) => style === null ? element.removeAttribute('style') : element.setAttribute('style', style), previousStyle);
  console.log('PASS: Adjacent-only resizing, exact pointer tracking, separate full/split preferences, and pinned Status/menu with details beside the table at every tested size.');

  const unshipped = main.getByRole('button', { name: 'Menards order MCOM39100001', exact: true });
  await unshipped.click();
  const newShipping = main.getByRole('region', { name: 'Shipping', exact: true });
  await main.getByRole('complementary', { name: 'Order details' })
    .getByRole('button', { name: 'Edit price, tracking and notes', exact: true }).click();
  const unitPriceEditor = page.getByRole('dialog', { name: 'Edit price, tracking and notes', exact: true });
  await unitPriceEditor.getByRole('textbox', { name: 'Item 1 price each', exact: true }).fill('29.99');
  await unitPriceEditor.getByRole('button', { name: 'Save manual details', exact: true }).click();
  await unitPriceEditor.waitFor({ state: 'hidden' });
  const unitPricesBeforeStatus = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).orders
    .find(order => order.orderNumber === 'MCOM39100001').manualDetails.itemPrices;
  assert.equal(unitPricesBeforeStatus.length, 1);
  assert.deepEqual(unitPricesBeforeStatus[0].amount, { cents: 2999, currency: 'USD' });
  await newShipping.getByRole('button', { name: 'Mark shipped', exact: true }).click();
  await newShipping.getByText('Marked shipped manually.', { exact: true }).waitFor();
  await newShipping.getByRole('button', { name: 'Clear manual shipping status', exact: true }).click();
  await newShipping.getByRole('button', { name: 'Mark shipped', exact: true }).waitFor();
  const detailsAfterStatus = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8')).orders
    .find(order => order.orderNumber === 'MCOM39100001').manualDetails;
  assert.deepEqual(detailsAfterStatus.itemPrices, unitPricesBeforeStatus, 'Clearing a manual shipment status keeps manually entered unit prices, even without a manual total, note or package');
  await main.getByRole('complementary', { name: 'Order details' })
    .getByRole('button', { name: 'Edit price, tracking and notes', exact: true }).click();
  const newManual = page.getByRole('dialog', { name: 'Edit price, tracking and notes', exact: true });
  await newManual.getByRole('button', { name: 'Add tracking number', exact: true }).click();
  await newManual.getByRole('textbox', { name: 'Package 1 tracking number', exact: true }).fill('1Z999AA10123456786');
  await newManual.getByRole('button', { name: 'Save manual details', exact: true }).click();
  await newShipping.getByText('Shipped based on manually entered tracking.', { exact: true }).waitFor();
  console.log('PASS: manually entered tracking and explicit shipping actions update the order category while keeping source evidence.');

  const scanState = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  const until = new Date(Date.now() - 600_000).toISOString();
  const since = new Date(Date.parse(until) - 86400_000).toISOString();
  const savedFilter = `receivedDateTime ge ${since} and receivedDateTime le ${until}`;
  const continuation = new URL('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages');
  continuation.search = new URLSearchParams({ $top: '25', $orderby: 'receivedDateTime asc', $filter: savedFilter,
    $select: 'id,subject,from,toRecipients,receivedDateTime,internetMessageId,internetMessageHeaders,body', $skiptoken: 'synthetic-saved-cursor' }).toString();
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify({
    ...scanState, settings: { ...scanState.settings, accountIds: ['a', 'b'] },
    checkpoints: { a: { window: { since, until, cursor: continuation.href } }, b: { lastScan: until } },
  }));
  const dashboardNav = page.getByRole('navigation', { name: 'Dashboard' });
  await dashboardNav.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await dashboardNav.getByRole('button', { name: 'Orders', exact: true }).click();
  const continueScan = main.getByRole('button', { name: 'Continue incomplete scans (1)', exact: true });
  const scanRequestCount = await desktop.evaluate(() => globalThis.ordersFixture.requests.filter(request => request.filter).length);
  await continueScan.click();
  await page.waitForFunction(async () => { const result = await window.desktopApp.outlook.ordersList(); return result.value.scanCoverage.filter(source => !source.more && source.lastScan).length === 2; });
  await continueScan.waitFor({ state: 'hidden' });
  const resumedRequests = await desktop.evaluate(count => globalThis.ordersFixture.requests.filter(request => request.filter).slice(count), scanRequestCount);
  assert.deepEqual(resumedRequests.map(({ filter, cursor }) => ({ filter, cursor })), [{ filter: savedFilter, cursor: 'synthetic-saved-cursor' }]);
  console.log('PASS: Continue incomplete scans resumes the saved Graph page without scanning a completed inbox.');

  await setOrderDates(main, 'All time');
  await main.getByRole('button', { name: 'Review hold (1)', exact: true }).click();
  const holdRow = main.getByRole('button', { name: 'Target order 999-111', exact: true });
  await holdRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete order', exact: true }).click();
  const deleteOne = page.getByRole('dialog', { name: 'Delete order?', exact: true });
  await deleteOne.getByText('Target · #999-111', { exact: true }).waitFor();
  await deleteOne.getByRole('button', { name: 'Cancel', exact: true }).click();
  await holdRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark as confirmed', exact: true }).click();
  await main.getByRole('button', { name: 'Review hold (0)', exact: true }).waitFor();
  await main.getByRole('button', { name: /^Confirmed \(\d+\)$/ }).click();
  await holdRow.waitFor();
  assert.equal(await holdRow.locator('xpath=ancestor::tr').getByText('Ordered', { exact: true }).count(), 1);

  await main.getByRole('textbox', { name: 'Search orders' }).fill('999-');
  await setOrderFilters(main, { status: 'all' });
  const firstTarget = holdRow.locator('xpath=ancestor::tr');
  const secondTarget = main.getByRole('button', { name: 'Target order 999-222', exact: true }).locator('xpath=ancestor::tr');
  await firstTarget.getByRole('checkbox').check();
  await secondTarget.getByRole('checkbox').check();
  await holdRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete selected orders', exact: true }).click();
  const deleteMany = page.getByRole('dialog', { name: 'Delete 2 orders?', exact: true });
  await deleteMany.getByRole('button', { name: 'Delete 2 orders', exact: true }).click();
  await holdRow.waitFor({ state: 'hidden' });
  await secondTarget.waitFor({ state: 'hidden' });
  const deletedState = JSON.parse(await readFile(path.join(profile, 'email-orders.enc'), 'utf8'));
  assert.ok(deletedState.clearedOrderKeys.some(key => key.includes('|999-111|')));
  assert.ok(deletedState.clearedOrderKeys.some(key => key.includes('|999-222|')));
  assert.ok(deletedState.orders.some(order => order.orderNumber === 'MCOM39100001'));
  console.log('PASS: Review hold confirmation and permanent single/bulk Delete actions through the Orders menu.');
  assert.deepEqual(errors, []);
  console.log('PASS: 15-row table and cross-page selection, drawer, row menu, saved/manual assignment, email and Discord scanning, bulk matching, manual details, source evidence and persistence through real IPC.');
} finally {
  await desktop?.close();
  const target = await realpath(directory); assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-orders-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
