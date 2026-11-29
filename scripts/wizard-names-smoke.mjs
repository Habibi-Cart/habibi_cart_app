import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';

const origin = 'http://127.0.0.1:3450';
const desktop = process.argv.includes('--desktop');
const userData = desktop ? await mkdtemp(path.join(tmpdir(), 'habibi-wizard-names-')) : null;
const server = desktop ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3450', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, app, page, passed = 0;
const errors = [];
const wizard = () => page.getByRole('dialog', { name: 'New Profile', exact: true });
const preview = () => page.getByRole('dialog', { name: 'Generation Preview', exact: true });
const action = (d, key) => d.getByLabel(`Shipping ${key} name action`, { exact: true });
const next = d => d.getByRole('button', { name: 'Continue', exact: true }).click();
const state = () => page.evaluate(async () => {
  const s = (globalThis.wizardNamesTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState();
  return { profiles: s.profiles, cards: s.cards, preview: s.preview?.profiles };
});
async function seed(quantity = 2) {
  await page.evaluate(async () => {
    const store = (globalThis.wizardNamesTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore);
    store.setState({ profiles: [], groups: [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: '' }], cards: [{ id: 'sandbox', nickname: 'Fictional reference', brand: 'Visa', last4: '0001', cardholderName: 'Jane Doe', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: '8455550199', address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } }], savedAddresses: [], savedLists: [{ id: 'names', type: 'name', name: 'Saved first names', items: ['Michael', 'Alex'], createdAt: '' }], preview: null, history: [], activeTab: 'profiles', filterGroupId: 'home', bulkModalOpen: false, singleModalOpen: false, bulkEditModalOpen: false, selectedProfileIds: [], incompleteView: false, filterStatus: 'all', searchQuery: '' });
  });
  await wizard().waitFor({ state: 'hidden' });
  await page.evaluate(async () => (globalThis.wizardNamesTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState().setBulkModalOpen(true));
  const d = wizard(); await d.getByRole('button', { name: 'Smart Jig / Customized Generation', exact: false }).click(); await next(d);
  await d.getByLabel('Email quantity', { exact: true }).fill(String(quantity)); await next(d); return d;
}
async function setChoice(d, key, mode) {
  await action(d, key).selectOption(mode);
  if (mode === 'set') await d.getByLabel(`Shipping ${key} name value`, { exact: true }).fill(key === 'first' ? 'Pablo' : 'Johnson');
  if (mode === 'list') await d.getByLabel(`Shipping ${key} name list`, { exact: true }).fill(key === 'first' ? 'Michael\nAlex' : 'Smith\nJones');
}
async function setMethods(d, first, last=first) { for(const [part,method] of [['First',first],['Last',last]]) { const select=d.getByLabel(part+' name generation method',{exact:true});if(await select.count())await select.selectOption(method==='Random Names'?'random':'smart'); } }
async function generate(d, savedAddress = false) {
  await next(d); if (!savedAddress) await next(d);
  await d.getByRole('button', { name: 'Use Saved Cards', exact: false }).click(); await d.getByLabel('Use Fictional reference', { exact: true }).check();
  await next(d); await d.getByRole('button', { name: 'Use Card Billing', exact: false }).click();
  await d.getByRole('button', { name: 'Review Settings', exact: true }).click();
  await d.getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  if (savedAddress && await d.getByRole('button', { name: 'Rotate the cards', exact: false }).isVisible()) { await d.getByRole('button', { name: 'Rotate the cards', exact: false }).click(); await d.getByRole('button', { name: /^Generate \d+ profiles$/ }).click(); }
  await preview().waitFor(); return preview();
}
async function save(d, incomplete = false) {
  await d.getByRole('button', { name: incomplete ? 'Save all as Incomplete' : /^Save All/, exact: incomplete }).click();
  const anyway = d.getByRole('button', { name: 'Save anyway', exact: true }); if (await anyway.isVisible()) await anyway.click();
  await d.waitFor({ state: 'hidden' });
}
try {
  if (desktop) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: path.resolve('node_modules/electron/dist/electron.exe'), args: ['.', `--user-data-dir=${userData}`], env });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData);
    page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 1000 }); await page.locator('main').waitFor();
    const shared = (await readdir('dist/assets')).find(file => /^jsx-runtime-.*\.js$/.test(file));
    await page.evaluate(async shared => { const module = await import('habibi://dashboard/assets/' + shared); globalThis.wizardNamesTestStore = Object.values(module).find(v => typeof v === 'function' && v.getState && v.persist); if (!globalThis.wizardNamesTestStore) throw Error('Production store export not found.'); }, shared);
  } else {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Wizard name server not ready.'); await new Promise(r => setTimeout(r, 100)); }
    browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); await page.goto(origin);
  }
  page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message)); await page.locator('main').waitFor();
  for (const firstMethod of ['Random Names', 'Smart Name Variations']) for (const lastMethod of ['Random Names', 'Smart Name Variations']) for (const first of ['keep', 'generate', 'set', 'list']) for (const last of ['keep', 'generate', 'set', 'list']) {
    let d = await seed(); const cards = (await state()).cards;
    // Establish original reference names, then prove changing methods cannot replace Keep.
    await setMethods(d,'Smart Name Variations');
    await d.getByLabel('Reference first name', { exact: true }).fill('Daniel'); await d.getByLabel('Reference last name', { exact: true }).fill('Hamilton');
    await setChoice(d, 'first', first); await setChoice(d, 'last', last);
    const any = first === 'generate' || last === 'generate';
    if (any) await setMethods(d,firstMethod,lastMethod);
    for(const [part,mode] of [['First',first],['Last',last]])assert.equal(await d.getByRole('region',{name:part+' name generation controls',exact:true}).count(),mode==='generate'?1:0);
    assert.equal(await d.getByLabel('Gender preference', { exact: true }).count(), first === 'generate' ? 1 : 0);
    for (const [key, mode] of [['first', first], ['last', last]]) {
      assert.equal(await d.getByLabel(`Shipping ${key} name value`, { exact: true }).count(), mode === 'set' ? 1 : 0);
      assert.equal(await d.getByLabel(`Shipping ${key} name list`, { exact: true }).count(), mode === 'list' ? 1 : 0);
      assert.equal(await d.getByLabel(`Reference ${key} name`, { exact: true }).count(), (key==='first'?firstMethod:lastMethod) === 'Smart Name Variations' && mode === 'generate' ? 1 : 0);
    }
    await d.getByRole('button', { name: 'Back', exact: true }).click(); await next(d);
    assert.equal(await action(d, 'first').inputValue(), first); assert.equal(await action(d, 'last').inputValue(), last);
    await next(d); await d.getByRole('button', { name: 'Back', exact: true }).click();
    d = await generate(d); assert.equal((await state()).profiles.length, 0);
    const proposed = (await state()).preview;
    proposed.forEach((p, i) => {
      for (const [mode, field, original, fixed, list] of [[first, 'shippingFirstName', 'Daniel', 'Pablo', ['Michael', 'Alex']], [last, 'shippingLastName', 'Hamilton', 'Johnson', ['Smith', 'Jones']]]) if (mode !== 'generate') assert.equal(p[field], mode === 'keep' ? original : mode === 'set' ? fixed : list[i]);
      assert.equal(p.billingName, 'Jane Doe'); assert.equal(p.billingPhone, '8455550199'); assert.equal(p.cardId, 'sandbox');
    });
    await save(d); const saved = await state(); assert.equal(saved.profiles.length, 2); assert.deepEqual(saved.cards, cards); assert.ok(saved.profiles.every(p => p.status === 'complete' && p.billingName === 'Jane Doe')); passed++;
  }
  for (const quantity of [1, 10, 50]) {
    const d = await seed(quantity); await setChoice(d, 'first', 'set');
    assert.equal(await d.getByLabel('Gender preference').count(), 0);
    if (quantity === 10) await page.screenshot({ path: desktop ? 'PHASE_2A_NAMES_DESKTOP.png' : 'PHASE_2A_NAMES.png' });
    const p = await generate(d); assert.equal((await state()).preview.length, quantity);
    assert.ok((await state()).preview.every(row => row.shippingFirstName === 'Pablo'));
    await p.getByLabel('First name 1', { exact: true }).fill('David');
    await save(p); const saved = await state(); assert.equal(saved.profiles.length, quantity); assert.equal(saved.profiles[0].shippingFirstName, 'David'); assert.ok(saved.profiles.every(row => row.billingName === 'Jane Doe' && row.billingPhone === '8455550199' && row.cardId === 'sandbox')); passed++;
  }
  let d = await seed(); await setChoice(d, 'first', 'set'); await d.getByLabel('Shipping first name value', { exact: true }).fill(''); await setChoice(d, 'last', 'list');
  await next(d); await d.getByRole('alert').filter({ hasText: /must contain letters/ }).waitFor();
  await d.getByLabel('Shipping first name value', { exact: true }).fill('Pablo'); await d.getByLabel('Shipping last name list', { exact: true }).fill('Smith');
  await next(d); await d.getByRole('alert').filter({ hasText: /never repeated/ }).waitFor();
  await d.getByLabel('Shipping last name list', { exact: true }).fill('Smith\n123'); await next(d); await d.getByRole('alert').filter({ hasText: /entry 2.*invalid/ }).waitFor();
  assert.equal((await state()).profiles.length, 0); passed++;
  await d.getByLabel('Shipping last name list', { exact: true }).fill('Smith\nJones'); await action(d, 'first').selectOption('list'); await d.getByLabel('Load shipping first name list', { exact: true }).selectOption('names');
  await next(d); await d.getByRole('button', { name: 'Back', exact: true }).click(); assert.equal(await d.getByLabel('Shipping first name list', { exact: true }).inputValue(), 'Michael\nAlex');
  const listed = await generate(d); assert.deepEqual((await state()).preview.map(p => p.shippingName), ['Michael Smith', 'Alex Jones']); await listed.getByLabel('First name 2', { exact: true }).fill('Anne'); await save(listed); assert.equal((await state()).profiles[1].shippingName, 'Anne Jones'); passed++;
  d = await seed(50); await setChoice(d, 'first', 'set'); await setMethods(d,'Smart Name Variations'); await d.getByLabel('Reference last name', { exact: true }).fill('Q'); await next(d);
  await d.getByRole('alert').filter({ hasText: /Not enough generated names|supported last-name choices.*exhausted/ }).waitFor(); assert.equal((await state()).profiles.length, 0); passed++;
  d = await seed(); await setChoice(d, 'first', 'keep'); await setChoice(d, 'last', 'keep'); await d.getByText(/No original first name/).waitFor();
  const unfinished = await generate(d); assert.ok((await state()).preview.every(p => !p.shippingFirstName && !p.shippingLastName && p.status === 'incomplete'));
  await save(unfinished, true); assert.ok((await state()).profiles.every(p => p.status === 'incomplete' && p.incompleteReasons.length && p.billingName === 'Jane Doe')); passed++;
  for (const generatedSavedFirst of [false, true]) {
  await seed();
  await page.evaluate(async () => { const store = (globalThis.wizardNamesTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore); store.setState({ bulkModalOpen: false, savedAddresses: ['John', 'Maria'].map((firstName, i) => ({ id: `source-${i}`, label: `Source ${i}`, firstName, lastName: i ? 'Jones' : 'Smith', phone: '8455550100', address1: `${123+i} Main Street`, address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' })) }); });
  await wizard().waitFor({ state: 'hidden' });
  await page.evaluate(async () => (globalThis.wizardNamesTestStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState().openAddressJigWizard());
  d = wizard(); await d.getByLabel('Jig Source 0', { exact: true }).check(); await d.getByLabel('Jig Source 1', { exact: true }).check(); await d.getByLabel('Jigs per address', { exact: true }).fill(generatedSavedFirst ? '2' : '1');
  await next(d); await next(d); await next(d);
  assert.equal(await action(d, 'first').inputValue(), 'keep'); await action(d, generatedSavedFirst ? 'first' : 'last').selectOption('generate');
  await setMethods(d,'Smart Name Variations');
  if (generatedSavedFirst) {
    await next(d); await d.getByRole('button', { name: 'Back', exact: true }).click();
    assert.equal(await d.getByLabel('First name generation method',{exact:true}).inputValue(),'smart');
  }
  assert.equal(await d.getByLabel('Gender preference',{exact:true}).count(), generatedSavedFirst?1:0);
  assert.equal(await d.getByLabel('Reference first name',{exact:true}).count(), generatedSavedFirst?1:0);
  assert.equal(await d.getByLabel(`Reference ${generatedSavedFirst?'first':'last'} name`,{exact:true}).inputValue(),'');
  const addressed = await generate(d, true);
  if (generatedSavedFirst) { const rows = (await state()).preview; assert.deepEqual(rows.map(p => p.shippingLastName), ['Smith', 'Smith', 'Jones', 'Jones']); assert.equal(rows[0].shippingFirstName, 'John'); assert.equal(rows[2].shippingFirstName, 'Maria'); }
  else assert.deepEqual((await state()).preview.map(p => p.shippingFirstName), ['John', 'Maria']);
  await save(addressed); assert.deepEqual((await state()).profiles.map(p => p.sourceAddressId), generatedSavedFirst ? ['source-0', 'source-0', 'source-1', 'source-1'] : ['source-0', 'source-1']); passed++;
  }
  assert.deepEqual(errors, []); console.log(`PASS: ${passed} Phase 2A wizard ${desktop ? 'production Electron' : 'browser'} scenarios; all component combinations, navigation, validation, Preview, save and billing/card preservation; no renderer errors.`);
} finally {
  await app?.close(); await browser?.close(); server?.kill();
  if (userData) { const resolved = await realpath(userData); assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-wizard-names-')); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
