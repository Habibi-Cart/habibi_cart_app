import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { benchmarkProfiles } from './performance-fixture.mjs';

const candidate = JSON.parse(await readFile('PHASE_1O_CANDIDATE.json', 'utf8'));
const provenance = JSON.parse(await readFile(path.join(candidate.candidateRoot, 'build-provenance.json'), 'utf8'));
const shared = provenance.sourceRenderer.find(f => /^assets\/jsx-runtime-.*\.js$/.test(f.path)).path;
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-release-acceptance-'));
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let app, page, passed = 0, runtime;
const errors = [];
const group = { id: 'home', name: 'Home', color: '#6366f1', createdAt: 'original' };
const cards = ['A', 'B'].map((id, index) => ({ id: `Card ${id}`, nickname: `Card ${id}`, brand: 'Visa', cardholderName: 'Jane Payer', last4: `000${index + 1}`, expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8455550199' } }));
const addresses = ['A', 'B'].map((id, index) => ({ id, label: `Address ${id}`, firstName: 'John', lastName: 'Smith', phone: '8455550100', address1: `${123 + index * 100} Main Street`, address2: `Apt ${100 + index * 100}`, city: 'Albany', state: 'NY', zip: '12207', country: 'US', cardAssignment: { cardId: `Card ${id}`, allowReuse: true } }));
const raw = () => page.evaluate(() => localStorage.getItem('profileforge_storage'));
const state = async () => JSON.parse(await raw()).state;
async function launch() {
  app = await electron.launch({ executablePath: path.resolve(candidate.candidateRoot, 'win-unpacked/Habibi Cart.exe'), args: [`--user-data-dir=${directory}`], env });
  runtime = await app.evaluate(({ app, BrowserWindow }) => ({ version: app.getVersion(), packaged: app.isPackaged, executable: app.getPath('exe'), appPath: app.getAppPath(), userData: app.getPath('userData'), chromium: process.versions.chrome, node: process.versions.node, security: { contextIsolation: BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().contextIsolation, nodeIntegration: BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().nodeIntegration, sandbox: BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().sandbox } }));
  assert.equal(runtime.version, candidate.version); assert.equal(runtime.packaged, true); assert.equal(runtime.userData, directory);
  assert.equal(path.resolve(runtime.executable), path.resolve(candidate.candidateRoot, 'win-unpacked/Habibi Cart.exe'));
  assert.deepEqual(runtime.security, { contextIsolation: true, nodeIntegration: false, sandbox: true });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message)); await page.locator('h1').waitFor();
}
async function seed(profiles) {
  await page.evaluate(({ profiles, group, cards, addresses }) => { const saved = JSON.parse(localStorage.getItem('profileforge_storage') || '{"state":{},"version":2}'); saved.state = { ...saved.state, profiles, groups: [group], cards, savedAddresses: addresses, savedLists: [], restoreRecovery: null, viewMode: 'table', filterGroupId: 'all' }; localStorage.setItem('profileforge_storage', JSON.stringify(saved)); }, { profiles, group, cards, addresses });
  await page.reload(); await page.locator('h1').waitFor();
}
const nav = name => page.locator('aside').getByRole('button', { name, exact: true }).click();
async function edit() { await page.getByRole('button', { name: 'Open group Home', exact: true }).click(); await page.getByRole('button', { name: /^Fictional billing edit(?:\s|$)/ }).click(); return page.getByRole('dialog', { name: 'Edit Profile', exact: true }); }
async function savePreview(dialog) { await dialog.getByRole('button', { name: /^Save All/ }).click(); const anyway = dialog.getByRole('button', { name: 'Save anyway', exact: true }); if (await anyway.isVisible()) await anyway.click(); }
try {
  await launch(); assert.equal(await page.evaluate(() => typeof window.require), 'undefined'); assert.equal(await page.getByRole('alert').count(), 0); passed++;
  await page.getByRole('button', { name: 'New Group', exact: true }).click(); await page.getByPlaceholder('e.g. Nike SNKRS, Shopify EU, Target Drop 1').fill('Fictional release acceptance'); await page.getByRole('button', { name: 'Save Group', exact: true }).click();
  await page.locator('main').getByText('Fictional release acceptance', { exact: true }).waitFor(); assert.ok((await state()).groups.some(g => g.name === 'Fictional release acceptance')); passed++;
  for (const origin of ['unified', 'legacy', 'imported']) {
    const p = benchmarkProfiles(1)[0]; p.profileName = 'Fictional billing edit'; p.groupId = group.id;
    for (const key of ['cardId', 'cardNickname', 'cardType', 'nameOnCard', 'cardNumberLast4', 'expirationMonth', 'expirationYear', 'cardReview']) delete p[key];
    if (origin === 'imported') delete p.coreIdentity; else p.coreIdentity.payment = {};
    if (origin !== 'unified') delete p.creationFlow;
    await seed([p]); let d = await edit(); await d.getByText('Billing Name', { exact: true }).locator('..').locator('input').fill('Jane Johnson'); await d.getByText('Billing Phone', { exact: true }).locator('..').locator('input').fill('8455550188');
    await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await d.waitFor({ state: 'hidden' }); let saved = (await state()).profiles[0]; assert.equal(saved.billingName, 'Jane Johnson'); assert.equal(saved.billingPhone.replace(/\D/g, ''), '8455550188'); assert.equal(saved.shippingName, 'John Smith');
    await page.getByRole('button', { name: /^Fictional billing edit(?:\s|$)/ }).click(); d = page.getByRole('dialog', { name: 'Edit Profile', exact: true }); await d.getByPlaceholder('(555) 555-5555', { exact: true }).first().fill('8455550177'); await d.getByRole('button', { name: 'Save Changes', exact: true }).click(); await d.waitFor({ state: 'hidden' }); saved = (await state()).profiles[0]; assert.equal(saved.billingName, 'Jane Johnson'); assert.equal(saved.billingPhone.replace(/\D/g, ''), '8455550188'); passed++;
  }
  const legacy = { ...benchmarkProfiles(3)[2], id: 'unfinished-legacy', profileName: 'Unfinished legacy', groupId: group.id, email: '', status: 'incomplete', waitingFor: ['email', 'card'], incompleteReasons: ['Fictional pending email/card'], customMetadata: { tag: 'preserve-me' } };
  delete legacy.cardId; delete legacy.creationFlow; await seed([legacy]); const beforeReopen = await raw(); await app.close(); app = undefined; await launch(); assert.equal(await raw(), beforeReopen, 'reopening must not automatically rewrite the reviewed version-2 library'); passed++;
  await nav('Saved Library'); await page.getByRole('button', { name: 'Jig Addresses', exact: true }).click(); let d = page.getByRole('dialog', { name: 'New Profile', exact: true });
  await d.getByLabel('Jig Address A', { exact: true }).check(); await d.getByLabel('Jig Address B', { exact: true }).check(); await d.getByLabel('Jigs per address', { exact: true }).fill('2');
  for (let step = 0; step < 4; step++) {
    const emails = d.getByRole('button', { name: 'Paste Emails', exact: false }); if (await emails.isVisible()) { await emails.click(); await d.getByLabel('Emails', { exact: true }).fill('release1@example.invalid\nrelease2@example.invalid\nrelease3@example.invalid\nrelease4@example.invalid'); }
    const names = d.getByLabel('Shipping first name action', { exact: true }); if (await names.isVisible()) { await names.selectOption('set'); await d.getByLabel('Shipping first name value', { exact: true }).fill('Michael'); }
    await d.getByRole('button', { name: 'Continue', exact: true }).click();
  }
  await d.getByRole('button', { name: 'Address-Specific Assignment', exact: false }).click(); assert.equal(await d.getByLabel('Card for Address A', { exact: true }).inputValue(), 'Card A'); assert.equal(await d.getByLabel('Card for Address B', { exact: true }).inputValue(), 'Card B');
  await d.getByRole('button', { name: 'Continue', exact: true }).click(); await d.getByRole('button', { name: 'Review Settings', exact: true }).click(); await d.getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  d = page.getByRole('dialog', { name: 'Generation Preview', exact: true }); await d.waitFor(); assert.equal(await d.getByLabel('Payment reference 1', { exact: true }).inputValue(), 'Card A'); assert.equal(await d.getByLabel('Payment reference 3', { exact: true }).inputValue(), 'Card B'); assert.equal(await d.getByLabel('First name 1', { exact: true }).inputValue(), 'Michael'); await d.getByLabel('First name 1', { exact: true }).fill('David'); passed++;
  // Mutate the actual packaged Card Vault store to simulate a concurrent edit, never source modules.
  await page.evaluate(async shared => { const module = await import('habibi://dashboard/' + shared); const store = Object.values(module).find(v => typeof v === 'function' && v.getState && v.persist); store.getState().updateCard('Card A', { expirationMonth: '11' }); }, shared);
  await savePreview(d); await d.getByText(/changed after review/).first().waitFor(); assert.equal((await state()).profiles.length, 1);
  for (const index of [1, 2]) await d.getByLabel(`Refresh linked card ${index}`, { exact: true }).click(); assert.equal(await d.getByLabel('First name 1', { exact: true }).inputValue(), 'David');
  await savePreview(d); await d.waitFor({ state: 'hidden' }); let saved = await state(); const generated = saved.profiles.filter(p => p.id !== legacy.id); assert.equal(generated.length, 4); assert.deepEqual(generated.map(p => p.cardId), ['Card A', 'Card A', 'Card B', 'Card B']);
  assert.ok(generated.every(p => p.billingName === 'Jane Payer' && p.billingPhone === '8455550199' && p.status === 'complete')); assert.ok(generated.slice(2).every(p => p.addressCardAssignment.sourceAddressId === p.sourceAddressId)); assert.equal(generated[0].shippingFirstName, 'David'); assert.deepEqual(saved.profiles.find(p => p.id === legacy.id), legacy); passed++;
  await page.getByRole('button', { name: 'Select All Shown (4)', exact: true }).click(); await page.getByRole('button', { name: 'Assign Card', exact: true }).click(); d = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true });
  const cardsBefore = (await state()).cards; await d.getByRole('button', { name: 'Address-Specific Assignment', exact: true }).click(); await d.getByLabel('Card for Address A', { exact: true }).selectOption('Card B'); await d.getByRole('button', { name: 'Review address assignments', exact: true }).click(); await d.getByRole('button', { name: 'Save reviewed assignments', exact: true }).click(); await d.waitFor({ state: 'hidden' });
  saved = await state(); assert.ok(saved.profiles.filter(p => p.id !== legacy.id).every(p => p.cardId === 'Card B')); assert.deepEqual(saved.cards, cardsBefore); assert.deepEqual(saved.profiles.find(p => p.id === legacy.id), legacy); passed++;
  assert.deepEqual(errors, []); await writeFile('PHASE_1O_RUNTIME.json', JSON.stringify({ candidateRoot: candidate.candidateRoot, scenariosPassed: passed, rendererErrors: errors, runtime }, null, 2));
  console.log(`PASS: ${passed} packaged release acceptance scenarios; version, security, explicit billing, fresh hydration, draft reopening, saved-address creation, independent names, stale Card Vault review and address-specific assignment verified.`);
} finally { await app?.close(); const resolved = await realpath(directory); if (path.dirname(resolved) !== await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-release-acceptance-')) throw Error('Unsafe release test cleanup'); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
