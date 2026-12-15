import { withoutSecurityCodes } from '../src/store/libraryMigration';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAddress } from '../src/utils/addressFormatter';
import {
  generateAddressJigs,
  getDeterministicAddressJig,
  jigEmail,
  jigName,
  jigPhone
} from '../src/utils/jigEngine';
import {
  DEFAULT_TEMPLATE,
  exportProfilesToCsv,
  parseCsvFile
} from '../src/utils/csvHandler';
import {
  exportProfilesWithCards,
  importProfileRows,
  referenceOnlyCards,
  referenceOnlyWarning
} from '../src/utils/cardCsv';
import { mergeProfileUpdates } from '../src/utils/profileUpdates';
import { inferTemplateMappings } from '../src/utils/templateMapping';
import type { CardReference, Profile } from '../src/types';

const profile: Profile = {
  id: 'p1',
  profileName: 'Test',
  groupId: 'personal',
  onlyOneCheckout: false,
  email: 'user@gmail.com',
  accountEmail: 'user@gmail.com',
  shippingFirstName: 'Mary-Jane',
  shippingLastName: "O'Connor",
  shippingName: "Mary-Jane O'Connor",
  shippingPhone: '+1 (212) 555-0143',
  shippingAddress1: '123 N Main Street',
  shippingAddress2: 'Apt 4B',
  shippingCity: 'New York',
  shippingState: 'NY',
  shippingZip: '10001',
  shippingCountry: 'US',
  billingSameAsShipping: true,
  // Standalone manually entered card; no Card Vault link.
  cardNumberLast4: '1111',
  encryptedCardNumber: 'pan',
  encryptedCardCvv: 'cvv',
  expirationMonth: '01',
  expirationYear: '2029',
  createdAt: '',
  updatedAt: ''
};
const bridge = {
  decryptCardNumber: async (_encrypted: string) => ({
    value: '4111111111111111'
  }),
  decryptCardCvv: async (_encrypted: string) => ({ value: '007' }),
  encryptCardNumber: async (value: string) => ({
    value: value === '4111111111111111' ? 'encrypted-pan' : undefined
  }),
  encryptCardCvv: async (_value: string) => ({ value: 'encrypted-cvv' })
};

const shikariHeaders = 'profile_name,first_name,last_name,email,phone_num,cc_number,cc_exp_month,cc_exp_year,cc_cvv,shipping_street,shipping_street_2,shipping_city,shipping_state,shipping_zip_code,shipping_country,billing_first_name,billing_last_name,billing_street,billing_street_2,billing_city,billing_state,billing_zip_code,billing_country'.split(',');

test('custom templates recognize Shikari headers and preserve standard mappings', () => {
  assert.deepEqual(inferTemplateMappings(shikariHeaders), {
    profile_name: 'profileName',
    first_name: 'shippingFirstName',
    last_name: 'shippingLastName',
    email: 'email',
    phone_num: 'shippingPhone',
    cc_number: 'cardNumber',
    cc_exp_month: 'expirationMonth',
    cc_exp_year: 'expirationYear',
    cc_cvv: 'cvv',
    shipping_street: 'shippingAddress1',
    shipping_street_2: 'shippingAddress2',
    shipping_city: 'shippingCity',
    shipping_state: 'shippingState',
    shipping_zip_code: 'shippingZip',
    shipping_country: 'shippingCountry',
    billing_first_name: 'billingFirstName',
    billing_last_name: 'billingLastName',
    billing_street: 'billingAddress1',
    billing_street_2: 'billingAddress2',
    billing_city: 'billingCity',
    billing_state: 'billingState',
    billing_zip_code: 'billingZip',
    billing_country: 'billingCountry'
  });
  // Every Raw CSV column with a profile field is recognised by name alone.
  const inferred = inferTemplateMappings(DEFAULT_TEMPLATE.columns);
  for (const [column, expression] of Object.entries(DEFAULT_TEMPLATE.mappings)) assert.equal(inferred[column], expression.split('|')[0], column);
  assert.deepEqual(inferTemplateMappings(['First Name', 'LAST-NAME', 'shippingFirstName', 'Unknown Name']), {
    'First Name': 'shippingFirstName',
    'LAST-NAME': 'shippingLastName',
    shippingFirstName: 'shippingFirstName'
  });
});

test('Shikari CSV export preserves explicit billing names independently of same-as-shipping addresses', async () => {
  const template = {
    ...DEFAULT_TEMPLATE,
    columns: shikariHeaders,
    mappings: inferTemplateMappings(shikariHeaders)
  };
  const original = {
    ...profile,
    shippingFirstName: 'Mary Jane',
    shippingLastName: "O'Connor-Smith",
    shippingName: 'Custom Recipient',
    billingSameAsShipping: false,
    billingFirstName: 'Alex Taylor',
    billingLastName: 'de la Cruz',
    billingName: 'Billing Recipient', billingAddress1:'500 Main St', billingCity:'Albany', billingState:'NY', billingZip:'12207', billingCountry:'US'
  };
  const snapshot = JSON.stringify(original);
  const { headers, rows } = parseCsvFile(await exportProfilesWithCards([
    original,
    { ...original, id: 'p2', billingSameAsShipping: true },
    { ...original, id: 'p3', billingFirstName: undefined, billingLastName: undefined }
  ], template, [], bridge));
  assert.deepEqual(headers, shikariHeaders);
  assert.equal(rows[0].first_name, 'Mary Jane');
  assert.equal(rows[0].last_name, "O'Connor-Smith");
  assert.equal(rows[0].billing_first_name, 'Alex Taylor');
  assert.equal(rows[0].billing_last_name, 'de la Cruz');
  assert.equal(rows[1].billing_first_name, 'Alex Taylor');
  assert.equal(rows[1].billing_last_name, 'de la Cruz');
  assert.equal(rows[2].billing_first_name, '');
  assert.equal(rows[2].billing_last_name, '');
  assert.equal(rows[0].phone_num, profile.shippingPhone);
  assert.equal(rows[0].shipping_street, profile.shippingAddress1);
  assert.equal(rows[0].shipping_zip_code, profile.shippingZip);
  assert.equal(rows[0].cc_number, '4111111111111111');
  assert.equal(rows[0].cc_cvv, '007');
  assert.equal(JSON.stringify(original), snapshot);
});

test('address candidates honor count, lock primary streets, and preserve existing apartment identifiers', () => {
  const plain = generateAddressJigs('24 Fisk Road', '', 100);
  assert.equal(plain.length, 1);
  assert.ok(
    plain.every(
      (value) =>
        !value.address2 && !value.synthetic && /^24 Fisk (Road|Rd)$/.test(value.address1)
    )
  );
  assert.equal(generateAddressJigs('24 Fisk Road', '', 1).length, 1);
  assert.deepEqual(generateAddressJigs('24 Fisk Road', '', 0), []);
  assert.deepEqual(generateAddressJigs('', '', 15), []);
  const units = generateAddressJigs('123 N Main Street', 'Apartment 4B', 100);
  assert.ok(
    units.some((value) => !value.address2 && /4B$/i.test(value.address1))
  );
  assert.ok(units.every((value) => /^123 N Main (Street|St)/.test(value.address1)));
  assert.equal(
    new Set(
      units.map((value) => JSON.stringify([value.address1, value.address2]))
    ).size,
    units.length
  );
  for (const unit of units) {
    assert.equal(
      (`${unit.address1} ${unit.address2}`.match(/4b/gi) || []).length,
      1
    );
    assert.ok(/^123 /i.test(unit.address1));
  }
});

test('repeated jigging stays bounded and preserves unknown streets and actual unit identifiers', () => {
  let address = { address1: '12-14 St John Road', address2: 'Suite 007A' };
  for (let index = 0; index < 100; index++) {
    address = getDeterministicAddressJig(
      address.address1,
      address.address2,
      index
    );
    assert.match(address.address1, /^12-14 St John /i);
    assert.equal(
      (`${address.address1} ${address.address2}`.match(/007a/gi) || []).length,
      1
    );
    assert.ok(address.address1.length + address.address2.length < 70);
  }
  assert.ok(
    generateAddressJigs('123 West Street', '', 100).every((value) =>
      /West /i.test(value.address1)
    )
  );
  assert.ok(
    generateAddressJigs('123 Broadway', '', 100).every((value) =>
      /^123 Broadway$/i.test(value.address1)
    )
  );
  const disabled = generateAddressJigs('24 Fisk Rd', 'Apt 4B', 100, {
    varyCase: false,
    varySuffix: false,
    varyDirectionals: false,
    addUnitToLine1: false
  });
  assert.ok(
    disabled.every(
      (value) =>
        value.address1 === '24 Fisk Rd' && value.address2.includes('4B')
    )
  );
  assert.doesNotThrow(() => getDeterministicAddressJig('24 Fisk Rd', '', -1));
});

test('standardization handles hash units and deduplicates the same unit across address lines', () => {
  assert.deepEqual(formatAddress('123 Main St #4B', ''), {
    formattedAddress1: '123 Main St',
    formattedAddress2: '# 4B'
  });
  const result = formatAddress('123 Main Street Apt 4B', 'Apartment 4B');
  assert.deepEqual(result, {
    formattedAddress1: '123 Main St',
    formattedAddress2: 'Apt 4B'
  });
  assert.deepEqual(
    formatAddress(result.formattedAddress1, result.formattedAddress2),
    result
  );
  assert.equal(
    formatAddress('123 Apartment Road', '').formattedAddress1,
    '123 Apartment Rd'
  );
  assert.equal(
    formatAddress('123 St John Road', '').formattedAddress1,
    '123 St John Rd'
  );
  assert.equal(
    formatAddress('123 Main St Apt 4', 'Apt 40').formattedAddress2,
    'Apt 40 Apt 4'
  );
  assert.equal(
    formatAddress('123 Main St Bldg 1 Apt 4B', 'Apt 4B').formattedAddress2,
    'Apt 4B Bldg 1'
  );
});

test('standardizing a secondary address preserves names in care-of lines', () => {
  assert.deepEqual(formatAddress('123 Main Street', 'C/O Florence Stewart; ApartmentB12'), {
    formattedAddress1: '123 Main St',
    formattedAddress2: 'C/O Florence Stewart; Apt B12'
  });
});

test('Gmail batches do not repeat after a few positions or stack tags; unknown providers stay unchanged', () => {
  const aliases = Array.from({ length: 100 }, (_, index) =>
    jigEmail('user@gmail.com', index)
  );
  assert.equal(new Set(aliases).size, 100);
  for (const alias of aliases)
    assert.equal(alias.split('@')[0].split('+')[0].replace(/\./g, ''), 'user');
  const tagged = jigEmail('user+orders@gmail.com', 30);
  assert.match(tagged, /\+orders\.[a-z]+31@/);
  assert.doesNotMatch(tagged, /bah/i);
  assert.match(jigEmail(tagged, 40), /\+orders\.[a-z]+41@/);
  assert.equal(jigEmail('first.last@company.com', 1), 'first.last@company.com');
  assert.equal(jigEmail('', 0), '');
});

test('names jig to same-initial variants and phone formatting preserves country codes, digits, and extensions', () => {
  for (let index = 0; index < 30; index++) {
    const name = jigName('Mary-Jane', "O'Connor", index);
    // Each part keeps its initial; the last name always swaps to a same-initial surname.
    assert.equal(name.firstName[0].toLowerCase(), 'm');
    assert.equal(name.lastName[0].toLowerCase(), 'o');
    assert.equal(name.fullName, [name.firstName, name.lastName].join(' '));
    const phone = jigPhone('+1 (212) 555-0143 ext. 9', index);
    assert.equal(phone.replace(/\D/g, ''), '121255501439');
  }
  // The same index is repeatable, so generation stays deterministic.
  assert.deepEqual(jigName('Mary-Jane', "O'Connor", 5), jigName('Mary-Jane', "O'Connor", 5));
  assert.equal(jigName('', '', 0).fullName, '');
  assert.equal(jigPhone('+44 20 7946 0958', 0), '+44 20 7946 0958');
});

test('full card exports require reviewed linked updates, decrypt saved CVVs, and preserve columns and legacy templates', async () => {
  let unlocks = 0;
  const vault: CardReference[] = [
    {
      id: 'card1',
      nickname: 'Test',
      brand: 'Visa',
      cardholderName: profile.shippingName,
      last4: '1111',
      encryptedCardNumber: 'new-pan',
      encryptedCardCvv: 'new-cvv',
      expirationMonth: '09',
      expirationYear: '2030',
      createdAt: ''
    }
  ];
  const stale = { ...profile, cardId: vault[0].id };
  await assert.rejects(exportProfilesWithCards([stale], DEFAULT_TEMPLATE, vault, bridge), /review/i);
  const { bindPaymentCard } = await import('../src/utils/profileIdentity');
  const reviewed = bindPaymentCard(stale, vault[0], false);
  const csv = await exportProfilesWithCards(
    [reviewed, { ...reviewed, id: 'p2' }],
    DEFAULT_TEMPLATE,
    vault,
    {
      ...bridge,
      decryptCardNumber: async (encrypted) => {
        assert.equal(encrypted, 'new-pan');
        unlocks++;
        return bridge.decryptCardNumber(encrypted);
      }
    }
  );
  const { headers, rows } = parseCsvFile(csv);
  assert.equal(headers.length, 29);
  assert.equal(rows[0]['Card Number'], '4111111111111111');
  assert.equal(rows[0].CVV, '007');
  assert.equal(rows[0]['Expiration Month'], '09');
  assert.equal(rows[0]['Name on Card'], profile.shippingName);
  assert.equal(unlocks, 1);
  const legacy = {
    ...DEFAULT_TEMPLATE,
    mappings: {
      ...DEFAULT_TEMPLATE.mappings,
      'Card Number': 'cardNumberLast4',
      CVV: 'cvvNote'
    }
  };
  assert.equal(
    parseCsvFile(await exportProfilesWithCards([profile], legacy, [], bridge))
      .rows[0]['Card Number'],
    '4111111111111111'
  );
  const snapshot = JSON.stringify(profile);
  assert.ok(!snapshot.includes('4111111111111111'));
  assert.ok(!exportProfilesToCsv([profile]).includes('4111111111111111'));
  assert.ok(!exportProfilesToCsv([profile]).includes('007'));
});

test('reference-only, unavailable, and failed card decryptions stop full export; nonpayment templates work', async () => {
  await assert.rejects(
    exportProfilesWithCards(
      [{ ...profile, encryptedCardNumber: undefined }],
      DEFAULT_TEMPLATE,
      [],
      bridge
    ),
    /only a card reference/
  );
  assert.equal(parseCsvFile(await exportProfilesWithCards([{...profile,encryptedCardCvv:undefined}], DEFAULT_TEMPLATE, [], {...bridge, decryptCardCvv:async()=>{throw new Error('CVVs must never be decrypted');}})).rows[0].CVV,'');
  await assert.rejects(
    exportProfilesWithCards([profile], DEFAULT_TEMPLATE, [], undefined),
    /desktop app/
  );
  await assert.rejects(
    exportProfilesWithCards([profile], DEFAULT_TEMPLATE, [], {
      ...bridge,
      decryptCardNumber: async () => ({ error: 'locked' })
    }),
    /unlock/
  );
  const template = {
    ...DEFAULT_TEMPLATE,
    columns: ['Profile Name', 'Last 4'],
    mappings: { 'Profile Name': 'profileName', 'Last 4': 'cardNumberLast4' }
  };
  assert.equal(
    parseCsvFile(
      await exportProfilesWithCards([profile], template, [], undefined)
    ).rows[0]['Last 4'],
    '1111'
  );
});

test('CSV import/export round trip keeps billing and flags and encrypts full details before persistence', async () => {
  const original = {
    ...profile,
    billingSameAsShipping: false,
    billingName: 'Billing Person',
    billingAddress1: '500 Broadway',
    billingAddress2: 'Ste 101',
    billingCity: 'Albany',
    billingState: 'NY',
    billingZip: '12207',
    billingCountry: 'US'
  };
  const csv = await exportProfilesWithCards(
    [original],
    DEFAULT_TEMPLATE,
    [],
    bridge
  );
  const imported = (
    await importProfileRows(parseCsvFile(csv).rows, 'destination', bridge)
  )[0];
  assert.equal(imported.onlyOneCheckout, false);
  assert.equal(imported.billingSameAsShipping, false);
  assert.equal(imported.billingAddress1, '500 Broadway');
  assert.equal(imported.billingAddress2, 'Ste 101');
  assert.equal(imported.billingName, 'Billing Person');
  assert.equal(imported.encryptedCardNumber, 'encrypted-pan');
  assert.equal(imported.encryptedCardCvv, 'encrypted-cvv');
  assert.equal(imported.cvvNote, '');
  assert.ok(!JSON.stringify(imported).includes('4111111111111111'));
  await assert.rejects(
    importProfileRows(parseCsvFile(csv).rows, 'group', undefined),
    /desktop app/
  );
  await assert.rejects(
    importProfileRows([{ 'Card Number': '4111111111111112' }], 'group', bridge),
    /Row 1/
  );
});

test('editing and jigging preserve primary billing and cardholder while updating shipping display and linked account email', () => {
  const merged = mergeProfileUpdates(
    { ...profile, matchCardNameToShipping: true },
    {
      shippingFirstName: 'MARY-JANE',
      shippingAddress2: 'Apartment 4B',
      email: 'user+new@gmail.com'
    }
  );
  assert.equal(merged.shippingName, "MARY-JANE O'Connor");
  assert.equal(merged.billingName, profile.shippingName);
  assert.equal(merged.billingAddress2, merged.shippingAddress2);
  assert.equal(merged.nameOnCard, profile.shippingName);
  assert.equal(merged.accountEmail, merged.email);
  const independent = mergeProfileUpdates(
    {
      ...profile,
      accountEmail: 'login@example.com',
      billingSameAsShipping: false,
      billingAddress1: '500 Broadway'
    },
    { email: 'new@gmail.com', shippingAddress1: '123 Main Rd' }
  );
  assert.equal(independent.accountEmail, 'login@example.com');
  assert.equal(independent.billingAddress1, '500 Broadway');
});

test('bulk jig and tool updates can undo an entire batch and keep exported names synchronized', async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    },
    configurable: true
  });
  Object.assign(globalThis, {
    window: { localStorage: globalThis.localStorage }
  });
  const { useProfileStore } = await import('../src/store/useProfileStore');
  const originals = withoutSecurityCodes([profile, { ...profile, id: 'p2', profileName: 'Second' }]);
  useProfileStore.setState({ profiles: originals, cards: [], history: [], groups: [{ id: 'personal', name: 'Personal', color: '#fff', createdAt: '' }] });
  useProfileStore.getState().bulkJigProfiles(originals.map((p) => p.id));
  assert.deepEqual(useProfileStore.getState().profiles, originals);
  const preview = useProfileStore.getState().preview!;
  assert.ok(preview);
  assert.equal(useProfileStore.getState().commitPreview(preview.profiles, 'personal'), undefined);
  for (const updated of useProfileStore.getState().profiles) {
    assert.equal(updated.shippingName, `${updated.shippingFirstName} ${updated.shippingLastName}`);
  }
  useProfileStore.getState().undo();
  assert.deepEqual(useProfileStore.getState().profiles, originals);
  useProfileStore
    .getState()
    .bulkUpdateProfiles(['p1', 'p2'], (_p, index) => ({
      shippingFirstName: index ? 'Michael' : 'Daniel'
    }));
  assert.equal(useProfileStore.getState().history.length, 1);
  useProfileStore.getState().undo();
  assert.deepEqual(useProfileStore.getState().profiles, originals);
});


test('house mode retains blank secondary while apartment mode preserves actual types and units', () => {
  const house = generateAddressJigs('24 Fisk Road', '', 100, { addressType: 'house', allowSyntheticDescriptors: true });
  assert.ok(house.every(a => !a.address2 && !a.synthetic));
  assert.equal(new Set(house.map(a=>a.address2)).size,1);
  assert.ok(house.every(a => /^(24) /.test(a.address1)));
  const apartment = generateAddressJigs('24 Fisk Road', 'Apt 4B', 100, { addressType: 'apartment' });
  assert.ok(apartment.every(a => (`${a.address1} ${a.address2}`.match(/4b/gi) || []).length === 1));
  assert.ok(generateAddressJigs('24 Fisk Road', '', 100, { addressType: 'apartment' }).every(a => !a.address2));
});

test('email-matched profile names follow email edits and retain fallback when blank', () => {
  assert.equal(mergeProfileUpdates({ ...profile, matchProfileNameToEmail: true }, { email: 'new@example.com' }).profileName, 'new@example.com');
  assert.equal(mergeProfileUpdates({ ...profile, matchProfileNameToEmail: true }, { email: '' }).profileName, profile.profileName);
});

test('after asking, a card saved only by its last 4 digits exports as ****last4 instead of stopping', async () => {
  const reference = { ...profile, encryptedCardNumber: undefined };
  const found = referenceOnlyCards([reference, { ...profile, id: 'full' }], DEFAULT_TEMPLATE, []);
  assert.deepEqual(found.map(p => p.id), [reference.id]);
  assert.match(referenceOnlyWarning(found), /^1 profile has only the last 4 digits.*Export anyway\?$/s);
  const row = parseCsvFile(await exportProfilesWithCards([reference], DEFAULT_TEMPLATE, [], bridge, [], { allowCardReferences: true })).rows[0];
  assert.equal(row['Card Number'], '****1111');
  // Templates without a full-number column never ask.
  assert.deepEqual(referenceOnlyCards([reference], { ...DEFAULT_TEMPLATE, columns: ['Email'], mappings: { Email: 'email' } }, []), []);
});
