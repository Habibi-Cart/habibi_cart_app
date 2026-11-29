import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { createAddressJigConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation.ts';
import { seededRandom } from '../src/utils/generationInputs.ts';

// Current production build under the installed Electron runtime; never the user's data directory.
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-persistence-'));
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let app, page, passed = 0;
const rendererErrors = [];
const group = { id: 'home', name: 'Home', color: '#fff', createdAt: 'original' };
const card = { id: 'card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Payer', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8459999999' } };
const address = { id: 'address', label: 'Fictional home', firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US', cardAssignment: { cardId: card.id, allowReuse: true } };
const config = createAddressJigConfiguration(group.id, 7); config.quantity = 1; config.addressJigs.addresses = [address]; config.addressJigs.perAddress = 1; config.payment.mode = 'address';
const rows = generateConfiguredProfiles(config, [group], [card], [], seededRandom(3));
const raw = () => page.evaluate(() => localStorage.getItem('profileforge_storage'));
const saved = async () => JSON.parse(await raw()).state;
async function launch() {
  app = await electron.launch({ executablePath: path.resolve(process.env.HABIBI_TEST_EXE || 'node_modules/electron/dist/electron.exe'), args: [...(process.env.HABIBI_TEST_EXE ? [] : ['.']), `--user-data-dir=${directory}`], env, timeout: 30000 });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', e => rendererErrors.push(e.message)); await page.locator('h1').waitFor();
}
async function reopen() { await app.close(); app = undefined; await launch(); }
async function edit() {
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: /^Groups / }).click();
  await page.getByRole('button', { name: 'Open group Home', exact: true }).click();
  await page.locator('tbody').getByRole('button', { name: /^Home1(?:\s|$)/ }).click();
  const d = page.getByRole('dialog', { name: 'Edit Profile', exact: true }); await d.waitFor(); return d;
}
async function block(name = 'QuotaExceededError') {
  await page.evaluate(name => {
    globalThis.persistenceOriginalWrite ??= Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) { if (key === 'profileforge_storage') throw new DOMException('Fictional persistence failure', name); return globalThis.persistenceOriginalWrite.call(this, key, value); };
  }, name);
}
async function unblock() {
  await page.evaluate(() => { Storage.prototype.setItem = globalThis.persistenceOriginalWrite; });
  const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true }); if (await dismiss.isVisible()) await dismiss.click();
}
async function settings() { await page.locator('aside').getByRole('button', { name: 'Settings & Backup', exact: true }).click(); }
async function reviewBackup(backup) {
  await page.locator('input[type=file][accept=".json"]').setInputFiles({ name: 'fictional-recovery-backup.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
  const d = page.getByRole('dialog', { name: 'Review backup restore', exact: true }); await d.waitFor(); return d;
}
try {
  await launch();
  await page.evaluate(({ rows, group, card, address }) => {
    const value = JSON.parse(localStorage.getItem('profileforge_storage') || '{"state":{},"version":2}');
    value.state = { ...value.state, profiles: rows, groups: [group], cards: [card], savedAddresses: [address], savedLists: [], restoreRecovery: null };
    localStorage.setItem('profileforge_storage', JSON.stringify(value));
  }, { rows, group, card, address });
  await page.reload(); await page.locator('h1').waitFor();
  const original = await saved();
  let d = await edit(); const originalRaw = await raw(); await d.getByPlaceholder('John', { exact: true }).fill('Michael'); await block();
  await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await page.getByRole('button', { name: 'Dismiss', exact: true }).waitFor();
  assert.equal(await raw(), originalRaw); assert.equal(await d.getByPlaceholder('John', { exact: true }).inputValue(), 'Michael');
  await reopen(); assert.deepEqual((await saved()).profiles, original.profiles); passed++;

  d = await edit(); await d.getByPlaceholder('John', { exact: true }).fill('Michael'); await block('SecurityError');
  await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await page.getByRole('button', { name: 'Dismiss', exact: true }).waitFor();
  await unblock(); await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  const accepted = await saved(); assert.equal(accepted.profiles[0].shippingFirstName, 'Michael'); assert.equal(accepted.profiles[0].billingPhone, '8459999999');
  assert.equal(accepted.profiles[0].id, original.profiles[0].id); assert.deepEqual(accepted.profiles[0].cardReview, original.profiles[0].cardReview); assert.deepEqual(accepted.profiles[0].addressCardAssignment, original.profiles[0].addressCardAssignment); assert.deepEqual(accepted.cards, original.cards);
  await reopen(); assert.deepEqual((await saved()).profiles, accepted.profiles); passed++;

  const backup = { ...accepted, appName: 'Habibi J1Gs', version: '1.0.0', profiles: accepted.profiles.map(p => ({ ...p, profileName: 'Reviewed fictional restore' })) };
  const backupText = JSON.stringify(backup); await settings(); d = await reviewBackup(backupText); const beforeRestore = await raw(); await block();
  await d.getByRole('button', { name: 'Confirm Restore', exact: true }).click(); await page.getByRole('alert').filter({ hasText: /Backup restoration failed/ }).waitFor();
  assert.equal(await raw(), beforeRestore); assert.equal(await d.isVisible(), true); assert.equal(await page.getByText('Backup restored successfully!', { exact: true }).count(), 0);
  await reopen(); assert.deepEqual((await saved()).profiles, accepted.profiles); passed++;

  await settings(); d = await reviewBackup(backupText); await d.getByRole('button', { name: 'Confirm Restore', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  assert.equal((await saved()).profiles[0].profileName, 'Reviewed fictional restore'); const restored = await saved();
  await reopen(); assert.deepEqual((await saved()).profiles, restored.profiles); assert.deepEqual((await saved()).cards, original.cards); passed++;

  await settings(); const beforeRecovery = await raw(); await block();
  await page.getByRole('button', { name: 'Recover profile library from before last restore', exact: true }).click(); await page.getByRole('alert').filter({ hasText: /Recovery could not be saved/ }).waitFor(); assert.equal(await raw(), beforeRecovery);
  await unblock(); await page.getByRole('button', { name: 'Recover profile library from before last restore', exact: true }).click();
  await reopen(); assert.deepEqual((await saved()).profiles, accepted.profiles); assert.equal((await saved()).restoreRecovery, null); passed++;
  assert.deepEqual(rendererErrors, []);
  console.log(`PASS: ${passed} isolated Electron persistence/restart scenarios; no renderer errors.`);
} finally {
  await app?.close();
  const resolved = await realpath(directory);
  if (path.dirname(resolved) !== await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-persistence-')) throw new Error('Unsafe isolated profile cleanup target');
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
