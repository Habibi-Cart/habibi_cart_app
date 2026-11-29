import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';

const origin = 'http://127.0.0.1:3453';
const desktop = process.argv.includes('--desktop');
const userData = desktop ? await mkdtemp(path.join(tmpdir(), 'habibi-zip-autofill-')) : null;
const server = desktop ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3453', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, context, app, page, passed = 0;
const errors = [];
const wizard = () => page.getByRole('dialog', { name: 'New Profile', exact: true });
const field = name => wizard().getByLabel(`Shipping ${name}`, { exact: true });
const next = () => wizard().getByRole('button', { name: 'Continue', exact: true }).click();
const zips = () => wizard().getByLabel('Shipping ZIP suggestions', { exact: true });
const warning = () => wizard().getByRole('status', { name: 'Shipping locality warning', exact: true });
const storeState = () => page.evaluate(async () => {
  const s = (globalThis.shippingLocalityTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState();
  return { profiles: s.profiles, cards: s.cards, preview: s.preview?.profiles };
});
async function waitValue(name, expected) {
  await page.waitForFunction(({ name, expected }) => document.querySelector(`[aria-label="Shipping ${name}"]`)?.value === expected, { name, expected });
}
async function freshPage() {
  await context?.close(); context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  page = await context.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message)); await page.goto(origin); await page.locator('main').waitFor();
}
async function shipping() {
  await page.evaluate(async () => {
    const store = (globalThis.shippingLocalityTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore);
    store.setState({ profiles: [], groups: [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: '' }], cards: [{ id: 'sandbox', nickname: 'Fictional locality reference', brand: 'Visa', last4: '0001', cardholderName: 'Jane Doe', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: '8455550199', address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } }], savedAddresses: [], savedLists: [], preview: null, history: [], activeTab: 'profiles', filterGroupId: 'home', bulkModalOpen: false, singleModalOpen: false, selectedProfileIds: [], incompleteView: false, filterStatus: 'all', searchQuery: '' });
  });
  await wizard().waitFor({ state: 'hidden' });
  await page.evaluate(async () => (globalThis.shippingLocalityTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState().setBulkModalOpen(true));
  await wizard().getByRole('button', { name: 'Smart Jig / Customized Generation', exact: false }).click(); await next(); await next(); await next();
  await wizard().getByRole('button', { name: 'Custom Shipping', exact: false }).click();
  await field('Street address').fill('1455 Valley Road'); await field('Apartment / unit').fill('Apt 100'); await field('Phone').fill('8455550100');
}
async function locality(city, state = 'NJ') { await field('City').fill(city); await field('State').selectOption(state); await field('City').blur(); }
async function ready() { await zips().waitFor(); }
async function previewWithCard() {
  await next(); await wizard().getByRole('button', { name: 'Use Saved Cards', exact: false }).click(); await wizard().getByLabel('Use Fictional locality reference', { exact: true }).check(); await next();
  await wizard().getByRole('button', { name: 'Use Card Billing', exact: false }).click(); await wizard().getByRole('button', { name: 'Review Settings', exact: true }).click(); await wizard().getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  const p = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await p.waitFor(); return p;
}
try {
  if (desktop) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron.exe'), args: ['.', `--user-data-dir=${userData}`], env });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData);
    page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 1000 }); await page.locator('main').waitFor();
    const shared = (await readdir('dist/assets')).find(file => /^jsx-runtime-.*\.js$/.test(file));
    await page.evaluate(async shared => { const module = await import('habibi://dashboard/assets/' + shared); globalThis.shippingLocalityTestStore = Object.values(module).find(v => typeof v === 'function' && v.getState && v.persist); if (!globalThis.shippingLocalityTestStore) throw Error('Production store export not found.'); }, shared);
    page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
  } else {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw Error('Locality test server not ready.'); await new Promise(r => setTimeout(r, 100)); }
    browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); await freshPage();
  }

  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await ready();
  assert.deepEqual(await zips().locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['', '07470', '07474']);
  assert.equal(await zips().inputValue(), '07470'); assert.ok(!/USPS Standard|Standard street ZIP|Unknown classification/.test(await wizard().getByLabel('Shipping locality suggestions', { exact: true }).textContent())); assert.match(await wizard().getByText('Suggested ZIP: 07470', { exact: false }).textContent(), /Suggested ZIP/);
  assert.equal(await wizard().getByRole('button', { name: 'Check street ZIP', exact: true }).count(), 0); assert.equal(await wizard().getByText(/classification data is not configured/).count(), 0); passed++;
  await page.screenshot({ path: desktop ? 'PHASE_2B2_ZIP_DESKTOP.png' : 'PHASE_2B2_ZIP.png' });
  // No manual intervention: the existing automatic value follows the new locality.
  await field('City').fill('Hoboken'); await waitValue('Postal code', '07030'); passed++;
  await wizard().getByRole('button', { name: 'Back', exact: true }).click(); await next(); assert.equal(await field('Postal code').inputValue(), '07030');
  await field('City').fill('Wayne'); await field('City').blur(); await waitValue('Postal code', '07470'); passed++;
  await zips().selectOption('07474'); await field('City').fill('Hoboken'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '07474'); passed++;
  await wizard().getByRole('button', { name: 'Back', exact: true }).click(); await next(); await field('City').fill('New York'); await field('State').selectOption('NY'); await ready(); assert.equal(await field('Postal code').inputValue(), '07474'); passed++;
  await shipping(); await locality('New York', 'NY'); await waitValue('Postal code', '10001'); await ready(); assert.ok(await zips().locator('option').count() > 2); passed++;
  // Editing to the same text as the former default still gives ownership to the user.
  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await field('Postal code').fill('07471'); await field('Postal code').fill('07470');
  await field('City').fill('Hoboken'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '07470'); passed++;
  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await field('Postal code').fill('07470-0123');
  await field('City').fill('Hoboken'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '07470-0123');
  await wizard().getByRole('button', { name: 'Back', exact: true }).click(); await next(); assert.equal(await field('Postal code').inputValue(), '07470-0123'); passed++;
  await field('City').fill('Wayne'); await field('City').blur(); await ready(); await zips().selectOption('07470'); assert.equal(await field('Postal code').inputValue(), '07470-0123'); passed++;
  await shipping(); await field('Postal code').fill('07474'); await locality('Wayne'); await ready(); assert.equal(await field('Postal code').inputValue(), '07474'); passed++;
  await shipping(); await locality('Hoboken'); await waitValue('Postal code', '07030'); await field('City').fill('Fictional Unknown City'); await field('City').blur(); await waitValue('Postal code', '');
  await field('Postal code').fill('99999'); await field('City').fill('Wayne'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '99999'); passed++;
  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await field('Postal code').fill(''); await field('City').fill('Hoboken'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), ''); passed++;
  // A stored address is manual input even when its ZIP equals the prior automatic value.
  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470');
  await page.evaluate(async () => (globalThis.shippingLocalityTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).setState({ savedAddresses: [{ id: 'saved-wayne', label: 'Saved Wayne', firstName: 'John', lastName: 'Smith', address1: '1455 Valley Road', address2: 'Apt 100', city: 'Wayne', state: 'NJ', zip: '07470', country: 'US', phone: '8455550100' }] }));
  await wizard().getByLabel('Load saved address', { exact: true }).selectOption('saved-wayne'); await field('City').fill('Hoboken'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '07470'); passed++;
  await shipping(); await field('Postal code').fill('07474-0123'); await wizard().getByRole('button', { name: 'Use Wayne, NJ', exact: true }).click(); await waitValue('City', 'Wayne'); assert.equal(await field('Postal code').inputValue(), '07474-0123'); passed++;
  await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await zips().selectOption('07474');
  const cards = (await storeState()).cards, p = await previewWithCard(); const [draft] = (await storeState()).preview;
  assert.equal(draft.shippingZip, '07474'); await p.getByLabel('First name 1', { exact: true }).fill('Pablo'); await p.getByRole('button', { name: /^Save All/ }).click();
  const anyway = p.getByRole('button', { name: 'Save anyway', exact: true }); if (await anyway.isVisible()) await anyway.click(); await p.waitFor({ state: 'hidden' });
  const saved = await storeState(), row = saved.profiles[0]; assert.equal(row.shippingZip, '07474'); assert.equal(row.shippingFirstName, 'Pablo'); assert.equal(row.id, draft.id); assert.equal(row.groupId, draft.groupId); assert.equal(row.shippingAddress2, draft.shippingAddress2); assert.equal(row.billingName, 'Jane Doe'); assert.equal(row.billingZip, '12180'); assert.equal(row.billingPhone, '8455550199'); assert.equal(row.cardId, 'sandbox'); assert.deepEqual(saved.cards, cards); passed++;
  if (!desktop) {
    // Even an explicitly registered test source/provider must not be consulted by this screen.
    await page.evaluate(async () => { const { addressLookup } = await import('/src/utils/addressLookup.ts'); globalThis.inactiveLookupCalls = 0; addressLookup.configure({ classifications: { label: 'Must remain inactive', lookup: async () => { globalThis.inactiveLookupCalls++; throw Error('inactive source invoked'); } }, street: { label: 'Must remain inactive', lookup: async () => { globalThis.inactiveLookupCalls++; throw Error('inactive provider invoked'); } } }); });
    await shipping(); await locality('Wayne'); await waitValue('Postal code', '07470'); await ready(); await zips().selectOption('07474'); assert.equal(await page.evaluate(() => globalThis.inactiveLookupCalls), 0); assert.equal(await wizard().getByRole('button', { name: 'Check street ZIP', exact: true }).count(), 0); passed++;
  }
  assert.deepEqual(errors, []); console.log(`PASS: ${passed} Phase 2B.2 ${desktop ? 'current-production Electron' : 'browser'} ZIP autofill scenarios; offline defaults, automatic/manual ownership, navigation, Preview/save and billing/card preservation; no renderer errors.`);
} finally {
  await app?.close(); await context?.close(); await browser?.close(); server?.kill();
  if (userData) { const resolved = await realpath(userData); assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-zip-autofill-')); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
