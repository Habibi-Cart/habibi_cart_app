import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Uses a fresh browser context and in-memory fixtures, never the desktop user's saved library.
const origin = 'http://127.0.0.1:3439';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3439', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, page, passed = 0;
const rendererErrors = [];
const state = () => page.evaluate(async () => {
  const { useProfileStore } = await import('/src/store/useProfileStore.ts');
  return { profiles: useProfileStore.getState().profiles, cards: useProfileStore.getState().cards };
});
async function seed(profileOrigin, linked = false) {
  await page.evaluate(async ({ profileOrigin, linked }) => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { captureCoreIdentity, preserveCoreIdentity } = await import('/src/utils/profileIdentity.ts');
    const card = { id: 'billing-card', nickname: 'Billing card', cardholderName: 'Jane Smith', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: '8459999999', address1: '500 Billing Road', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } };
    let p = {
      id: 'billing-edit', profileName: 'Billing edit', groupId: 'home', onlyOneCheckout: true, email: 'billing@example.invalid',
      shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '8452341111',
      shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US',
      billingSameAsShipping: false, billingFirstName: 'Jane', billingLastName: 'Smith', billingName: 'Jane Smith', billingPhone: '8459999999',
      billingAddress1: '500 Billing Road', billingAddress2: '', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
      createdAt: 'original', updatedAt: 'original', status: 'complete', uniqueFields: [],
      ...(profileOrigin === 'unified' ? { creationFlow: 'unified' } : {}),
      ...(linked ? { cardId: card.id, cardNickname: card.nickname, cardType: card.brand, cvvNote: '', nameOnCard: card.cardholderName, cardNumberLast4: card.last4, expirationMonth: card.expirationMonth, expirationYear: card.expirationYear } : {})
    };
    if (profileOrigin !== 'imported') {
      const identity = captureCoreIdentity(p);
      identity.payment.nameOnCard = p.nameOnCard;
      p = preserveCoreIdentity(p, identity);
    }
    useProfileStore.setState({ profiles: [p], cards: linked ? [card] : [], groups: [{ id: 'home', name: 'Home', color: '#6366f1', createdAt: 'original' }], history: [], preview: null, selectedProfileIds: [], singleModalOpen: false, editingProfileId: null, bulkEditModalOpen: false, toastMessage: null, filterGroupId: 'home', incompleteView: false, activeTab: 'profiles' });
  }, { profileOrigin, linked });
}
async function open(flow) {
  await page.evaluate(async flow => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const store = useProfileStore.getState();
    if (flow === 'single') store.openEditProfile('billing-edit');
    else if (flow === 'preview') store.stagePreview(store.profiles, 'home', 'edit', false);
    else useProfileStore.setState({ selectedProfileIds: ['billing-edit'], bulkEditModalOpen: true });
  }, flow);
  const dialog = page.getByRole('dialog', { name: flow === 'single' ? 'Edit Profile' : flow === 'preview' ? 'Generation Preview' : 'Bulk Edit Profiles', exact: true });
  await dialog.waitFor();
  if (flow === 'preview') await dialog.getByRole('button', { name: 'Edit details', exact: true }).click();
  if (flow === 'bulk') await dialog.getByRole('button', { name: 'Set billing', exact: true }).click();
  return dialog;
}
function contactFields(dialog, flow) {
  if (flow === 'single') return {
    name: dialog.getByText('Billing Name', { exact: true }).locator('..').locator('input'),
    phone: dialog.getByText('Billing Phone', { exact: true }).locator('..').locator('input')
  };
  return { name: dialog.getByLabel(flow === 'preview' ? 'Billing last name 1' : 'Billing Last name', { exact: true }), phone: dialog.getByLabel(flow === 'preview' ? 'Billing phone 1' : 'Billing Phone', { exact: true }) };
}
const save = (dialog, flow) => dialog.getByRole('button', { name: flow === 'single' ? 'Save Changes' : flow === 'preview' ? 'Save All (1)' : 'Apply to 1 profile', exact: true }).click();
function assertSaved(p, phone = '8458888888', address = '500 Billing Road') {
  assert.equal(p.billingName, 'Jane Johnson');
  assert.equal(p.billingFirstName, 'Jane');
  assert.equal(p.billingLastName, 'Johnson');
  assert.equal(p.billingPhone.replace(/\D/g, ''), phone);
  assert.equal(p.coreIdentity.phone.replace(/\D/g, ''), phone);
  assert.equal(p.coreIdentity.billingName, 'Jane Johnson');
  assert.equal(p.shippingName, 'John Smith');
  assert.equal(p.shippingPhone, '8452341111');
  assert.equal(p.billingAddress1, address);
}
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    if (i === 99) throw new Error('Billing UI test server did not start.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  let addressConfirmations = 0;
  page.on('dialog', async dialog => {
    assert.equal(dialog.type(), 'confirm');
    assert.match(dialog.message(), /You are changing real delivery-location information/);
    assert.match(dialog.message(), /Confirm this correction/);
    addressConfirmations++;
    await dialog.accept();
  });
  await page.goto(origin);
  await page.locator('main').waitFor();
  for (const profileOrigin of ['unified', 'legacy', 'imported']) for (const flow of ['single', 'preview', 'bulk']) {
    await seed(profileOrigin);
    const dialog = await open(flow), fields = contactFields(dialog, flow);
    // Typing one character at a time also checks that spaces in combined names remain editable.
    await fields.name.fill('');
    await fields.name.pressSequentially(flow === 'single' ? 'Jane Johnson' : 'Johnson');
    assert.equal(await fields.name.inputValue(), flow === 'single' ? 'Jane Johnson' : 'Johnson');
    await fields.phone.fill('8458888888');
    await save(dialog, flow);
    await dialog.waitFor({ state: 'hidden' });
    assertSaved((await state()).profiles[0]);
    const before = (await state()).profiles[0];
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      useProfileStore.getState().updateProfile('billing-edit', { shippingPhone: '8452222222' });
    });
    const after = (await state()).profiles[0];
    assert.equal(after.shippingPhone, '8452222222');
    assert.equal(after.billingPhone, before.billingPhone);
    assert.deepEqual(after.coreIdentity, before.coreIdentity);
    passed++; console.log(`PASS: ${profileOrigin} ${flow} billing edit and subsequent shipping-phone independence.`);
  }
  for (const flow of ['single', 'preview', 'bulk']) {
    await seed('legacy', true);
    const original = await state(), dialog = await open(flow), fields = contactFields(dialog, flow);
    await fields.name.fill(flow === 'single' ? 'Jane Johnson' : 'Johnson');
    await fields.phone.fill('8458888888');
    await save(dialog, flow);
    await page.getByText(/Billing phone conflicts with the linked card/).first().waitFor();
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await fields.name.inputValue(), flow === 'single' ? 'Jane Johnson' : 'Johnson');
    assert.equal((await fields.phone.inputValue()).replace(/\D/g, ''), '8458888888');
    assert.deepEqual(await state(), original, 'conflicts must not overwrite profiles or linked cards');
    await fields.name.fill(flow === 'single' ? 'Jane Smith' : 'Smith');
    await fields.phone.fill('8459999999');
    await save(dialog, flow);
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual((await state()).cards, original.cards);
    passed++; console.log(`PASS: ${flow} linked-card conflicts retain input and can be corrected.`);
  }
  for (const flow of ['single', 'preview', 'bulk']) {
    await seed('legacy', true);
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      const card = useProfileStore.getState().cards[0];
      useProfileStore.setState({ cards: [{ ...card, billing: { ...card.billing, phone: '8458888888' } }] });
    });
    const original = await state(), dialog = await open(flow);
    const shippingPhone = flow === 'single' ? dialog.getByPlaceholder('(555) 555-5555', { exact: true }).first() : dialog.getByLabel(flow === 'preview' ? 'Phone 1' : 'Phone', { exact: true });
    await shippingPhone.fill('8452222222');
    await save(dialog, flow);
    await dialog.waitFor({ state: 'hidden' });
    const saved = await state();
    assert.equal(saved.profiles[0].billingPhone, original.profiles[0].billingPhone);
    assert.equal(saved.profiles[0].billingName, original.profiles[0].billingName);
    assert.deepEqual(saved.profiles[0].coreIdentity, original.profiles[0].coreIdentity);
    assert.deepEqual(saved.cards, original.cards);
    passed++; console.log(`PASS: ${flow} shipping-only edit preserves previously reviewed billing overrides.`);
  }
  // A simultaneous card choice must neither hide a conflict nor overwrite explicitly entered billing.
  await seed('imported', true);
  const original = await state(), dialog = await open('bulk'), fields = contactFields(dialog, 'bulk');
  await dialog.getByLabel('Card', { exact: true }).selectOption('billing-card');
  await fields.name.fill('Johnson');
  await fields.phone.fill('8458888888');
  await save(dialog, 'bulk');
  assert.equal(await dialog.isVisible(), true);
  assert.deepEqual(await state(), original);
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const card = useProfileStore.getState().cards[0];
    useProfileStore.setState({ cards: [{ ...card, cardholderName: 'Jane Johnson', billing: { ...card.billing, phone: '8458888888', address1: '900 Card Road' } }] });
  });
  await save(dialog, 'bulk');
  await dialog.waitFor({ state: 'hidden' });
  const saved = (await state()).profiles[0];
  assertSaved(saved, '8458888888', '900 Card Road');
  assert.equal(saved.cardId, 'billing-card');
  assert.equal(saved.nameOnCard, 'Jane Johnson');
  assert.equal(saved.billingPhone, '8458888888');
  passed++; console.log('PASS: simultaneous explicit card selection preserves reviewed billing contact.');
  for (const profileOrigin of ['unified', 'legacy', 'imported']) {
    await seed(profileOrigin);
    const confirmationsBefore = addressConfirmations;
    let dialog = await open('single');
    const original = await state();
    await dialog.getByPlaceholder('New York', { exact: true }).fill('');
    await contactFields(dialog, 'single').name.fill('Invalid 123');
    await save(dialog, 'single');
    await dialog.getByRole('alert').filter({ hasText: 'Shipping city' }).waitFor();
    assert.equal(addressConfirmations, confirmationsBefore + 1);
    assert.deepEqual(await state(), original);
    assert.equal(await dialog.getByPlaceholder('New York', { exact: true }).inputValue(), '');
    await dialog.getByRole('button', { name: 'Save as Incomplete', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(addressConfirmations, confirmationsBefore + 1);
    let saved = (await state()).profiles[0];
    assert.equal(saved.status, 'incomplete'); assert.equal(saved.shippingCity, ''); assert.equal(saved.billingName, 'Invalid 123');
    assert.ok(saved.incompleteReasons.some(reason => /Shipping city/.test(reason)));
    assert.ok(saved.incompleteReasons.some(reason => /billing/i.test(reason)));
    dialog = await open('single');
    await dialog.getByPlaceholder('New York', { exact: true }).fill('Albany');
    await contactFields(dialog, 'single').name.fill('Jane Smith');
    await dialog.getByRole('button', { name: 'Save as Complete', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(addressConfirmations, confirmationsBefore + 2);
    saved = (await state()).profiles[0];
    assert.equal(saved.status, 'complete'); assert.deepEqual(saved.incompleteReasons, []);
    passed++; console.log(`PASS: ${profileOrigin} single editor rejects invalid completion, retains unfinished work, and explicitly completes corrections.`);

    await seed(profileOrigin);
    // Stage existing invalid metadata; a deliberate correction would refresh its unit snapshot.
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      const p = useProfileStore.getState().profiles[0];
      useProfileStore.setState({ profiles: [{ ...p, shippingCity: '', addressJigMode: 'standard', addressJigPropertyType: 'apartment', addressJigUnitId: '200' }] });
    });
    const before = await state();
    dialog = await open('preview');
    await dialog.getByLabel('City 1', { exact: true }).fill('');
    await save(dialog, 'preview');
    await dialog.getByRole('alert').filter({ hasText: 'Shipping city' }).waitFor();
    assert.deepEqual(await state(), before);
    await dialog.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    saved = (await state()).profiles[0];
    assert.equal(saved.status, 'incomplete'); assert.equal(saved.shippingCity, ''); assert.equal(saved.shippingAddress2, 'Apt 100');
    assert.equal(saved.addressJigUnitId, '200');
    assert.ok(saved.incompleteReasons.some(reason => /identifier 200/.test(reason)));
    assert.ok(saved.incompleteReasons.some(reason => /Shipping city/.test(reason)));
    passed++; console.log(`PASS: ${profileOrigin} Preview validates metadata and retains all unfinished values.`);

    for (const resource of ['email', 'card']) {
      await seed(profileOrigin);
      await page.evaluate(async resource => {
        const { useProfileStore } = await import('/src/store/useProfileStore.ts');
        const p = useProfileStore.getState().profiles[0];
        const updated = { ...p, status: 'incomplete', waitingFor: [resource], shippingCity: '', billingAddress1: '' };
        if (resource === 'email') { updated.email = ''; if (updated.coreIdentity) updated.coreIdentity = { ...updated.coreIdentity, email: '' }; }
        useProfileStore.setState({ profiles: [updated] });
      }, resource);
      dialog = await open('single');
      await dialog.getByRole('button', { name: 'Save as Complete', exact: true }).click();
      await dialog.getByRole('alert').filter({ hasText: 'Shipping city' }).waitFor();
      await dialog.getByRole('button', { name: 'Save as Incomplete', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      saved = (await state()).profiles[0];
      assert.equal(saved.status, 'incomplete');
      assert.ok(saved.incompleteReasons.some(reason => /Waiting/.test(reason)));
      assert.ok(saved.incompleteReasons.some(reason => /Shipping city/.test(reason)));
      assert.ok(saved.incompleteReasons.some(reason => /Billing street address/.test(reason)));
      passed++; console.log(`PASS: ${profileOrigin} waiting-for-${resource} retains unrelated validation errors.`);
    }
  }
  await seed('unified');
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const p = useProfileStore.getState().profiles[0];
    useProfileStore.setState({ profiles: [p, { ...p, id: 'second', profileName: 'Second', email: 'second@example.invalid', coreIdentity: { ...p.coreIdentity, email: 'second@example.invalid' }, shippingCity: '' }], selectedProfileIds: [p.id, 'second'], bulkEditModalOpen: true });
  });
  const bulk = page.getByRole('dialog', { name: 'Bulk Edit Profiles', exact: true });
  const batchBefore = await state();
  await bulk.getByLabel('Phone', { exact: true }).fill('8452222222');
  await bulk.getByRole('button', { name: 'Apply to 2 profiles', exact: true }).click();
  await bulk.getByRole('alert').filter({ hasText: 'No profiles were changed' }).waitFor();
  assert.deepEqual(await state(), batchBefore);
  await bulk.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click();
  await bulk.waitFor({ state: 'hidden' });
  const batch = await state();
  assert.deepEqual(batch.profiles.map(p => p.id), ['billing-edit', 'second']);
  assert.ok(batch.profiles.every(p => p.status === 'incomplete' && p.shippingPhone === '8452222222'));
  assert.equal(batch.profiles[1].shippingCity, ''); assert.deepEqual(batch.cards, batchBefore.cards);
  passed++; console.log('PASS: mixed-validity bulk changes are atomic and require explicit Incomplete approval.');
  for (const mismatchFlow of ['single', 'preview', 'bulk']) {
    await seed('legacy', true);
    await page.evaluate(async () => {
      const { useProfileStore } = await import('/src/store/useProfileStore.ts');
      const p = structuredClone(useProfileStore.getState().profiles[0]);
      p.coreIdentity.payment.cardNickname = 'Different snapshot';
      useProfileStore.setState({ profiles: [p] });
    });
    const paymentBefore = await state(), paymentDialog = await open(mismatchFlow);
    const city = mismatchFlow === 'single' ? paymentDialog.getByPlaceholder('New York', { exact: true }) : paymentDialog.getByLabel(mismatchFlow === 'preview' ? 'City 1' : 'City', { exact: true });
    await city.fill('Boston');
    await save(paymentDialog, mismatchFlow);
    await paymentDialog.getByRole('alert').filter({ hasText: 'Payment tokens' }).waitFor();
    assert.deepEqual(await state(), paymentBefore);
    await paymentDialog.getByRole('button', { name: mismatchFlow === 'single' ? 'Save as Incomplete' : 'Save all as Incomplete', exact: true }).click();
    await paymentDialog.waitFor({ state: 'hidden' });
    const paymentAfter = await state();
    assert.equal(paymentAfter.profiles[0].cardNickname, paymentBefore.profiles[0].cardNickname);
    assert.deepEqual(paymentAfter.profiles[0].coreIdentity.payment, paymentBefore.profiles[0].coreIdentity.payment);
    assert.deepEqual(paymentAfter.cards, paymentBefore.cards);
    assert.ok(paymentAfter.profiles[0].incompleteReasons.some(reason => /Payment tokens/.test(reason)));
    passed++; console.log(`PASS: unrelated ${mismatchFlow} edits retain existing payment mismatches without automatic repairs.`);
  }
  await seed('legacy');
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const p = useProfileStore.getState().profiles[0];
    useProfileStore.setState({ profiles: [{ ...p, shippingCity: '' }] });
  });
  const warningBefore = await state();
  await page.getByRole('button', { name: 'Error', exact: true }).click();
  const issues = page.getByRole('dialog', { name: 'Issues for Billing edit', exact: true });
  await issues.getByRole('button', { name: /^Ignore .*warnings?$/ }).click();
  assert.deepEqual(await state(), warningBefore);
  const notice = await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().toastMessage);
  assert.match(notice, /Shipping city/);
  passed++; console.log('PASS: failed warning-preference saves show the validation error without claiming success.');
  assert.deepEqual(rendererErrors, []);
  console.log(`Billing UI regression cases: ${passed} passed, 0 failed.`);
} finally {
  await browser?.close();
  server.kill();
}
