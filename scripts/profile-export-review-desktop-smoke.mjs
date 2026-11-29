import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { benchmarkProfiles, benchmarkCard, benchmarkGroup } from './performance-fixture.mjs';
import { preserveAddressReview } from '../src/utils/manualAddressCorrection.ts';
import { parseCsvFile } from '../src/utils/csvHandler.ts';

const directory = await mkdtemp(path.join(tmpdir(), 'habibi-export-review-'));
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
const rows = benchmarkProfiles(100).map((p, i) => ({ ...p, shippingAddress1: i < 10 ? '61 Example Street' : '900 Fixture Road', shippingAddress2: i > 1 && i < 10 ? `Room ${i}` : '', shippingAddressType: 'house', baseAddress: undefined, addressJigUnitId: undefined }));
const before = { ...rows[0], shippingAddress2: 'Level A', baseAddress: { address1: '61 Example Street', address2: 'Level A' }, sourceAddressId: 'source', addressJigPropertyType: 'house', addressVarianceRequired: true };
rows[0] = preserveAddressReview(before, { ...before, shippingAddress2: '' }); rows[1].addressVarianceRequired = true;
const state = async () => JSON.parse(await page.evaluate(() => localStorage.getItem('profileforge_storage'))).state;
async function launch() {
  app = await electron.launch({ executablePath: path.resolve(process.env.HABIBI_TEST_EXE || 'node_modules/electron/dist/electron.exe'), args: [...(process.env.HABIBI_TEST_EXE ? [] : ['.']), '--user-data-dir=' + directory], env, timeout: 30000 });
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', question => question.accept());
  await page.locator('main').waitFor();
}
async function exportCsv(name) {
  await page.locator('aside').getByRole('button', { name: 'Import & Export', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Export to bot', exact: true }).getByRole('radio', { name: /Shikari/ }).click();
  await page.getByLabel('Export group', { exact: true }).selectOption(benchmarkGroup.id);
  await page.getByText(/100 profiles ready for/).waitFor();
  const destination = path.join(directory, name);
  await app.evaluate(({ session }, destination) => {
    globalThis.reviewDownload = new Promise(resolve => session.defaultSession.once('will-download', (_event, item) => { item.setSavePath(destination); item.once('done', (_event, status) => resolve(status)); }));
  }, destination);
  await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.reviewDownload), 'completed');
  const csv = await readFile(destination, 'utf8'); assert.equal(parseCsvFile(csv).rows.length, 100);
}
try {
  await mkdir('build/profile-export-review', { recursive: true }); await launch();
  await page.evaluate(({ rows, card, group }) => {
    const value = JSON.parse(localStorage.getItem('profileforge_storage') || '{"state":{},"version":2}');
    value.state = { ...value.state, profiles: rows, cards: [card], groups: [group], savedAddresses: [], savedLists: [], viewMode: 'table', selectedProfileIds: [], searchQuery: '', globalProfileSearch: '', filterStatus: 'all' };
    localStorage.setItem('profileforge_storage', JSON.stringify(value));
    localStorage.setItem('habibi-cart-profiles-ui-v1', JSON.stringify({ scope: 'all', allProfilesOpen: false, searchField: 'all' }));
  }, { rows, card: benchmarkCard, group: benchmarkGroup });
  await page.reload(); await page.locator('main').waitFor();
  await page.locator('aside').getByRole('button', { name: /^Benchmark\s+100$/ }).click();
  await page.getByRole('button', { name: /^Active\s+99$/ }).waitFor();
  await page.getByRole('button', { name: /^Incomplete\s+1$/ }).click();
  await page.getByTitle('Edit profile', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
  await dialog.getByRole('button', { name: 'Review and save address', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = await state(); assert.equal(saved.profiles[0].addressReview.state, 'confirmed'); assert.equal(saved.profiles[0].status, 'complete');
  await exportCsv('before-restart.csv');
  await app.close(); app = undefined; await launch();
  assert.deepEqual((await state()).profiles, saved.profiles);
  await page.locator('aside').getByRole('button', { name: /^Benchmark\s+100$/ }).click();
  await page.getByRole('button', { name: /^All\s+100$/ }).click();
  await page.getByLabel('Search profiles by', { exact: true }).selectOption('shipping');
  await page.getByLabel('Filter profiles', { exact: true }).fill('61');
  assert.equal(await page.locator('.hc-table tbody tr').count(), 10);
  await exportCsv('after-restart.csv');
  assert.deepEqual(errors, []);
  console.log('PASS: packaged desktop resolves the generated-address collision, exports a real 100-row Shikari CSV before and after restart, preserves saved profiles, and finds all ten street matches.');
} catch (error) { console.error('Native errors:', errors, 'Alerts:', await page?.getByRole('alert').allTextContents()); await page?.screenshot({ path: 'build/profile-export-review/native-failure.png' }).catch(() => {}); throw error; }
finally {
  await app?.close(); const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-export-review-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
