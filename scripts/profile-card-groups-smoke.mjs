import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:3467';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3467', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
let browser, page, passed = 0;
const errors = [];
const state = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: s.profiles, groups: s.groups, cards: s.cards, filterGroupId: s.filterGroupId };
});
async function seed() {
  await page.evaluate(async () => {
    const { useProfileStore: store } = await import('/src/store/useProfileStore.ts');
    const { createAddressJigConfiguration, generateConfiguredProfiles } = await import('/src/utils/profileCreation.ts');
    const { seededRandom } = await import('/src/utils/generationInputs.ts');
    const groups = ['home', 'second', 'third'].map(id => ({ id, name: id, color: '#7c3aed', createdAt: '' }));
    const cards = Array.from({ length: 20 }, (_, i) => ({ id: `vcc-${i + 1}`, nickname: `VCC ${i + 1}`, cardholderName: 'Jane Example', brand: i === 19 ? 'Mastercard' : 'Visa', last4: String(1000 + i), expirationMonth: '12', expirationYear: '2030', createdAt: '', billing: { address1: '500 Billing Road', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8455550199' } }));
    const addresses = ['A', 'B'].map((id, i) => ({ id, label: `Address ${id}`, firstName: 'John', lastName: 'Example', phone: '8455550101', address1: `${123 + i * 100} Main Street`, address2: 'Building B Floor A Room C Department 2 Apartment 320', city: 'Albany', state: 'NY', zip: '12207', country: 'US' }));
    const config = createAddressJigConfiguration('home', 41);
    config.addressJigs.addresses = addresses; config.addressJigs.perAddress = 10; config.quantity = 20; config.payment.mode = 'address';
    const waiting = generateConfiguredProfiles(config, groups, cards, [], seededRandom(41));
    globalThis.profileCardFixture = { waiting, groups, cards, addresses };
    store.setState({ profiles: waiting, groups, cards, savedAddresses: addresses, savedLists: [], history: [], preview: null, activeTab: 'profiles', filterGroupId: 'home', incompleteView: true, viewMode: 'table', selectedProfileIds: [], searchQuery: '', globalProfileSearch: '', filterStatus: 'all', groupEditor: null, bulkModalOpen: false, singleModalOpen: false, assignCardModalOpen: false, persistenceError: null });
  });
}
async function screenshot(name) { await page.screenshot({ path: `build/profile-workflow-review/${name}.png` }); }
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if (i === 99) throw new Error('Profile UI test server did not start.'); await new Promise(resolve => setTimeout(resolve, 100)); }
  await mkdir('build/profile-workflow-review', { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 }); await page.locator('main').waitFor(); await seed();

  // A real drag changes the saved array order without opening or changing a profile group.
  const before = await state();
  await page.getByRole('button', { name: 'Add Group', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Create Group', exact: true });
  await dialog.getByLabel('Group Name *', { exact: true }).fill('Newest');
  await dialog.getByRole('button', { name: 'Save Group', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  const newest = (await state()).groups[0].id;
  assert.equal(await page.locator('.hc-nav-groups [data-group-id]').first().getAttribute('data-group-id'), newest);
  await page.locator(`[data-group-id="${newest}"]`).dragTo(page.locator('[data-group-id="third"]'), { targetPosition: { x: 70, y: 32 } });
  assert.deepEqual((await state()).groups.map(g => g.id), ['home', 'second', 'third', newest]);
  await page.locator(`[data-group-id="${newest}"]`).press('Alt+ArrowUp');
  assert.deepEqual((await state()).groups.map(g => g.id), ['home', 'second', newest, 'third']);
  await page.locator(`[data-group-id="${newest}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to top', exact: true }).click();
  const reordered = (await state()).groups.map(g => g.id);
  assert.equal(reordered[0], newest); assert.deepEqual((await state()).profiles, before.profiles); assert.equal((await state()).filterGroupId, 'home');
  await page.reload(); await page.locator('main').waitFor(); assert.deepEqual((await state()).groups.map(g => g.id), reordered); passed++;

  // Search and usage filters retain selections outside the visible list, and Select shown is scoped.
  await seed();
  await page.getByRole('button', { name: 'Fill waiting profiles', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Fill waiting profiles', exact: true });
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('1019');
  await dialog.getByRole('checkbox', { name: 'Fill with VCC 20', exact: true }).check();
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('VCC 1');
  await dialog.getByRole('checkbox', { name: 'Fill with VCC 1', exact: true }).check();
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('no match');
  assert.equal(await dialog.getByRole('checkbox', { name: /^Fill with/ }).count(), 0);
  await dialog.getByText('2 cards selected', { exact: false }).waitFor();
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('1018');
  await dialog.getByRole('button', { name: 'Select shown', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Card usage filter', exact: true }).selectOption('unused');
  await screenshot('fill-waiting-light');
  await dialog.getByRole('button', { name: 'Fill 0 emails and 3 cards', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  let saved = await state();
  assert.equal(saved.profiles.filter(p => p.status === 'complete').length, 3);
  assert.deepEqual(saved.profiles.filter(p => p.cardId).map(p => p.cardId).sort(), ['vcc-1', 'vcc-19', 'vcc-20'].sort());
  assert.deepEqual(saved.cards, before.cards); passed++;

  // One-card and rotation assignment search use the same rules and preserve the selected card.
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore; s.setState({ selectedProfileIds: [s.getState().profiles.find(p => !p.cardId).id], assignCardModalOpen: true }); });
  dialog = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true });
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('1017');
  await dialog.getByLabel('Card to assign', { exact: true }).selectOption('vcc-18');
  await dialog.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('no match');
  assert.equal(await dialog.getByLabel('Card to assign', { exact: true }).inputValue(), 'vcc-18');
  await dialog.getByRole('button', { name: 'Assign to 1 Profile', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  assert.equal((await state()).profiles.filter(p => p.status === 'complete').length, 4); passed++;
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore; s.setState({ viewMode: 'card', incompleteView: true }); });
  const editor = page.getByRole('region', { name: 'Selected profile editor', exact: true });
  await editor.getByRole('tab', { name: 'Payment', exact: true }).click();
  await editor.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('1016');
  await editor.getByLabel('Saved payment card', { exact: true }).selectOption('vcc-17');
  await editor.getByRole('searchbox', { name: 'Search cards', exact: true }).fill('no match');
  assert.equal(await editor.getByLabel('Saved payment card', { exact: true }).inputValue(), 'vcc-17');
  await editor.getByRole('button', { name: 'Save Changes', exact: true }).click();
  await page.waitForFunction(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().profiles.some(p => p.cardId === 'vcc-17' && p.status === 'complete')); passed++;

  // Pick two disjoint sets through the actual wizard, not by injecting assignment metadata.
  await seed();
  await page.evaluate(async () => { const s = (await import('/src/store/useProfileStore.ts')).useProfileStore; s.setState({ profiles: [], incompleteView: false, viewMode: 'table', selectedProfileIds: [] }); s.getState().openAddressJigWizard(); });
  dialog = page.getByRole('dialog', { name: 'New Profile', exact: true });
  await dialog.getByLabel('Jig Address A', { exact: true }).check(); await dialog.getByLabel('Jig Address B', { exact: true }).check();
  await dialog.getByLabel('Jigs per address', { exact: true }).fill('10');
  await dialog.getByText('Per-address formatting counts', { exact: true }).click();
  await screenshot('address-capacity');
  for (let i = 0; i < 4; i++) await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Address-Specific Assignment', exact: false }).click();
  for (let index = 0; index < 2; index++) {
    const name = `Address ${index ? 'B' : 'A'}`;
    await dialog.getByRole('button', { name: `Select address ${name}`, exact: true }).click();
    for (let n = index * 10 + 1; n <= index * 10 + 10; n++) {
      await dialog.getByRole('searchbox', { name: `Search cards for ${name}`, exact: true }).fill(String(999 + n));
      await dialog.getByRole('checkbox', { name: `VCC ${n} for ${name}`, exact: true }).check();
    }
    await dialog.getByRole('searchbox', { name: `Search cards for ${name}`, exact: true }).fill('');
    await dialog.getByLabel(`Card coverage for ${name}`, { exact: true }).filter({ hasText: '10 of 10 profiles receive a card' }).waitFor();
  }
  await dialog.getByRole('button', { name: 'Show selected cards for Address B', exact: true }).click();
  assert.equal(await dialog.getByRole('checkbox', { name: /^VCC \d+ for Address B$/ }).count(), 10);
  for (let n = 11; n <= 20; n++) assert.equal(await dialog.getByRole('checkbox', { name: `VCC ${n} for Address B`, exact: true }).isChecked(), true);
  await dialog.getByRole('button', { name: 'Select address Address A', exact: true }).click();
  await dialog.getByRole('button', { name: 'Show selected cards for Address A', exact: true }).click();
  for (let n = 1; n <= 10; n++) assert.equal(await dialog.getByRole('checkbox', { name: `VCC ${n} for Address A`, exact: true }).isChecked(), true);
  await screenshot('address-cards-light');
  await page.setViewportSize({ width: 1280, height: 800 });
  await dialog.locator('[data-wizard-content]').evaluate(element => { element.scrollTop = 0; });
  await screenshot('address-cards-small');
  const footer = await dialog.locator('footer').boundingBox();
  const coverage = await dialog.getByLabel('Card coverage for Address A', { exact: true }).boundingBox();
  assert.ok(coverage.y + coverage.height <= footer.y, 'Card coverage must be visible above the footer on a short window.');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setTheme('dark'));
  await screenshot('address-cards-dark');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review Settings', exact: true }).click();
  await dialog.getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await dialog.waitFor();
  const expected = Array.from({ length: 20 }, (_, i) => `vcc-${i + 1}`);
  for (let n = 1; n <= 20; n++) assert.equal(await dialog.getByLabel(`Payment reference ${n}`, { exact: true }).inputValue(), expected[n - 1]);
  await dialog.getByLabel('Draft status counts', { exact: true }).waitFor();
  await screenshot('review-dark');
  await dialog.getByRole('button', { name: /^Save All/ }).click();
  if (await dialog.getByRole('button', { name: 'Save anyway', exact: true }).isVisible()) await dialog.getByRole('button', { name: 'Save anyway', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' }); saved = await state();
  assert.equal(saved.profiles.length, 20); assert.equal(saved.profiles.filter(p => p.status === 'complete').length, 20);
  assert.deepEqual(saved.profiles.filter(p => p.sourceAddressId === 'A').map(p => p.cardId), expected.slice(0, 10));
  assert.deepEqual(saved.profiles.filter(p => p.sourceAddressId === 'B').map(p => p.cardId), expected.slice(10)); passed++;
  await page.reload(); await page.locator('main').waitFor();
  assert.deepEqual((await state()).profiles, JSON.parse(JSON.stringify(saved.profiles))); passed++;
  assert.deepEqual(errors, []);
  console.log(`PASS: ${passed} profile group/card browser scenarios; 20 VCCs retained after save and reload; no renderer errors.`);
} catch (error) { console.error('Renderer errors:', errors); throw error; }
finally { await browser?.close(); server.kill(); }
