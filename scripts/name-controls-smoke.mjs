import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:3443';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3443', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, page, passed = 0;
const errors = [];
const state = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: s.profiles, cards: s.cards, savedLists: s.savedLists, history: s.history };
});
async function seed(kind = 'unified') {
  await page.evaluate(async kind => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { generateConfiguredProfiles, createProfileConfiguration } = await import('/src/utils/profileCreation.ts');
    const { bindPaymentCard } = await import('/src/utils/profileIdentity.ts');
    const { mergeProfileUpdates } = await import('/src/utils/profileUpdates.ts');
    const { seededRandom } = await import('/src/utils/generationInputs.ts');
    const group = { id: 'home', name: 'Home', color: '#fff', createdAt: '' };
    const card = { id: 'card', nickname: 'Reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: '' };
    const rows = generateConfiguredProfiles({ ...createProfileConfiguration('home'), quantity: 2 }, [group], [], [], seededRandom(34)).map((p, i) => {
      const result = bindPaymentCard({ ...mergeProfileUpdates(p, { billingFirstName: 'Jane', billingLastName: 'Doe' }), shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', groupId: i ? 'other' : 'home', uniqueFields: [], creationFlow: kind === 'unified' ? 'unified' : undefined }, card, false);
      if (kind === 'imported') delete result.coreIdentity;
      return result;
    });
    useProfileStore.setState({ profiles: rows, groups: [group, { ...group, id: 'other', name: 'Other' }], cards: [card], savedLists: [{ id: 'names', type: 'name', name: 'First names', items: ['Michael', 'Alex'], createdAt: '' }], selectedProfileIds: rows.map(p => p.id).reverse(), history: [], preview: null, activeTab: 'profiles', filterGroupId: 'home', filterStatus: 'all', searchQuery: '', incompleteView: false, bulkEditModalOpen: false, bulkModalOpen: false, singleModalOpen: false });
  }, kind);
}
async function openBulk() {
  await page.evaluate(async () => { const store = (await import('/src/store/useProfileStore.ts')).useProfileStore; store.setState({ selectedProfileIds: store.getState().profiles.map(p => p.id).reverse(), bulkEditModalOpen: true }); });
  const d = page.getByRole('dialog', { name: 'Bulk Edit Profiles', exact: true }); await d.waitFor(); return d;
}
function assertPreserved(after, before) {
  assert.deepEqual(after.cards, before.cards);
  assert.deepEqual(after.savedLists, before.savedLists);
  after.profiles.forEach((p, i) => {
    const original = before.profiles[i];
    for (const key of Object.keys(original).filter(k => !['shippingFirstName', 'shippingLastName', 'shippingName', 'updatedAt', 'status', 'incompleteReasons'].includes(k))) assert.deepEqual(p[key], original[key], `preserve ${key}`);
  });
}
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Name controls test server did not start.'); await new Promise(r => setTimeout(r, 100)); }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin); await page.locator('main').waitFor();
  for (const kind of ['unified', 'legacy', 'imported']) for (const mode of ['first', 'last', 'both', 'list']) {
    await seed(kind); const before = await state(), d = await openBulk();
    if (mode !== 'last') {
      await d.getByLabel('Shipping first name action', { exact: true }).selectOption(mode === 'list' ? 'list' : 'set');
      if (mode === 'list') await d.getByLabel('Load shipping first name list', { exact: true }).selectOption('names');
      else await d.getByLabel('Shipping first name value', { exact: true }).fill('Michael');
    }
    if (['last', 'both'].includes(mode)) { await d.getByLabel('Shipping last name action', { exact: true }).selectOption('set'); await d.getByLabel('Shipping last name value', { exact: true }).fill('Johnson'); }
    await d.getByRole('button', { name: 'Preview name changes', exact: true }).click();
    assert.deepEqual((await state()).profiles, before.profiles, 'Preview has no library writes');
    assert.equal(await d.getByLabel('First name proposal 1', { exact: true }).inputValue(), mode === 'last' ? 'John' : 'Michael');
    assert.equal(await d.getByLabel('Last name proposal 1', { exact: true }).inputValue(), ['last', 'both'].includes(mode) ? 'Johnson' : 'Smith');
    if (mode === 'list') { assert.equal(await d.getByLabel('First name proposal 2').inputValue(), 'Alex'); await d.getByLabel('First name proposal 2').fill('Anne'); }
    await d.getByRole('button', { name: 'Save reviewed changes', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    const after = await state(); assertPreserved(after, before);
    assert.equal(after.profiles[0].shippingName, `${mode === 'last' ? 'John' : 'Michael'} ${['last', 'both'].includes(mode) ? 'Johnson' : 'Smith'}`);
    if (mode === 'list') assert.equal(after.profiles[1].shippingName, 'Anne Smith');
    passed++;
  }
  for (const kind of ['unified', 'legacy', 'imported']) {
    await seed(kind); const before = await state();
    await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); s.stagePreview([s.profiles[0]], 'home', 'edit', false); });
    const preview = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
    await preview.getByLabel('First name 1', { exact: true }).fill('Michael');
    await preview.getByLabel('Last name 1', { exact: true }).fill('Johnson');
    await preview.getByRole('button', { name: /^Save All/ }).click(); await preview.waitFor({ state: 'hidden' });
    const after = await state(); assertPreserved(after, before); assert.equal(after.profiles[0].shippingName, 'Michael Johnson'); passed++;
  }
  await seed(); let d = await openBulk(), before = await state();
  await d.getByLabel('Shipping first name action').selectOption('list'); await d.getByLabel('Shipping first name list', { exact: true }).fill('Michael');
  await d.getByRole('button', { name: 'Preview name changes' }).click(); await d.getByRole('alert').filter({ hasText: /never repeated/ }).waitFor();
  assert.deepEqual((await state()).profiles, before.profiles); passed++;
  await d.getByLabel('Shipping first name list', { exact: true }).fill('Michael\n123'); await d.getByRole('button', { name: 'Preview name changes' }).click();
  await d.getByRole('button', { name: 'Save reviewed changes' }).click(); await d.getByRole('alert').filter({ hasText: /No profiles were changed/ }).waitFor();
  assert.deepEqual((await state()).profiles, before.profiles); passed++;
  await d.getByRole('button', { name: 'Save all as Incomplete' }).click(); await d.waitFor({ state: 'hidden' });
  assert.equal((await state()).profiles[1].shippingFirstName, '123'); assert.equal((await state()).profiles[1].status, 'incomplete'); passed++;
  for (const mutation of ['profile', 'card']) {
    await seed(); d = await openBulk(); await d.getByLabel('Shipping last name action').selectOption('set'); await d.getByLabel('Shipping last name value').fill('Johnson'); await d.getByRole('button', { name: 'Preview name changes' }).click();
    await page.evaluate(async mutation => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); if (mutation === 'card') s.updateCard('card', { expirationMonth: '11' }); else s.updateProfile(s.profiles[0].id, { shippingPhone: '8452222222' }); }, mutation);
    before = await state(); await d.getByRole('button', { name: 'Save reviewed changes' }).click(); await d.getByRole('alert').filter({ hasText: /changed after review/ }).waitFor(); assert.deepEqual(await state(), before); passed++;
  }
  // Customized creation retains existing generation modes and uses the existing editable Preview.
  await seed(); await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore; s.setState({ bulkEditModalOpen: false, selectedProfileIds: [], filterGroupId: 'home' }); s.getState().setBulkModalOpen(true); });
  const creationBefore = await state();
  d = page.getByRole('dialog', { name: 'New Profile', exact: true });
  await d.getByRole('button', { name: 'Smart Jig / Customized Generation', exact: false }).click();
  await d.getByRole('button', { name: 'Continue', exact: true }).click();
  await d.getByLabel('Email quantity').fill('2'); await d.getByRole('button', { name: 'Continue', exact: true }).click();
  await d.getByLabel('Shipping first name action').selectOption('list'); await d.getByLabel('Load shipping first name list').selectOption('names');
  await d.getByLabel('Shipping last name action').selectOption('set'); await d.getByLabel('Shipping last name value').fill('Johnson');
  for (let i = 0; i < 3; i++) await d.getByRole('button', { name: 'Continue', exact: true }).click();
  await d.getByRole('button', { name: 'Review Settings', exact: true }).click();
  await d.getByRole('button', { name: /^Generate/ }).click();
  const preview = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await preview.waitFor();
  assert.equal(await preview.getByLabel('First name 1', { exact: true }).inputValue(), 'Michael'); assert.equal(await preview.getByLabel('Last name 2', { exact: true }).inputValue(), 'Johnson');
  await preview.getByLabel('First name 2', { exact: true }).fill('Anne'); await preview.getByRole('button', { name: /^Save All/ }).click(); await preview.waitFor({ state: 'hidden' });
  const created = (await state()).profiles.filter(p => !creationBefore.profiles.some(old => old.id === p.id)); assert.deepEqual(created.map(p => p.shippingName), ['Michael Johnson', 'Anne Johnson']);
  assert.equal(created[1].billingName, 'Alex Johnson', 'correcting shipping in Preview preserves the original payer'); passed++;
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed} name-control browser scenarios; no renderer errors.`);
} catch (error) { console.error('Renderer errors:', errors); console.error('Dialogs:', await page?.getByRole('dialog').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))); console.error('Flags:', await page?.evaluate(async () => { const s=(await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); return { selected:s.selectedProfileIds.length, bulk:s.bulkEditModalOpen, group:s.filterGroupId, tab:s.activeTab }; })); throw error; } finally { await browser?.close(); server.kill(); }
