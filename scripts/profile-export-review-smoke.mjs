import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:3469';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3469', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, page, passed = 0;
const errors = [];
async function seed(status = 'complete', mapped = false, overlap = false) {
  await page.evaluate(async ({ status, mapped, overlap }) => {
    const { useProfileStore: store } = await import('/src/store/useProfileStore.ts');
    const { benchmarkProfiles, benchmarkCard, benchmarkGroup } = await import('/scripts/performance-fixture.mjs');
    const { preserveAddressReview } = await import('/src/utils/manualAddressCorrection.ts');
    const { bindPaymentCard } = await import('/src/utils/profileIdentity.ts');
    const rows = benchmarkProfiles(100).map((p, i) => ({ ...p, shippingAddress1: i < 10 ? '61 Example Street' : '900 Fixture Road', shippingAddress2: i > 1 && i < 10 ? `Room ${i}` : '', shippingAddressType: 'house', baseAddress: undefined, sourceAddressId: undefined, addressJigUnitId: undefined, addressRepresentation: undefined }));
    let before = { ...bindPaymentCard(rows[0], benchmarkCard), shippingAddress1: '61 Example Street', shippingAddress2: 'Level A', baseAddress: { address1: '61 Example Street', address2: 'Level A' }, sourceAddressId: 'source', addressJigPropertyType: 'house', addressJigUnitId: undefined };
    if (mapped) before.addressCardAssignment = { sourceAddressId: 'source', cardId: benchmarkCard.id, allowReuse: true };
    if (overlap) { before.addressVarianceRequired = true; rows[1].addressVarianceRequired = true; }
    rows[0] = { ...preserveAddressReview(before, { ...before, shippingAddress2: '' }), status };
    globalThis.exportReviewBefore = structuredClone(rows);
    store.setState({ profiles: rows, cards: [benchmarkCard], groups: [benchmarkGroup], savedAddresses: [], savedLists: [], preview: null, history: [], activeTab: 'profiles', filterGroupId: benchmarkGroup.id, incompleteView: false, viewMode: 'table', selectedProfileIds: [], searchQuery: '', globalProfileSearch: '', filterStatus: 'all', singleModalOpen: false, editingProfileId: null });
    (await import('/src/components/profiles/profileUiPreferences.ts')).useProfileUi.getState().save({ scope: 'all', searchField: 'all' });
  }, { status, mapped, overlap });
}
const report = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  const { reviewExport } = await import('/src/utils/transferReview.ts');
  return { profile: s.profiles[0], ready: reviewExport(s.profiles, true, s.cards).profiles.length };
});
const exportedCount = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  const { exportProfilesWithCards } = await import('/src/utils/cardCsv.ts');
  const { parseCsvFile } = await import('/src/utils/csvHandler.ts');
  const template = s.templates.find(t => t.name === 'Shikari');
  if (!template) throw new Error('Shikari template is missing.');
  return parseCsvFile(await exportProfilesWithCards(s.profiles, template, s.cards, undefined, s.groups, { allowCardReferences: true })).rows.length;
});
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Export-review UI server did not start.'); await new Promise(resolve => setTimeout(resolve, 100)); }
  await mkdir('build/profile-export-review', { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 }); await page.locator('main').waitFor();
  for (const status of ['complete', 'incomplete']) {
    await seed(status, false, true);
    assert.equal((await report()).ready, 99);
    const targetId = (await report()).profile.id;
    await page.evaluate(async id => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openEditProfile(id), targetId);
    const dialog = page.getByRole('dialog', { name: 'Edit Profile', exact: true }); await dialog.waitFor();
    let prompts = 0;
    const confirm = async question => { prompts++; await question.accept(); };
    page.on('dialog', confirm);
    await dialog.getByRole('button', { name: status === 'complete' ? 'Save Changes' : 'Save as Complete', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(async error => { console.error('Save result', { status, alerts: await dialog.getByRole('alert').allTextContents(), report: await report() }); throw error; });
    page.off('dialog', confirm); assert.equal(prompts, 1);
    assert.equal((await report()).ready, 100); assert.equal((await report()).profile.addressReview.state, 'confirmed'); assert.equal(await exportedCount(), 100);
    await page.reload(); await page.locator('main').waitFor(); assert.equal((await report()).ready, 100); assert.equal(await exportedCount(), 100); passed++;
  }
  // The Compact editor must offer an explicit review instead of saving the pending flag again.
  await seed('incomplete');
  await page.getByRole('button', { name: /^Incomplete\s+1$/ }).click();
  await page.getByRole('button', { name: 'Compact', exact: true }).click();
  let editor = page.getByRole('region', { name: 'Selected profile editor', exact: true });
  page.once('dialog', question => question.accept());
  await editor.getByRole('button', { name: 'Review and save address', exact: true }).click();
  await page.waitForFunction(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); return s.profiles[0].addressReview?.state === 'confirmed'; });
  assert.equal((await report()).ready, 100); passed++;

  await seed();
  const target = (await report()).profile;
  await page.evaluate(async id => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openEditProfile(id), target.id);
  let dialog = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
  await dialog.getByRole('button', { name: 'Restore approved address', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await report()).profile.shippingAddress2, 'Level A'); assert.equal((await report()).ready, 100); passed++;

  // Address scope returns all ten street matches and counts pending review separately.
  await seed();
  await page.getByRole('button', { name: /^Active\s+99$/ }).waitFor();
  await page.getByRole('button', { name: /^Incomplete\s+1$/ }).waitFor();
  await page.getByLabel('Search profiles by', { exact: true }).selectOption('shipping');
  await page.getByLabel('Filter profiles', { exact: true }).fill('61');
  assert.equal(await page.locator('.hc-table tbody tr').count(), 10);
  await page.getByRole('button', { name: 'Select All Shown (10)', exact: true }).click();
  await page.getByLabel('Search profiles by', { exact: true }).selectOption('email');
  assert.equal(await page.locator('.hc-table tbody tr').count(), 1);
  await page.getByLabel('Search profiles by', { exact: true }).selectOption('shipping');
  assert.equal(await page.locator('.hc-table tbody tr').count(), 10);
  await page.screenshot({ path: 'build/profile-export-review/address-search.png' });
  await page.reload(); await page.locator('main').waitFor();
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState(); s.setFilterGroupId(s.groups[0].id); s.setActiveTab('profiles'); });
  assert.equal(await page.getByLabel('Search profiles by', { exact: true }).inputValue(), 'shipping'); passed++;

  // A failed save remains readable after the user has scrolled to the address controls.
  await seed('complete', true);
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore; s.getState().openEditProfile(s.getState().profiles[0].id); });
  dialog = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
  await dialog.locator('.hc-editor-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
  page.once('dialog', question => question.accept());
  await dialog.getByRole('button', { name: 'Review and save address', exact: true }).click();
  await dialog.getByRole('alert').filter({ hasText: /association|address-specific/i }).waitFor();
  const alert = await dialog.getByRole('alert').boundingBox(), box = await dialog.boundingBox();
  assert.ok(alert.y >= box.y && alert.y + alert.height <= box.y + box.height, 'Save failure must be visible outside the scrolled form.');
  assert.equal((await report()).ready, 99); passed++;
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed} profile review/search scenarios; resolved fixtures export all 100 records and survive reload; unresolved associations remain visibly blocked.`);
} catch (error) { console.error('Renderer errors:', errors); await page?.screenshot({ path: 'build/profile-export-review/failure.png' }).catch(() => {}); throw error; }
finally { await browser?.close(); server.kill(); }
