import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Fresh browser storage and synthetic fixtures; no desktop library or plaintext payment data.
const origin = 'http://127.0.0.1:3440';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3440', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, page, passed = 0;
const rendererErrors = [];
const fields = ['profileName', 'email', 'password', 'shippingName', 'shippingPhone', 'shippingAddress1', 'shippingAddress2', 'shippingCity', 'shippingState', 'shippingZip', 'shippingCountry', 'billingName', 'billingPhone', 'billingAddress1', 'billingAddress2', 'billingCity', 'billingState', 'billingZip', 'billingCountry', 'nameOnCard'];
const fixture = { profileName: 'Transfer fixture', email: 'transfer@example.invalid', password: '', shippingName: 'John Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', billingName: 'Jane Doe', billingPhone: '8459999999', billingAddress1: '123 Main Street', billingAddress2: 'Apt 100', billingCity: 'Troy', billingState: 'NY', billingZip: '12207', billingCountry: 'US', nameOnCard: 'Jane Doe' };
const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
async function seed() {
  await page.evaluate(async fields => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { STANDARD_TEMPLATES } = await import('/src/data/templates.ts');
    useProfileStore.setState({ profiles: [], cards: [], groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }], templates: [...STANDARD_TEMPLATES, { id: 'transfer-plain', name: 'Transfer plain', format: 'csv', isDefault: false, columns: fields, mappings: Object.fromEntries(fields.map(key => [key, key])) }], activeTemplateId: 'transfer-plain', history: [], activeTab: 'profiles', filterGroupId: 'home', selectedProfileIds: [], incompleteView: false, preview: null });
  }, fields);
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('import-export'));
  await page.getByRole('heading', { name: 'Import & Export', exact: true }).waitFor();
}
const state = () => page.evaluate(async () => {
  const store = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: store.profiles, cards: store.cards };
});
async function importFile(content, bot, name = 'fixture.csv') {
  await page.getByRole('radiogroup', { name: 'Import from bot', exact: true }).getByRole('radio', { name: bot }).click();
  await page.getByLabel('Import profiles file', { exact: true }).setInputFiles({ name, mimeType: name.endsWith('.json') ? 'application/json' : 'text/csv', buffer: Buffer.from(content) });
  const review = page.getByRole('dialog', { name: 'Review import', exact: true });
  await review.waitFor();
  return review;
}
async function confirm(review) {
  await review.getByRole('button', { name: 'Import 1 profiles into Home', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
}
async function exportDownload(button) {
  const downloading = page.waitForEvent('download');
  await button.click();
  const download = await downloading;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    if (i === 99) throw new Error('Transfer browser test server did not start.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  await page.goto(origin);
  await page.locator('main').waitFor();

  for (const mode of ['distinct', 'matching', 'formatted', 'incomplete']) {
    await seed();
    const input = { ...fixture };
    if (mode === 'matching') for (const key of fields.filter(key => key.startsWith('billing'))) input[key] = input[key.replace('billing', 'shipping')];
    if (mode === 'matching') input.nameOnCard = input.shippingName;
    if (mode === 'formatted') Object.assign(input, { billingName: 'Jane  Doe', billingPhone: '001234567890', billingZip: '00123', billingState: 'New York', billingCountry: 'United States', billingAddress2: 'Suite "B", Floor 2\nDesk 007' });
    if (mode === 'incomplete') Object.assign(input, { billingName: 'Invalid 123', billingCity: '', billingCountry: '', billingPhone: '' });
    const csv = `${fields.map(quote).join(',')}\r\n${fields.map(key => quote(input[key])).join(',')}\r\n`;
    const review = await importFile(csv, /Transfer plain/);
    if (mode === 'incomplete') await review.getByText(/Billing city is required/).waitFor();
    else await review.getByText('✓ Ready', { exact: true }).waitFor();
    await confirm(review);
    const before = await state(), p = before.profiles[0];
    assert.equal(p.billingSameAsShipping, mode === 'matching');
    for (const key of fields.filter(key => key.startsWith('billing'))) assert.equal(p[key], input[key]);
    assert.equal(p.password, ''); assert.equal(p.groupId, 'home');
    assert.equal(p.status, mode === 'incomplete' ? 'incomplete' : 'complete');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    if (mode === 'incomplete') {
      const include = page.getByLabel('Include incomplete', { exact: true });
      await include.check();
      await page.getByText('Why were it left out?', { exact: true }).click();
      await page.getByText(/Billing city is required/).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Download CSV', exact: true }).isDisabled(), true);
    } else {
      const output = await exportDownload(page.getByRole('button', { name: 'Download CSV', exact: true }));
      const parsed = await page.evaluate(async output => (await import('/src/utils/csvHandler.ts')).parseCsvFile(output), output);
      assert.deepEqual(parsed.headers, fields);
      for (const key of fields.filter(key => key.startsWith('billing'))) assert.equal(parsed.rows[0][key], input[key]);
      assert.equal(parsed.rows[0].password, '');
    }
    assert.deepEqual(await state(), before);
    passed++; console.log(`PASS: ${mode} CSV import, review, save and export preserves billing and validation.`);
  }

  await seed();
  const raw = await page.evaluate(async () => (await import('/src/data/templates.ts')).RAW_CSV_COLUMNS);
  const rawInput = { 'Email Address': fixture.email, 'Profile Name': fixture.profileName, 'Name on Card': 'Jane Doe', 'Shipping Name': 'John Smith', 'Shipping Phone': fixture.shippingPhone, 'Shipping Address': fixture.shippingAddress1, 'Shipping Address 2': fixture.shippingAddress2, 'Shipping Post Code': '12207', 'Shipping City': 'Albany', 'Shipping State': 'New York', 'Shipping Country': 'United States', 'Billing Name': 'Jane Doe', 'Billing Phone': fixture.billingPhone, 'Billing Address': fixture.billingAddress1, 'Billing Address 2': fixture.billingAddress2, 'Billing Post Code': '12207', 'Billing City': 'Troy', 'Billing State': 'New York', 'Billing Country': 'United States' };
  await confirm(await importFile(`${raw.map(quote).join(',')}\r\n${raw.map(key => quote(rawInput[key])).join(',')}`, /Raw CSV/));
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Export to bot', exact: true }).getByRole('radio', { name: /Raw CSV/ }).click();
  const rawOutput = await exportDownload(page.getByRole('button', { name: 'Download CSV', exact: true }));
  const parsedRaw = await page.evaluate(async output => (await import('/src/utils/csvHandler.ts')).parseCsvFile(output), rawOutput);
  assert.deepEqual(parsedRaw.headers, raw);
  assert.equal(parsedRaw.rows[0]['Billing Name'], 'Jane Doe'); assert.equal(parsedRaw.rows[0]['Billing Phone'], fixture.billingPhone); assert.equal(parsedRaw.rows[0]['Billing City'], 'Troy');
  passed++; console.log('PASS: default Raw CSV round trip preserves exact headers, order and distinct billing.');

  await seed();
  const json = [{ name: fixture.profileName, shippingAddress: { name: 'John Smith', email: fixture.email, phone: fixture.shippingPhone, line1: fixture.shippingAddress1, line2: fixture.shippingAddress2, city: 'Albany', state: 'New York', postCode: '12207', country: 'United States' }, billingAddress: { name: 'Jane Doe', phone: fixture.billingPhone, line1: fixture.billingAddress1, line2: fixture.billingAddress2, city: 'Troy', state: 'New York', postCode: '12207', country: 'United States' }, paymentDetails: { nameOnCard: 'Jane Doe' }, sameBillingAndShippingAddress: true }];
  await confirm(await importFile(JSON.stringify(json), /^AYCD/, 'fixture.json'));
  assert.equal((await state()).profiles[0].billingSameAsShipping, false);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Export to bot', exact: true }).getByRole('radio', { name: /^AYCD/ }).click();
  const jsonOutput = JSON.parse(await exportDownload(page.getByRole('button', { name: 'Download JSON', exact: true })))[0];
  assert.equal(jsonOutput.billingAddress.name, 'Jane Doe'); assert.equal(jsonOutput.billingAddress.phone, fixture.billingPhone); assert.equal(jsonOutput.billingAddress.city, 'Troy'); assert.equal(jsonOutput.sameBillingAndShippingAddress, false);
  passed++; console.log('PASS: AYCD JSON with a contradictory true flag retains explicit billing through save/export.');

  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const p = useProfileStore.getState().profiles[0];
    useProfileStore.setState({ profiles: [{ ...p, cardId: 'linked' }], cards: [{ id: 'linked', nickname: 'Synthetic reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: p.billingPhone, address1: p.billingAddress1, address2: p.billingAddress2, city: 'Different City', state: p.billingState, zip: p.billingZip, country: p.billingCountry } }] });
  });
  const linkedBefore = await state();
  for (const include of [false, true]) {
    await page.getByLabel('Include incomplete', { exact: true }).setChecked(include);
    const explanation = page.getByText('Why were it left out?', { exact: true });
    if (await page.locator('details').filter({ has: explanation }).getAttribute('open') === null) await explanation.click();
    await page.getByText(/Billing city conflicts with the linked card/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Download JSON', exact: true }).isDisabled(), true);
  }
  assert.deepEqual(await state(), linkedBefore);
  passed++; console.log('PASS: linked-card billing conflicts remain visible and block export with Include incomplete on or off.');
  assert.deepEqual(rendererErrors, []);
  console.log(`Billing transfer browser cases: ${passed} passed, 0 failed.`);
} finally {
  await browser?.close();
  server.kill();
}
