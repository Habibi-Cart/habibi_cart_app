import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAddress } from '../src/utils/addressFormatter';
import { normalizeName, formatPhoneNumber } from '../src/utils/nameNormalizer';
import { validateProfile } from '../src/utils/validator';
import { exportProfilesToCsv, parseCsvFile, DEFAULT_28_COLUMNS, RAW_CSV_COLUMNS, DEFAULT_TEMPLATE } from '../src/utils/csvHandler';
import { reconcileTemplates } from '../src/data/templates';
import { importProfileRows } from '../src/utils/cardCsv';
import { generateAddressJigs, jigName, jigEmail, jigPhone } from '../src/utils/jigEngine';
import { firstNameVariants, lastNameVariants } from '../src/data/nameVariations';
import type { Profile, Template } from '../src/types';

// Independent expected schemas: never change the production format to accommodate this gate.
const RAW_HEADERS = ['Email Address', 'Profile Name', 'Only One Checkout', 'Name on Card', 'Card Type', 'Card Number', 'Expiration Month', 'Expiration Year', 'CVV', 'Same Billing/Shipping', 'Shipping Name', 'Shipping Phone', 'Shipping Address', 'Shipping Address 2', 'Shipping Address 3', 'Shipping Post Code', 'Shipping City', 'Shipping State', 'Shipping Country', 'Billing Name', 'Billing Phone', 'Billing Address', 'Billing Address 2', 'Billing Address 3', 'Billing Post Code', 'Billing City', 'Billing State', 'Billing Country', 'Size (Optional)'];
const LEGACY_HEADERS = ['Profile Name', 'Email Address', 'Only One Checkout', 'Name on Card', 'Card Type', 'Card Number', 'Expiration Month', 'Expiration Year', 'CVV', 'Shipping Name', 'Shipping Phone', 'Shipping Address', 'Shipping Address 2', 'Shipping Post Code', 'Shipping City', 'Shipping State', 'Shipping Country', 'Billing Name', 'Billing Phone', 'Billing Address', 'Billing Address 2', 'Billing Post Code', 'Billing City', 'Billing State', 'Billing Country', 'Same Billing/Shipping', 'Account Email', 'Password'];
const profile: Profile = {
  id: 'fictional-engine', profileName: 'Fictional engine fixture', groupId: 'fictional-group', onlyOneCheckout: true, email: 'fictional@example.invalid', accountEmail: 'login@example.invalid', password: 'fictional-password',
  shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '2125550199', shippingAddress1: '123 Fake St', shippingAddress2: 'Apt 007', shippingCity: 'New York', shippingState: 'NY', shippingZip: '10001', shippingCountry: 'US',
  billingSameAsShipping: false, billingFirstName: 'Jane', billingLastName: 'Doe', billingName: 'Jane Doe', billingPhone: '2125550100', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
  nameOnCard: 'Jane Doe', cardType: 'Visa', cardNumberLast4: '0000', expirationMonth: '08', expirationYear: '2030', createdAt: 'original', updatedAt: 'original'
};
const legacy: Template = { ...DEFAULT_TEMPLATE, id: 'fictional-legacy-28', name: 'Legacy 28-column fixture', columns: [...LEGACY_HEADERS], mappings: { ...DEFAULT_TEMPLATE.mappings, 'Account Email': 'accountEmail', Password: 'password' } };

test('engine: name normalization preserves supported punctuation', () => {
  assert.equal(normalizeName('jOhN'), 'John');
  assert.equal(normalizeName("o'connor"), "O'Connor");
  assert.equal(normalizeName('mary-jane   watson'), 'Mary-Jane Watson');
});

test('engine: address formatting preserves street and explicit unit identifiers', () => {
  const a = formatAddress('123 Fake Street', 'Floor 1', { standardizeStreetSuffix: true, normalizeCapitalization: true, formatUnitInfo: true, moveUnitToLine2: true });
  assert.equal(a.formattedAddress1, '123 Fake St'); assert.match(a.formattedAddress2, /Fl 1/);
  const b = formatAddress('500 boulevard east apt 4b', '', { standardizeStreetSuffix: true, normalizeCapitalization: true, formatUnitInfo: true, moveUnitToLine2: true });
  assert.match(b.formattedAddress1, /Blvd/); assert.match(b.formattedAddress2, /Apt 4B/);
});

test('engine: phone formatting retains actual national digits', () => {
  assert.equal(formatPhoneNumber('12125550199'), '(212) 555-0199');
  assert.equal(jigPhone('(212) 555-0143', 1).replace(/\D/g, ''), '2125550143');
});

test('engine: current Raw CSV has exactly 29 independently expected headers in order', () => {
  const snapshot = JSON.stringify(profile);
  const parsed = parseCsvFile(exportProfilesToCsv([profile], DEFAULT_TEMPLATE));
  assert.equal(RAW_HEADERS.length, 29); assert.deepEqual(RAW_CSV_COLUMNS, RAW_HEADERS); assert.deepEqual(parsed.headers, RAW_HEADERS);
  assert.equal(parsed.rows.length, 1); assert.equal(parsed.rows[0]['Billing Name'], 'Jane Doe'); assert.equal(parsed.rows[0]['Billing Phone'], '2125550100'); assert.equal(parsed.rows[0]['Shipping Address 2'], 'Apt 007');
  assert.equal(JSON.stringify(profile), snapshot);
});

test('engine: explicit legacy CSV retains all 28 columns and split account fields', async () => {
  assert.equal(LEGACY_HEADERS.length, 28); assert.deepEqual(DEFAULT_28_COLUMNS, LEGACY_HEADERS);
  const parsed = parseCsvFile(exportProfilesToCsv([profile], legacy)); assert.deepEqual(parsed.headers, LEGACY_HEADERS);
  assert.equal(parsed.rows[0]['Account Email'], profile.accountEmail); assert.equal(parsed.rows[0].Password, profile.password);
  const [imported] = await importProfileRows(parsed.rows, profile.groupId);
  assert.equal(imported.shippingName, 'John Smith'); assert.equal(imported.billingName, 'Jane Doe'); assert.equal(imported.billingPhone, '2125550100'); assert.equal(imported.billingAddress2, 'Suite 007');
  assert.equal(imported.accountEmail, profile.accountEmail); assert.equal(imported.password, profile.password);
});

test('engine: restored legacy standard is recognized as current Raw CSV without changing its schema', () => {
  const result = reconcileTemplates([legacy], legacy.id);
  assert.equal(result.activeTemplateId, DEFAULT_TEMPLATE.id);
  assert.deepEqual(result.templates.find(t => t.id === DEFAULT_TEMPLATE.id)!.columns, RAW_HEADERS);
  assert.deepEqual(legacy.columns, LEGACY_HEADERS);
});

test('engine: validation accepts the complete fixture and retains invalid billing/email/address errors', () => {
  assert.equal(validateProfile(profile, [profile]).status, 'valid');
  const invalid = { ...profile, email: 'invalid-email', shippingZip: '', billingName: 'Invalid 123', fallbackPermitted: true, generationTier: 'fallback_overflow' as const };
  const result = validateProfile(invalid, [invalid]); assert.equal(result.status, 'error');
  assert.ok(result.issues.some(i => i.field === 'billingName' && i.severity === 'error')); assert.ok(result.issues.some(i => i.field === 'email' && i.severity === 'error')); assert.ok(result.issues.some(i => i.field === 'shippingZip' && i.severity === 'error'));
});

test('engine: houses retain blank secondary under all flags; apartments retain their actual type and unit', () => {
  const options = { addressType: 'house' as const, allowSyntheticDescriptors: true };
  const houses = generateAddressJigs('24 Fisk Road', '', 15, options, () => 0.5);
  assert.equal(houses.length, 1); assert.ok(houses.every(j => !j.synthetic && !j.address2 && j.propertyType === 'house' && /unverified/i.test(j.description)));
  assert.ok(houses.every(j => formatAddress(j.address1).formattedAddress1 === '24 Fisk Rd'));
  assert.equal(generateAddressJigs('24 Fisk Road', '', 15, { ...options, allowSyntheticDescriptors: false }).length, 1);
  const apartments = generateAddressJigs('24 Fisk Road', 'Apt B100', 10, { addressType: 'apartment', allowSyntheticDescriptors: false }, () => 0.5);
  assert.equal(apartments.length, 7); assert.ok(apartments.every(j => !j.synthetic && j.unitId === 'B100' && /B100/i.test(j.address1 + ' ' + j.address2)));
});

test('engine: name variations use the supported existing family/initial pools deterministically', () => {
  for (const mode of ['family', 'initial'] as const) for (const index of [0, 2]) {
    const next = jigName('John', 'Smith', index, mode);
    assert.ok(firstNameVariants('John', mode).includes(next.firstName)); assert.ok(lastNameVariants('Smith').includes(next.lastName));
    assert.equal(next.fullName, `${next.firstName} ${next.lastName}`); assert.deepEqual(next, jigName('John', 'Smith', index, mode));
  }
});

test('engine: Gmail aliases preserve their mailbox and other email providers remain unchanged', () => {
  const alias = jigEmail('fictional.owner@gmail.com', 0);
  assert.notEqual(alias, 'fictional.owner@gmail.com'); assert.equal(alias.split('@')[0].split('+')[0].replaceAll('.', ''), 'fictionalowner');
  assert.equal(jigEmail('fictional@example.invalid', 0), 'fictional@example.invalid');
});
