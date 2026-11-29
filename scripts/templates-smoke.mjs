import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { _electron as electron } from 'playwright-core';

const testRoot = await mkdtemp(path.join(tmpdir(), 'habibi-templates-smoke-'));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state);
async function download(page, button, filename, expectedFilename = filename) {
  const destination = path.join(testRoot, filename);
  await app.evaluate(({ session }, destination) => {
    globalThis.templateSmokeDownload = new Promise(resolve => {
      session.defaultSession.once('will-download', (_event, item) => {
        const filename = item.getFilename();
        item.setSavePath(destination);
        item.once('done', (_event, state) => resolve({ filename, state }));
      });
    });
  }, destination);
  await button.click();
  const item = await app.evaluate(() => globalThis.templateSmokeDownload);
  if (expectedFilename instanceof RegExp) assert.match(item.filename, expectedFilename);
  else assert.equal(item.filename, expectedFilename);
  assert.equal(item.state, 'completed');
  return readFile(destination, 'utf8');
}

try {
  app = await electron.launch({
    executablePath: path.resolve(process.argv[2] || 'release/Habibi Cart-win32-x64/Habibi Cart.exe'),
    args: [`--user-data-dir=${testRoot}`], env, timeout: 30000
  });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('h1').waitFor();
  await page.locator('nav').getByRole('button', { name: /^Templates/ }).click();
  assert.deepEqual(await page.locator('main h3').allTextContents(), ['Stellar', 'Shikari', 'AYCD']);
  assert.equal(await page.getByRole('button', { name: /Edit mappings for|Delete template/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /Download 28/ }).count(), 0);
  await mkdir('release', { recursive: true });
  await page.screenshot({ path: 'release/templates-standards.png' });

  for (const [id, filename] of [
    ['template-default-retail', 'stellar-template.csv'],
    ['template-shikari', 'shikari-template.csv'],
    ['template-aycd', 'aycd-template.json']
  ]) {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Template', exact: true });
    assert.equal(await dialog.getByLabel('Standard template', { exact: true }).locator('option').count(), 3);
    await dialog.getByLabel('Standard template', { exact: true }).selectOption(id);
    if (id === 'template-aycd') await page.screenshot({ path: 'release/templates-export-aycd.png' });
    const content = await download(page, dialog.getByRole('button', { name: 'Export Template', exact: true }), filename);
    if (filename.endsWith('.json')) {
      const [blank] = JSON.parse(content);
      assert.equal(blank.name, '');
      assert.equal(blank.shippingAddress.line3, '');
      assert.equal(blank.paymentDetails.cardNumber, '');
      assert.equal(blank.onlyCheckoutOnce, false);
    } else {
      const columns = filename.startsWith('stellar') ? 28 : 23;
      assert.equal(content.trim().split(',').length, columns);
      assert.equal(content.trim().split(/\r?\n/).length, 1);
    }
    await dialog.waitFor({ state: 'hidden' });
  }
  console.log('PASS: all three built-ins are protected and export native blank templates through the chooser.');

  // Existing libraries gain standards, preserve custom formats, and keep their active selection.
  const saved = await state(page);
  const shikari = saved.templates.find(template => template.name === 'Shikari');
  const stellar = saved.templates.find(template => template.name === 'Stellar');
  const custom = { ...stellar, id: 'custom', name: 'Custom CSV', isDefault: false, columns: ['Email'], mappings: { Email: 'email' } };
  const profile = {
    id: 'smoke-profile', profileName: 'Smoke Profile', groupId: 'group-personal',
    onlyOneCheckout: false, email: 'smoke@example.com', shippingFirstName: 'Test', shippingLastName: 'Person', shippingName: 'Test Person',
    shippingPhone: '2122346789', shippingAddress1: '123 Test Road', shippingAddress2: 'Apt 007A', shippingCity: 'Hartford',
    shippingState: 'Connecticut', shippingZip: '06143', shippingCountry: 'United States', billingSameAsShipping: true, createdAt: '', updatedAt: ''
  };
  await page.evaluate(({ shikari, stellar, custom, profile }) => {
    const stored = JSON.parse(localStorage.getItem('profileforge_storage'));
    stored.state.templates = [{ ...stellar, name: 'Old 28-Column Template' }, { ...shikari, id: 'old-shikari', isDefault: false }, custom];
    stored.state.activeTemplateId = 'old-shikari';
    stored.state.profiles = [profile];
    localStorage.setItem('profileforge_storage', JSON.stringify(stored));
  }, { shikari, stellar, custom, profile });
  await page.reload();
  await page.locator('h1').waitFor();
  await page.locator('nav').getByRole('button', { name: /^Templates/ }).click();
  assert.deepEqual(await page.locator('main h3').allTextContents(), ['Stellar', 'Shikari', 'AYCD', 'Custom CSV']);
  assert.equal((await state(page)).activeTemplateId, 'template-shikari');
  assert.equal(await page.getByRole('button', { name: /Edit mappings for/ }).count(), 1);
  assert.equal(await page.getByRole('button', { name: /Delete template/ }).count(), 1);
  await page.getByRole('heading', { name: 'AYCD', exact: true }).locator('../../../..').getByRole('button', { name: 'Set As Active Export', exact: true }).click();
  await page.locator('nav').getByRole('button', { name: 'Import / Export', exact: true }).click();
  assert.equal(await page.getByLabel('Output Format', { exact: true }).inputValue(), 'template-aycd');
  const preview = JSON.parse(await page.locator('pre').innerText());
  assert.equal(preview[0].shippingAddress.postCode, '06143');
  assert.equal(preview[0].name, 'Smoke Profile');
  assert.equal(preview[0].sameBillingAndShippingAddress, true);
  await page.screenshot({ path: 'release/templates-profile-export.png' });
  const content = await download(page, page.getByRole('button', { name: 'Download JSON File (1 profiles)', exact: true }), 'profiles.json', /\.json$/);
  assert.equal(JSON.parse(content)[0].shippingAddress.postCode, '06143');
  await page.locator('nav').getByRole('button', { name: /^Profiles/ }).click();
  assert.equal(await page.getByRole('button', { name: 'Export JSON', exact: true }).count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS: older libraries migrate, custom controls remain, and active AYCD produces native JSON profile exports.');
} finally {
  if (app) await app.close();
  const actual = await realpath(testRoot);
  if (path.dirname(actual) !== await realpath(tmpdir()) || !path.basename(actual).startsWith('habibi-templates-smoke-')) throw new Error('Invalid template smoke cleanup target');
  await rm(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
