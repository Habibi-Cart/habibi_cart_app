import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';

const desktopMode = process.argv.includes('--desktop');
const origin = 'http://127.0.0.1:3427';
const output = process.env.HABIBI_TEST_ARTIFACTS || `build/ui-review/${desktopMode ? 'desktop' : 'unified'}`;
const errors = [];
const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
const isolatedData = desktopMode ? await mkdtemp(path.join(tmpdir(), 'habibi-unified-smoke-')) : null;
let server, browser, desktop, page;
const primary = {
  id: 'primary', profileName: 'Primary', groupId: 'home', onlyOneCheckout: true, email: 'owner@example.com',
  shippingFirstName: 'Daniel', shippingLastName: 'Hatab', shippingName: 'Daniel Hatab', shippingPhone: '2125550123',
  shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 2B', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US',
  shippingAddressType: 'apartment', billingSameAsShipping: true, createdAt: 'original', updatedAt: 'original'
};
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state);
const nav = name => page.locator('aside').getByRole('button', { name: new RegExp(`^${name}(?:\\s|$)`) }).click();
const preview = () => page.getByRole('dialog', { name: 'Generation Preview', exact: true });
const wizard = () => page.getByRole('dialog', { name: 'New Profile', exact: true });
const drafts = () => preview().getByRole('row', { name: /^Draft \d+$/ });
const draft = n => preview().getByRole('row', { name: `Draft ${n}`, exact: true });
async function screenshot(name) {
  await page.mouse.move(1, 1);
  await page.locator('[role="dialog"]').evaluateAll(async dialogs => { await Promise.all(dialogs.flatMap(dialog => dialog.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})))); });
  await page.screenshot({ path: `${output}/${name}.png` });
}
async function openGroup(name = 'Home') {
  await nav('Groups');
  await page.getByRole('button', { name: `Open group ${name}`, exact: true }).click();
  await page.getByRole('combobox', { name: 'Filter group', exact: true }).waitFor();
}
async function chooseMethod(name) {
  await wizard().getByRole('button', { name, exact: false }).click();
  await wizard().getByRole('heading', { name: 'Choose a generation method', exact: true }).waitFor();
  assert.equal(await wizard().getByLabel('Profile quantity', { exact: true }).count(), 0);
  assert.equal(await wizard().getByRole('button', { name, exact: false }).getAttribute('aria-pressed'), 'true');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
}
async function createRandom(quantity) {
  await page.getByRole('button', { name: 'New Profile', exact: true }).click();
  assert.equal(await wizard().getByLabel('Profile quantity', { exact: true }).count(), 0);
  await chooseMethod('Random Generate');
  await wizard().getByLabel('Profile quantity', { exact: true }).fill(String(quantity));
  if (quantity === 10) { await darkSurfaces('random quantity'); await screenshot('random-quantity-dark'); }
  await wizard().getByRole('button', { name: 'Generate', exact: true }).click();
  assert.equal((await state()).profiles.length, savedCount);
  await wizard().getByRole('heading', { name: 'Create all-random profiles?', exact: true }).waitFor();
  assert.equal(await wizard().getByRole('button', { name: 'Review Settings', exact: true }).count(), 0);
  assert.equal(await preview().count(), 0);
  if (quantity === 10) { await darkSurfaces('random confirmation'); await screenshot('random-confirmation-dark'); }
  // Two clicks before React rerenders must still create only one batch.
  await wizard().getByRole('button', { name: 'Proceed', exact: true }).evaluate(button => { button.click(); button.click(); });
  await wizard().waitFor({ state: 'hidden' });
  assert.equal(await preview().count(), 0);
  savedCount += quantity;
  assert.equal((await state()).profiles.length, savedCount);
  assert.ok((await state()).profiles.filter(p => p.id !== 'primary' && p.profileName !== 'Home1').every(p => !p.cardId && p.email.endsWith('@example.invalid') && p.unverifiedFields.includes('address')));
}
async function darkSurfaces(label) {
  const bright = await page.evaluate(() => [...document.querySelectorAll('main *, aside *, [role="dialog"] *')].flatMap(el => {
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    if (!el.checkVisibility() || r.width < 80 || r.height < 20 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return [];
    const match = style.backgroundColor.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
    return match && match.slice(1, 4).every(n => +n > 190) && (!match[4] || +match[4] > .75) ? [el.tagName + ': ' + el.textContent?.slice(0, 60)] : [];
  }));
  assert.deepEqual(bright, [], `${label} has bright surfaces in dark mode`);
}
function captureErrors() { page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000); }
async function launchDesktop() {
  desktop = await electron.launch({ executablePath: path.resolve(process.env.HABIBI_TEST_EXE || 'node_modules/electron/dist/electron.exe'), args: [...(process.env.HABIBI_TEST_EXE ? [] : ['.']), `--user-data-dir=${isolatedData}`], env: environment, timeout: 30000 });
  page = await desktop.firstWindow(); captureErrors();
  await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: /^Groups / }).click();
  await page.getByRole('heading', { name: 'Groups', exact: true }).waitFor();
}
let savedCount = 1;
try {
  await mkdir(output, { recursive: true });
  if (desktopMode) await launchDesktop();
  else {
    server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3427', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(origin)).ok) break; } catch {}
      if (i === 99) throw new Error('UI test server did not start.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); captureErrors(); await page.goto(origin);
    await page.getByRole('region', { name: 'Dashboard workspace', exact: true }).waitFor();
    await nav('Groups');
  }
  await page.getByRole('heading', { name: 'Groups', exact: true }).waitFor();
  // Light is the default theme; the dark-surface checks below opt into dark.
  assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), false);
  assert.equal(await page.getByRole('button', { name: 'Open group Personal', exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'New Profile', exact: true }).count(), 0);
  assert.equal(await page.getByTitle('Delete group and its profiles', { exact: true }).count(), 0);
  await page.evaluate(primary => {
    localStorage.setItem('habibi-theme', 'dark');
    localStorage.setItem('profileforge_storage', JSON.stringify({ version: 1, state: {
      profiles: [{ ...primary, cvv: 'legacy-code' }], groups: [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: 'original' }, { id: 'other', name: 'Other', color: '#22c55e', createdAt: 'original' }],
      filterGroupId: 'home', cards: [], savedAddresses: [], savedLists: []
    } }));
  }, primary);
  await page.reload();
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: /^Groups / }).click();
  await page.getByRole('button', { name: 'Open group Home', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Batch Generator', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Single Profile', exact: true }).count(), 0);
  assert.equal((await state()).profiles[0].cvv, undefined);
  assert.equal((await state()).profiles[0].id, 'primary');
  await darkSurfaces('group cards'); await screenshot('groups-dark');
  await page.getByRole('button', { name: 'New Group', exact: true }).click();
  let groupEditor = page.getByRole('dialog', { name: 'Create Group', exact: true });
  await groupEditor.getByPlaceholder('e.g. Nike SNKRS, Shopify EU, Target Drop 1').fill('Temporary');
  await groupEditor.getByRole('button', { name: 'Save Group', exact: true }).click();
  await page.getByRole('group', { name: 'Group Temporary', exact: true }).getByTitle('Edit group', { exact: true }).click();
  groupEditor = page.getByRole('dialog', { name: 'Edit Group', exact: true });
  await groupEditor.getByPlaceholder('e.g. Nike SNKRS, Shopify EU, Target Drop 1').fill('Renamed');
  await groupEditor.getByRole('button', { name: 'Save Group', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('group', { name: 'Group Renamed', exact: true }).getByTitle('Delete group and its profiles', { exact: true }).click();
  assert.equal((await state()).groups.length, 2); assert.equal((await state()).profiles[0].id, 'primary');
  for (const [label, heading] of [['Card Vault', 'Card Vault'], ['Bot Templates', 'Bot Templates'], ['Import & Export', 'Import & Export'], ['Saved Library', 'Saved Library'], ['Settings & Backup', 'Application Settings']]) {
    await nav(label);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    await darkSurfaces(label);
  }
  assert.equal(await page.locator('aside').getByRole('button', { name: 'Quality Reviewer', exact: true }).count(), 0);
  await openGroup();
  assert.equal(await page.getByRole('button', { name: 'New Profile', exact: true }).count(), 1);
  await page.getByRole('button', { name: 'New Profile', exact: true }).click();
  assert.equal(await wizard().getByLabel('Profile quantity', { exact: true }).count(), 0);
  await chooseMethod('Random Generate');
  await wizard().getByLabel('Profile quantity', { exact: true }).fill('51');
  await wizard().getByRole('button', { name: 'Generate', exact: true }).click();
  await wizard().getByRole('alert').filter({ hasText: '50' }).waitFor();
  await wizard().getByLabel('Profile quantity', { exact: true }).fill('3');
  await wizard().getByRole('button', { name: 'Generate', exact: true }).click();
  await wizard().getByRole('heading', { name: 'Create all-random profiles?', exact: true }).waitFor();
  assert.equal((await state()).profiles.length, savedCount);
  await wizard().getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await wizard().getByLabel('Profile quantity', { exact: true }).inputValue(), '3');
  await wizard().getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await wizard().getByLabel('Profile quantity', { exact: true }).count(), 0);
  await chooseMethod('Smart Jig / Customized Generation');
  await wizard().getByRole('button', { name: 'Paste Emails', exact: false }).click();
  await wizard().getByLabel('Emails', { exact: true }).fill('one@example.com\nONE@example.com');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  await wizard().getByRole('alert').filter({ hasText: 'duplicate' }).waitFor();
  await wizard().getByLabel('Emails', { exact: true }).fill(' one@example.com \ntwo@example.com\nthree@example.com');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  await wizard().getByLabel('Shipping first name action', { exact: true }).selectOption('generate');
  await wizard().getByLabel('Shipping last name action', { exact: true }).selectOption('generate');
  await wizard().getByLabel('First name generation method', { exact: true }).selectOption('smart');
  await wizard().getByLabel('Last name generation method', { exact: true }).selectOption('smart');
  for (const [reference, expected] of [['Danny', 'Daniel'], ['Patricia', 'Patty'], ['Patty', 'Patricia']]) {
    await wizard().getByLabel('Reference first name', { exact: true }).fill(reference);
    assert.match(await wizard().getByText(/supported first-name candidates/).textContent(), new RegExp(expected));
  }
  await wizard().getByLabel('Reference first name', { exact: true }).fill('Daniel');
  await wizard().getByLabel('Reference last name', { exact: true }).fill('Hatab');
  await wizard().getByRole('button', { name: 'Back', exact: true }).click();
  assert.match(await wizard().getByLabel('Emails', { exact: true }).inputValue(), /three@example.com/);
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  assert.equal(await wizard().getByLabel('Reference first name', { exact: true }).inputValue(), 'Daniel');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  await wizard().getByRole('button', { name: 'Custom Shipping', exact: false }).click();
  for (const [field, value] of [['Street address', '123 North Main Street'], ['Apartment / unit', 'Apt 007A'], ['City', 'Albany'], ['Postal code', '01234'], ['Phone', '9732345678']]) await wizard().getByLabel(`Shipping ${field}`, { exact: true }).fill(value);
  await wizard().getByLabel('Shipping State', { exact: true }).selectOption('NJ');
  assert.equal(await wizard().getByLabel('Shipping State', { exact: true }).inputValue(), 'NJ');
  await wizard().getByLabel('Shipping State', { exact: true }).selectOption('NY');
  assert.equal(await wizard().getByLabel('Shipping Phone', { exact: true }).inputValue(), '(973) 234-5678');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  await wizard().getByRole('button', { name: 'Use Saved Cards', exact: false }).click();
  await wizard().getByText('No cards saved yet. Choose Enter a New Card, or add cards in Card Vault.', { exact: true }).waitFor();
  assert.equal(await wizard().getByRole('checkbox', { name: /^Use / }).count(), 0);
  // Cancelling a new card falls back to Assign Later.
  await wizard().getByRole('button', { name: 'Enter a New Card', exact: false }).click();
  await wizard().getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await wizard().getByRole('button', { name: 'Assign Later', exact: false }).getAttribute('aria-pressed'), 'true');
  assert.equal(await wizard().getByLabel('New card cardholder name', { exact: true }).count(), 0);
  await wizard().getByRole('button', { name: 'Enter a New Card', exact: false }).click();
  await wizard().getByRole('button', { name: 'Save card & use it', exact: true }).click();
  await wizard().getByRole('alert').filter({ hasText: 'Enter the cardholder name.' }).waitFor();
  assert.equal((await state()).cards.length, 0);
  await wizard().getByLabel('New card cardholder name', { exact: true }).fill('Daniel Hatab');
  await wizard().getByLabel('New card nickname', { exact: true }).fill('Saved Visa');
  // Only the last 4 digits, so this card is a reference; the export checks at the end rely on that.
  await wizard().getByLabel('Card Number', { exact: true }).fill('4242');
  await wizard().getByLabel('Billing address for this card', { exact: true }).uncheck();
  await wizard().getByRole('button', { name: 'Save card & use it', exact: true }).click();
  assert.equal(await wizard().getByLabel('Use Saved Visa', { exact: true }).isChecked(), true);
  assert.equal(await wizard().getByRole('button', { name: 'Use Saved Cards', exact: false }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual((await state()).cards.map(card => [card.nickname, card.last4, card.encryptedCardNumber]), [['Saved Visa', '4242', undefined]]);
  await screenshot('payment-cards-dark');
  await wizard().getByRole('button', { name: 'Continue', exact: true }).click();
  assert.equal(await wizard().getByLabel('Billing first name', { exact: true }).inputValue(), 'Daniel');
  for (const [field, value] of [['Street address', '123 North Main Street'], ['Apartment / unit', 'Apt 007A'], ['City', 'Albany'], ['Postal code', '01234'], ['Phone', '2122345678']]) await wizard().getByLabel(`Billing ${field}`, { exact: true }).fill(value);
  await wizard().getByLabel('Billing State', { exact: true }).selectOption('NY');
  await wizard().getByRole('button', { name: 'Review Settings', exact: true }).click();
  const reviewViewport = await page.evaluate(() => ({width:innerWidth, height:innerHeight}));
  await page.setViewportSize({width:1100,height:760});
  assert.equal(await wizard().locator('[data-wizard-content]').evaluate(el => el.scrollHeight > el.clientHeight + 1), false);
  await darkSurfaces('settings review'); await screenshot('settings-review-dark');
  await page.setViewportSize(reviewViewport);
  await wizard().getByRole('button', { name: 'Edit Names', exact: true }).click();
  assert.equal(await wizard().getByLabel('Reference last name', { exact: true }).inputValue(), 'Hatab');
  await wizard().getByLabel('Allow additional names with the same first initial', { exact: true }).check();
  await wizard().getByRole('button', { name: 'Review Settings', exact: true }).click();
  await wizard().getByRole('button', { name: 'Edit Shipping', exact: true }).click();
  assert.equal(await wizard().getByLabel('Shipping Apartment / unit', { exact: true }).inputValue(), 'Apt 007A');
  await wizard().getByLabel('Shipping Street address', { exact: true }).fill('24 Fisk Road');
  await wizard().getByLabel('Shipping Apartment / unit', { exact: true }).fill('');
  await wizard().getByLabel('Shipping address type', { exact: true }).selectOption('house');
  await wizard().getByLabel('Generate hypothetical house secondary details', { exact: true }).check();
  await wizard().getByLabel('Allow secondary on Address Line 1', { exact: true }).uncheck();
  await wizard().getByLabel('Address formatting capacity', { exact: true }).getByText('Distinct representations', { exact: true }).waitFor();
  // ZIP-first lookup preserves manual city/state until its correction is explicitly accepted.
  const cityField = wizard().getByLabel('Shipping City', { exact: true });
  const stateField = wizard().getByLabel('Shipping State', { exact: true });
  const [priorCity, priorState, priorZip] = [await cityField.inputValue(), await stateField.inputValue(), await wizard().getByLabel('Shipping Postal code', { exact: true }).inputValue()];
  await wizard().getByLabel('Shipping Postal code', { exact: true }).fill('07470');
  await wizard().getByRole('status', { name: 'Shipping locality warning', exact: true }).waitFor();
  assert.equal(await cityField.inputValue(), priorCity);
  assert.equal(await stateField.inputValue(), priorState);
  await wizard().getByRole('button', { name: 'Use Wayne, NJ', exact: true }).click();
  assert.equal(await cityField.inputValue(), 'Wayne');
  assert.equal(await stateField.inputValue(), 'NJ');
  await wizard().getByLabel('Shipping Postal code', { exact: true }).fill(priorZip);
  await cityField.fill(priorCity);
  await stateField.selectOption(priorState);
  await screenshot('shipping-format-preview-dark');
  await wizard().getByRole('button', { name: 'Review Settings', exact: true }).click();
  await wizard().getByRole('button', { name: 'Generate Profiles', exact: true }).click();
  await preview().waitFor(); assert.equal((await state()).profiles.length, savedCount);
  assert.equal(await preview().getByRole('button', {name:'Hide details',exact:true}).count(),0);
  assert.equal(await preview().getByLabel('Country 1',{exact:true}).count(),0);
  await screenshot('draft-review-collapsed-dark');
  await draft(1).getByRole('button',{name:'Edit details',exact:true}).click();
  assert.equal(await preview().getByLabel('Country 1',{exact:true}).inputValue(), 'US');
  assert.equal(await preview().getByLabel('Payment reference 1', { exact: true }).inputValue(), (await state()).cards[0].id);

  assert.equal(await preview().getByLabel('Profile name 1', { exact: true }).inputValue(), 'Home1');
  assert.equal(await preview().getByLabel('First name 1', { exact: true }).inputValue(), 'Dan');
  assert.match(await preview().getByLabel('Address line 1 1', { exact: true }).inputValue(), /^24 Fisk (Road|Rd)$/);
  assert.equal(await preview().getByLabel('Phone 1', { exact: true }).inputValue(), '(973) 234-5678');
  const formattedAddresses = [`${await preview().getByLabel('Address line 1 1', { exact: true }).inputValue()}|${await preview().getByLabel('Address line 2 1', { exact: true }).inputValue()}`];
  for (const index of [2, 3]) {
    const street = await preview().getByLabel(`Address line 1 ${index}`, { exact: true }).inputValue();
    assert.match(street, /^24 Fisk (Road|Rd)$/);
    formattedAddresses.push(`${street}|${await preview().getByLabel(`Address line 2 ${index}`, { exact: true }).inputValue()}`);
  }
  assert.equal(new Set(formattedAddresses).size,3);
  // One draft's details are open at a time.
  await draft(2).getByRole('button', { name: 'Edit details', exact: true }).click();
  assert.equal(await preview().getByLabel('Country 1', { exact: true }).count(), 0);
  await draft(2).getByRole('button', { name: 'Hide details', exact: true }).click();
  assert.equal(await preview().getByLabel('Country 2', { exact: true }).count(), 0);
  await preview().getByLabel('First name 1', { exact: true }).fill('Danny');
  await preview().getByLabel('Email 1', { exact: true }).fill('edited@example.com');
  await preview().getByLabel('Select all drafts', { exact: true }).check();
  assert.equal(await preview().getByRole('checkbox', { name: /^Select row /, checked: true }).count(), 3);
  await preview().getByLabel('Select all drafts', { exact: true }).uncheck();
  assert.equal(await preview().getByRole('checkbox', { name: /^Select row /, checked: true }).count(), 0);
  await preview().getByLabel('Select row 3', { exact: true }).check();
  await preview().getByRole('button', { name: 'Discard selected', exact: true }).click();
  await preview().getByLabel('Select row 1', { exact: true }).check();
  await darkSurfaces('draft review'); await screenshot('draft-review-dark');
  await preview().getByRole('button', { name: 'Save Selected (1)', exact: true }).click();
  await preview().waitFor({ state: 'hidden' }); savedCount++;
  let rows = (await state()).profiles;
  assert.equal(rows.length, savedCount); assert.equal(rows.find(p => p.profileName === 'Home1').shippingFirstName, 'Danny');
  assert.equal(rows.find(p => p.profileName === 'Home1').email, 'edited@example.com');
  assert.equal(rows.some(p => p.email === 'two@example.com'), false);
  console.log('PASS: group navigation, quantity and email validation, wizard back/edit state, shipping normalization, safe payment assignment, editable drafts, discard and Save Selected.');

  await page.getByRole('button', { name: 'New Profile', exact: true }).click();
  await chooseMethod('Random Generate');
  await wizard().getByLabel('Profile quantity', { exact: true }).fill('10');
  await wizard().getByRole('button', { name: 'Generate', exact: true }).click();
  await page.keyboard.press('Escape');
  await wizard().waitFor({ state: 'hidden' });
  assert.equal((await state()).profiles.length, savedCount);
  await page.getByRole('button', { name: 'New Profile', exact: true }).click();
  await wizard().waitFor(); await page.keyboard.press('Escape');
  await wizard().waitFor({ state: 'hidden' });
  assert.equal((await state()).profiles.length, savedCount);
  for (const n of [1, 10, 50]) await createRandom(n);
  rows = (await state()).profiles;
  assert.equal(new Set(rows.map(p => p.id)).size, savedCount);
  assert.equal(new Set(rows.map(p => p.profileName)).size, savedCount);
  assert.ok(rows.some(p => p.profileName === 'Home62'));
  await screenshot('profiles-dark');

  if (desktopMode) { await desktop.close(); desktop = null; await launchDesktop(); }
  else await page.reload();
  await page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: /^Groups / }).click();
  await page.getByRole('button', { name: 'Open group Home', exact: true }).waitFor();
  assert.equal((await state()).profiles.length, savedCount);
  // Templates name the cvv field in their mappings; no profile or card may store one.
  assert.ok([...(await state()).profiles, ...(await state()).cards].every(record => !('cvv' in record)));
  console.log(`PASS: random quantity and confirmation, immediate saves without review, repeated-click protection, 1/10/50 batches, numbering, cancellation, ${desktopMode ? 'desktop restart' : 'browser reload'} and security-code migration.`);

  await openGroup();
  await page.getByRole('textbox', { name: 'Search profiles', exact: true }).fill('Home62');
  await page.getByRole('button', { name: /^Home62(?:\s|$)/ }).click();
  const existingEditor = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
  await existingEditor.waitFor();
  await darkSurfaces('existing profile editing');
  await existingEditor.getByPlaceholder('user@example.com', { exact: true }).fill('after-restart@example.com');
  await existingEditor.getByRole('button', { name: 'Save Changes', exact: true }).click();
  await existingEditor.waitFor({ state: 'hidden' });
  if (await preview().isVisible()) { await preview().getByRole('button', { name: 'Save All (1)', exact: true }).click(); await preview().waitFor({ state: 'hidden' }); }
  assert.equal((await state()).profiles.find(p => p.profileName === 'Home62').email, 'after-restart@example.com');
  await page.getByRole('textbox', { name: 'Search profiles', exact: true }).fill('');
  // A file from an unlisted bot imports by column name and saves its layout as a bot template.
  const csv = 'Profile Name,Email,Shipping Name,Shipping Phone,Shipping Address,Shipping Address 2,Shipping City,Shipping State,Shipping Post Code,Shipping Country,Same Billing/Shipping\r\nImported,imported@example.com,Jane Smith,8452346789,12 Cheri Lane,Apt 007A,Albany,NY,01234,US,true';
  await nav('Import & Export');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('radio', { name: /^Other bot/ }).click();
  await page.getByLabel('Destination group', { exact: true }).selectOption({ label: 'Home' });
  await page.getByLabel('Import profiles file', { exact: true }).setInputFiles({ name: 'custom-test.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const imported = page.getByRole('dialog', { name: 'Review import', exact: true });
  await imported.waitFor(); assert.equal((await state()).profiles.length, savedCount);
  assert.equal(await imported.getByLabel('Bot template name', { exact: true }).inputValue(), 'custom test');
  await imported.getByLabel('Bot template name', { exact: true }).fill('Custom Test');
  await imported.getByRole('button', { name: 'Import 1 profiles into Home', exact: true }).click(); savedCount++;
  assert.equal((await state()).profiles.find(p => p.profileName === 'Imported').shippingZip, '01234');
  let custom = (await state()).templates.find(t => t.name === 'Custom Test');
  assert.equal(custom.mappings['Shipping Phone'], 'shippingPhone');
  // Saved bots can be remapped on Bot Templates.
  await nav('Bot Templates');
  await page.getByRole('button', { name: 'Edit Custom Test', exact: true }).click();
  const template = page.getByRole('dialog', { name: 'Edit saved bot', exact: true });
  await template.getByLabel('Field for Shipping Phone', { exact: true }).selectOption('billingPhone');
  await template.getByRole('button', { name: 'Save', exact: true }).click();
  await template.waitFor({ state: 'hidden' });
  custom = (await state()).templates.find(t => t.name === 'Custom Test');
  assert.equal(custom.mappings['Shipping Phone'], 'billingPhone');
  await nav('Settings & Backup'); await page.getByRole('button', { name: 'Light Mode', exact: true }).click();
  await page.reload(); assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), false);
  await screenshot('groups-light'); await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await openGroup(); await page.keyboard.press('Control+k');
  assert.equal(await page.getByRole('textbox', { name: 'Search profiles', exact: true }).evaluate(el => el === document.activeElement), true);
  await page.getByRole('textbox', { name: 'Search profiles', exact: true }).fill('Home62');
  assert.equal(await page.locator('main tbody tr').count(), 1);
  await page.getByRole('textbox', { name: 'Search profiles', exact: true }).fill('');
  await page.setViewportSize({ width: 1100, height: 760 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await screenshot('profiles-compact-dark');
  console.log('PASS: existing editing, template mappings, CSV import, themes, keyboard search and compact layout.');

  assert.deepEqual(errors, []);
  console.log('PASS: current profile workflow completed with no browser errors.');
} catch (error) {
  console.error('Browser errors:', errors);
  if (page) await screenshot('failure').catch(() => {});
  throw error;
} finally {
  await desktop?.close(); await browser?.close(); server?.kill();
  if (isolatedData) console.log(`Isolated desktop test data: ${isolatedData}`);
}
