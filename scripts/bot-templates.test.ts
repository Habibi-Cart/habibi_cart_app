import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { STANDARD_TEMPLATES, DEFAULT_TEMPLATE, HALO_TEMPLATE, HAYHA_TEMPLATE, NSB_TEMPLATE, REFRACT_TEMPLATE, SHIKARI_TEMPLATE, STELLAR_AIO_TEMPLATE, SWFT_AIO_TEMPLATE, VALOR_TEMPLATE, AYCD_TEMPLATE } from '../src/data/templates';
import { exportProfilesWithCards, importProfileRows } from '../src/utils/cardCsv';
import { parseCsvFile, profileExportValues } from '../src/utils/csvHandler';
import { exportProfiles, exportTemplateFile } from '../src/utils/profileExport';
import { importCoverage, parseProfileFile, resolveImportMapping, templateFromImport } from '../src/utils/profileImport';
import { verifyExport } from '../src/utils/transferReview';
import { decodeExpression, evaluateExpression } from '../src/utils/templateExpressions';
import { completionReasons } from '../src/utils/profileWorkflow';

// Synthetic data only: fictional names, 555 phones and a standard test card number.
const profile: Profile = {
  id: 'p1', profileName: 'Drop1', groupId: 'g1', onlyOneCheckout: false, email: 'casey.tester@example.com',
  shippingFirstName: 'Casey', shippingLastName: 'Tester', shippingName: 'Casey Tester', shippingPhone: '(201) 555-0142',
  shippingAddress1: '12 Sample Lane', shippingAddress2: '', shippingCity: 'Fairfield', shippingState: 'NJ', shippingZip: '07004', shippingCountry: 'US',
  billingSameAsShipping: false, billingFirstName: 'Robin', billingLastName: 'Payer', billingName: 'Robin Payer', billingPhone: '2015550177',
  billingAddress1: '900 Example Road', billingAddress2: 'Apt 3', billingCity: 'Wayne', billingState: 'NJ', billingZip: '07470', billingCountry: 'US',
  nameOnCard: 'Robin Payer', cardType: 'Visa', cardNumberLast4: '1111', encryptedCardNumber: 'enc-pan', encryptedCardCvv: 'enc-cvv',
  expirationMonth: '08', expirationYear: '2029', createdAt: '', updatedAt: ''
};
const bridge = {
  decryptCardNumber: async () => ({ value: '4111111111111111' }),
  decryptCardCvv: async () => ({ value: '321' }),
  encryptCardNumber: async (v: string) => ({ value: `enc-${v.slice(-4)}` }),
  encryptCardCvv: async () => ({ value: 'enc-cvv' })
};
const groups = [{ id: 'g1', name: 'PKC', color: '#000', createdAt: '' }];
const exportFor = (template = DEFAULT_TEMPLATE) => exportProfilesWithCards([profile], template, [], bridge, groups);

test('template expressions encode and decode values, patterns and fixed values', () => {
  const values = { shippingState: 'NJ', expirationMonth: '08', expirationYear: '2029', shippingPhone: '(201) 555-0142', onlyOneCheckout: 'FALSE' };
  assert.equal(evaluateExpression('shippingState|stateName', values), 'New Jersey');
  assert.equal(evaluateExpression('{expirationMonth} / {expirationYear|year4}', values), '08 / 2029');
  assert.equal(evaluateExpression('{expirationMonth}/{expirationYear|year2}', values), '08/29');
  assert.equal(evaluateExpression('shippingPhone|dashed', values), '201-555-0142');
  assert.equal(evaluateExpression('onlyOneCheckout|bool01', values), '0');
  assert.equal(evaluateExpression('=fixed', values), 'fixed');
  assert.equal(evaluateExpression('{expirationMonth}/{expirationYear}', {}), '');
  assert.deepEqual(decodeExpression('{expirationMonth} / {expirationYear|year4}', '08 / 2029'), [['expirationMonth', '08'], ['expirationYear', '2029']]);
  assert.deepEqual(decodeExpression('{expirationMonth}/{expirationYear|year2}', '08/29'), [['expirationMonth', '08'], ['expirationYear', '2029']]);
  assert.deepEqual(decodeExpression('shippingState|stateName', 'New Jersey'), [['shippingState', 'NJ']]);
  assert.deepEqual(decodeExpression('expirationMonth|unpad', '8'), [['expirationMonth', '08']]);
  assert.deepEqual(decodeExpression('prf-{uuid}', 'prf-123'), []);
  assert.deepEqual(decodeExpression('=x', 'anything'), []);
});

test('exports match each bot\'s native value style', async () => {
  const raw = parseCsvFile(await exportFor()).rows[0];
  assert.equal(raw['Shipping State'], 'New Jersey');
  assert.equal(raw['Shipping Country'], 'United States');
  assert.equal(raw['Same Billing/Shipping'], 'false');
  assert.equal(raw['Shipping Phone'], '2015550142');
  assert.equal(raw['Billing Name'], 'Robin Payer');

  const halo = parseCsvFile(await exportFor(HALO_TEMPLATE)).rows[0];
  assert.equal(halo.expiry_year, '29');
  assert.equal(halo.sameAsShipping, 'FALSE');
  assert.equal(halo.profile_group_name, 'PKC');
  assert.equal(halo.shipping_country, 'US');

  assert.equal(parseCsvFile(await exportFor(SHIKARI_TEMPLATE)).rows[0].cc_exp_month, '8');
  const swft = parseCsvFile(await exportFor(SWFT_AIO_TEMPLATE)).rows[0];
  assert.equal(swft['CC Type'], 'VISA');
  assert.equal(swft['CC Year'], '2029');

  const nsb = JSON.parse(await exportFor(NSB_TEMPLATE))[0];
  assert.equal(nsb.cc.expiry, '08 / 2029');
  assert.equal(nsb.checkoutLimit, '0');
  assert.equal(nsb.billingSame, false);
  assert.equal(typeof nsb.date, 'number');

  const valor = JSON.parse(await exportFor(VALOR_TEMPLATE));
  const [key] = Object.keys(valor);
  assert.equal(valor[key].id, key);
  assert.equal(valor[key].card.expiration, '08/29');
  assert.equal(valor[key].card.number, '4111 1111 1111 1111');
  assert.equal(valor[key].phoneNumber, '201-555-0142');
  assert.equal(valor[key].shipping.countryName, 'United States');
  assert.equal(valor[key].shipping.countryCode, 'US');
  assert.equal(valor[key].totalSpent, 0);

  const hayha = JSON.parse(await exportFor(HAYHA_TEMPLATE))[0];
  assert.deepEqual(hayha.shipping.state, { shortCode: 'NJ', name: 'New Jersey' });
  assert.equal(hayha.cardInfo.expYear, 2029);
  assert.equal(hayha.cardInfo.cvv, '321');

  const refract = JSON.parse(await exportFor(REFRACT_TEMPLATE))[0];
  assert.match(refract.id, /^prf-[0-9a-f-]{36}$/);
  assert.equal(refract.shipping.province, 'New Jersey');
  assert.equal(refract.billing.sameAsShipping, false);

  const stellar = JSON.parse(await exportFor(STELLAR_AIO_TEMPLATE))[0];
  assert.equal(stellar.payment.cardYear, '29');
  assert.equal(stellar.shipping.zipcode, '07004');
});

for (const template of STANDARD_TEMPLATES) test(`${template.name}: export, verify, import round trip keeps the profile`, async () => {
  const output = await exportFor(template);
  verifyExport(await exportProfilesWithCards([profile], template, [], { ...bridge, decryptCardNumber: async () => ({ value: '4111111111111111' }) }, groups), [profile], template);
  const file = parseProfileFile(output, parseCsvFile);
  assert.equal(file.format, template.format === 'json' ? 'json' : 'csv');
  const mapping = resolveImportMapping(file.headers, STANDARD_TEMPLATES, template.id, file.format);
  assert.equal(mapping.template?.id, template.id);
  assert.deepEqual(importCoverage(mapping).missingRequired, []);
  const [p] = await importProfileRows(file.rows, 'dest', bridge, mapping);
  assert.equal(p.shippingFirstName, 'Casey');
  assert.equal(p.shippingLastName, 'Tester');
  assert.equal(p.shippingAddress1, '12 Sample Lane');
  assert.equal(p.shippingCity, 'Fairfield');
  assert.equal(p.shippingState, 'NJ');
  assert.equal(p.shippingZip, '07004');
  assert.equal(p.shippingCountry, 'US');
  assert.equal(p.email, 'casey.tester@example.com');
  assert.equal(p.billingSameAsShipping, false);
  assert.equal(p.billingAddress1, '900 Example Road');
  assert.equal(p.billingCity, 'Wayne');
  assert.equal(p.billingCountry, 'US');
  assert.deepEqual(completionReasons({ ...p, id: 'rt', createdAt: '', updatedAt: '' }), []);
  assert.equal(p.cardNumberLast4, '1111');
  assert.equal(p.encryptedCardNumber, 'enc-1111');
  assert.equal(p.expirationMonth, '08');
  assert.equal(p.expirationYear, '2029');
  if (Object.values(template.mappings).some(e => e.startsWith('onlyOneCheckout'))) assert.equal(p.onlyOneCheckout, false);
  if (template.mappings.name || template.mappings['Profile Name'] || template.mappings.profile_name || template.mappings.profileName) assert.equal(p.profileName, 'Drop1');
});

test('blank templates hold structure only', () => {
  for (const template of STANDARD_TEMPLATES) {
    const file = exportTemplateFile(template);
    assert.ok(!/4111|example\.com|Casey/.test(file.content));
    if (template.format === 'json') {
      const root = JSON.parse(file.content);
      const record = Array.isArray(root) ? root[0] : Object.values(root)[0];
      assert.ok(record && typeof record === 'object');
    } else assert.deepEqual(parseCsvFile(file.content).headers, template.columns);
  }
});

test('a file from an unlisted bot is matched by name and can be saved as a template', async () => {
  const json = JSON.stringify([{ title: 'Drop9', contact: { email: 'a@example.com', phone: '2015550100' }, ship: { first: 'Ann', last: 'Lee', street: '1 Main St', city: 'Troy', state: 'NY', zip: '12180' } }]);
  const file = parseProfileFile(json, parseCsvFile);
  const mapping = resolveImportMapping(file.headers, STANDARD_TEMPLATES, undefined, 'json');
  assert.equal(mapping.template, undefined);
  assert.equal(mapping.fields['ship.city'], 'shippingCity');
  assert.equal(mapping.fields['contact.email'], 'email');
  const fixed = { ...mapping, fields: { ...mapping.fields, 'ship.first': 'shippingFirstName', 'ship.last': 'shippingLastName' } };
  assert.deepEqual(importCoverage(fixed).missingRequired, []);
  const saved = templateFromImport('My Bot', file, fixed);
  assert.equal(saved.format, 'json');
  assert.deepEqual(saved.jsonShape, { title: '', contact: { email: '', phone: '' }, ship: { first: '', last: '', street: '', city: '', state: '', zip: '' } });
  const [p] = await importProfileRows(file.rows, 'g', bridge, resolveImportMapping(file.headers, [{ ...saved, id: 'mine' }], 'mine', 'json'));
  assert.equal(p.shippingFirstName, 'Ann');
  assert.equal(p.shippingCity, 'Troy');

  const keyed = parseProfileFile(JSON.stringify({ 'id-1': { name: 'A', email: 'x@example.com', shipping: {}, billing: {} }, 'id-2': { name: 'B', email: 'y@example.com', shipping: {}, billing: {} } }), parseCsvFile);
  assert.equal(keyed.rows.length, 2);
  assert.equal(keyed.keyed, true);
  assert.equal(parseProfileFile(JSON.stringify({ name: 'Solo', email: 'z@example.com', shipping: { city: 'Troy' } }), parseCsvFile).rows.length, 1);
  assert.throws(() => parseProfileFile('{ bad json', parseCsvFile), /could not be read/);
});

test('AYCD-style bots share one layout', () => {
  for (const id of ['template-hidden-aio', 'template-polar-aio']) {
    const template = STANDARD_TEMPLATES.find(t => t.id === id)!;
    assert.deepEqual(template.columns, AYCD_TEMPLATE.columns);
    assert.deepEqual(template.mappings, AYCD_TEMPLATE.mappings);
  }
});

test('a custom JSON layout keeps prototype-named paths on each exported record', () => {
  const file = parseProfileFile(
    '[{"profileName":"First"},{"profileName":"Second","__proto__":{"email":"fixture@example.test"}}]',
    parseCsvFile
  );
  const mapping = resolveImportMapping(file.headers, [], undefined, 'json');
  const template = { ...templateFromImport('Custom JSON', file, mapping), id: 'custom-json' };
  assert.equal(mapping.fields['__proto__.email'], 'email');
  assert.equal(Object.hasOwn(Object.prototype, 'email'), false);
  try {
    const output = exportProfiles([profile], template);
    const [record] = JSON.parse(output);
    assert.equal(Object.hasOwn(Object.prototype, 'email'), false);
    assert.equal(Object.hasOwn(record, '__proto__'), true);
    assert.equal(record.__proto__.email, profile.email);
    verifyExport(output, [profile], template);
  } finally {
    Reflect.deleteProperty(Object.prototype, 'email');
  }
});

test('Valor keyed JSON supports profile IDs starting with card/shipping/billing/payment', () => {
  const valorJson = JSON.stringify({
    'card-01': { id: 'card-01', name: 'Card One', email: 'a@example.com', shipping: { line1: '1 Main' }, billing: { line1: '1 Main' }, paymentDetails: { number: '4111' } },
    'shipping-main': { id: 'shipping-main', name: 'Ship Two', email: 'b@example.com', shipping: { line1: '2 Main' }, billing: { line1: '2 Main' }, paymentDetails: { number: '4242' } },
    card: { id: 'card', name: 'Literal Card Key', email: 'c@example.com', shipping: { line1: '3 Main' }, billing: { line1: '3 Main' }, paymentDetails: { number: '4000' } }
  });
  const parsed = parseProfileFile(valorJson, parseCsvFile);
  assert.equal(parsed.keyed, true);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].name, 'Card One');
  assert.equal(parsed.rows[2].id, 'card');

  const singleNested = parseProfileFile(JSON.stringify({
    shipping: { first: 'A', last: 'B', city: 'Troy', state: 'NY' },
    billing: { first: 'A', last: 'B', city: 'Troy', state: 'NY' },
    card: { type: 'Visa', last4: '1111', month: '08', year: '2029' }
  }), parseCsvFile);
  assert.equal(singleNested.keyed, false);
  assert.equal(singleNested.rows.length, 1);
});

test('cardExpiry exports MM/YY and cardless profiles do not default cardType to Visa', () => {
  const withCard = profileExportValues(profile);
  assert.equal(withCard.cardExpiry, '08/29');
  assert.equal(withCard.cardType, 'Visa');

  const cardless: Profile = {
    ...profile,
    cardId: undefined,
    cardType: undefined,
    cardNumberLast4: undefined,
    encryptedCardNumber: undefined,
    encryptedCardCvv: undefined,
    expirationMonth: undefined,
    expirationYear: undefined
  };
  const values = profileExportValues(cardless);
  assert.equal(values.cardType, '');
  assert.equal(values.cardExpiry, '');
});

test('decodeExpression splits space-separated names properly and stays linear on adversarial inputs', () => {
  assert.deepEqual(
    decodeExpression('{shippingFirstName} {shippingLastName}', 'Casey Tester'),
    [['shippingFirstName', 'Casey'], ['shippingLastName', 'Tester']]
  );
  assert.deepEqual(
    decodeExpression('{shippingFirstName} {shippingLastName}', 'Mary Ann Lee'),
    [['shippingFirstName', 'Mary'], ['shippingLastName', 'Ann Lee']]
  );
  assert.deepEqual(decodeExpression('{shippingFirstName} {shippingLastName}', 'SingleWord'), []);

  // Adversarial multi-placeholder mismatch must finish in milliseconds (no catastrophic backtracking).
  const start = Date.now();
  const adversarial = decodeExpression('{a} {b} {c} {d} {e} {f} {g} {h}-END', 'x '.repeat(4000) + 'NOPE');
  const elapsed = Date.now() - start;
  assert.deepEqual(adversarial, []);
  assert.ok(elapsed < 100, `decodeExpression took ${elapsed}ms on adversarial input`);
});
