import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const origin = 'http://127.0.0.1:3444';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3444', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, page, passed = 0;
const errors = [];
const state = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: s.profiles, cards: s.cards, addresses: s.savedAddresses };
});
async function seed(kind = 'unified', reuse = true, missing = false) {
  await page.evaluate(async ({ kind, reuse, missing }) => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { createAddressJigConfiguration, generateConfiguredProfiles } = await import('/src/utils/profileCreation.ts');
    const { planSavedAddressJigs } = await import('/src/utils/addressJigBatch.ts');
    const { seededRandom } = await import('/src/utils/generationInputs.ts');
    const group = { id: 'home', name: 'Home', color: '#fff', createdAt: '' };
    const cards = ['Card A', 'Card B', 'Unrelated'].map(id => ({ id, nickname: id, brand: 'Visa', cardholderName: 'Jane Payer', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: '', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8459999999' } }));
    // Supply actual components with enough formats for five A + three B; houses have only two.
    const addresses = ['A', 'B'].map((id, i) => ({ id, label: `Address ${id}`, firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: `${123 + i * 100} Main Street`, address2: 'Building B Floor A Room C Department 2 Apartment 320', city: 'Albany', state: 'NY', zip: '12207', country: 'US', ...(missing ? {} : { cardAssignment: { cardId: `Card ${id}`, allowReuse: reuse } }) }));
    function config(address, count) { const c = createAddressJigConfiguration('home', 7); c.addressJigs.addresses = [address]; c.addressJigs.perAddress = count; c.quantity = planSavedAddressJigs(c.addressJigs, []).total; c.payment.mode = 'address'; return c; }
    const a = generateConfiguredProfiles(config(addresses[0], 5), [group], cards, [], seededRandom(1));
    const b = generateConfiguredProfiles(config(addresses[1], 3), [group], cards, a, seededRandom(2));
    const rows = [...a, ...b].map(p => { const next = { ...p, creationFlow: kind === 'unified' ? 'unified' : undefined }; if (kind === 'imported') delete next.coreIdentity; return next; });
    globalThis.addressCardDrafts = rows;
    useProfileStore.setState({ profiles: [], groups: [group], cards, savedAddresses: addresses, selectedProfileIds: [], preview: null, history: [], activeTab: 'profiles', filterGroupId: 'home', incompleteView: false, bulkModalOpen: false, singleModalOpen: false, assignCardModalOpen: false, searchQuery: '', filterStatus: 'all' });
  }, { kind, reuse, missing });
}
async function preview() {
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().stagePreview(globalThis.addressCardDrafts, 'home', 'new', false));
  const d = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await d.waitFor(); const keep = d.getByRole('button', { name: /keep .* in Incomplete/ }); if (await keep.isVisible()) await keep.click(); return d;
}
async function openAssignments(kind = 'legacy') {
  await seed(kind);
  await page.evaluate(async () => { const store = (await import('/src/store/useProfileStore.ts')).useProfileStore; store.setState({ profiles: globalThis.addressCardDrafts, selectedProfileIds: globalThis.addressCardDrafts.map(p => p.id), assignCardModalOpen: true }); });
  const d = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true }); await d.waitFor(); return d;
}
async function openAddressPicker(dialog, name) {
  await dialog.getByRole('button', { name: `Select address ${name}`, exact: true }).click();
  const summary = dialog.getByLabel(`Choose cards for ${name}`, { exact: true });
  if (!await summary.evaluate(element => element.parentElement.open)) await summary.click();
}
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Address-card browser server did not start.'); await new Promise(r => setTimeout(r, 100)); }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin, {waitUntil:'domcontentloaded',timeout:30000}); await page.locator('main').waitFor();
  // Saved Library persists only an optional reference and explicit reuse setting.
  await seed(); const originalCards = (await state()).cards;
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('library'));
  await page.getByRole('article', { name: 'Saved address Address A', exact: true }).getByTitle('Edit address', { exact: true }).click();
  let d = page.getByRole('dialog', { name: 'Saved address', exact: true });
  await d.getByLabel('Choose cards for Saved address', { exact: true }).click(); await d.getByLabel('Card B for Saved address', { exact: true }).check(); await d.getByLabel('Allow card reuse for Saved address').uncheck();
  await d.getByRole('button', { name: 'Save Address', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  assert.deepEqual((await state()).addresses[0].cardAssignment, { cardIds: ['Card A', 'Card B'], allowReuse: false }); assert.deepEqual((await state()).cards, originalCards); passed++;
  for (const kind of ['unified', 'legacy', 'imported']) {
    await seed(kind); const before = await state(); d = await preview();
    for (let i = 1; i <= 8; i++) assert.equal(await d.getByLabel(`Payment reference ${i}`, { exact: true }).inputValue(), i <= 5 ? 'Card A' : 'Card B');
    await d.getByRole('button', { name: /^Save All/ }).click(); if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    const saved = await state(); assert.equal(saved.profiles.filter(p => p.cardId === 'Card A').length, 5); assert.equal(saved.profiles.filter(p => p.cardId === 'Card B').length, 3);
    assert.ok(saved.profiles.every(p => p.billingPhone === '8459999999' && p.billingAddress1 === '500 Billing Road' && p.status === 'complete')); assert.deepEqual(saved.cards, before.cards); passed++;
  }
  for (const mutation of ['change', 'delete']) {
    await seed(); d = await preview();
    await page.evaluate(async mutation => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); mutation === 'change' ? s.updateCard('Card A', { expirationMonth: '11' }) : s.deleteCard('Card A'); }, mutation);
    await d.getByRole('button', { name: /^Save All/ }).click(); assert.equal((await state()).profiles.length, 0);
    await d.getByText(mutation === 'change' ? /changed after review/ : /missing or removed/).first().waitFor();
    if (mutation === 'change') {
      for (let i = 1; i <= 5; i++) await d.getByLabel(`Refresh linked card ${i}`, { exact: true }).click();
      await d.getByRole('button', { name: /^Save All/ }).click(); if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click(); await d.waitFor({ state: 'hidden' }); assert.equal((await state()).profiles[0].expirationMonth, '11');
    } else { await d.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click(); await d.waitFor({ state: 'hidden' }); assert.ok((await state()).profiles.every(p => p.status === 'incomplete')); }
    passed++;
  }
  for (const scenario of ['reuse disabled', 'unmapped']) {
    await seed('legacy', false, scenario === 'unmapped'); d = await preview();
    const resolved = await d.getByLabel('Payment reference 1', { exact: true }).inputValue(); assert.equal(resolved, scenario === 'unmapped' ? '' : 'Card A');
    assert.equal(await d.getByLabel('Payment reference 2', { exact: true }).inputValue(), '');
    await d.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    assert.ok((await state()).profiles.every(p => p.status === 'incomplete')); assert.ok((await state()).profiles.some(p => p.incompleteReasons.length)); passed++;
  }
  // Existing management editor offers all modes; new mode reviews atomically without moving groups.
  for (const kind of ['unified', 'legacy', 'imported']) {
    d = await openAssignments(kind); const before = await state();
    await d.getByRole('button', { name: 'Address-Specific Assignment', exact: true }).click(); await openAddressPicker(d, 'Address A'); await d.getByLabel('Card B for Address A', { exact: true }).check(); await d.getByLabel('Card A for Address A', { exact: true }).uncheck();
    await d.getByRole('button', { name: 'Review address assignments', exact: true }).click(); assert.deepEqual((await state()).profiles, before.profiles);
    await d.getByRole('button', { name: 'Save reviewed assignments', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    const saved = await state(); assert.ok(saved.profiles.every(p => p.cardId === 'Card B'));
    saved.profiles.forEach((p, i) => { for (const key of ['id', 'groupId', 'shippingName', 'shippingPhone', 'shippingAddress1', 'sourceAddressId']) assert.equal(p[key], before.profiles[i][key]); });
    assert.deepEqual(saved.cards, before.cards); passed++;
  }
  d = await openAssignments(); await d.getByRole('button', { name: 'Address-Specific Assignment', exact: true }).click(); await d.getByRole('button', { name: 'Review address assignments', exact: true }).click();
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().updateCard('Card A', { expirationMonth: '11' }));
  const changed = await state(); await d.getByRole('button', { name: 'Save reviewed assignments', exact: true }).click(); await d.getByRole('alert').filter({ hasText: /changed after review/ }).waitFor(); assert.deepEqual(await state(), changed); passed++;
  // Customized saved-address creation exposes per-address choices and retains the existing Preview.
  await seed(); await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openAddressJigWizard());
  d = page.getByRole('dialog', { name: 'New Profile', exact: true }); await d.getByLabel('Jig Address A', { exact: true }).check(); await d.getByLabel('Jig Address B', { exact: true }).check(); await d.getByLabel('Jigs per address', { exact: true }).fill('2');
  for (let i = 0; i < 4; i++) await d.getByRole('button', { name: 'Continue', exact: true }).click();
  await d.getByRole('button', { name: 'Address-Specific Assignment', exact: false }).click();
  await openAddressPicker(d, 'Address A'); assert.ok(await d.getByLabel('Card A for Address A', { exact: true }).isChecked()); await d.getByLabel('Card B for Address A', { exact: true }).check(); await d.getByLabel('Choose cards for Address A', { exact: true }).click();
  await d.getByRole('button', { name: 'Continue', exact: true }).click(); await d.getByRole('button', { name: 'Review Settings', exact: true }).click(); await d.getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  d = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await d.waitFor(); assert.equal(await d.getByLabel('Payment reference 2', { exact: true }).inputValue(), 'Card B'); assert.equal(await d.getByLabel('Payment reference 3', { exact: true }).inputValue(), 'Card B');
  await d.getByLabel('Payment reference 1', { exact: true }).selectOption('Card B'); await d.getByRole('button', { name: /^Save All/ }).click(); if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  const generated = await state(); assert.deepEqual(generated.profiles.map(p => p.cardId), ['Card B', 'Card B', 'Card B', 'Card B']); assert.equal(generated.profiles[0].addressCardAssignment, undefined); passed++;
  // Regression: a card selected in Review must clear old red no-card reasons immediately.
  await seed('unified', true, true); d = await preview();
  for (let i = 1; i <= 8; i++) await d.getByLabel(`Payment reference ${i}`, { exact: true }).selectOption(i <= 5 ? 'Card A' : 'Card B');
  assert.equal(await d.getByText(/This saved address has no assigned card/).count(), 0);
  assert.equal(await d.getByRole('row', { name: /^Draft / }).filter({has: d.locator('[title="Needs fixing"]')}).count(), 0);
  await d.getByRole('button', { name: /^Save All/ }).click();
  if (await d.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await d.getByRole('button', { name: 'Save anyway', exact: true }).click();
  await d.waitFor({ state: 'hidden' });
  assert.ok((await state()).profiles.every(p => p.status === 'complete' && !p.incompleteReasons?.length)); passed++;
  // Regression: reviewed per-address assignments complete existing deferred profiles too.
  await seed('unified', true, true);
  await page.evaluate(async () => {
    const store = (await import('/src/store/useProfileStore.ts')).useProfileStore;
    store.setState({profiles:globalThis.addressCardDrafts,selectedProfileIds:globalThis.addressCardDrafts.map(p=>p.id),assignCardModalOpen:true});
  });
  d = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true });
  await d.getByRole('button', { name: 'Address-Specific Assignment', exact: true }).click();
  for (const name of ['Address A', 'Address B']) {
    await openAddressPicker(d, name);
    await d.getByLabel(`Card B for ${name}`, {exact:true}).check();
    await d.getByLabel(`Card A for ${name}`, {exact:true}).check();
    await d.getByLabel(`Allow card reuse for ${name}`, {exact:true}).check();
    await d.getByLabel(`Choose cards for ${name}`, {exact:true}).click();
  }
  await d.getByRole('button', {name:'Review address assignments',exact:true}).click();
  await d.getByRole('button', {name:'Save reviewed assignments',exact:true}).click(); await d.waitFor({state:'hidden'});
  const filled = await state();
  assert.deepEqual(filled.profiles.map(p=>p.cardId), ['Card B','Card A','Card B','Card A','Card B','Card B','Card A','Card B']);
  assert.ok(filled.profiles.every(p=>p.status==='complete'&&!p.incompleteReasons?.length)); passed++;
  await page.reload(); await page.locator('main').waitFor();
  assert.deepEqual((await state()).profiles, JSON.parse(JSON.stringify(filled.profiles))); passed++;
  // The beside-the-list editor must not save its original Incomplete status after a valid card choice.
  for (const missingCity of [false, true]) {
    await seed('unified', true, true);
    await page.evaluate(async missingCity => {
      const store = (await import('/src/store/useProfileStore.ts')).useProfileStore;
      const p = {...globalThis.addressCardDrafts[0], ...(missingCity ? {shippingCity:''} : {})};
      store.setState({profiles:[p],viewMode:'card',incompleteView:true});
    }, missingCity);
    const editor = page.getByRole('region', {name:'Selected profile editor',exact:true});
    await editor.getByRole('tab', {name:'Payment',exact:true}).click();
    await editor.getByLabel('Saved payment card',{exact:true}).selectOption('Card A');
    assert.equal(await editor.getByText(/This saved address has no assigned card/).count(), 0);
    await editor.getByRole('tab', {name:'Details',exact:true}).click();
    assert.equal(await editor.getByLabel('Profile Status',{exact:true}).inputValue(), missingCity ? 'incomplete' : 'complete');
    await editor.getByRole('button', {name:'Save Changes',exact:true}).click();
    await page.waitForFunction(async expected => {
      const s=(await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
      return s.profiles[0]?.cardId==='Card A'&&s.profiles[0]?.status===expected;
    }, missingCity ? 'incomplete' : 'complete');
    const saved=(await state()).profiles[0];
    assert.ok(!saved.incompleteReasons.some(r=>/no assigned card/.test(r)));
    if (missingCity) assert.ok(saved.incompleteReasons.some(r=>/Shipping city/.test(r)));
    else assert.deepEqual(saved.incompleteReasons, []);
    passed++;
  }
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed} address-card browser scenarios; no renderer errors.`);
} catch (error) { console.error('Renderer errors:', errors); throw error; } finally { await browser?.close(); server.kill(); }
