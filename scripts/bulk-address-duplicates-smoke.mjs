import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';

// The same real UI scenarios run in an ephemeral browser or the current production Electron build.
const desktop = process.argv.includes('--desktop');
const origin = 'http://127.0.0.1:3447';
const server = desktop ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3447', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
const directory = desktop ? await mkdtemp(path.join(tmpdir(), 'habibi-phase-m-')) : null;
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let browser, app, page, passed = 0;
const errors = [];
const groups = [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: 'original' }, { id: 'other', name: 'Other', color: '#fff', createdAt: 'original' }];
const source = { id: 'source', label: 'Fictional source', firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' };
const card = { id: 'card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Doe', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original' };
const payerKeys = ['billingName', 'billingFirstName', 'billingLastName', 'billingPhone', 'cardId', 'cardNickname', 'cardType', 'nameOnCard', 'cardNumberLast4', 'encryptedCardNumber', 'encryptedCardCvv', 'expirationMonth', 'expirationYear', 'cvvNote'];
const payer = p => Object.fromEntries(payerKeys.map(key => [key, p[key]]));
function fixture(id = 'a', kind = 'unified', linked = true) {
  const p = { id, profileName: `Fictional ${id}`, groupId: 'home', email: `${id}@example.invalid`, onlyOneCheckout: true,
    shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', shippingAddressType: 'apartment',
    billingSameAsShipping: linked, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
    cardId: card.id, cardNickname: card.nickname, cardType: card.brand, nameOnCard: card.cardholderName, cardNumberLast4: card.last4, expirationMonth: card.expirationMonth, expirationYear: card.expirationYear,
    baseAddress: { address1: source.address1, address2: source.address2 }, sourceAddressId: source.id, addressJigMode: 'standard', addressJigUnitId: '100', addressJigPropertyType: 'apartment',
    ...(kind === 'unified' ? { creationFlow: 'unified' } : {}), uniqueFields: [], status: 'complete', createdAt: 'original', updatedAt: 'original' };
  if (kind !== 'imported') p.coreIdentity = { firstName: 'Jane', lastName: 'Doe', billingName: 'Jane Doe', phone: p.billingPhone, email: p.email, payment: Object.fromEntries(payerKeys.filter(key => !key.startsWith('billing')).map(key => [key, p[key]])) };
  return JSON.parse(JSON.stringify(p));
}
const raw = () => page.evaluate(() => localStorage.getItem('profileforge_storage'));
const state = async () => JSON.parse(await raw()).state;
const library = async () => { const s = await state(); return { profiles: s.profiles, cards: s.cards, addresses: s.savedAddresses }; };
async function launch() {
  if (desktop) {
    app = await electron.launch({ executablePath: path.resolve(process.env.HABIBI_TEST_EXE || 'node_modules/electron/dist/electron.exe'), args: [...(process.env.HABIBI_TEST_EXE ? [] : ['.']), `--user-data-dir=${directory}`], env, timeout: 30000 });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
    page = await app.firstWindow(); assert.equal(page.url(), 'habibi://dashboard/');
  } else { browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true }); page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); await page.goto(origin); }
  page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message)); await page.locator('h1').waitFor();
}
async function seed(rows) {
  await page.evaluate(({ rows, groups, source, card }) => {
    globalThis.phaseMNativeWrite && (Storage.prototype.setItem = globalThis.phaseMNativeWrite);
    const existing = JSON.parse(localStorage.getItem('profileforge_storage') || '{"state":{},"version":2}');
    existing.state = { ...existing.state, profiles: rows, cards: [card], groups, savedAddresses: [source], savedLists: [], restoreRecovery: null, filterGroupId: 'home', viewMode: 'table' };
    localStorage.setItem('profileforge_storage', JSON.stringify(existing));
  }, { rows, groups, source, card });
  await page.reload(); await page.locator('h1').waitFor();
  await page.getByRole('button', { name: 'Open group Home', exact: true }).click();
}
async function bulk(rows, value = 'Apt 200', incomplete = false) {
  for (const p of rows) await page.getByRole('button', { name: `Select profile ${p.profileName}`, exact: true }).click();
  await page.getByRole('button', { name: 'Bulk Edit', exact: true }).click();
  const d = page.getByRole('dialog', { name: 'Bulk Edit Profiles', exact: true });
  await d.getByLabel('Address line 2', { exact: true }).fill(value);
  await d.getByRole('button', { name: incomplete ? 'Save all as Incomplete' : `Apply to ${rows.length} profile${rows.length === 1 ? '' : 's'}`, exact: true }).click();
  await d.getByText('Review delivery-location corrections', { exact: true }).waitFor(); return d;
}
async function approve(d, n) { for (let i = 1; i <= n; i++) await d.getByLabel(`Confirm address correction ${i}`, { exact: true }).check(); }
async function dupes() { await page.getByRole('button', { name: 'Check Duplicates', exact: true }).click(); const d = page.getByRole('dialog', { name: 'Check for Dupes', exact: true }); await d.waitFor(); return d; }
async function block() { await page.evaluate(() => { globalThis.phaseMNativeWrite = Storage.prototype.setItem; Storage.prototype.setItem = function(key, value) { if (key === 'profileforge_storage') throw new DOMException('Fictional storage failure', 'QuotaExceededError'); return globalThis.phaseMNativeWrite.call(this, key, value); }; }); }
async function unblock() { await page.evaluate(() => { Storage.prototype.setItem = globalThis.phaseMNativeWrite; }); const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true }); if (await dismiss.isVisible()) await dismiss.click(); }
try {
  if (!desktop) for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Phase M test server did not start'); await new Promise(r => setTimeout(r, 100)); }
  await launch();
  for (const kind of ['unified', 'legacy', 'imported']) for (const linked of [true, false]) {
    const rows = [fixture('a', kind, linked), fixture('b', kind, linked)]; await seed(rows); const before = await library();
    let d = await bulk(rows, '  Building B, Apt 200  '); await d.getByText(/delivery-location information/).first().waitFor();
    if (!desktop && kind === 'unified' && linked) await page.screenshot({ path: path.join(tmpdir(), 'habibi-phase-m-bulk-review.png') });
    await d.getByRole('button', { name: 'Cancel', exact: true }).click(); assert.deepEqual(await library(), before); assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).count(), 0); passed++;
    // Selection survives cancellation, so deselect before reopening through the same selection buttons.
    for (const p of rows) await page.getByRole('button', { name: `Select profile ${p.profileName}`, exact: true }).click();
    d = await bulk(rows, '  Building B, Apt 200  '); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').filter({ hasText: /Confirm every/ }).waitFor(); assert.deepEqual(await library(), before);
    await approve(d, 2); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    const accepted = await library();
    for (const p of accepted.profiles) { const original = rows.find(row => row.id === p.id); assert.equal(p.shippingAddress2, '  Building B, Apt 200  '); assert.equal(p.billingSameAsShipping, false); assert.deepEqual(payer(p), payer(original)); assert.equal(p.addressJigUnitId, '200'); assert.equal(p.sourceAddressId, undefined); assert.equal(p.addressManualCorrection.detachedSourceAddressId, source.id);
      for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country']) assert.equal(p[`billing${field}`], linked && kind !== 'imported' ? original[`shipping${field}`] : original[`billing${field}`]);
    }
    assert.deepEqual(accepted.addresses, before.addresses); assert.deepEqual(accepted.cards, before.cards);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); assert.deepEqual(await library(), before); passed++;
  }
  // All-profile validation, retained proposals and renewed approval after an individual correction.
  let rows = [fixture(), fixture('b')]; await seed(rows); let before = await library(), d = await bulk(rows, 'unknown unit text'); await approve(d, 2);
  await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').waitFor(); assert.deepEqual(await library(), before);
  for (let i = 1; i <= 2; i++) { await d.getByLabel(`Address line 2 proposal ${i}`, { exact: true }).fill('Unit B100'); assert.equal(await d.getByLabel(`Confirm address correction ${i}`, { exact: true }).isChecked(), false); }
  await approve(d, 2); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.waitFor({ state: 'hidden' }); assert.ok((await state()).profiles.every(p => p.shippingAddress2 === 'Unit B100')); passed++;

  // A failed write retains the approved review, does not publish partial records, and can be retried.
  await seed(rows); before = await library(); d = await bulk(rows); await approve(d, 2); const durable = await raw(); await block();
  await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').filter({ hasText: /Unable to save/ }).waitFor(); assert.equal(await raw(), durable); assert.deepEqual(await library(), before); assert.equal(await d.getByLabel('Confirm address correction 1', { exact: true }).isChecked(), true); passed++;
  await unblock(); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.waitFor({ state: 'hidden' }); const accepted = await library();
  if (desktop) { await app.close(); app = undefined; await launch(); } else { await page.reload(); await page.locator('h1').waitFor(); }
  assert.deepEqual(await library(), accepted); passed++;

  // Address-specific association is retained and blocked for Complete after detachment, never silently reassigned.
  rows = [fixture()]; rows[0].addressCardAssignment = { sourceAddressId: source.id, cardId: card.id, allowReuse: true };
  await seed(rows); before = await library(); d = await bulk(rows, '200'); await approve(d, 1); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').waitFor(); assert.deepEqual(await library(), before);
  await d.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); await d.waitFor({ state: 'hidden' }); let saved = (await state()).profiles[0]; assert.equal(saved.status, 'incomplete'); assert.ok(saved.incompleteReasons.length); assert.equal(saved.shippingAddress2, '200'); assert.deepEqual(saved.addressCardAssignment, rows[0].addressCardAssignment); assert.deepEqual(payer(saved), payer(rows[0])); passed++;

  // Choosing Incomplete before review retains that explicit choice on the review's primary save.
  rows = [fixture()]; await seed(rows); d = await bulk(rows, 'unfinished secondary text', true); await approve(d, 1);
  await d.getByRole('button', { name: 'Save reviewed changes as Incomplete', exact: true }).click(); await d.waitFor({ state: 'hidden' }); saved = (await state()).profiles[0];
  assert.equal(saved.status, 'incomplete'); assert.equal(saved.shippingAddress2, 'unfinished secondary text'); assert.ok(saved.incompleteReasons.length); passed++;

  // Mixed changes reuse the existing independent-name review and the manual correction review together.
  rows = [fixture()]; await seed(rows); await page.getByRole('button', { name: 'Select profile Fictional a', exact: true }).click(); await page.getByRole('button', { name: 'Bulk Edit', exact: true }).click();
  d = page.getByRole('dialog', { name: 'Bulk Edit Profiles', exact: true }); await d.getByLabel('Address line 2', { exact: true }).fill('Building C, Apt 100');
  // Existing name control labels are shared by creation and Bulk Edit.
  await d.getByLabel('Shipping first name action', { exact: true }).selectOption('set'); await d.getByLabel('Shipping first name value', { exact: true }).fill('Michael');
  await d.getByRole('button', { name: 'Preview name changes', exact: true }).click(); await d.getByLabel('First name proposal 1', { exact: true }).fill('David'); await approve(d, 1);
  await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.waitFor({ state: 'hidden' }); saved = (await state()).profiles[0]; assert.equal(saved.shippingName, 'David Smith'); assert.deepEqual(payer(saved), payer(rows[0])); assert.equal(saved.billingAddress2, 'Apt 100'); passed++;

  for (const issue of ['name', 'phone', 'payment']) {
    rows = [fixture()]; if (issue === 'name') rows[0].billingName = 'Invalid 123'; if (issue === 'phone') rows[0].billingPhone = '2015550101'; if (issue === 'payment') rows[0].cardNickname = 'Inconsistent flat reference';
    await seed(rows); before = await library(); d = await bulk(rows); await approve(d, 1);
    await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').waitFor(); assert.deepEqual(await library(), before);
    await d.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); await d.waitFor({ state: 'hidden' }); saved = (await state()).profiles[0];
    assert.equal(saved.status, 'incomplete'); assert.deepEqual(payer(saved), payer(rows[0])); assert.ok(saved.incompleteReasons.length); passed++;
  }

  // The audit's mixed policy example must never automatically target the record allowing sharing.
  const a = { ...fixture(), uniqueFields: ['email'] }, b = { ...fixture('b'), email: a.email, shippingAddress1: '900 Other Road' }; await seed([a, b]); d = await dupes();
  await d.getByText('Shared-field conflicts (1 matching fields)', { exact: true }).waitFor(); assert.equal(await d.getByRole('button', { name: 'Review duplicate deletions', exact: true }).count(), 0); assert.equal(await d.getByRole('button', { name: 'Review deletion', exact: true }).count(), 1);
  await d.getByRole('button', { name: 'Move All to Incomplete', exact: true }).click(); assert.equal((await state()).profiles.find(p => p.id === 'a').status, 'incomplete'); assert.deepEqual((await state()).profiles.find(p => p.id === 'b'), b); await d.getByRole('button', { name: 'Close', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click(); passed++;

  // Whole-record review: exact targets, retained records, deselection, cancellation, failed write and retry.
  const base = { ...fixture(), uniqueFields: ['address'] }; rows = [base, { ...base, id: 'b', profileName: 'Fictional b' }, { ...base, id: 'c', profileName: 'Fictional c' }, { ...base, id: 'foreign', profileName: 'Foreign', groupId: 'other' }, { ...base, id: 'unfinished', profileName: 'Unfinished', status: 'incomplete' }];
  await seed(rows); before = await library(); d = await dupes(); await d.getByRole('button', { name: 'Review duplicate deletions', exact: true }).click(); let review = d.getByRole('region', { name: 'Review duplicate deletion', exact: true });
  assert.equal(await review.getByRole('checkbox').count(), 2); await review.getByLabel('Delete profile Fictional c', { exact: true }).uncheck(); await review.getByText(/Records that will remain/).waitFor(); assert.ok((await review.textContent()).includes('Unfinished'));
  if (!desktop) await page.screenshot({ path: path.join(tmpdir(), 'habibi-phase-m-duplicate-review.png') });
  await review.getByRole('button', { name: 'Cancel deletion', exact: true }).click(); assert.deepEqual(await library(), before); passed++;
  await d.getByRole('button', { name: 'Review duplicate deletions', exact: true }).click(); review = d.getByRole('region', { name: 'Review duplicate deletion', exact: true }); await review.getByLabel('Delete profile Fictional c', { exact: true }).uncheck(); const diskBefore = await raw(); await block();
  await review.getByRole('button', { name: 'Confirm deletion of 1 profile', exact: true }).click(); await d.getByRole('status').filter({ hasText: /could not be saved/ }).waitFor(); assert.equal(await raw(), diskBefore); assert.equal(await review.isVisible(), true); assert.equal(await review.getByLabel('Delete profile Fictional c', { exact: true }).isChecked(), false); passed++;
  await unblock(); await review.getByRole('button', { name: 'Confirm deletion of 1 profile', exact: true }).click(); await review.waitFor({ state: 'hidden' }); assert.deepEqual((await state()).profiles.map(p => p.id), ['a', 'c', 'foreign', 'unfinished']);
  await d.getByRole('button', { name: 'Close', exact: true }).click(); await page.getByRole('button', { name: 'Undo', exact: true }).click(); assert.deepEqual(await library(), before); passed++;

  // A transitive field chain cannot supply automatic deletion targets; country-aware phone matches are visible.
  rows = [{ ...fixture(), uniqueFields: ['email', 'phone'] }, { ...fixture('b'), email: 'a@example.invalid', shippingPhone: '2015550101', uniqueFields: ['email', 'phone'] }, { ...fixture('c'), shippingPhone: '2015550101', uniqueFields: ['email', 'phone'] }];
  await seed(rows); d = await dupes(); assert.equal(await d.getByRole('button', { name: 'Review duplicate deletions', exact: true }).count(), 0); passed++;
  rows = [{ ...fixture(), uniqueFields: ['phone'] }, { ...fixture('b'), shippingPhone: '+1 (845) 234-1111', uniqueFields: ['phone'] }]; await seed(rows); d = await dupes(); await d.getByText('Shared-field conflicts (1 matching fields)', { exact: true }).waitFor(); assert.deepEqual((await state()).profiles.map(p => p.shippingPhone), ['8452341111', '+1 (845) 234-1111']); passed++;
  if (!desktop) {
    rows = [fixture()]; await seed(rows); d = await bulk(rows); await approve(d, 1);
    await page.evaluate(async () => { const store = (await import('/src/store/useProfileStore.ts')).useProfileStore; store.setState({ profiles: store.getState().profiles.map(p => ({ ...p, password: 'fictional concurrent edit' })) }); });
    before = await library(); await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.getByRole('alert').filter({ hasText: /changed after review/ }).waitFor(); assert.deepEqual(await library(), before); passed++;
    await seed([base, { ...base, id: 'b', profileName: 'Fictional b' }]); d = await dupes(); await d.getByRole('button', { name: 'Review duplicate deletions', exact: true }).click();
    await page.evaluate(async () => { const store = (await import('/src/store/useProfileStore.ts')).useProfileStore; store.setState({ profiles: store.getState().profiles.map(p => p.id === 'a' ? { ...p, shippingPhone: '2015550101' } : p) }); });
    before = await library(); await d.getByRole('button', { name: 'Confirm deletion of 1 profile', exact: true }).click(); await d.getByRole('status').filter({ hasText: /group changed after review/ }).waitFor(); assert.deepEqual(await library(), before); passed++;
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed} Phase 1M ${desktop ? 'production Electron' : 'browser'} scenarios; no renderer errors.`);
} finally {
  await browser?.close(); await app?.close(); server?.kill();
  if (directory) { const resolved = await realpath(directory); if (path.dirname(resolved) !== await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-phase-m-')) throw new Error('Unsafe isolated profile cleanup'); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
