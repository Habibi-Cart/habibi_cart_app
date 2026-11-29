import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STANDARD_TEMPLATES, DEFAULT_TEMPLATE, DEFAULT_28_COLUMNS, SHIKARI_TEMPLATE, AYCD_TEMPLATE, reconcileTemplates } from '../src/data/templates';
import { exportProfiles, exportTemplateFile } from '../src/utils/profileExport';
import { parseCsvFile } from '../src/utils/csvHandler';
import { exportProfilesWithCards } from '../src/utils/cardCsv';
import { verifyExport } from '../src/utils/transferReview';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
import type { Profile } from '../src/types';

const profile: Profile = {
  id: 'test', profileName: 'Test profile', groupId: 'group-personal',
  email: 'test@example.com', onlyOneCheckout: true,
  shippingFirstName: 'Test', shippingLastName: 'Person', shippingName: 'Test Person',
  shippingPhone: '2122346789', shippingAddress1: '123 Test Road', shippingAddress2: 'Apt 007A',
  shippingCity: 'Hartford', shippingState: 'Connecticut', shippingZip: '06143', shippingCountry: 'United States',
  billingSameAsShipping: true, cardNumberLast4: '1111', encryptedCardNumber: 'pan', encryptedCardCvv: 'cvv',
  expirationMonth: '01', expirationYear: '2030', createdAt: '', updatedAt: ''
};

test('standard template exports contain blank native schemas without profile data', () => {
  for (const template of STANDARD_TEMPLATES.filter(t => t.format === 'csv')) {
    const file = exportTemplateFile(template);
    assert.equal(file.filename, `${template.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-template.csv`);
    const csv = parseCsvFile(file.content);
    assert.deepEqual(csv.headers, template.columns);
    assert.deepEqual(csv.rows, []);
  }
  const file = exportTemplateFile(AYCD_TEMPLATE);
  assert.equal(file.filename, 'aycd-template.json');
  assert.deepEqual(JSON.parse(file.content), [{
    name: '', notes: '',
    billingAddress: { name: '', email: '', phone: '', line1: '', line2: '', line3: '', postCode: '', city: '', country: '', state: '' },
    shippingAddress: { name: '', email: '', phone: '', line1: '', line2: '', line3: '', postCode: '', city: '', country: '', state: '' },
    paymentDetails: { nameOnCard: '', cardType: '', cardNumber: '', cardExpMonth: '', cardExpYear: '', cardCvv: '' },
    sameBillingAndShippingAddress: true, onlyCheckoutOnce: false, matchNameOnCardAndAddress: false
  }]);
});

test('older libraries gain all standards, deduplicate imported Shikari, and preserve custom templates and selections', () => {
  const imported = { ...SHIKARI_TEMPLATE, id: 'old-shikari', name: 'My Shikari', format: undefined, isDefault: false };
  const custom = { ...DEFAULT_TEMPLATE, id: 'custom', name: 'My CSV', columns: ['Custom'], mappings: { Custom: 'email' }, isDefault: false };
  const result = reconcileTemplates([{ ...DEFAULT_TEMPLATE, name: 'Old 28-column name' }, imported, custom], imported.id);
  assert.deepEqual(result.templates.map(template => template.name), [...STANDARD_TEMPLATES.map(t => t.name), 'My CSV']);
  assert.equal(result.activeTemplateId, SHIKARI_TEMPLATE.id);
  assert.deepEqual(result.templates[STANDARD_TEMPLATES.length], custom);
  assert.deepEqual(reconcileTemplates(result.templates, result.activeTemplateId), result);
  assert.equal(reconcileTemplates([custom], custom.id).activeTemplateId, custom.id);
  assert.equal(reconcileTemplates([], 'missing').activeTemplateId, DEFAULT_TEMPLATE.id);
  const edited = { ...imported, mappings: { ...imported.mappings, email: 'accountEmail' } };
  assert.equal(reconcileTemplates([edited]).templates.length, STANDARD_TEMPLATES.length + 1, 'Keep customized mappings');
  // The pre-2.1 28-column standard is recognised as Raw CSV, not kept as a custom copy.
  const legacy = { ...DEFAULT_TEMPLATE, id: 'old-standard', columns: DEFAULT_28_COLUMNS, mappings: Object.fromEntries(DEFAULT_28_COLUMNS.map(c => [c, c === 'Profile Name' ? 'profileName' : 'email'])) };
  assert.equal(reconcileTemplates([legacy], 'old-standard').activeTemplateId, DEFAULT_TEMPLATE.id);
  assert.equal(reconcileTemplates([legacy]).templates.length, STANDARD_TEMPLATES.length);
});

test('AYCD profile export preserves native nesting, booleans, leading zeros, billing, and decrypted cards', async () => {
  const bridge = {
    decryptCardNumber: async () => ({ value: '4111111111111111' }),
    decryptCardCvv: async () => ({ value: '007' }),
    encryptCardNumber: async () => ({ value: 'pan' }),
    encryptCardCvv: async () => ({ value: 'cvv' })
  };
  const separate = { ...profile, id: 'second', billingSameAsShipping: false, billingName: 'Other Person', billingAddress1: '456 Other Road', billingCity:'Albany', billingState:'NY', billingCountry:'US', billingZip: '00123', matchCardNameToShipping: true };
  const before = JSON.stringify([profile, separate]);
  const output = await exportProfilesWithCards([profile, separate], AYCD_TEMPLATE, [], bridge);
  const rows = JSON.parse(output);
  assert.equal(rows[0].name, 'Test profile');
  assert.deepEqual(rows[0].billingAddress, rows[0].shippingAddress);
  assert.equal(rows[0].shippingAddress.postCode, '06143');
  assert.equal(rows[0].shippingAddress.line2, 'Apt 007A');
  assert.equal(rows[0].shippingAddress.line3, '');
  assert.equal(rows[0].paymentDetails.cardNumber, '4111111111111111');
  assert.equal(rows[0].paymentDetails.cardCvv, '007');
  assert.equal(rows[0].paymentDetails.cardExpMonth, '01');
  assert.equal(rows[0].sameBillingAndShippingAddress, true);
  assert.equal(rows[0].onlyCheckoutOnce, true);
  assert.equal(rows[0].matchNameOnCardAndAddress, false);
  assert.equal(rows[1].billingAddress.postCode, '00123');
  assert.equal(rows[1].billingAddress.line1, '456 Other Road');
  assert.equal(rows[1].sameBillingAndShippingAddress, false);
  assert.equal(rows[1].matchNameOnCardAndAddress, true);
  assert.equal(JSON.stringify([profile, separate]), before);
  verifyExport(output, [profile, separate], AYCD_TEMPLATE);
  rows[0].onlyCheckoutOnce = 'true';
  assert.throws(() => verifyExport(JSON.stringify(rows), [profile, separate], AYCD_TEMPLATE), /verification failed/);
  const preview = JSON.parse(exportProfiles([profile], AYCD_TEMPLATE));
  assert.equal(preview[0].paymentDetails.cardNumber, '****1111');
  assert.equal(preview[0].paymentDetails.cardCvv, '');
  await assert.rejects(exportProfilesWithCards([{ ...profile, encryptedCardNumber: undefined }], AYCD_TEMPLATE, [], bridge), /only a card reference/);
});

test('backup restore installs standards and retains AYCD as active', () => {
  const backup = { profiles: [], templates: [], activeTemplateId: 'missing' };
  assert.deepEqual(parseLibraryBackup(JSON.stringify(backup)).templates, STANDARD_TEMPLATES);
  const restored = parseLibraryBackup(JSON.stringify({ ...backup, templates: STANDARD_TEMPLATES, activeTemplateId: AYCD_TEMPLATE.id }));
  assert.equal(restored.activeTemplateId, AYCD_TEMPLATE.id);
});

test('store hydration, protected actions, custom deletion, and reset retain all three standards', async () => {
  const memory = new Map<string, string>();
  Object.assign(globalThis, { window: { localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key)
  } } });
  const { useProfileStore } = await import('../src/store/useProfileStore');
  memory.set('profileforge_storage', JSON.stringify({ version: 1, state: {
    templates: [{ ...DEFAULT_TEMPLATE, name: 'Old standard' }, { ...SHIKARI_TEMPLATE, id: 'imported', isDefault: false }], activeTemplateId: 'imported'
  } }));
  await useProfileStore.persist.rehydrate();
  assert.deepEqual(useProfileStore.getState().templates, STANDARD_TEMPLATES);
  assert.equal(useProfileStore.getState().activeTemplateId, SHIKARI_TEMPLATE.id);
  for (const template of STANDARD_TEMPLATES) {
    useProfileStore.getState().updateTemplate(template.id, { name: 'Edited', isDefault: false });
    useProfileStore.getState().deleteTemplate(template.id);
  }
  assert.deepEqual(useProfileStore.getState().templates, STANDARD_TEMPLATES);
  useProfileStore.getState().addTemplate({ ...DEFAULT_TEMPLATE, name: 'Custom', columns: ['Custom'], mappings: { Custom: 'email' } });
  const custom = useProfileStore.getState().templates.at(-1)!;
  assert.equal(custom.isDefault, false);
  useProfileStore.getState().setActiveTemplateId(custom.id);
  useProfileStore.getState().deleteTemplate(custom.id);
  assert.equal(useProfileStore.getState().activeTemplateId, DEFAULT_TEMPLATE.id);
  useProfileStore.getState().resetToEmptyLibrary();
  assert.deepEqual(useProfileStore.getState().templates, STANDARD_TEMPLATES);
  useProfileStore.setState({ restoreRecovery: { profiles: [], groups: [], cards: [], savedAddresses: [], savedLists: [], templates: [DEFAULT_TEMPLATE], activeTemplateId: DEFAULT_TEMPLATE.id, filterGroupId: 'all' } });
  useProfileStore.getState().recoverBeforeRestore();
  assert.deepEqual(useProfileStore.getState().templates, STANDARD_TEMPLATES);
});
