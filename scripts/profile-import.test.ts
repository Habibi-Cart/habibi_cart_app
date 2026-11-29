import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeImportHeader, resolveImportMapping, rowToImportedProfile } from '../src/utils/profileImport';
import { importProfileRows } from '../src/utils/cardCsv';
import { DEFAULT_TEMPLATE, SHIKARI_TEMPLATE, STANDARD_TEMPLATES } from '../src/data/templates';

const bridge = {
  encryptCardNumber: async (value: string) => ({ value: `enc-${value.slice(-4)}` }),
  encryptCardCvv: async () => ({ value: 'enc-cvv' }),
  decryptCardNumber: async () => ({ value: '' }),
  decryptCardCvv: async () => ({ value: '' })
};

test('header names match regardless of case, spacing, punctuation and common abbreviations', () => {
  for (const header of ['Shipping Address Line 1', 'shipping_address_1', 'shippingAddress1', 'Ship Addr 1']) assert.equal(normalizeImportHeader(header), 'shippingaddress1');
  assert.equal(normalizeImportHeader('E-mail'), 'email');
  assert.equal(normalizeImportHeader('Shipping Post Code'), 'shippingzip');
  assert.equal(normalizeImportHeader('Card Exp Month'), 'cardexpirationmonth');
});

test('the Raw CSV template is detected and every column with profile data is mapped', () => {
  const mapping = resolveImportMapping(DEFAULT_TEMPLATE.columns, STANDARD_TEMPLATES);
  assert.equal(mapping.template?.id, DEFAULT_TEMPLATE.id);
  assert.equal(mapping.templateMatched, DEFAULT_TEMPLATE.columns.length);
  assert.deepEqual(Object.entries(mapping.fields).filter(([, f]) => !f).map(([h]) => h), ['Shipping Address 3', 'Billing Address 3', 'Size (Optional)']);
  assert.equal(resolveImportMapping(SHIKARI_TEMPLATE.columns).template?.id, SHIKARI_TEMPLATE.id);
});

test('a bot export with split names, Address 1 columns and a combined expiry imports every field', async () => {
  const row = {
    'Profile Name': 'Drop 1', 'Email': 'dan@example.com', 'Phone': '(212) 555-0123',
    'Shipping First Name': 'Dan', 'Shipping Last Name': 'Test', 'Shipping Address 1': '1 Main St', 'Shipping Address 2': 'Apt 4',
    'Shipping City': 'Albany', 'Shipping State': 'New York', 'Shipping Zip': '12207', 'Shipping Country': 'United States',
    'Billing First Name': 'Pat', 'Billing Last Name': 'Payer', 'Billing Address 1': '9 Bill Rd', 'Billing City': 'Troy', 'Billing State': 'NY', 'Billing Zip': '12180', 'Billing Country': 'US',
    'Card Holder Name': 'Pat Payer', 'Card Number': '4111 1111 1111 1111', 'Card Expiry': '8/29', 'Card CVV': '123', 'One Checkout Per Profile': 'false', 'Notes': 'ignored'
  };
  const mapping = resolveImportMapping(Object.keys(row));
  assert.equal(mapping.fields.Notes, '');
  const [p] = await importProfileRows([row], 'g', bridge, mapping);
  assert.equal(p.shippingFirstName, 'Dan');
  assert.equal(p.shippingName, 'Dan Test');
  assert.equal(p.shippingPhone, '(212) 555-0123');
  assert.equal(p.shippingAddress1, '1 Main St');
  assert.equal(p.shippingAddress2, 'Apt 4');
  assert.equal(p.shippingState, 'NY');
  assert.equal(p.shippingCountry, 'US');
  assert.equal(p.billingSameAsShipping, false);
  assert.equal(p.billingName, 'Pat Payer');
  assert.equal(p.billingAddress1, '9 Bill Rd');
  assert.equal(p.nameOnCard, 'Pat Payer');
  assert.equal(p.cardType, 'Visa');
  assert.equal(p.cardNumberLast4, '1111');
  assert.equal(p.encryptedCardNumber, 'enc-1111');
  assert.equal(p.encryptedCardCvv, 'enc-cvv');
  assert.equal(p.expirationMonth, '08');
  assert.equal(p.expirationYear, '29');
  assert.equal(p.onlyOneCheckout, false);
  assert.ok(!JSON.stringify(p).includes('4111111111111111'));
});

test('absent billing follows shipping, partial separate billing is preserved, and full names split', () => {
  const headers = ['Name', 'Full Name', 'Address', 'Zip', 'Billing Address', 'Billing Zip'];
  const mapping = resolveImportMapping(headers);
  const blank = rowToImportedProfile({ Name: 'A', 'Full Name': 'Mary Ann Lee', Address: '1 Main', Zip: '1', 'Billing Address': '', 'Billing Zip': '' }, mapping, 0, 'g').profile;
  assert.equal(blank.billingSameAsShipping, true);
  assert.equal(blank.shippingFirstName, 'Mary');
  assert.equal(blank.shippingLastName, 'Ann Lee');
  const identical = rowToImportedProfile({ Name: 'A', 'Full Name': 'X Y', Address: '1 MAIN', Zip: '1', 'Billing Address': '1 main', 'Billing Zip': '1' }, mapping, 0, 'g').profile;
  assert.equal(identical.billingSameAsShipping, false, 'Partial billing text must not be filled from shipping');
  assert.equal(identical.billingAddress1, '1 main');
  assert.equal(rowToImportedProfile({ Name: '' }, mapping, 4, 'g').profile.profileName, 'IMPORTED-5');
});

test('a chosen template wins over auto-detection and custom templates are recognised', () => {
  const custom = { ...DEFAULT_TEMPLATE, id: 'mine', name: 'Mine', isDefault: false, columns: ['Who', 'Mail', 'Road'], mappings: { Who: 'profileName', Mail: 'email', Road: 'shippingAddress1' } };
  const mapping = resolveImportMapping(['Who', 'Mail', 'Road'], [...STANDARD_TEMPLATES, custom]);
  assert.equal(mapping.template?.id, 'mine');
  assert.deepEqual(mapping.fields, { Who: 'profileName', Mail: 'email', Road: 'shippingAddress1' });
  assert.equal(resolveImportMapping(['Who'], [...STANDARD_TEMPLATES, custom], 'mine').template?.id, 'mine');
});
