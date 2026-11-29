import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

// Fresh browser context with fictional reference cards; never opens the user's desktop library.
const origin = 'http://127.0.0.1:3442';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3442', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, page, passed = 0;
const rendererErrors = [];
async function seed(profileOrigin = 'unified', kind = 'edit', sparse = false) {
  await page.evaluate(async ({ profileOrigin, kind, sparse }) => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { bindPaymentCard } = await import('/src/utils/profileIdentity.ts');
    const { STANDARD_TEMPLATES } = await import('/src/data/templates.ts');
    const card = { id: 'card-a', nickname: 'Reference A', cardholderName: 'Jane Payer', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: '8459999999', address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } };
    let p = bindPaymentCard({ id: 'card-review', profileName: 'Card review', groupId: 'home', onlyOneCheckout: true, email: 'review@example.invalid', shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US', billingSameAsShipping: false, billingName: 'Jane Payer', billingFirstName: 'Jane', billingLastName: 'Payer', billingPhone: '8459999999', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US', ...(profileOrigin === 'unified' ? { creationFlow: 'unified' } : {}), status: 'complete', uniqueFields: [], createdAt: 'original', updatedAt: 'original' }, card, false);
    if (profileOrigin === 'imported') delete p.coreIdentity;
    if (sparse) { delete p.cardReview; delete p.coreIdentity; delete p.expirationYear; }
    const other = { ...card, id: 'card-b', nickname: 'Reference B' };
    const safeTemplate = { id: 'card-review-csv', name: 'Card review CSV', format: 'csv', isDefault: false, columns: ['Profile Name', 'Expiration Month', 'Card Type'], mappings: { 'Profile Name': 'profileName', 'Expiration Month': 'expirationMonth', 'Card Type': 'cardType' } };
    useProfileStore.setState({ profiles: kind === 'new' ? [] : [p], cards: [card, other], groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }], templates: [...STANDARD_TEMPLATES, safeTemplate], activeTemplateId: safeTemplate.id, preview: null, history: [], activeTab: 'profiles', filterGroupId: 'home', incompleteView: false, selectedProfileIds: [], singleModalOpen: false, editingProfileId: null, assignCardModalOpen: false });
    globalThis.cardReviewFixture = p;
  }, { profileOrigin, kind, sparse });
}
const state = () => page.evaluate(async () => {
  const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
  return { profiles: s.profiles, cards: s.cards, history: s.history };
});
async function openPreview(kind = 'edit') {
  await page.evaluate(async kind => {
    const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
    s.stagePreview(kind === 'new' ? [globalThis.cardReviewFixture] : s.profiles, 'home', kind, false);
  }, kind);
  const dialog = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
  await dialog.waitFor(); return dialog;
}
const editCard = (change, id = 'card-a') => page.evaluate(async ({ change, id }) => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().updateCard(id, change), { change, id });
async function openExport() {
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setActiveTab('import-export'));
  await page.getByRole('button', { name: 'Export', exact: true }).click();
}
async function download() {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV', exact: true }).click();
  const stream = await (await pending).createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    if (i === 99) throw new Error('Card review browser test server did not start.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  // Locality edits now require the shared address review before card consistency is checked.
  page.on('dialog', async dialog => { assert.match(dialog.message(), /delivery-location/); await dialog.accept(); });
  await page.goto(origin); await page.locator('main').waitFor();

  for (const profileOrigin of ['unified', 'legacy', 'imported']) for (const kind of ['new', 'edit']) for (const field of ['expiry', 'encrypted token', 'billing']) {
    await seed(profileOrigin, kind);
    const dialog = await openPreview(kind);
    await dialog.getByLabel('City 1', { exact: true }).fill('Boston');
    if (field === 'billing') {
      const card = (await state()).cards[0];
      await editCard({ billing: { ...card.billing, city: 'Changed City' } });
    } else await editCard(field === 'expiry' ? { expirationMonth: '08' } : { encryptedCardCvv: 'opaque-changed-code-token' });
    const beforeSave = await state();
    await dialog.getByRole('button', { name: 'Save All (1)', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'card changed after review' }).waitFor();
    assert.deepEqual(await state(), beforeSave);
    assert.equal(await dialog.getByLabel('City 1', { exact: true }).inputValue(), 'Boston');
    await dialog.getByRole('button', { name: 'Refresh linked card 1', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save All (1)', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const after = await state();
    assert.equal(after.profiles[0].shippingCity, 'Boston'); assert.deepEqual(after.cards, beforeSave.cards);
    assert.equal(await page.evaluate(async () => {
      const s = (await import('/src/store/useProfileStore.ts')).useProfileStore.getState();
      return (await import('/src/utils/cardConsistency.ts')).linkedCardIssues(s.profiles[0], s.cards).length;
    }), 0);
    passed++; console.log(`PASS: ${profileOrigin} ${kind} Preview detects changed ${field}; refreshed review preserves draft edits.`);
  }

  for (const profileOrigin of ['unified', 'legacy', 'imported']) {
    await seed(profileOrigin); await editCard({ expirationMonth: '08' });
    const before = await state(); await openExport();
    const explanation = page.getByText('Why were it left out?', { exact: true }); await explanation.click();
    await page.getByText(/card changed after review/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Download CSV', exact: true }).isDisabled(), true);
    await page.getByLabel('Include incomplete', { exact: true }).check();
    assert.equal(await page.getByRole('button', { name: 'Download CSV', exact: true }).isDisabled(), true);
    await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openEditProfile('card-review'));
    const dialog = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
    await dialog.getByPlaceholder('New York', { exact: true }).fill('Boston');
    await dialog.getByRole('button', { name: 'Save as Complete', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'card changed after review' }).waitFor();
    assert.deepEqual(await state(), before);
    await dialog.getByRole('button', { name: 'Refresh card and saved billing for review', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save as Complete', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const output = await download();
    const row = await page.evaluate(async output => (await import('/src/utils/csvHandler.ts')).parseCsvFile(output).rows[0], output);
    assert.equal(row['Expiration Month'], '08'); assert.equal(row['Card Type'], 'Visa');
    assert.deepEqual((await state()).cards, before.cards);
    passed++; console.log(`PASS: ${profileOrigin} export blocks synchronized-but-unreviewed cards until explicit Single Editor review.`);
  }

  for (const profileOrigin of ['unified', 'legacy', 'imported']) {
    await seed(profileOrigin); const dialog = await openPreview();
    await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().deleteCard('card-a'));
    const before = await state();
    await dialog.getByRole('button', { name: 'Save All (1)', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'missing or removed' }).waitFor(); assert.deepEqual(await state(), before);
    await dialog.getByLabel('Payment reference 1', { exact: true }).selectOption('');
    await dialog.getByRole('button', { name: 'Save All (1)', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const p = (await state()).profiles[0]; assert.equal(p.cardId, undefined); assert.equal(p.cardReview, undefined);
    passed++; console.log(`PASS: ${profileOrigin} deleted card requires explicit No card resolution.`);
  }
  for (const profileOrigin of ['legacy', 'imported']) {
    await seed(profileOrigin, 'edit', true); const dialog = await openPreview();
    await dialog.getByRole('button', { name: 'Save All (1)', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'details differ or are incomplete' }).waitFor();
    await dialog.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    let p = (await state()).profiles[0]; assert.equal(p.status, 'incomplete'); assert.equal(p.expirationYear, undefined);
    assert.ok(p.incompleteReasons.some(reason => /details differ or are incomplete/.test(reason)));
    await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openEditProfile('card-review'));
    const single = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
    await single.getByRole('button', { name: 'Save as Complete', exact: true }).click();
    await single.getByRole('alert').filter({ hasText: 'details differ or are incomplete' }).waitFor();
    await single.getByRole('button', { name: 'Refresh card and saved billing for review', exact: true }).click();
    await single.getByRole('button', { name: 'Save as Complete', exact: true }).click(); await single.waitFor({ state: 'hidden' });
    p = (await state()).profiles[0]; assert.equal(p.status, 'complete'); assert.equal(p.expirationYear, '2030');
    passed++; console.log(`PASS: ${profileOrigin} ambiguous references remain Incomplete until explicitly reconciled.`);
  }

  await seed();
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts'); const p = useProfileStore.getState().profiles[0];
    useProfileStore.setState({ profiles: [p, { ...p, id: 'second', profileName: 'Second' }, { ...p, id: 'third', profileName: 'Third' }], selectedProfileIds: [p.id, 'second', 'third'] });
    useProfileStore.getState().setAssignCardModalOpen(true);
  });
  const cardsBefore = (await state()).cards;
  let assignment = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true });
  await assignment.getByLabel('Card to assign', { exact: true }).selectOption('card-b');
  await assignment.getByRole('button', { name: 'Assign to 3 Profiles', exact: true }).click(); await assignment.waitFor({ state: 'hidden' });
  assert.ok((await state()).profiles.every(p => p.cardId === 'card-b'));
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().setAssignCardModalOpen(true));
  assignment = page.getByRole('dialog', { name: 'Assign Card to Profiles', exact: true });
  await assignment.getByRole('button', { name: 'Rotate Multiple Cards', exact: true }).click();
  await assignment.getByRole('button', { name: 'Assign to 3 Profiles', exact: true }).click(); await assignment.waitFor({ state: 'hidden' });
  assert.deepEqual((await state()).profiles.map(p => p.cardId), ['card-a', 'card-b', 'card-a']); assert.deepEqual((await state()).cards, cardsBefore);
  passed++; console.log('PASS: manual assignment and rotation retain their card order and never alter vault records.');

  await seed('unified', 'new'); await openPreview('new');
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    globalThis.originalCardPreview = useProfileStore.getState().preview;
    useProfileStore.setState({ preview: null, activeTab: 'vault', cards: [useProfileStore.getState().cards[0]] });
  });
  await page.getByTitle('Edit card', { exact: true }).click();
  const vaultDialog = page.getByRole('dialog', { name: 'Edit Payment Card', exact: true });
  await vaultDialog.getByText('Exp Month', { exact: true }).locator('..').locator('select').selectOption('08');
  await vaultDialog.getByRole('button', { name: 'Save Changes', exact: true }).click(); await vaultDialog.waitFor({ state: 'hidden' });
  assert.equal((await state()).cards[0].expirationMonth, '08');
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.setState({ preview: globalThis.originalCardPreview, activeTab: 'profiles' }));
  const restoredPreview = page.getByRole('dialog', { name: 'Generation Preview', exact: true });
  await restoredPreview.getByRole('button', { name: 'Save All (1)', exact: true }).click();
  await restoredPreview.getByRole('alert').filter({ hasText: 'card changed after review' }).waitFor();
  await restoredPreview.getByRole('button', { name: 'Refresh linked card 1', exact: true }).click();
  await restoredPreview.getByRole('button', { name: 'Save All (1)', exact: true }).click(); await restoredPreview.waitFor({ state: 'hidden' });
  passed++; console.log('PASS: a real Card Vault form edit invalidates the original Preview until refreshed review.');
  for (const profileOrigin of ['unified', 'legacy', 'imported']) {
    await seed(profileOrigin, 'new'); const dialog = await openPreview('new');
    await editCard({ expirationMonth: '08' });
    await dialog.getByRole('button', { name: 'Save all as Incomplete', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    const kept = (await state()).profiles[0];
    assert.equal(kept.status, 'incomplete'); assert.equal(kept.expirationMonth, '12');
    assert.ok(kept.incompleteReasons.some(reason => /card changed after review/.test(reason)));
    await page.evaluate(async id => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().openEditProfile(id), kept.id);
    const single = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
    await single.getByRole('button', { name: 'Save as Complete', exact: true }).click();
    await single.getByRole('alert').filter({ hasText: 'card changed after review' }).waitFor();
    await single.getByRole('button', { name: 'Refresh card and saved billing for review', exact: true }).click();
    await single.getByRole('button', { name: 'Save as Complete', exact: true }).click(); await single.waitFor({ state: 'hidden' });
    assert.equal((await state()).profiles[0].expirationMonth, '08');
    passed++; console.log(`PASS: ${profileOrigin} stale drafts retain original payment values as Incomplete until explicitly reviewed.`);
  }
  await seed();
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    useProfileStore.getState().deleteCard('card-a'); useProfileStore.getState().openEditProfile('card-review');
  });
  const orphan = page.getByRole('dialog', { name: 'Edit Profile', exact: true });
  await orphan.getByRole('button', { name: 'Save as Complete', exact: true }).click();
  await orphan.getByRole('alert').filter({ hasText: 'reviewed payment reference was removed' }).waitFor();
  await orphan.getByRole('button', { name: 'Confirm no card', exact: true }).click();
  await orphan.getByRole('button', { name: 'Save as Complete', exact: true }).click(); await orphan.waitFor({ state: 'hidden' });
  assert.equal((await state()).profiles[0].cardReview, undefined);
  passed++; console.log('PASS: an automatically unbound profile requires explicit No card acknowledgement before completion.');
  await seed();
  await page.evaluate(async () => {
    const { useProfileStore } = await import('/src/store/useProfileStore.ts');
    const { bindPaymentCard } = await import('/src/utils/profileIdentity.ts');
    const s = useProfileStore.getState(), second = bindPaymentCard({ ...s.profiles[0], id: 'unaffected', profileName: 'Unaffected' }, s.cards[1]);
    useProfileStore.setState({ profiles: [s.profiles[0], second] });
    useProfileStore.getState().updateCard('card-a', { expirationMonth: '08' });
    useProfileStore.setState({ incompleteView: true });
  });
  let unexpectedDownloads = 0;
  const countDownload = () => { unexpectedDownloads++; }; page.on('download', countDownload);
  await page.getByRole('button', { name: /^All\s*2$/ }).click();
  await page.locator('.hc-export-menu').getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('dialog', { name: 'Export profiles', exact: true }).getByRole('button', { name: /^Export current scope/ }).click();
  const notice = await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.getState().toastMessage);
  assert.match(notice, /Card review.*No profiles exported/is); assert.equal(unexpectedDownloads, 0);
  page.off('download', countDownload);
  await page.evaluate(async () => (await import('/src/store/useProfileStore.ts')).useProfileStore.setState({ incompleteView: false, selectedProfileIds: ['unaffected'] }));
  const downloading = page.waitForEvent('download');
  downloading.catch(() => {});
  await page.locator('.hc-export-menu').getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('dialog', { name: 'Export profiles', exact: true }).getByRole('button', { name: 'Export selected profiles', exact: true }).click();
  const stream = await (await downloading).createReadStream(), chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const unaffectedCsv = Buffer.concat(chunks).toString('utf8');
  assert.match(unaffectedCsv, /Unaffected/); assert.ok(!unaffectedCsv.includes('"Card review"'));
  passed++; console.log('PASS: quick export reports affected profiles; explicitly selecting unaffected profiles still works.');
  assert.deepEqual(rendererErrors, []);
  console.log(`Card consistency browser cases: ${passed} passed, 0 failed.`);
} finally { await browser?.close(); server.kill(); }
