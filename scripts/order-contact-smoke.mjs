import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import fixture from './orders-fixture.cjs';
import parser from '../desktop/order-parser.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-order-contact-ui-'));
const profile = path.join(directory, 'profile');
let desktop;
const errors = [];
const previous = { kind: 'profile', profileId: 'saved-profile', profileName: 'Saved buyer', profileGroupName: 'Fixture group', email: 'profile@example.test', name: 'Saved recipient', shippingAddress: '1 Test St', cardId: 'old-card', cardNickname: 'Original card', cardLast4: '1111', cardBrand: 'Visa' };
try {
  await mkdir(profile);
  const orders = [['123-456', 'beta@outlook.com', 'a', 'alpha@outlook.com'], ['234-567', 'alias@example.test', 'a', 'alpha@outlook.com'], ['345-678', 'missing@example.test', 'deleted', 'deleted@example.test']].map(([number, recipient, accountId, accountEmail]) => {
    const event = parser.parseOrderMessage({ id: 'message-' + number, accountId, accountEmail, to: [recipient],
      from: 'orders@oe1.target.com', subject: 'Your order confirmation #' + number, receivedAt: new Date().toISOString(),
      body: 'Order number: ' + number + '\nOrder total: $24.99\nProduct: Fixture card collection Qty: 1' });
    assert.ok(event);
    return parser.buildOrder([event], { assignment: previous });
  });
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify({ version: 1, parserVersion: parser.PARSER_VERSION, settings: { accountIds: [], automatic: false }, checkpoints: {}, orders }));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-order-contact-test', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const {createOrdersFixture} = require(${JSON.stringify(path.join(root, 'scripts/orders-fixture.cjs'))});
    const create = outlook.createOutlook, fixture = createOrdersFixture();
    outlook.createOutlook = options => create({...options, ...fixture.options, async fetch(href, config) {
      const url = new URL(href);
      if (url.pathname.endsWith('/token')) return Response.json({access_token:config.body.get('refresh_token'),expires_in:3600});
      if (url.origin === 'https://graph.microsoft.com' && url.pathname.endsWith('/messages')) return Response.json({value:[]});
      return fixture.options.fetch(href,config);
    }});
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, '--user-data-dir=' + profile], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await desktop.firstWindow(); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).waitFor();
  await page.evaluate(() => localStorage.setItem('profileforge_storage', JSON.stringify({ version: 2, state: { profiles: [], groups: [], cards: [
    { id: 'new-card', nickname: 'Personal Amex', cardholderName: 'Test holder', brand: 'Amex', last4: '8806', expirationMonth: '12', expirationYear: '2030', createdAt: new Date().toISOString(), encryptedCardNumber: 'synthetic-number', encryptedCardCvv: 'synthetic-cvv' },
  ] } })));
  await page.evaluate(() => localStorage.setItem('habibi-email-groups', JSON.stringify([{ id: 'beta-only', name: 'Beta only', accounts: ['b'] }])));
  await page.reload();
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true }), main = page.getByRole('main');
  async function ordersTab() {
    await nav.getByRole('button', { name: 'Orders', exact: true }).click();
    await main.getByRole('button', { name: /^Confirmed \(/ }).waitFor();
  }
  const row = number => main.locator('tbody tr').filter({ hasText: '#' + number });
  await ordersTab();
  await row('123-456').click();
  const detail = main.getByRole('complementary', { name: 'Order details' });
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async value => { window.__copiedEmail = value; } }));
  await detail.getByRole('button', { name: 'Copy recipient email', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__copiedEmail), 'beta@outlook.com');
  await detail.getByRole('button', { name: 'Copy profile email', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__copiedEmail), 'profile@example.test');
  await detail.getByRole('button', { name: 'Change card', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Assign saved card', exact: true });
  await picker.getByRole('textbox', { name: 'Search saved cards' }).fill('8806');
  await picker.getByRole('button', { name: /Personal Amex.*Test holder.*8806/ }).click();
  await picker.getByRole('button', { name: 'Save card', exact: true }).click();
  await picker.waitFor({ state: 'hidden' });
  const assignment = await page.evaluate(async () => (await window.desktopApp.outlook.ordersList()).value.orders.find(order => order.orderNumber === '123-456').assignment);
  assert.equal(assignment.profileId, previous.profileId);
  assert.equal(assignment.email, previous.email);
  assert.equal(assignment.shippingAddress, previous.shippingAddress);
  assert.equal(assignment.cardId, 'new-card'); assert.equal(assignment.cardLast4, '8806'); assert.equal(assignment.cardholderName, 'Test holder');
  assert.equal('encryptedCardNumber' in assignment, false); assert.equal('encryptedCardCvv' in assignment, false);
  await detail.getByRole('button', { name: 'Change card', exact: true }).click();
  await picker.getByRole('button', { name: 'Remove card', exact: true }).click();
  await picker.waitFor({ state: 'hidden' });
  await detail.getByRole('button', { name: 'Assign card', exact: true }).waitFor();
  const removed = await page.evaluate(async () => (await window.desktopApp.outlook.ordersList()).value.orders.find(order => order.orderNumber === '123-456').assignment);
  assert.equal(removed.profileId, previous.profileId); assert.equal(removed.cardId, undefined);

  async function jump(number, mailbox) {
    await row(number).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Go to recipient email', exact: true }).click();
    const inbox = main.getByRole('combobox', { name: 'Current inbox', exact: true });
    await inbox.locator('option:checked').filter({ hasText: mailbox }).waitFor({ state: 'attached' });
    assert.equal(await inbox.locator('option:checked').textContent(), mailbox);
  }
  await jump('123-456', 'beta@outlook.com');
  // The next order jumps outside the previously selected inbox group.
  await main.getByRole('combobox', { name: 'Group', exact: true }).selectOption('beta-only');
  await ordersTab();
  await jump('234-567', 'alpha@outlook.com');
  assert.equal(await main.getByRole('combobox', { name: 'Group', exact: true }).inputValue(), '');
  await main.getByText('Opened alpha@outlook.com, the receiving inbox for alias@example.test.', { exact: true }).waitFor();
  await ordersTab();
  await jump('123-456', 'beta@outlook.com');
  await ordersTab();
  await row('345-678').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Go to recipient email', exact: true }).click();
  await main.getByText('No saved inbox was found for missing@example.test. Add the email in Accounts to open it here.', { exact: true }).waitFor();
  assert.equal(await main.getByRole('combobox', { name: 'Current inbox', exact: true }).inputValue(), '');
  assert.deepEqual(errors, []);
  console.log('PASS: recipient/profile email copying, saved card assignment/removal with profile preserved, exact and catch-all inbox navigation, repeated jumps, missing-inbox handling through real desktop IPC.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-order-contact-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
