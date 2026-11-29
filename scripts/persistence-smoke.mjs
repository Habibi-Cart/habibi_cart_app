import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:3446';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3446', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, page, passed = 0;
const rendererErrors = [];
async function seed(quantity = 1) {
  await page.evaluate(async quantity => {
    globalThis.persistenceFault?.disable();
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { createAddressJigConfiguration, generateConfiguredProfiles } = await import('/src/utils/profileCreation.ts');
    const { seededRandom } = await import('/src/utils/generationInputs.ts');
    const group = { id: 'home', name: 'Home', color: '#fff', createdAt: 'original' };
    const card = { id: 'card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Payer', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8459999999' } };
    const address = { id: 'address', label: 'Fictional home', firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US', cardAssignment: { cardId: card.id, allowReuse: true } };
    const config = createAddressJigConfiguration(group.id, 7); config.quantity = quantity; config.addressJigs.addresses = [address]; config.addressJigs.perAddress = quantity; config.payment.mode = 'address';
    const rows = generateConfiguredProfiles(config, [group], [card], [], seededRandom(3));
    useProfileStore.setState({ profiles: rows, cards: [card], savedAddresses: [address], groups: [group], preview: null, history: [], restoreRecovery: null, activeTab: 'profiles', filterGroupId: 'home', incompleteView: false, searchQuery: '', filterStatus: 'all', selectedProfileIds: [], singleModalOpen: false, bulkEditModalOpen: false, bulkModalOpen: false, toastMessage: null, persistenceError: null });
  }, quantity);
}
const snapshot = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return JSON.stringify({ profiles: s.profiles, cards: s.cards, groups: s.groups, addresses: s.savedAddresses, history: s.history, preview: s.preview, recovery: s.restoreRecovery });
});
const disk = () => page.evaluate(() => localStorage.getItem('profileforge_storage'));
const state = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: s.profiles, cards: s.cards, history: s.history, toast: s.toastMessage, error: s.persistenceError };
});
async function fault(at = 1, name = 'QuotaExceededError') {
  await page.evaluate(({ at, name }) => {
    if (!globalThis.persistenceFault) {
      const write = Storage.prototype.setItem;
      const control = { count: 0, at: Infinity, name: 'QuotaExceededError', disable() { this.at = Infinity; } };
      Storage.prototype.setItem = function(key, value) {
        if (key === 'profileforge_storage' && ++control.count === control.at) throw new DOMException('Fictional storage write failure', control.name);
        return write.call(this, key, value);
      };
      globalThis.persistenceFault = control;
    }
    Object.assign(globalThis.persistenceFault, { count: 0, at, name });
  }, { at, name });
}
async function retryEnabled() {
  await page.evaluate(() => globalThis.persistenceFault.disable());
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
}
async function openSingle() {
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); s.openEditProfile(s.profiles[0].id); });
  const d = page.getByRole('dialog', { name: 'Edit Profile', exact: true }); await d.waitFor(); return d;
}
async function previewSave(d) {
  await d.getByRole('button', { name: /^Save All/ }).click();
  const anyway = d.getByRole('button', { name: 'Save anyway', exact: true }); if (await anyway.isVisible()) await anyway.click();
}
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Persistence test server did not start.'); await new Promise(r => setTimeout(r, 100)); }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000); page.on('pageerror', e => rendererErrors.push(e.message));
  await page.goto(origin); await page.locator('main').waitFor();

  for (const errorName of ['QuotaExceededError', 'SecurityError']) {
    await seed(); let d = await openSingle(); await d.getByPlaceholder('John', { exact: true }).fill('Michael');
    const before = await snapshot(), durable = await disk(); await fault(1, errorName);
    await d.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: /previous saved data is intact/ }).first().waitFor();
    assert.deepEqual(await snapshot(), before); assert.equal(await disk(), durable); assert.equal(await d.getByPlaceholder('John', { exact: true }).inputValue(), 'Michael'); assert.equal((await state()).toast, null); passed++;
    // Browser reload models reopening after the failed write; it must load the accepted version.
    await page.reload(); await page.locator('main').waitFor(); assert.equal((await state()).profiles[0].shippingFirstName, 'John'); passed++;
    d = await openSingle(); await d.getByPlaceholder('John', { exact: true }).fill('Michael'); await fault(1, errorName); await d.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await page.getByRole('button', { name: 'Dismiss', exact: true }).waitFor(); await retryEnabled(); await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await d.waitFor({ state: 'hidden' });
    const accepted = JSON.parse(JSON.stringify((await state()).profiles)); assert.equal(accepted[0].shippingFirstName, 'Michael'); assert.equal(accepted[0].billingPhone, '8459999999'); assert.equal((await state()).history.length, 1);
    await page.reload(); await page.locator('main').waitFor(); assert.deepEqual((await state()).profiles, accepted); passed++;
  }

  await seed(2); await page.evaluate(async () => { const store = (await import('/src/store/useProfileStore.ts')).useProfileStore; store.setState({ selectedProfileIds: store.getState().profiles.map(p => p.id), bulkEditModalOpen: true }); });
  let d = page.getByRole('dialog', { name: 'Bulk Edit Profiles', exact: true }); await d.getByLabel('Phone', { exact: true }).fill('8452222222');
  let before = await snapshot(), durable = await disk(); await fault(); await d.getByRole('button', { name: 'Apply to 2 profiles', exact: true }).click();
  await d.getByRole('alert').filter({ hasText: /Unable to save/ }).waitFor(); assert.equal(await snapshot(), before); assert.equal(await disk(), durable);
  await retryEnabled(); await d.getByRole('button', { name: 'Apply to 2 profiles', exact: true }).click(); await d.waitFor({ state: 'hidden' }); assert.ok((await state()).profiles.every(p => p.shippingPhone === '8452222222' && p.billingPhone === '8459999999')); passed++;

  await seed(); await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); s.stagePreview(s.profiles, 'home', 'edit', false); });
  d = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await d.getByLabel('First name 1', { exact: true }).fill('Michael'); before = await snapshot(); durable = await disk();
  await fault(); await previewSave(d); await d.getByRole('alert').filter({ hasText: /Unable to save/ }).waitFor(); assert.equal(await snapshot(), before); assert.equal(await disk(), durable);
  await retryEnabled(); await previewSave(d); await d.waitFor({ state: 'hidden' }); assert.equal((await state()).profiles[0].shippingFirstName, 'Michael'); assert.equal((await state()).history.length, 1); passed++;

  await seed(); const backup = await page.evaluate(async () => { const b = JSON.parse((await import('/src/store/useProfileStore.ts')).useProfileStore.getState().exportAllDataJson()); b.profiles[0].profileName = 'Reviewed fictional restore'; return JSON.stringify(b); });
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('settings'));
  await page.getByRole('heading', { name: 'Profile Library Backup', exact: true }).waitFor();
  await page.getByText(/Email connections, proxies, order history, and appearance settings are outside this backup/).waitFor();
  const backupInput = page.locator('input[type=file][accept=".json"]');
  const selectBackup = (name, contents) => backupInput.setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(contents) });
  d = page.getByRole('dialog', { name: 'Review backup restore', exact: true });
  before = await snapshot(); durable = await disk();
  for (const [name, contents, error] of [
    ['wrong-backup.json', '{}', /profile library backup/],
    ['empty-backup.json', '', /backup file is empty/]
  ]) {
    await selectBackup('fictional-backup.json', backup); await d.waitFor();
    await selectBackup(name, contents);
    await page.getByRole('alert').filter({ hasText: error }).waitFor();
    assert.equal(await d.isVisible(), false, 'The previous backup cannot be confirmed after a rejected selection.');
    assert.equal(await snapshot(), before); assert.equal(await disk(), durable);
  }
  passed++;
  await selectBackup('fictional-backup.json', backup); await d.waitFor();
  await d.getByText(/re-enter encrypted card details after restoring on another device or system account/).waitFor();
  await fault(); await d.getByRole('button', { name: 'Confirm Restore', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /Backup restoration failed/ }).waitFor(); assert.equal(await snapshot(), before); assert.equal(await disk(), durable); assert.equal(await d.isVisible(), true); assert.equal((await state()).toast, null); passed++;
  await retryEnabled(); await d.getByRole('button', { name: 'Confirm Restore', exact: true }).click(); await d.waitFor({ state: 'hidden' }); assert.equal((await state()).profiles[0].profileName, 'Reviewed fictional restore'); assert.equal((await state()).toast, 'Backup restored successfully!'); passed++;
  before = await snapshot(); durable = await disk(); await fault(); await page.getByRole('button', { name: 'Recover profile library from before last restore', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /Recovery could not be saved/ }).waitFor(); assert.equal(await snapshot(), before); assert.equal(await disk(), durable); assert.equal((await state()).toast, null);
  await retryEnabled(); await page.getByRole('button', { name: 'Recover profile library from before last restore', exact: true }).click(); assert.equal((await state()).profiles[0].profileName, 'Home1'); passed++;

  await seed(); const original = await snapshot(); await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('settings'));
  await fault(); page.once('dialog', dialog => dialog.accept()); await page.getByRole('button', { name: 'Reset Library', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /Unable to save the reset/ }).waitFor(); assert.equal(await snapshot(), original); assert.equal((await state()).toast, null); passed++;

  await seed(); d = await openSingle(); await fault(2); await d.getByPlaceholder('John', { exact: true }).fill('Michael');
  await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => globalThis.persistenceFault.count), 1);
  d = await openSingle(); await d.getByPlaceholder('Smith', { exact: true }).fill('Johnson'); before = await snapshot(); durable = await disk();
  await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await page.getByRole('button', { name: 'Dismiss', exact: true }).waitFor();
  assert.equal(await snapshot(), before); assert.equal(await disk(), durable); assert.equal((await state()).profiles[0].shippingFirstName, 'Michael'); assert.equal((await state()).history.length, 1); passed++;

  await seed(); await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('vault'));
  await page.getByRole('button', { name: 'Import', exact: true }).click(); d = page.getByRole('dialog', { name: 'Import Cards', exact: true });
  const csv = 'Nickname,Cardholder Name,Card Type,Card Number,Exp Month,Exp Year\nFictional import A,Jane Import A,Visa,0001,12,2030\nFictional import B,Jane Import B,Visa,0002,12,2030';
  await d.getByLabel('Import Cards file', { exact: true }).setInputFiles({ name: 'fictional-references.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await d.getByRole('button', { name: 'Import 2 cards', exact: true }).waitFor(); before = await snapshot(); durable = await disk(); await fault();
  await d.getByRole('button', { name: 'Import 2 cards', exact: true }).click(); await d.getByRole('alert').filter({ hasText: /Import could not be saved/ }).waitFor();
  assert.equal(await snapshot(), before); assert.equal(await disk(), durable); assert.equal((await state()).toast, null);
  await retryEnabled(); await d.getByRole('button', { name: 'Import 2 cards', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  assert.equal((await state()).cards.length, 3); assert.equal(new Set((await state()).cards.map(c => c.id)).size, 3); passed++;

  await seed();
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { useProfileUi } = await import('/src/components/profiles/profileUiPreferences.ts');
    const { profiles, groups } = useProfileStore.getState();
    useProfileStore.setState({
      profiles: [...profiles, { ...profiles[0], id: 'other-profile', groupId: 'other', profileName: 'Other draft', email: 'other@example.test', status: 'incomplete' }],
      groups: [...groups, { id: 'other', name: 'Other', color: '#123456', createdAt: 'original' }],
      viewMode: 'table'
    });
    const preferences = useProfileUi.getState();
    preferences.save({ layout: { ...preferences.layout, visible: preferences.layout.visible.filter(column => column !== 'group') } });
  });
  await page.setViewportSize({ width: 1024, height: 700 });
  const topSearch = page.getByRole('textbox', { name: 'Search profiles', exact: true });
  const localSearch = page.getByRole('textbox', { name: 'Filter profiles', exact: true });
  const groupFilter = page.getByLabel('Filter group', { exact: true });
  const statusFilter = page.getByLabel('Filter validation status', { exact: true });
  await localSearch.fill('other@example.test');
  await statusFilter.selectOption('valid');
  await page.getByText('No profiles found', { exact: true }).waitFor();
  durable = await disk();
  await page.keyboard.press('Control+k');
  assert.ok(await topSearch.evaluate(input => input === document.activeElement));
  await topSearch.fill('  OTHER@EXAMPLE.TEST  ');
  const otherRow = page.locator('main tbody tr').filter({ hasText: 'Other draft' });
  await otherRow.locator('[data-profile-column=group]').getByText('Other', { exact: true }).waitFor();
  await otherRow.locator('[data-profile-column=status]').getByText('Incomplete', { exact: true }).waitFor();
  assert.equal(await disk(), durable, 'Global search is transient.');
  await page.getByRole('button', { name: 'Compact', exact: true }).click();
  await page.getByRole('button', { name: 'Review profile Other draft', exact: true }).getByText('Other', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Detailed', exact: true }).click();
  await topSearch.press('Escape');
  assert.equal(await groupFilter.inputValue(), 'home');
  assert.equal(await statusFilter.inputValue(), 'valid');
  assert.equal(await localSearch.inputValue(), 'other@example.test');
  assert.equal(await page.getByRole('columnheader', { name: 'Group', exact: true }).count(), 0);
  await topSearch.fill('Other draft');
  await page.getByRole('navigation', { name: 'Settings', exact: true }).getByRole('button', { name: 'Settings & Backup', exact: true }).click();
  assert.equal(await topSearch.inputValue(), '');
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: /^Home\s/ }).click();
  assert.equal(await groupFilter.inputValue(), 'home');
  assert.equal(await statusFilter.inputValue(), 'valid');
  assert.equal(await localSearch.inputValue(), 'other@example.test');
  passed++;

  // Fresh renderer with an unreadable stored library: defaults must not overwrite it.
  await seed(); const expectedProfiles = JSON.parse(JSON.stringify((await state()).profiles)); durable = await disk();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', e => rendererErrors.push(e.message));
  await page.addInitScript(durable => {
    localStorage.setItem('profileforge_storage', durable);
    const read = Storage.prototype.getItem; globalThis.auditNativeRead = read; globalThis.auditReadBlocked = true;
    Storage.prototype.getItem = function(key) { if (key === 'profileforge_storage' && globalThis.auditReadBlocked) throw new DOMException('Fictional blocked storage', 'SecurityError'); return read.call(this, key); };
  }, durable);
  await page.goto(origin); await page.getByRole('button', { name: 'Reload saved data', exact: true }).waitFor();
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('settings'));
  await page.getByRole('button', { name: 'Download Profile Library Backup (.JSON)', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /Unable to prepare the backup/ }).waitFor(); assert.equal((await state()).toast, null);
  await page.evaluate(async () => { try { (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().addGroup('Must not overwrite', '#fff'); } catch {} });
  assert.equal(await page.evaluate(() => globalThis.auditNativeRead.call(localStorage, 'profileforge_storage')), durable);
  await page.evaluate(() => { globalThis.auditReadBlocked = false; }); await page.getByRole('button', { name: 'Reload saved data', exact: true }).click();
  await page.getByRole('button', { name: 'Reload saved data', exact: true }).waitFor({ state: 'hidden' });
  assert.deepEqual((await state()).profiles, expectedProfiles); assert.equal((await state()).error, null); passed++;

  assert.deepEqual(rendererErrors, []);
  console.log(`PASS: ${passed} persistence browser scenarios; no renderer errors.`);
} finally { await browser?.close(); server.kill(); }
