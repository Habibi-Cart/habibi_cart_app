import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference, Profile, Template } from '../src/types';
import { importProfileRows, exportProfilesWithCards } from '../src/utils/cardCsv';
import { parseCsvFile, profileExportValues, profileToRow } from '../src/utils/csvHandler';
import { DEFAULT_TEMPLATE, RAW_CSV_COLUMNS, DEFAULT_28_COLUMNS, AYCD_TEMPLATE } from '../src/data/templates';
import { exportProfiles } from '../src/utils/profileExport';
import { rowToImportedProfile, resolveImportMapping, type ImportMapping } from '../src/utils/profileImport';
import { bindPaymentCard, preserveCoreIdentity } from '../src/utils/profileIdentity';
import { reviewExport, verifyExport } from '../src/utils/transferReview';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const shipping = { shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US' };
const row = { profileName: 'Billing transfer', email: 'transfer@example.invalid', password: '', ...shipping, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999', billingAddress1: '123 Main Street', billingAddress2: 'Apt 100', billingCity: 'Troy', billingState: 'NY', billingZip: '12207', billingCountry: 'US', nameOnCard: 'Jane Doe' };
const billingFields = ['billingName', 'billingFirstName', 'billingLastName', 'billingPhone', 'billingAddress1', 'billingAddress2', 'billingCity', 'billingState', 'billingZip', 'billingCountry'] as const;
const mapping: ImportMapping = { fields: Object.fromEntries([...Object.keys(row), 'billingSameAsShipping'].map(key => [key, key])) };
const plain: Template = { ...DEFAULT_TEMPLATE, id: 'plain', columns: Object.keys(row), mappings: mapping.fields };
const parsed = (input: Record<string, string>) => rowToImportedProfile(input, mapping, 0, 'home').profile;
const asProfile = (input = parsed(row)): Profile => ({ ...input, id: 'transfer', createdAt: 'original', updatedAt: 'original' });
const setup = () => store.setState({ profiles: [], cards: [], history: [], preview: null, groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }] });

test('reported same-street/ZIP import preserves Jane Doe, billing phone and Troy through save/export', async () => {
  setup();
  const [imported] = await importProfileRows([row], 'home', undefined, mapping);
  assert.equal(imported.billingSameAsShipping, false);
  assert.equal(store.getState().bulkAddProfiles([imported]), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.status, 'complete');
  const output = parseCsvFile(await exportProfilesWithCards([saved], plain)).rows[0];
  for (const key of billingFields) assert.equal(output[key], row[key]);
  assert.equal(output.shippingName, 'John Smith'); assert.equal(output.shippingCity, 'Albany');
  assert.equal(output.password, '');
});

for (const key of billingFields) test(`any supplied ${key} conflict disables inferred and explicitly true same-as-shipping`, () => {
  const matching = { ...row, ...Object.fromEntries(billingFields.map(key => [key, shipping[key.replace('billing', 'shipping') as keyof typeof shipping]])) };
  const changed = { ...matching, [key]: key.includes('Name') ? 'Different' : 'different value' };
  for (const flag of [undefined, 'true', '1']) {
    const input = { ...changed, ...(flag ? { billingSameAsShipping: flag } : {}) };
    assert.equal(parsed(input).billingSameAsShipping, false);
    assert.equal(parsed(input)[key], changed[key]);
  }
  if (key !== 'billingAddress1') assert.equal(parsed({ ...changed, billingAddress1: '' }).billingSameAsShipping, false, 'A missing street must not hide supplied contact/city conflicts');
});

test('matching and wholly omitted billing retain intentional same-as-shipping behavior', () => {
  const matching = { ...row, ...Object.fromEntries(billingFields.map(key => [key, shipping[key.replace('billing', 'shipping') as keyof typeof shipping]])), nameOnCard: 'John Smith' };
  assert.equal(parsed(matching).billingSameAsShipping, true);
  const omitted = Object.fromEntries(Object.entries(matching).filter(([key]) => !key.startsWith('billing')));
  const p = asProfile(parsed(omitted));
  assert.equal(p.billingSameAsShipping, true);
  assert.equal(p.billingPhone, ''); assert.equal(p.billingCountry, '');
  const values = profileExportValues(p);
  assert.equal(values.billingName, 'John Smith'); assert.equal(values.billingPhone, shipping.shippingPhone);
  assert.equal(values.billingAddress1, shipping.shippingAddress1);
  assert.equal(parsed({ ...matching, billingSameAsShipping: 'false' }).billingSameAsShipping, false);
});

test('partial separate billing stays Incomplete without inventing missing fields, even when Include incomplete is requested', () => {
  setup();
  const input = { ...row, billingSameAsShipping: 'false', billingPhone: '', billingCity: '', billingCountry: '', billingName: 'Invalid 123' };
  const imported = parsed(input);
  assert.equal(imported.billingPhone, ''); assert.equal(imported.billingCountry, '');
  assert.equal(store.getState().bulkAddProfiles([imported]), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.status, 'incomplete');
  assert.ok(saved.incompleteReasons!.some(reason => /Billing city/.test(reason)));
  assert.ok(saved.incompleteReasons!.some(reason => /Billing country/.test(reason)));
  assert.equal(reviewExport([saved], true).profiles.length, 0);
  assert.throws(() => exportProfiles([saved], DEFAULT_TEMPLATE), /billing|Billing/);
  const values = profileToRow(saved, plain);
  assert.equal(values.billingPhone, ''); assert.equal(values.billingCountry, '');
  assert.equal(values.billingName, 'Invalid 123');
});

test('partial matching billing needs an explicit same-as-shipping request; country names still receive strict ZIP checks', () => {
  setup();
  const input = { profileName: row.profileName, email: row.email, ...shipping, billingName: shipping.shippingName, billingAddress1: shipping.shippingAddress1 };
  const partial = parsed(input);
  assert.equal(partial.billingSameAsShipping, false);
  assert.equal(partial.billingPhone, ''); assert.equal(partial.billingCountry, '');
  assert.equal(store.getState().bulkAddProfiles([partial]), undefined);
  assert.equal(store.getState().profiles[0].status, 'incomplete');
  assert.equal(parsed({ ...input, billingSameAsShipping: 'true' }).billingSameAsShipping, true);
  const invalid = asProfile(parsed({ ...row, billingCountry: 'United States', billingZip: 'invalid' }));
  assert.throws(() => exportProfiles([invalid], plain), /Billing US ZIP/);
  assert.equal(invalid.billingCountry, 'United States'); assert.equal(invalid.billingZip, 'invalid');
});

test('plain mappings retain exact billing text, leading zeros, quoting and a blank password', async () => {
  setup();
  const input = { ...row, billingPhone: '001234567890', billingZip: '00123', billingState: 'New York', billingCountry: 'United States', billingName: 'Jane  Doe', billingAddress1: ' 123 Main Street ', billingAddress2: 'Suite "B", Floor 2\nDesk 007' };
  const imported = parsed(input);
  for (const key of billingFields) assert.equal(imported[key], input[key]);
  assert.equal(store.getState().bulkAddProfiles([imported]), undefined);
  const saved = store.getState().profiles[0];
  const csv = await exportProfilesWithCards([saved], plain);
  const output = parseCsvFile(csv);
  assert.deepEqual(output.headers, plain.columns);
  for (const key of billingFields) assert.equal(output.rows[0][key], input[key]);
  assert.equal(output.rows[0].password, '');
  verifyExport(csv, [saved], plain);
});

test('Raw CSV headers and column order remain exact while split contact values survive CSV and AYCD JSON', async () => {
  const p = asProfile();
  const output = parseCsvFile(await exportProfilesWithCards([p], DEFAULT_TEMPLATE));
  const originalHeaders = ['Email Address', 'Profile Name', 'Only One Checkout', 'Name on Card', 'Card Type', 'Card Number', 'Expiration Month', 'Expiration Year', 'CVV', 'Same Billing/Shipping', 'Shipping Name', 'Shipping Phone', 'Shipping Address', 'Shipping Address 2', 'Shipping Address 3', 'Shipping Post Code', 'Shipping City', 'Shipping State', 'Shipping Country', 'Billing Name', 'Billing Phone', 'Billing Address', 'Billing Address 2', 'Billing Address 3', 'Billing Post Code', 'Billing City', 'Billing State', 'Billing Country', 'Size (Optional)'];
  assert.deepEqual(RAW_CSV_COLUMNS, originalHeaders);
  assert.deepEqual(output.headers, originalHeaders);
  assert.equal(output.rows[0]['Billing Name'], row.billingName);
  assert.equal(output.rows[0]['Billing Phone'], row.billingPhone);
  assert.equal(output.rows[0]['Billing City'], row.billingCity);
  const reimported = await importProfileRows(output.rows, 'home', undefined, resolveImportMapping(output.headers));
  for (const key of billingFields) assert.equal(reimported[0][key], row[key]);
  const legacyTemplate = { ...DEFAULT_TEMPLATE, columns: DEFAULT_28_COLUMNS, mappings: { ...DEFAULT_TEMPLATE.mappings, 'Account Email': 'accountEmail', Password: 'password' } };
  assert.deepEqual(parseCsvFile(exportProfiles([p], legacyTemplate)).headers, DEFAULT_28_COLUMNS);
  const json = JSON.parse(exportProfiles([p], AYCD_TEMPLATE))[0];
  assert.equal(json.billingAddress.name, row.billingName); assert.equal(json.billingAddress.phone, row.billingPhone); assert.equal(json.billingAddress.city, 'Troy');
});

test('older snapshot-free records with a stale true flag preserve supplied billing address values on export', () => {
  const p = { ...asProfile(), billingSameAsShipping: true };
  const before = structuredClone(p);
  const output = profileExportValues(p);
  for (const key of billingFields) assert.equal(output[key], p[key]);
  assert.equal(output.billingCity, 'Troy');
  assert.equal(output.billingSameAsShipping, 'FALSE', 'A stale flag must not tell the receiving bot to discard billing');
  assert.deepEqual(p, before);
  const generated = preserveCoreIdentity(p);
  assert.equal(profileExportValues(generated).billingCity, 'Albany', 'Existing generated-profile address synchronization stays intact');
  assert.throws(() => exportProfiles([{ ...p, billingZip: 'invalid' }], DEFAULT_TEMPLATE), /Billing US ZIP/);
});

for (const origin of ['legacy', 'imported', 'unified'] as const) test(`${origin} explicit billing contact survives export with same-as-shipping enabled`, () => {
  let p = { ...asProfile(), billingSameAsShipping: true, ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {}) };
  if (origin !== 'imported') p = preserveCoreIdentity(p);
  const before = structuredClone(p);
  const output = parseCsvFile(exportProfiles([p], DEFAULT_TEMPLATE)).rows[0];
  assert.equal(output['Billing Name'], 'Jane Doe'); assert.equal(output['Billing Phone'], '8459999999');
  assert.deepEqual(p, before);
});

test('linked-card conflicts are reported before unlocking details and never overwrite imported billing or the card', async () => {
  const card: CardReference = { id: 'linked', nickname: 'Synthetic reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: row.billingPhone, address1: row.billingAddress1, address2: row.billingAddress2, city: 'Different City', state: 'NY', zip: row.billingZip, country: 'US' } };
  const linked = bindPaymentCard(asProfile(), card, false);
  const before = structuredClone({ linked, card });
  await assert.rejects(exportProfilesWithCards([linked], DEFAULT_TEMPLATE, [card], undefined, [], { allowCardReferences: true }), /Billing city conflicts with the linked card/);
  const review = reviewExport([linked], false, [card]);
  assert.equal(review.profiles.length, 0);
  assert.ok(review.omitted[0].reasons.some(reason => /Billing city conflicts/.test(reason)));
  assert.deepEqual({ linked, card }, before);
  const matching = { ...card, billing: { ...card.billing!, city: row.billingCity } };
  await assert.rejects(exportProfilesWithCards([linked], DEFAULT_TEMPLATE, [matching], undefined, [], { allowCardReferences: true }), /card changed after review/);
  const output = parseCsvFile(await exportProfilesWithCards([bindPaymentCard(linked, matching, false)], DEFAULT_TEMPLATE, [matching], undefined, [], { allowCardReferences: true })).rows[0];
  assert.equal(output['Billing City'], row.billingCity);
  assert.equal(linked.cardId, card.id);
});

test('live card refresh preserves explicit billing text and keeps payment fields as text', async () => {
  const p = asProfile(parsed({ ...row, billingName: 'Jane  Doe', billingCountry: 'United States', billingState: 'New York', billingPhone: '+1 (845) 999-9999' }));
  p.cardId = 'linked';
  const card: CardReference = { id: 'linked', nickname: 'Synthetic reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '0042', expirationMonth: '08', expirationYear: '2030', createdAt: 'original', billing: { phone: row.billingPhone, address1: row.billingAddress1, address2: row.billingAddress2, city: row.billingCity, state: 'NY', zip: row.billingZip, country: 'United States' } };
  Object.assign(p, { cardType: card.brand, cardNumberLast4: card.last4, expirationMonth: card.expirationMonth, expirationYear: card.expirationYear });
  const before = structuredClone({ p, card });
  const template = { ...plain, columns: [...plain.columns, 'Card reference', 'Month'], mappings: { ...plain.mappings, 'Card reference': 'cardNumber', Month: 'expirationMonth' } };
  const csv = await exportProfilesWithCards([p], template, [card], undefined, [], { allowCardReferences: true });
  const output = parseCsvFile(csv).rows[0];
  for (const key of billingFields) assert.equal(output[key], p[key]);
  assert.equal(output['Card reference'], '****0042'); assert.equal(output.Month, '08');
  verifyExport(csv, [p], template);
  assert.deepEqual({ p, card }, before);
});

for (const [field, value, message] of [
  ['phone', '8458888888', /Billing phone conflicts/], ['address1', '500 Different Road', /Billing street address conflicts/],
  ['address2', 'Suite 200', /Billing address line 2 conflicts/], ['city', 'Different City', /Billing city conflicts/],
  ['state', 'NJ', /Billing state conflicts/], ['zip', '00123', /Billing postal code conflicts/], ['country', 'CA', /Billing country conflicts/]
] as const) test(`live card ${field} conflicts are visible in review and block export before decryption`, async () => {
  const card: CardReference = { id: 'linked', nickname: 'Synthetic reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', encryptedCardNumber: 'synthetic-token', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { phone: row.billingPhone, address1: row.billingAddress1, address2: row.billingAddress2, city: row.billingCity, state: 'NY', zip: row.billingZip, country: 'US', [field]: value } };
  const p = { ...asProfile(), cardId: card.id };
  let unlocks = 0;
  const bridge = { decryptCardNumber: async () => { unlocks++; return { value: '' }; }, decryptCardCvv: async () => { unlocks++; return { value: '' }; }, encryptCardNumber: async () => ({ value: '' }), encryptCardCvv: async () => ({ value: '' }) };
  const before = structuredClone({ p, card });
  await assert.rejects(exportProfilesWithCards([p], DEFAULT_TEMPLATE, [card], bridge), message);
  assert.equal(unlocks, 0);
  for (const include of [true, false]) {
    const review = reviewExport([p], include, [card]);
    assert.equal(review.profiles.length, 0);
    assert.ok(review.omitted[0].reasons.some(reason => message.test(reason)));
  }
  assert.deepEqual({ p, card }, before);
});
