import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';

const origin = 'http://127.0.0.1:3451';
const desktop = process.argv.includes('--desktop');
const userData = desktop ? await mkdtemp(path.join(tmpdir(), 'habibi-shipping-locality-')) : null;
const server = desktop ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3451', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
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
  await shipping(); await locality('Wayne'); await ready();
  assert.deepEqual(await zips().locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['', '07470', '07474']); await waitValue('Postal code', '07470');
  await wizard().getByText('Offline locality suggestions only. Street, unit and deliverability are not verified.', { exact: true }).waitFor(); passed++;
  await zips().selectOption('07470'); assert.equal(await field('Postal code').inputValue(), '07470'); assert.equal(await field('Street address').inputValue(), '1455 Valley Road'); assert.equal(await field('Apartment / unit').inputValue(), 'Apt 100'); passed++;
  await field('Postal code').fill('10001'); await warning().waitFor(); assert.equal(await field('City').inputValue(), 'Wayne'); assert.equal(await field('State').inputValue(), 'NJ');
  await page.screenshot({ path: desktop ? 'PHASE_2B_LOCALITY_DESKTOP.png' : 'PHASE_2B_LOCALITY.png' }); passed++;
  await wizard().getByRole('button', { name: 'Use New York, NY', exact: true }).click(); await waitValue('City', 'New York'); assert.equal(await field('State').inputValue(), 'NY'); assert.equal(await field('Postal code').inputValue(), '10001'); passed++;
  await ready(); assert.ok(await zips().locator('option').count() > 2); await zips().selectOption('10002'); assert.equal(await field('Postal code').inputValue(), '10002'); passed++;
  await shipping(); await field('Postal code').fill('07470'); await wizard().getByRole('button', { name: 'Use Wayne, NJ', exact: true }).waitFor();
  assert.equal(await field('City').inputValue(), ''); assert.equal(await field('State').inputValue(), ''); await wizard().getByRole('button', { name: 'Use Wayne, NJ', exact: true }).click(); await waitValue('City', 'Wayne'); passed++;
  await shipping(); await locality('Hoboken'); await ready(); await waitValue('Postal code', '07030'); assert.equal(typeof await field('Postal code').inputValue(), 'string'); passed++;
  await field('Postal code').fill('99999'); await field('City').fill('Glen Rock'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), '99999'); passed++;
  await field('Postal code').fill(''); await field('City').fill('Ho Ho Kus'); await field('City').blur(); await ready(); assert.equal(await field('Postal code').inputValue(), ''); await zips().selectOption('07423'); await waitValue('Postal code', '07423'); passed++;
  await field('Postal code').fill(''); await wizard().getByRole('button', { name: 'Back', exact: true }).click(); await next(); await ready(); assert.equal(await field('Postal code').inputValue(), '');
  await zips().selectOption('07423'); await wizard().getByRole('button', { name: 'Back', exact: true }).click(); await next(); assert.equal(await field('Postal code').inputValue(), '07423'); passed++;
  await field('Postal code').fill('07423-0123'); await ready(); await zips().selectOption('07423'); assert.equal(await field('Postal code').inputValue(), '07423-0123'); passed++;
  await field('City').fill('Wayne'); await field('City').blur(); await warning().waitFor(); await wizard().getByRole('button', { name: 'Use Ho Ho Kus, NJ', exact: true }).click(); assert.equal(await field('Postal code').inputValue(), '07423-0123'); passed++;
  await field('City').fill('Wayne'); await field('City').blur(); await warning().waitFor(); await zips().selectOption('07470'); assert.equal(await field('Postal code').inputValue(), '07470'); passed++;
  await shipping(); await locality('Fictional Unknown City'); await wizard().getByText(/No primary-locality match/).waitFor(); assert.equal(await field('Postal code').inputValue(), '');
  await field('Postal code').fill('00000'); await wizard().getByText(/This ZIP is not in the bundled data/).waitFor(); assert.equal(await field('City').inputValue(), 'Fictional Unknown City'); passed++;
  await field('Country code').fill('CA'); assert.equal(await wizard().getByLabel('Shipping locality suggestions', { exact: true }).count(), 0); assert.equal(await field('Postal code').inputValue(), '00000'); passed++;
  await shipping(); await locality('Wayne'); await zips().selectOption('07470'); await field('Postal code').fill('07470-0123');
  const cards = (await storeState()).cards; const p = await previewWithCard(); const [draft] = (await storeState()).preview;
  assert.equal(draft.shippingZip, '07470-0123'); assert.equal(draft.shippingCity, 'Wayne'); assert.equal(draft.shippingState, 'NJ'); assert.equal(draft.billingZip, '12180'); assert.equal(draft.billingName, 'Jane Doe');
  await p.getByLabel('First name 1', { exact: true }).fill('Pablo'); await p.getByRole('button', { name: /^Save All/ }).click(); const anyway = p.getByRole('button', { name: 'Save anyway', exact: true }); if (await anyway.isVisible()) await anyway.click(); await p.waitFor({ state: 'hidden' });
  const saved = await storeState(); assert.equal(saved.profiles.length, 1); assert.deepEqual(saved.cards, cards); const row = saved.profiles[0];
  assert.equal(row.shippingZip, '07470-0123'); assert.equal(row.shippingCity, 'Wayne'); assert.equal(row.shippingState, 'NJ'); assert.equal(row.shippingFirstName, 'Pablo'); assert.equal(row.billingName, 'Jane Doe'); assert.equal(row.billingZip, '12180'); assert.equal(row.billingPhone, '8455550199'); assert.equal(row.cardId, 'sandbox'); assert.equal(row.id, draft.id); assert.equal(row.groupId, 'home'); assert.equal(row.shippingAddress2, draft.shippingAddress2); passed++;
  await shipping(); await locality('Wayne'); await ready(); await waitValue('Postal code', '07470'); await field('Postal code').fill(''); await next(); await wizard().getByRole('alert').filter({ hasText: /postal code is required/ }).waitFor();
  assert.equal((await storeState()).profiles.length, 0); await zips().selectOption('07470'); const incomplete = await previewWithCard();
  await incomplete.getByLabel('ZIP 1', { exact: true }).fill(''); await incomplete.getByRole('button', { name: /^Save All/ }).click(); await incomplete.getByRole('alert').filter({ hasText: /Incomplete/ }).waitFor(); assert.equal((await storeState()).profiles.length, 0);
  await incomplete.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); const confirm = incomplete.getByRole('button', { name: 'Save anyway', exact: true }); if (await confirm.isVisible()) await confirm.click(); await incomplete.waitFor({ state: 'hidden' });
  assert.ok((await storeState()).profiles.every(p => p.status === 'incomplete' && p.shippingZip === '' && p.incompleteReasons.length && p.billingName === 'Jane Doe' && p.cardId === 'sandbox')); passed++;
  if (!desktop) {
  // Delay the real bundled dataset to prove a late unique-match response cannot overwrite manual work.
  await freshPage(); let release, started; const arrived = new Promise(resolve => { started = resolve; }); const hold = new Promise(resolve => { release = resolve; });
  await context.route('**/src/data/zipLocations.json*', async route => { started(); await hold; await route.continue(); });
  await shipping(); await locality('Hoboken'); await arrived;
  await field('Postal code').fill('10001'); await field('Street address').fill('1455 Valley Road East'); await field('Phone').fill('8455550177'); release();
  await warning().waitFor(); assert.equal(await field('Postal code').inputValue(), '10001'); assert.equal(await field('City').inputValue(), 'Hoboken'); assert.equal(await field('State').inputValue(), 'NJ'); assert.equal(await field('Street address').inputValue(), '1455 Valley Road East'); assert.equal((await field('Phone').inputValue()).replace(/\D/g, ''), '8455550177'); passed++;
  // Navigation invalidates pending autofill, and returning to Shipping does not reapply it.
  await freshPage(); let releaseBack, arrivedBack; const backStarted = new Promise(resolve => { arrivedBack = resolve; }); const backHold = new Promise(resolve => { releaseBack = resolve; });
  await context.route('**/src/data/zipLocations.json*', async route => { arrivedBack(); await backHold; await route.continue(); });
  await shipping(); await locality('Hoboken'); await backStarted; await wizard().getByRole('button', { name: 'Back', exact: true }).click(); releaseBack(); await next(); await ready(); assert.equal(await field('Postal code').inputValue(), ''); passed++;
  await freshPage(); let releaseCountry, arrivedCountry; const countryStarted = new Promise(resolve => { arrivedCountry = resolve; }); const countryHold = new Promise(resolve => { releaseCountry = resolve; });
  await context.route('**/src/data/zipLocations.json*', async route => { arrivedCountry(); await countryHold; await route.continue(); });
  await shipping(); await locality('Hoboken'); await countryStarted; await field('Country code').fill('CA'); await field('Postal code').fill('A1A 1A1'); releaseCountry();
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(e => e.name.includes('/src/data/zipLocations.json'))); assert.equal(await field('Postal code').inputValue(), 'A1A 1A1'); assert.equal(await field('Country code').inputValue(), 'CA'); assert.equal(await wizard().getByLabel('Shipping locality suggestions', { exact: true }).count(), 0); passed++;
  // A failed offline chunk must leave manual editing usable, without an external fallback.
  await freshPage(); await context.route('**/src/data/zipLocations.json*', route => route.abort()); await shipping(); await locality('Wayne');
  await wizard().getByText(/Offline ZIP lookup is unavailable/).waitFor(); await field('Postal code').fill('07470'); assert.equal(await field('City').inputValue(), 'Wayne'); passed++;
  }
  assert.deepEqual(errors, []); console.log(`PASS: ${passed} Phase 2B shipping-locality ${desktop ? 'current-production Electron' : 'browser'} scenarios; actual offline fixtures, manual preservation and Preview/save; ${desktop ? 'delayed/failed-chunk tests run in the browser suite' : 'stale-response protection and lookup failures verified'}; no renderer errors.`);
} finally {
  await app?.close(); await context?.close(); await browser?.close(); server?.kill();
  if (userData) { const resolved = await realpath(userData); assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-shipping-locality-')); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
