import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Isolated browser fixtures only; never touches the desktop library or real payment data.
const origin = 'http://127.0.0.1:3441';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3441', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, page, passed = 0;
const rendererErrors = [];
const payerKeys = ['billingName', 'billingFirstName', 'billingLastName', 'billingPhone', 'cardId', 'cardNickname', 'cardType', 'nameOnCard', 'cardNumberLast4', 'encryptedCardNumber', 'encryptedCardCvv', 'expirationMonth', 'expirationYear', 'cvvNote'];
async function seed(profileOrigin = 'unified', same = false, bad = '') {
  await page.evaluate(async ({ profileOrigin, same, bad }) => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { preserveCoreIdentity } = await import('/src/utils/profileIdentity.ts');
    const source = { id: 'saved-source', label: 'Saved source', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '01234', country: 'US', phone: '8452341111', firstName: 'John', lastName: 'Smith', createdAt: 'original' };
    let p = { id: 'manual-address', profileName: 'Manual address', groupId: 'home', email: 'manual@example.invalid', onlyOneCheckout: true, shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US', shippingAddressType: 'apartment', billingSameAsShipping: same, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US', nameOnCard: 'Jane Doe', baseAddress: { address1: '123 Main Street', address2: 'Apt 100' }, sourceAddressId: source.id, addressJigMode: 'standard', addressJigBand: 0, addressJigSourceKey: 'old-source', addressJigUnitId: '100', addressJigPropertyType: 'apartment', addressVarianceRequired: true, ...(profileOrigin === 'unified' ? { creationFlow: 'unified' } : {}), status: 'complete', uniqueFields: [], createdAt: 'original', updatedAt: 'original' };
    if (profileOrigin !== 'imported') p = preserveCoreIdentity(p);
    if (bad === 'shipping') p.shippingCity = '';
    if (bad === 'billing') p.billingName = 'Invalid 123';
    if (bad === 'payment') { p.cardNickname = 'Different flat snapshot'; if (!p.coreIdentity) { p = preserveCoreIdentity(p); p.cardNickname = 'Different flat snapshot'; p.coreIdentity.payment.cardNickname = 'Old snapshot'; } }
    useProfileStore.setState({ profiles: [p], savedAddresses: [source], cards: [], history: [], preview: null, groups: [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: 'original' }], activeTab: 'profiles', filterGroupId: 'home', incompleteView: false, selectedProfileIds: [], singleModalOpen: false, editingProfileId: null, bulkEditModalOpen: false });
  }, { profileOrigin, same, bad });
}
const state = () => page.evaluate(async () => {
  const store = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  const { billingAddressValue } = await import('/src/utils/profileIdentity.ts');
  return { profiles: store.profiles, cards: store.cards, savedAddresses: store.savedAddresses, billing: store.profiles.map(p => Object.fromEntries(['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'].map(field => [field, billingAddressValue(p, field)]))) };
});
async function open(flow) {
  await page.evaluate(async flow => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const store = useProfileStore.getState();
    if (flow === 'single') store.openEditProfile('manual-address');
    else store.stagePreview(store.profiles, 'home', 'edit', false);
  }, flow);
  const dialog = page.getByRole('dialog', { name: flow === 'single' ? 'Edit Profile' : 'Generation Preview', exact: true });
  await dialog.waitFor();
  return dialog;
}
const line2 = (dialog, flow) => flow === 'single' ? dialog.getByPlaceholder('Apt 4B / Ste 200', { exact: true }) : dialog.getByLabel('Address line 2 1', { exact: true });
const saveButton = (dialog, flow, incomplete = false) => dialog.getByRole('button', { name: incomplete ? flow === 'single' ? 'Save as Incomplete' : 'Save all as Incomplete' : flow === 'single' ? 'Save Changes' : 'Save All (1)', exact: true });
async function saveWithConfirmation(dialog, flow, accept, incomplete = false) {
  const request = page.waitForEvent('dialog');
  const clicked = saveButton(dialog, flow, incomplete).click();
  const confirmation = await request;
  assert.equal(confirmation.type(), 'confirm');
  const message = confirmation.message();
  assert.match(message, /delivery-location/);
  if (accept) await confirmation.accept(); else await confirmation.dismiss();
  await clicked;
  return message;
}
function assertPreserved(before, after) {
  for (const key of payerKeys) assert.equal(after.profiles[0][key], before.profiles[0][key], key);
  assert.deepEqual(after.cards, before.cards); assert.deepEqual(after.savedAddresses, before.savedAddresses);
  assert.deepEqual(after.billing, before.billing);
  assert.equal(after.profiles[0].id, before.profiles[0].id); assert.equal(after.profiles[0].groupId, before.profiles[0].groupId);
}
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    if (i === 99) throw new Error('Manual address test server did not start.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  await page.goto(origin);
  await page.locator('main').waitFor();
  for (const profileOrigin of ['unified', 'legacy', 'imported']) for (const flow of ['single', 'preview']) {
    for (const same of [false, true]) {
      await seed(profileOrigin, same);
      const before = await state(), dialog = await open(flow), field = line2(dialog, flow);
      await field.fill('Apt B100');
      const canceled = await saveWithConfirmation(dialog, flow, false);
      assert.match(canceled, /source link will be removed/);
      assert.deepEqual(await state(), before);
      assert.equal(await field.inputValue(), 'Apt 100');
      await field.fill('Apt B100');
      const confirmed = await saveWithConfirmation(dialog, flow, true);
      if (same) assert.match(confirmed, /turned off.*billing address retained/);
      await dialog.waitFor({ state: 'hidden' });
      const after = await state(), saved = after.profiles[0];
      assertPreserved(before, after);
      assert.equal(saved.shippingAddress2, 'Apt B100'); assert.equal(saved.addressJigUnitId, 'B100');
      assert.equal(saved.billingSameAsShipping, false); assert.equal(saved.billingPhone, '8459999999');
      assert.deepEqual(saved.baseAddress, { address1: '123 Main Street', address2: 'Apt B100' });
      assert.equal(saved.sourceAddressId, undefined); assert.equal(saved.addressJigSourceKey, undefined);
      assert.equal(saved.addressManualCorrection.detachedSourceAddressId, 'saved-source');
      assert.equal(saved.status, 'complete');
      const regenerated = await page.evaluate(async () => {
        const { useProfileStore } = await import('/src/store/useProfileStore.ts');
        const { jigProfileAddress } = await import('/src/utils/profileCreation.ts');
        const { parsePropertyAddress } = await import('/src/utils/propertyAddress.ts');
        let p = useProfileStore.getState().profiles[0];
        for (let i = 0; i < 5; i++) { p = jigProfileAddress(p, []); if (parsePropertyAddress(p.shippingAddress1, p.shippingAddress2, 'apartment').unitIdentifier !== 'B100') return false; }
        return true;
      });
      assert.equal(regenerated, true);
      passed++; console.log(`PASS: ${profileOrigin} ${flow} confirm/cancel preserves payer and corrected unit (billing link=${same}).`);
    }
    await seed(profileOrigin);
    const before = await state(), dialog = await open(flow);
    await line2(dialog, flow).fill('B100');
    assert.match(await saveWithConfirmation(dialog, flow, true), /Treat "B100" as the actual unit/);
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assert.equal(after.profiles[0].shippingAddress2, 'B100'); assert.equal(after.profiles[0].status, 'complete');
    assertPreserved(before, after);
    passed++; console.log(`PASS: ${profileOrigin} ${flow} accepts bare B100 only through explicit unit confirmation.`);
  }
  for (const flow of ['single', 'preview']) for (const text of ['Building B, Apt 100', 'C/O Jane Doe', 'Floor 2']) {
    await seed('legacy');
    const before = await state(), dialog = await open(flow);
    await line2(dialog, flow).fill(text);
    await saveWithConfirmation(dialog, flow, true);
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assertPreserved(before, after); assert.equal(after.profiles[0].shippingAddress2, text); assert.equal(after.profiles[0].status, 'complete');
    passed++; console.log(`PASS: ${flow} preserves legitimate ${text}.`);
  }
  for (const flow of ['single', 'preview']) for (const bad of ['shipping', 'billing', 'payment']) {
    await seed('unified', false, bad);
    const before = await state(), dialog = await open(flow);
    await line2(dialog, flow).fill('Apt B100');
    await saveWithConfirmation(dialog, flow, true);
    const expected = bad === 'shipping' ? 'Shipping city' : bad === 'billing' ? 'billing' : 'Payment tokens';
    await dialog.getByRole('alert').filter({ hasText: expected }).waitFor();
    assert.deepEqual(await state(), before);
    await saveButton(dialog, flow, true).click();
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assertPreserved(before, after);
    assert.equal(after.profiles[0].shippingAddress2, 'Apt B100'); assert.equal(after.profiles[0].status, 'incomplete');
    assert.ok(after.profiles[0].incompleteReasons.some(reason => reason.toLowerCase().includes(expected.toLowerCase())));
    passed++; console.log(`PASS: ${flow} correction never bypasses unrelated ${bad} errors; Incomplete retains them.`);
  }
  for (const flow of ['single', 'preview']) {
    await seed('legacy');
    const dialog = await open(flow);
    await line2(dialog, flow).fill('unrecognized arbitrary text');
    await saveWithConfirmation(dialog, flow, true);
    await dialog.getByRole('alert').filter({ hasText: 'Enter a secondary address' }).waitFor();
    await saveButton(dialog, flow, true).click();
    await dialog.waitFor({ state: 'hidden' });
    const saved = (await state()).profiles[0];
    assert.equal(saved.status, 'incomplete'); assert.equal(saved.shippingAddress2, 'unrecognized arbitrary text');
    passed++; console.log(`PASS: ${flow} manual confirmation does not whitelist arbitrary secondary text.`);
  }
  for (const profileOrigin of ['legacy', 'imported']) for (const flow of ['single', 'preview']) {
    await seed(profileOrigin);
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      const p = { ...useProfileStore.getState().profiles[0] };
      for (const key of ['baseAddress', 'sourceAddressId', 'addressJigUnitId', 'addressJigMode', 'addressJigPropertyType', 'addressJigSourceKey']) delete p[key];
      useProfileStore.setState({ profiles: [p] });
    });
    const before = await state(), dialog = await open(flow);
    await line2(dialog, flow).fill('Unit B100');
    await saveWithConfirmation(dialog, flow, true);
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assertPreserved(before, after); assert.equal(after.profiles[0].shippingAddress2, 'Unit B100');
    passed++; console.log(`PASS: ${profileOrigin} ${flow} corrections work without generated provenance.`);
  }
  for (const flow of ['single', 'preview']) {
    await seed('unified');
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      const { bindPaymentCard } = await import('/src/utils/profileIdentity.ts');
      const card = { id: 'linked', nickname: 'Synthetic reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: '8459999999', address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } };
      useProfileStore.setState({ cards: [card], profiles: [bindPaymentCard(useProfileStore.getState().profiles[0], card, false)] });
    });
    const before = await state(), dialog = await open(flow);
    await line2(dialog, flow).fill('Apt B100');
    await saveWithConfirmation(dialog, flow, true);
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assertPreserved(before, after); assert.equal(after.profiles[0].cardId, 'linked');
    passed++; console.log(`PASS: ${flow} manual corrections preserve the assigned vault card and all payment fields.`);
  }
  await seed('unified');
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const first = useProfileStore.getState().profiles[0];
    const second = { ...structuredClone(first), id: 'second', profileName: 'Second', email: 'second@example.invalid', shippingAddress1: '124 Main Street', baseAddress: { address1: '124 Main Street', address2: 'Apt 100' } };
    second.coreIdentity.email = second.email;
    useProfileStore.setState({ profiles: [first, second] });
  });
  const batchBefore = await state(), batchDialog = await open('preview');
  await line2(batchDialog, 'preview').fill('Apt B100');
  await batchDialog.getByLabel('Address line 2 2', { exact: true }).fill('Apt C100');
  let prompts = 0;
  const batchConfirm = async confirmation => { prompts++; if (prompts === 1) await confirmation.accept(); else await confirmation.dismiss(); };
  page.on('dialog', batchConfirm);
  await batchDialog.getByRole('button', { name: 'Save All (2)', exact: true }).click();
  page.off('dialog', batchConfirm);
  assert.equal(prompts, 2); assert.deepEqual(await state(), batchBefore);
  assert.equal(await batchDialog.getByLabel('Address line 2 2', { exact: true }).inputValue(), 'Apt 100');
  passed++; console.log('PASS: canceling a later Preview correction prevents every library write in the batch.');
  assert.deepEqual(rendererErrors, []);
  console.log(`Manual address browser cases: ${passed} passed, 0 failed.`);
} finally {
  await browser?.close();
  server.kill();
}
