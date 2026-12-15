import test from 'node:test';
import assert from 'node:assert/strict';
import type { SavedAddress } from '../src/types';
import { addressDraftFormats, DEFAULT_HOUSE_DESCRIPTOR_FAMILIES, deterministicLine1Prefixes } from '../src/utils/addressDraftFormats';
import { orderAddressVariations } from '../src/utils/addressVariations';
import { jigAddressIssues, shippingVariantKey } from '../src/utils/propertyAddress';
import { planSavedAddressJigs } from '../src/utils/addressJigBatch';
import { createAddressJigConfiguration, generateConfiguredProfiles, rejigDraftAddress, withWizardNameControls } from '../src/utils/profileCreation';
import { seededRandom } from '../src/utils/generationInputs';
import { firstNameVariants, inferNameGender, lastNameVariants } from '../src/data/nameVariations';
import { FIRST_NAMES_FEMININE, FIRST_NAMES_MASCULINE } from '../src/data/sampleData';
import { gmailDotCapacity, jigCatchAllEmail, jigEmail, jigFirstName } from '../src/utils/jigEngine';
import { profileExportValues } from '../src/utils/csvHandler';
import { preserveCoreIdentity } from '../src/utils/profileIdentity';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
import { validSecondaryAddress } from '../src/utils/shippingValidation';
import { northAmericanPhoneDigits, randomPhoneInArea } from '../src/utils/phoneNumbers';

const group = { id: 'g1', name: 'Drops', color: '#6366f1', createdAt: '2026-01-01' };

test('10 people and 10 mixed house/apartment addresses scale cleanly to 100 truly distinct carrier-safe profiles', () => {
  const people = [
    ['Daniel', 'Martinez', '123 North Main Street', ''],
    ['Emily', 'Chen', '456 Oak Avenue', 'Apt 101'],
    ['David', 'Park', '789 Pine Road', ''],
    ['Sarah', 'Johnson', '210 Cedar Drive', 'Unit 4B'],
    ['Michael', 'OConnor', '315 Maple Lane', ''],
    ['Olivia', 'Quintero', '420 Elm Boulevard', '#205'],
    ['Victor', 'Ibarra', '525 Highland Court', ''],
    ['Wendy', 'Upton', '630 Sunset Parkway', 'Apartment 12'],
    ['Xavier', 'Vargas', '735 Lake Way', ''],
    ['Zoe', 'Zimmerman', '840 Washington Street', 'Unit 8A']
  ] as const;

  const addresses: SavedAddress[] = people.map(([firstName, lastName, address1, address2], i) => ({
    id: `addr-${i + 1}`,
    label: `${firstName} ${lastName}`,
    firstName,
    lastName,
    phone: i % 2 === 0 ? `21255501${String(10 + i).padStart(2, '0')}` : '',
    address1,
    address2,
    city: 'New York',
    state: 'NY',
    zip: '10001',
    country: 'US'
  }));

  const config = withWizardNameControls(createAddressJigConfiguration(group.id, 77), true);
  config.addressJigs = {
    addresses,
    perAddress: 10,
    allowAdvanced: true,
    secondaryOptions: {
      descriptorFamilies: [...DEFAULT_HOUSE_DESCRIPTOR_FAMILIES],
      maxFloors: 3,
      addRandomPrefix: true,
      varyDirectionals: true
    },
    names: 'jig',
    phone: 'jig',
    seed: 77
  };
  config.names.components!.firstName = { mode: 'generate', value: '', list: '', generationMethod: 'smart', sameInitial: true };
  config.names.components!.lastName = { mode: 'keep', value: '', list: '' };
  config.email = { mode: 'catchall', text: '', catchAllDomain: 'habibidrops.example' };
  config.quantity = 100;

  const plan = planSavedAddressJigs(config.addressJigs, []);
  assert.equal(plan.total, 100);
  assert.equal(plan.reused, 0, 'all 100 profiles should have zero reused addresses');

  const rows = generateConfiguredProfiles(config, [group], [], [], seededRandom(99));
  assert.equal(rows.length, 100);
  assert.equal(new Set(rows.map(shippingVariantKey)).size, 100, 'all 100 shipping addresses must be distinct');
  assert.equal(new Set(rows.map(p => p.email.toLowerCase())).size, 100, 'all 100 catch-all emails must be distinct');
  assert.equal(new Set(rows.map(p => p.shippingPhone.replace(/\D/g, ''))).size, 100, 'all 100 jigged phones must be distinct (including phoneless saved addresses)');
  assert.ok(rows.every(p => p.email.endsWith('@habibidrops.example')));
  assert.ok(rows.every(p => p.status === 'complete'), rows.filter(p => p.status !== 'complete').map(p => `${p.profileName}: ${p.incompleteReasons?.join('; ')}`).join('\n'));
  assert.ok(rows.every(p => jigAddressIssues(p).length === 0));

  // Verify houses never receive commercial Suite/STE tags by default, and apartments keep their exact real unit ID
  for (let i = 0; i < addresses.length; i++) {
    const src = addresses[i];
    const subset = rows.filter(p => p.sourceAddressId === src.id);
    assert.equal(subset.length, 10);
    assert.equal(new Set(subset.map(p => p.shippingFirstName.toLowerCase())).size, 10, `${src.firstName} should have 10 unique first names`);
    assert.ok(subset.every(p => p.shippingLastName === src.lastName), `${src.lastName} surname should stay preserved`);
    if (!src.address2) {
      assert.ok(subset.every(p => !/\b(Suite|STE|Level)\b/i.test(`${p.shippingAddress1} ${p.shippingAddress2}`)));
    } else {
      const unitToken = src.address2.replace(/^(Apt|Apartment|Unit|#)\s*/i, '');
      assert.ok(subset.every(p => `${p.shippingAddress1} ${p.shippingAddress2}`.includes(unitToken)));
    }
  }
});

test('house semantic root ordering picks 10 distinct residential tags before repeating abbreviations or placements', () => {
  const pool = addressDraftFormats(
    { address1: '123 Main Street', address2: '', city: 'Albany', state: 'NY', zip: '12207', country: 'US' },
    {},
    true
  ).candidates;
  const ordered = orderAddressVariations(pool, {}, seededRandom(12));
  const syntheticFirst10 = ordered.filter(c => c.synthetic).slice(0, 10);
  const roots = new Set(syntheticFirst10.map(c => c.semanticRoot));
  assert.equal(roots.size, 10, 'first 10 house descriptors should have 10 completely distinct semantic roots (never Floor 1 + FL 1)');
  assert.ok(validSecondaryAddress('Rear'));
  assert.ok(validSecondaryAddress('Upper'));
  assert.ok(validSecondaryAddress('Basement'));
});

test('Unit and # apartment inputs get 20+ distinct representations and directional swaps work', () => {
  const unitPool = addressDraftFormats(
    { address1: '123 North Main Street', address2: 'Unit 101', city: 'Albany', state: 'NY', zip: '12207', country: 'US' },
    {},
    false
  ).candidates;
  assert.ok(unitPool.length >= 20, `expected >= 20 Unit 101 formats with directional + unit variations, got ${unitPool.length}`);
  assert.ok(unitPool.some(c => c.address1.includes('123 N Main')));
  assert.ok(unitPool.some(c => c.address2 === '#101' || c.address1.includes('#101')));
  assert.ok(unitPool.every(c => !/Suite|STE/i.test(`${c.address1} ${c.address2}`)));

  const hashPool = addressDraftFormats(
    { address1: '456 Oak Avenue', address2: '#205', city: 'Albany', state: 'NY', zip: '12207', country: 'US' },
    {},
    false
  ).candidates;
  assert.ok(hashPool.length >= 16, `expected >= 16 #205 formats, got ${hashPool.length}`);

  const prefixesA = deterministicLine1Prefixes('source-a', 10);
  const prefixesB = deterministicLine1Prefixes('source-b', 10);
  assert.deepEqual(prefixesA, deterministicLine1Prefixes('source-a', 10), 'prefixes must be deterministic per source key');
  assert.notDeepEqual(prefixesA, prefixesB);
  assert.ok(prefixesA.every(p => /^[BCDFGHJKLMNPQRSTVWXYZ]{3}$/.test(p)));
});

test('full A–Z first name and surname pools support every letter and smart mode blends nicknames + same-initial', () => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  for (const letter of letters) {
    const masc = new Set(FIRST_NAMES_MASCULINE.filter(n => n[0].toUpperCase() === letter));
    const fem = new Set(FIRST_NAMES_FEMININE.filter(n => n[0].toUpperCase() === letter));
    const surnames = lastNameVariants(letter);
    assert.ok(masc.size >= 10, `expected >= 10 masculine names for ${letter}, got ${masc.size}`);
    assert.ok(fem.size >= 10, `expected >= 10 feminine names for ${letter}, got ${fem.size}`);
    assert.ok(surnames.length >= 15, `expected >= 15 surnames for ${letter}, got ${surnames.length}`);
  }

  const danielSmart = firstNameVariants('Daniel', 'smart');
  assert.deepEqual(danielSmart.slice(0, 5), ['Dan', 'Danny', 'Dani', 'Danial', 'Danyal']);
  assert.ok(danielSmart.includes('David'), 'smart mode must follow nicknames with same-initial names');
  assert.ok(danielSmart.includes('Derek'));
  assert.ok(danielSmart.length >= 15);
  assert.equal(jigFirstName('Daniel', 0, 'smart'), 'Dan');
  assert.equal(inferNameGender('Mary-Jane'), 'feminine');
  assert.ok(FIRST_NAMES_FEMININE.includes(jigFirstName('Mary-Jane', 0, 'initial')));
});

test('Gmail dot capacity, non-premature dot stepping, catch-all emails, N11 rejection, and billingSameAsShipping protection', () => {
  // Dot already present at position 1 should step to next dot mask rather than jumping to +tag
  const stepped = jigEmail('j.ohndoe@gmail.com', 0);
  assert.ok(!stepped.includes('+'), `expected dot alias rather than premature +tag, got ${stepped}`);
  assert.notEqual(stepped, 'j.ohndoe@gmail.com');
  assert.equal(gmailDotCapacity('user@gmail.com'), 7);

  const catchAll = jigCatchAllEmail('@MyDomain.com', 'Daniel', 'Martinez', 3);
  assert.match(catchAll, /^[a-z][a-z0-9._-]+@mydomain\.com$/);
  assert.equal(northAmericanPhoneDigits('9112345678'), undefined);
  assert.throws(() => randomPhoneInArea('411'), /area code/);

  // Export billingSameAsShipping must be FALSE when shipping name/phone differs from coreIdentity billing
  const c = withWizardNameControls(createAddressJigConfiguration(group.id, 5), true);
  c.addressJigs = {
    addresses: [{ id: 'a1', label: 'Home', firstName: 'Daniel', lastName: 'Martinez', phone: '2125550101', address1: '123 Main Street', address2: '', city: 'New York', state: 'NY', zip: '10001', country: 'US' }],
    perAddress: 2,
    allowAdvanced: true,
    names: 'jig',
    phone: 'jig',
    seed: 5
  };
  c.names.components!.firstName = { mode: 'generate', value: '', list: '', generationMethod: 'smart', sameInitial: true };
  c.quantity = 2;
  const [draft] = generateConfiguredProfiles(c, [group], [], [], seededRandom(5));
  const withSameFlag = preserveCoreIdentity({ ...draft, shippingFirstName: 'David', shippingName: 'David Martinez', billingSameAsShipping: true }, draft.coreIdentity);
  const exported = profileExportValues(withSameFlag);
  assert.equal(exported.billingName, 'Daniel Martinez');
  assert.equal(exported.shippingName, 'David Martinez');
  assert.equal(exported.billingSameAsShipping, 'FALSE', 'mismatched shipping and billing must never export billingSameAsShipping=TRUE');

  // rejigDraftAddress must always choose a different address from the draft itself
  const rejigged = rejigDraftAddress(draft, [], seededRandom(11));
  assert.notEqual(shippingVariantKey(rejigged), shippingVariantKey(draft));

  // New AddressJigOptions (position, maxFloors: 3, addRandomPrefix) survive backup validation
  const backup = parseLibraryBackup(JSON.stringify({
    profiles: [],
    groups: [group],
    savedAddresses: [{
      id: 'a1', label: 'House', firstName: 'Daniel', lastName: 'Martinez', phone: '2125550101',
      address1: '123 Main St', address2: '', city: 'New York', state: 'NY', zip: '10001', country: 'US',
      addressJigOptions: { addressType: 'house', allowSyntheticDescriptors: true, descriptorFamilies: ['floor', 'position'], maxFloors: 3, addRandomPrefix: true, varyDirectionals: true }
    }]
  }));
  assert.equal(backup.savedAddresses[0].addressJigOptions?.addRandomPrefix, true);
  assert.equal(backup.savedAddresses[0].addressJigOptions?.maxFloors, 3);
});
