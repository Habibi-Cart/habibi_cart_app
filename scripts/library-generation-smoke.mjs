import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const testRoot = await mkdtemp(path.join(tmpdir(), 'habibi-library-generation-smoke-'));
const executablePath = path.resolve(process.argv[2] || 'release/Habibi Cart-win32-x64/Habibi Cart.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let app;
let savedClipboard;
let lastClipboard;
const address = {
  id: 'original-address', label: 'Sample Home', firstName: 'Emily', lastName: 'Rivera',
  phone: '0123456789', address1: '123 Example Street', address2: 'Apt 007',
  city: 'Newark', state: 'NJ', zip: '01234', country: 'US',
  addressJigOptions: { addressType: 'apartment', additionalMode: 'fallback', threeLetterPrefix: true }
};
const lists = [
  { id: 'emails', name: 'Sample Emails', type: 'email', items: Array.from({ length: 12 }, (_, i) => `sample${i + 1}@example.com`), createdAt: '2026-01-01' },
  { id: 'phones', name: 'Sample Phones', type: 'phone', items: ['0123456789', '0012345678'], createdAt: '2026-01-01' },
  { id: 'names', name: 'Sample Names', type: 'name', items: ['Rivera, Emily', 'Alex Smith'], createdAt: '2026-01-01' }
];
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state);
const normalizeLines = text => text.replace(/\r\n/g, '\n');

try {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${testRoot}`], env, timeout: 30000 });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('h1').waitFor();
  savedClipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
  await page.evaluate(({ address, lists }) => {
    const stored = JSON.parse(localStorage.getItem('profileforge_storage')) || { version: 1, state: {} };
    stored.state.savedAddresses = [address];
    stored.state.savedLists = lists;
    localStorage.setItem('profileforge_storage', JSON.stringify(stored));
  }, { address, lists });
  await page.reload();
  await page.locator('nav').getByRole('button', { name: 'Saved Library', exact: true }).click();
  const originalAddress = page.getByRole('article', { name: 'Saved address Sample Home', exact: true });
  lastClipboard = 'Emily Rivera\n123 Example Street\nApt 007\nNewark NJ 01234\nUS\n0123456789';
  await originalAddress.getByRole('button', { name: 'Copy', exact: true }).click();
  await page.getByText('Copied address to clipboard.', { exact: true }).waitFor();
  assert.equal(normalizeLines(await app.evaluate(({ clipboard }) => clipboard.readText())), lastClipboard);

  await originalAddress.getByRole('button', { name: 'Duplicate', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Saved address', exact: true });
  assert.equal((await state(page)).savedAddresses.length, 1, 'Opening a copy must not save anything');
  assert.equal(await dialog.getByLabel('Saved address label').inputValue(), 'Sample Home (copy)');
  assert.equal(await dialog.getByLabel('Saved address zip').inputValue(), '01234');
  await dialog.getByRole('button', { name: 'Save Address', exact: true }).click();
  let library = await state(page);
  assert.deepEqual(library.savedAddresses.find(item => item.id === address.id), address);
  const duplicate = library.savedAddresses.find(item => item.id !== address.id);
  assert.deepEqual({ ...duplicate, id: address.id, label: address.label }, address);
  const duplicateAddress = page.getByRole('article', { name: 'Saved address Sample Home (copy)', exact: true });
  await duplicateAddress.getByRole('button', { name: 'Edit', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Saved address', exact: true });
  await dialog.getByLabel('Saved address address2').fill('Apt 008');
  await dialog.getByRole('button', { name: 'Save Address', exact: true }).click();
  library = await state(page);
  assert.equal(library.savedAddresses.find(item => item.id === duplicate.id).address2, 'Apt 008');
  assert.deepEqual(library.savedAddresses.find(item => item.id === address.id), address);
  await originalAddress.getByRole('button', { name: 'Duplicate', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Saved address', exact: true });
  assert.equal(await dialog.getByLabel('Saved address label').inputValue(), 'Sample Home (copy 2)');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal((await state(page)).savedAddresses.length, 2);
  await mkdir('release', { recursive: true });
  await page.screenshot({ path: 'release/saved-address-copy.png' });
  console.log('PASS: native address clipboard, ZIP/phone leading zeros, full independent copies, editing, unique copy names, and cancellation.');

  await page.getByRole('button', { name: /^Email & Phone Lists/ }).click();
  for (const list of lists) {
    const card = page.getByRole('article', { name: `Saved list ${list.name}`, exact: true });
    lastClipboard = list.items.join('\n');
    await card.getByRole('button', { name: 'Copy', exact: true }).click();
    await page.getByText(`Copied ${list.items.length} ${list.type} items to clipboard.`, { exact: true }).waitFor();
    assert.equal(normalizeLines(await app.evaluate(({ clipboard }) => clipboard.readText())), lastClipboard, 'Copy must include all items, including those beyond the preview');
    await card.getByRole('button', { name: 'Duplicate', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Saved list', exact: true });
    assert.equal(await dialog.getByLabel('Saved list name').inputValue(), `${list.name} (copy)`);
    assert.equal(await dialog.getByLabel('Saved list type').inputValue(), list.type);
    assert.equal(await dialog.getByLabel('Saved list items').inputValue(), list.items.join('\n'));
    await dialog.getByRole('button', { name: 'Save List', exact: true }).click();
    library = await state(page);
    assert.deepEqual(library.savedLists.find(item => item.id === list.id), list);
    const copy = library.savedLists.find(item => item.name === `${list.name} (copy)`);
    assert.notEqual(copy.id, list.id);
    assert.equal(copy.type, list.type);
    assert.deepEqual(copy.items, list.items);
  }
  await page.screenshot({ path: 'release/saved-list-copy.png' });
  await page.reload();
  library = await state(page);
  assert.equal(library.savedAddresses.length, 2);
  assert.equal(library.savedLists.length, 6);
  console.log('PASS: complete email/phone/name clipboard and duplicates, comma-containing names, independent IDs, and persisted library copies.');

  await page.locator('nav').getByRole('button', { name: /^Profiles/ }).click();
  const openGenerator = () => page.getByRole('button', { name: '+ Add Multiple Profiles', exact: true }).click();
  await openGenerator();
  dialog = page.getByRole('dialog', { name: 'How many profiles do you want?', exact: true });
  assert.equal(await dialog.getByLabel('Profile quantity', { exact: true }).inputValue(), '');
  assert.equal(await dialog.getByRole('button', { name: 'Continue', exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: /^Preview \(/ }).count(), 0);
  for (const invalid of ['0', '-1', '1.5', '1001']) {
    await dialog.getByLabel('Profile quantity', { exact: true }).fill(invalid);
    assert.equal(await dialog.getByRole('button', { name: 'Continue', exact: true }).isDisabled(), true);
  }
  await dialog.getByRole('button', { name: '5', exact: true }).click();
  assert.equal(await dialog.getByLabel('Profile quantity', { exact: true }).inputValue(), '5');
  assert.equal((await state(page)).profiles.length, 0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openGenerator();
  dialog = page.getByRole('dialog', { name: 'How many profiles do you want?', exact: true });
  assert.equal(await dialog.getByLabel('Profile quantity', { exact: true }).inputValue(), '', 'Every fresh opening must ask again');
  await page.screenshot({ path: 'release/profile-quantity-first.png' });
  await dialog.getByLabel('Profile quantity', { exact: true }).fill('2');
  await dialog.getByRole('button', { name: 'Continue with 2 profiles', exact: true }).click();
  let generator = page.getByRole('dialog', { name: 'Add Multiple Profiles', exact: true });
  await generator.getByPlaceholder('TARGET', { exact: true }).fill('MY-BATCH');
  await generator.getByRole('button', { name: 'Change count', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'How many profiles do you want?', exact: true });
  assert.equal(await dialog.getByLabel('Profile quantity', { exact: true }).inputValue(), '2');
  await dialog.getByLabel('Profile quantity', { exact: true }).fill('3');
  await dialog.getByRole('button', { name: 'Continue with 3 profiles', exact: true }).click();
  generator = page.getByRole('dialog', { name: 'Add Multiple Profiles', exact: true });
  assert.equal(await generator.getByPlaceholder('TARGET', { exact: true }).inputValue(), 'MY-BATCH');
  await generator.getByLabel('Profile quantity', { exact: true }).fill('2');
  for (const field of ['name', 'email', 'phone', 'address']) await generator.getByRole('checkbox', { name: `${field}: Require unique`, exact: true }).uncheck();
  await generator.locator('.flex-1.overflow-y-auto').evaluate(element => { element.scrollTop = element.scrollHeight; });
  const countBounds = await generator.getByText('Creating 2 profiles', { exact: true }).boundingBox();
  assert.ok(countBounds && countBounds.y >= 0 && countBounds.y + countBounds.height <= await page.evaluate(() => innerHeight), 'The count must stay visible when the form scrolls');
  await page.screenshot({ path: 'release/profile-count-visible.png' });
  await generator.getByRole('button', { name: 'Preview (2)', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
  await dialog.getByRole('button', { name: 'Generate (2)', exact: true }).waitFor();
  assert.equal((await state(page)).profiles.length, 0);
  await dialog.getByRole('button', { name: 'Generate (2)', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await state(page)).profiles.length, 2, 'Generate must save exactly the chosen count');
  await openGenerator();
  dialog = page.getByRole('dialog', { name: 'How many profiles do you want?', exact: true });
  assert.equal(await dialog.getByLabel('Profile quantity', { exact: true }).inputValue(), '');
  await dialog.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await state(page)).profiles.length, 2);
  assert.deepEqual(errors, []);
  console.log('PASS: mandatory blank count on every open, bounds validation, cancellation, preserved settings when changing count, visible count, preview without writes, and exactly two saved profiles.');
} finally {
  if (app) {
    if (savedClipboard !== undefined && normalizeLines(await app.evaluate(({ clipboard }) => clipboard.readText())) === lastClipboard) {
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), savedClipboard);
    }
    await app.close();
  }
  const actual = await realpath(testRoot);
  if (path.dirname(actual) !== await realpath(tmpdir()) || !path.basename(actual).startsWith('habibi-library-generation-smoke-')) throw new Error('Invalid smoke test cleanup directory');
  await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
