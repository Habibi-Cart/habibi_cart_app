import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { _electron as electron } from 'playwright-core';

const testRoot = await mkdtemp(path.join(tmpdir(), 'habibi-generation-smoke-'));
const executablePath = path.resolve(process.argv[2] || 'release/Habibi Cart-win32-x64/Habibi Cart.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state);
const openGenerator = async page => {
  await page.getByRole('button', { name: '+ Add Multiple Profiles', exact: true }).click();
  await page.getByLabel('Profile quantity', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Continue with 10 profiles', exact: true }).click();
};
const uniqueCheckbox = (page, field) => page.getByRole('checkbox', { name: `${field}: Require unique`, exact: true });
const emailList = 'one@example.com\ntwo@example.com';

async function launch() {
  app = await electron.launch({ executablePath, args: [`--user-data-dir=${testRoot}`], env, timeout: 30000 });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('h1').waitFor();
  return page;
}

async function checkCustomPreferences(page) {
  assert.equal(await uniqueCheckbox(page, 'name').isChecked(), false);
  for (const field of ['email', 'phone', 'address']) assert.equal(await uniqueCheckbox(page, field).isChecked(), true);
  assert.equal(await page.getByRole('radio', { name: 'Paste Emails', exact: true }).isChecked(), true);
  assert.equal(await page.locator('textarea').inputValue(), emailList);
  assert.equal(await page.getByRole('checkbox', { name: 'email: Keep supplied value', exact: true }).isChecked(), false);
  assert.equal(await page.getByLabel('Base Street Address', { exact: true }).inputValue(), '456 Example Road');
  assert.equal(await page.getByLabel('Base address city', { exact: true }).inputValue(), 'Albany');
  assert.equal(await page.getByLabel('Base address ZIP', { exact: true }).inputValue(), '12207');
}

try {
  let page = await launch();
  await openGenerator(page);
  for (const field of ['name', 'email', 'phone', 'address']) assert.equal(await uniqueCheckbox(page, field).isChecked(), true);
  assert.equal(await page.getByRole('radio', { name: 'Random', exact: true }).isChecked(), true);
  assert.equal(await page.getByRole('radio', { name: 'Generate Random Sample', exact: true }).isChecked(), true);
  assert.equal(await page.getByLabel('Base Street Address', { exact: true }).inputValue(), '123 Fake Street');
  assert.equal(await page.getByLabel('Base address city', { exact: true }).inputValue(), 'New York');
  assert.equal(await page.getByLabel('Base address state', { exact: true }).inputValue(), 'NY');
  assert.equal(await page.getByLabel('Base address ZIP', { exact: true }).inputValue(), '10001');
  await page.screenshot({ path: 'release/generation-defaults.png' });
  console.log('PASS: all No repeats rules on, random names/email, and the New York sample address preloaded.');

  await uniqueCheckbox(page, 'name').uncheck();
  await page.getByRole('radio', { name: 'Paste Emails', exact: true }).check();
  await page.locator('textarea').fill(emailList);
  await page.getByRole('checkbox', { name: 'email: Keep supplied value', exact: true }).uncheck();
  await page.getByLabel('Base Street Address', { exact: true }).fill('456 Example Road');
  await page.getByLabel('Base address city', { exact: true }).fill('Albany');
  await page.getByLabel('Base address ZIP', { exact: true }).fill('12207');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openGenerator(page);
  await checkCustomPreferences(page);
  await app.close();
  app = null;
  page = await launch();
  await openGenerator(page);
  await checkCustomPreferences(page);
  console.log('PASS: changed No repeats rules, email mode/list, explicit unlocked value, and address persist on reopen and restart.');

  // Existing apartment identifiers provide enough distinct variants for a second page.
  await uniqueCheckbox(page, 'name').check();
  await page.getByRole('radio', { name: 'Generate Random Sample', exact: true }).check();
  await page.getByLabel('Base Street Address', { exact: true }).fill('123 Fake Street');
  await page.getByLabel('Base address city', { exact: true }).fill('New York');
  await page.getByLabel('Base address ZIP', { exact: true }).fill('10001');
  await page.getByLabel('Address type', { exact: true }).selectOption('apartment');
  await page.getByLabel('Base Unit / Line 2 (Optional)', { exact: true }).fill('Apt 1');
  await page.getByLabel('Profile quantity', { exact: true }).fill('51');
  await page.getByRole('button', { name: 'Preview (51)', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
  await dialog.getByRole('button', { name: 'Generate (51)', exact: true }).waitFor();
  assert.equal((await state(page)).profiles.length, 0, 'Preview must not save profiles');
  const firstEmail = await dialog.getByLabel('Email 1', { exact: true }).inputValue();
  const firstAddress = await dialog.getByLabel('Address line 1 1', { exact: true }).inputValue();
  await dialog.getByLabel('Keep result 1', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Keep all', exact: true }).click();
  assert.equal(await dialog.getByRole('checkbox', { name: /^Keep result/ }).count(), 50);
  assert.equal(await dialog.getByRole('checkbox', { name: /^Keep result/ }).evaluateAll(elements => elements.every(element => element.checked)), true);
  await dialog.getByLabel('Select row 2', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Regenerate selected addresses', exact: true }).click();
  await dialog.getByRole('button', { name: 'Regenerate unkept addresses', exact: true }).click();
  await dialog.getByRole('button', { name: 'Fix / Retry incomplete entries', exact: true }).click();
  assert.equal(await dialog.getByLabel('Email 1', { exact: true }).inputValue(), firstEmail);
  assert.equal(await dialog.getByLabel('Address line 1 1', { exact: true }).inputValue(), firstAddress);
  assert.equal(await dialog.getByLabel('Email 1', { exact: true }).isDisabled(), true);
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  assert.equal(await dialog.getByLabel('Keep result 51', { exact: true }).isChecked(), true);
  assert.equal(await dialog.getByLabel('Email 51', { exact: true }).isDisabled(), true);
  await dialog.getByRole('button', { name: 'Unkeep all', exact: true }).click();
  assert.equal(await dialog.getByLabel('Keep result 51', { exact: true }).isChecked(), false);
  await dialog.getByRole('button', { name: 'Previous', exact: true }).click();
  assert.equal(await dialog.getByLabel('Keep result 1', { exact: true }).isChecked(), false);
  assert.equal(await dialog.getByLabel('Email 1', { exact: true }).isDisabled(), false);
  await dialog.getByRole('button', { name: 'Keep all', exact: true }).click();
  await page.screenshot({ path: 'release/keep-all-preview.png' });
  await dialog.getByRole('button', { name: 'Generate (51)', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = (await state(page)).profiles;
  assert.equal(saved.length, 51);
  assert.ok(saved.every(profile => profile.keepGeneratedResult && profile.status === 'complete'));
  for (const field of ['shippingName', 'email', 'shippingPhone']) assert.equal(new Set(saved.map(profile => profile[field].toLowerCase())).size, 51);
  assert.ok(saved.every(profile => profile.billingAddress1 === profile.shippingAddress1));
  console.log('PASS: Keep all/Unkeep all cover every page, preserve fields during retries/regeneration, and save all 51 unique profiles.');

  await openGenerator(page);
  await page.getByRole('button', { name: '5', exact: true }).click();
  await page.getByRole('button', { name: 'Preview (5)', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
  await dialog.getByRole('button', { name: /keep \d+ in Incomplete$/, exact: false }).click();
  const summary = await dialog.getByText(/\d+ ready · \d+ Incomplete ·/).textContent();
  assert.match(summary, /[1-5] Incomplete/);
  await dialog.getByRole('button', { name: 'Keep all', exact: true }).click();
  assert.equal(await dialog.getByText(/\d+ ready · \d+ Incomplete ·/).textContent(), summary);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal((await state(page)).profiles.length, 51);
  assert.deepEqual(errors, []);
  console.log('PASS: Keep all preserves Incomplete status and cancellation leaves saved profiles untouched; no renderer errors.');
} finally {
  if (app) await app.close();
  const actual = await realpath(testRoot);
  if (path.dirname(actual) !== await realpath(tmpdir()) || !path.basename(actual).startsWith('habibi-generation-smoke-')) throw new Error('Invalid test cleanup directory');
  await rm(actual, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
