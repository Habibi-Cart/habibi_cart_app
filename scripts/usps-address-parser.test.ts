import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUsAddress, originalUsAddress } from '../src/utils/uspsAddressParser';
import { USPS_SUFFIX_DEFINITIONS, USPS_SECONDARY_DEFINITIONS } from '../src/data/uspsAddressVocabulary';
import { planAddressBatch, propertyAddressVariants } from '../src/utils/propertyAddress';
import { generateAddressJigs } from '../src/utils/addressVariations';
import { seededRandom } from '../src/utils/generationInputs';
import { createProfileConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation';
import type { Profile, SavedAddress } from '../src/types';

const locality = { city: 'Wayne', state: 'NJ', zip: '07470', country: 'US' };
const parse = (address1 = '1455 Valley Road', address2 = '') => parseUsAddress({ address1, address2, ...locality });
const has = (p: ReturnType<typeof parse>, code: string) => p.diagnostics.some(d => d.code === code);

for (const id of ['320', 'B320', '00320A', 'AA', 'ST', '4-2', '4/2']) test('secondary identifiers remain strings: ' + id, () => {
  const p = parse(undefined, 'Apartment ' + id);
  assert.equal(p.status, 'parsed');
  assert.equal(p.secondary[0].type, 'APT');
  assert.equal(p.secondary[0].identifier?.value, id);
  assert.equal(p.secondary[0].designator.raw, 'Apartment');
  assert.equal(p.verification, 'not-verified');
});

test('required example separates primary street components and original suffix spelling', () => {
  const p = parse(undefined, 'Apartment 320');
  assert.equal(p.street.primaryNumber?.value, '1455');
  assert.equal(p.street.name?.value, 'Valley');
  assert.equal(p.street.suffix?.raw, 'Road');
  assert.equal(p.street.suffix?.value, 'RD');
  assert.equal(p.secondary[0].designator.value, 'APT');
});

test('ordered building, floor, apartment, and room facts are not collapsed to one unit', () => {
  const p = parse(undefined, 'Building B Floor A Apartment 320 Room 2');
  assert.deepEqual(p.secondary.map(s => s.type), ['BLDG', 'FL', 'APT', 'RM']);
  assert.deepEqual(p.secondary.map(s => s.identifier?.value), ['B', 'A', '320', '2']);
  assert.equal(p.buildingIdentifier?.value, 'B');
  assert.equal(p.floorIdentifier?.value, 'A');
});
for (const [text, type, id] of [['Floor A', 'FL', 'A'], ['Room B', 'RM', 'B'], ['Building B', 'BLDG', 'B'], ['Department 2', 'DEPT', '2']]) test('actual secondary component stays its own type: ' + text, () => {
  const p = parse('123 Main Street', text);
  assert.equal(p.status, 'parsed');
  assert.equal(p.secondary[0].type, type);
  assert.equal(p.secondary[0].identifier?.value, id);
  assert.ok(!('propertyType' in p));
});
for (const text of ['Front', 'FRNT', 'Rear', 'SIDE', 'Basement', 'BSMT', 'Lobby', 'Lower', 'Office', 'Penthouse', 'Upper']) test('no-range C2 designation: ' + text, () => {
  const p = parse('123 Main Street', text);
  assert.equal(p.status, 'parsed');
  assert.equal(p.secondary[0].requiresIdentifier, false);
  assert.equal(p.secondary[0].identifier, undefined);
});
test('no-range details are ordered independently from a real unit', () => {
  assert.deepEqual(parse(undefined, 'BSMT APT 320').secondary.map(s => s.type), ['BSMT', 'APT']);
});
test('APT, STE, UNIT, # remain distinct, even with the same identifier', () => {
  assert.deepEqual(['APT', 'STE', 'UNIT', '#'].map(s => parse(undefined, s + ' 320').secondary[0].type), ['APT', 'STE', 'UNIT', '#']);
  assert.ok(has(parse(undefined, 'Apt 320 Suite 320'), 'multiple-unit-designations'));
});
test('number sign retains original attached form and diagnoses missing postal spacing', () => {
  const p = parse(undefined, '#00320A');
  assert.equal(p.secondary[0].identifier?.value, '00320A');
  assert.equal(p.secondary[0].raw, '#00320A');
  assert.ok(has(p, 'number-sign-spacing'));
});
test('missing required identifiers are unresolved, never invented', () => {
  for (const label of ['Apartment', 'Building', 'Floor', 'Room']) {
    const p = parse(undefined, label);
    assert.equal(p.status, 'unresolved');
    assert.equal(p.secondary[0].identifier, undefined);
    assert.ok(has(p, 'missing-secondary-identifier'));
  }
});
test('ambiguous designator/identifier boundary is not guessed', () => {
  const p = parse(undefined, 'Apt FL');
  assert.notEqual(p.status, 'parsed');
  assert.ok(has(p, 'missing-secondary-identifier'));
});
test('conflicting building details have no chosen building identifier', () => {
  const p = parse(undefined, 'Bldg B Bldg C Apt 320');
  assert.equal(p.buildingIdentifier, undefined);
  assert.ok(has(p, 'conflicting-building'));
});

for (const [text, value, kind] of [
  ['123 Main Street', '123', 'simple'],
  ['12-14 Main Street', '12-14', 'hyphenated'],
  ['12 1/2 Main Street', '12 1/2', 'fractional'],
  ['39.2 Road', '39.2', 'grid'],
  ['123A Main Street', '123A', 'alphanumeric'],
  ['N6W23001 Fictional Road', 'N6W23001', 'alphanumeric'],
  ['00123 Main Street', '00123', 'simple']
]) test('primary-number structure is lossless: ' + value, () => {
  const p = parse(text);
  assert.equal(p.street.primaryNumber?.value, value);
  assert.equal(p.street.primaryNumber?.kind, kind);
  assert.equal(originalUsAddress(p).address1, text);
});
test('grid-only street remainder is preserved without inventing a street name', () => {
  const p = parse('39.2 Road');
  assert.equal(p.street.primaryNumber?.raw, '39.2');
  assert.equal(p.street.suffix, undefined);
  assert.equal(p.street.name?.raw, 'Road');
  assert.ok(has(p, 'ambiguous-suffix-only-name'));
});
for (const text of ['12 1/0 Main Street', '12 - 14 Main Street', '12. Main Street', '123½ Main Street']) test('unsupported number shape stays unresolved: ' + text, () => {
  const p = parse(text);
  assert.notEqual(p.status, 'parsed');
  assert.equal(originalUsAddress(p).address1, text);
});

for (const [suffix, value] of [['Street', 'ST'], ['Road', 'RD'], ['Avenue', 'AVE'], ['Boulevard', 'BLVD'], ['Bayou', 'BYU'], ['Courts', 'CTS'], ['Stravenue', 'STRA'], ['BAYOO', 'BYU']]) test('C1 suffix recognition: ' + suffix, () => {
  const p = parse('123 Fictional ' + suffix);
  assert.equal(p.street.suffix?.value, value);
  assert.equal(p.street.suffix?.raw, suffix);
});
test('C1 source covers all 206 primary entries, including alias conflicts', () => {
  assert.equal(USPS_SUFFIX_DEFINITIONS.length, 206);
  assert.ok(has(parse('123 Fictional MDW'), 'ambiguous-suffix'));
  assert.ok(parse('123 Fictional MDW').diagnostics.some(d => d.alternatives?.includes('MDWS')));
});
test('C2 source covers 24 named designators plus unknown #', () => {
  assert.equal(USPS_SECONDARY_DEFINITIONS.length, 25);
});
test('only the last consecutive suffix-like word is a suffix', () => {
  const p = parse('123 Valley Road Street');
  assert.equal(p.street.name?.value, 'Valley Road');
  assert.equal(p.street.suffix?.value, 'ST');
});
test('suffix-like words at the start or inside street names stay unchanged', () => {
  const p = parse('123 St John Road');
  assert.equal(p.street.name?.value, 'St John');
  assert.equal(p.street.suffix?.value, 'RD');
  assert.equal(parse('123 Apartment Road').secondary.length, 0);
});
for (const [word, value] of [['North', 'N'], ['South', 'S'], ['East', 'E'], ['West', 'W'], ['Northeast', 'NE'], ['Northwest', 'NW'], ['Southeast', 'SE'], ['Southwest', 'SW']]) test('pre/postdirectionals respect number boundary: ' + word, () => {
  for (const number of ['12 1/2', '12-14']) {
    const p = parse(number + ' ' + word + ' Main Street ' + value);
    assert.equal(p.street.predirectional?.value, value);
    assert.equal(p.street.postdirectional?.value, value);
    assert.equal(p.street.name?.value, 'Main');
  }
});
test('two-word directions retain their source span and flag alphabet-indicator uncertainty', () => {
  const p = parse('123 North East Main Street');
  assert.equal(p.street.predirectional?.raw, 'North East');
  assert.equal(p.street.predirectional?.value, 'NE');
  assert.equal(p.status, 'ambiguous');
});
test('opposite directions do not collapse into an invented direction', () => {
  const p = parse('123 North South Main Street');
  assert.equal(p.street.predirectional?.value, 'N');
  assert.equal(p.street.name?.value, 'South Main');
});
test('directional words within the street name stay street text', () => {
  const p = parse('123 Old North Road');
  assert.equal(p.street.name?.value, 'Old North');
  assert.equal(p.street.predirectional, undefined);
  assert.equal(p.street.postdirectional, undefined);
});
test('ambiguous single directional street name is never removed', () => {
  const p = parse('123 North Road');
  assert.equal(p.street.name?.value, 'North');
  assert.equal(p.street.predirectional, undefined);
});
test('unsuffixed trailing direction is reported rather than assumed', () => {
  const p = parse('123 Fictional North');
  assert.equal(p.status, 'ambiguous');
  assert.equal(p.street.postdirectional, undefined);
  assert.equal(p.street.name?.value, 'Fictional North');
});
test('numeric grid street and true directionals are separate', () => {
  const p = parse('842 E 1700 S');
  assert.equal(p.street.predirectional?.value, 'E');
  assert.equal(p.street.name?.value, '1700');
  assert.equal(p.street.postdirectional?.value, 'S');
});
test('numeric street names are not converted to a different spelling', () => {
  assert.equal(parse('123 Seventh Street').street.name?.value, 'Seventh');
  assert.equal(parse('123 7TH Street').street.name?.value, '7TH');
});
test('inline components preserve the same types and spans, including suffix-like unit IDs', () => {
  const p = parse('1455 Valley Road Building B Apt ST');
  assert.equal(p.street.name?.value, 'Valley');
  assert.deepEqual(p.secondary.map(s => s.identifier?.value), ['B', 'ST']);
  assert.equal(p.formatting.lineLayout, 'inline');
});
test('unanchored inline secondary interpretation is explicitly ambiguous', () => {
  const p = parse('123 Broadway Apt 320');
  assert.equal(p.status, 'ambiguous');
  assert.equal(p.secondary[0].designator.confidence, 'ambiguous');
  assert.equal(p.secondary[0].identifier?.confidence, 'ambiguous');
  assert.ok(p.unresolved.some(f => f.raw.includes('Apt')));
});
test('opposite or mixed trailing direction sequences are ambiguous and retained', () => {
  for (const text of ['123 Main Street North South', '123 Main Street N NE']) {
    const p = parse(text);
    assert.equal(p.status, 'ambiguous');
    assert.equal(p.street.postdirectional, undefined);
    assert.equal(originalUsAddress(p).address1, text);
  }
});
test('two-word diagonal postdirectionals retain both words and report uncertainty', () => {
  const p = parse('123 Main Street North East');
  assert.equal(p.street.postdirectional?.value, 'NE');
  assert.equal(p.street.postdirectional?.raw, 'North East');
  assert.equal(p.status, 'ambiguous');
});
test('unknown instructions remain unresolved text, not a fabricated unit', () => {
  const p = parse(undefined, 'Leave by blue door');
  assert.equal(p.status, 'unresolved');
  assert.equal(p.secondary.length, 0);
  assert.ok(p.unresolved.some(s => s.raw.includes('Leave')));
});
for (const address1 of ['PO Box 123', 'RR 2 Box 15', 'HC 2 Box 15', 'General Delivery']) test('out-of-scope US structure is explicitly unsupported: ' + address1, () => {
  const p = parse(address1);
  assert.equal(p.status, 'unsupported');
  assert.equal(p.street.primaryNumber, undefined);
  assert.equal(originalUsAddress(p).address1, address1);
});
test('non-US input remains untouched and unsupported', () => {
  const p = parseUsAddress({ address1: '12 Fictional Road', address2: '', ...locality, country: 'CA', zip: 'H0H 0H0' });
  assert.equal(p.status, 'unsupported');
  assert.equal(p.original.zip, 'H0H 0H0');
});
test('original text round-trips exactly, including tabs, case, commas, line breaks and ZIP+4', () => {
  const input = { address1: '  12-14\tNorth Main Street, Apt 00320A  ', address2: '\tBuilding B\n', city: ' Wayne ', state: 'nj', zip: '07470-0123', country: 'us' };
  const p = parseUsAddress(Object.freeze(input));
  assert.deepEqual(originalUsAddress(p), input);
  assert.deepEqual(originalUsAddress(JSON.parse(JSON.stringify(p))), input);
  const original = originalUsAddress(p); original.zip = '00000';
  assert.equal(p.original.zip, '07470-0123');
  for (const c of [p.street.primaryNumber, p.street.predirectional, p.street.name, p.street.suffix, ...p.secondary.flatMap(s => [s.designator, s.identifier])].filter(Boolean)) {
    assert.equal(p.original[c!.source.field].slice(c!.source.start, c!.source.end), c!.raw);
  }
  assert.equal(p.formatting.normalizationApplied, false);
});
test('no contact or payment fields are copied from a richer caller object', () => {
  const input = { address1: '123 Main Street', ...locality, email: 'fictional@example.invalid', phone: '2025550142', cardId: 'fictional-reference' };
  const p = parseUsAddress(input);
  assert.deepEqual(Object.keys(p.original).sort(), ['address1', 'address2', 'city', 'country', 'state', 'zip']);
  assert.equal(JSON.stringify(p).includes('fictional-reference'), false);
  assert.equal(JSON.stringify(p).includes('fictional@example.invalid'), false);
});
test('legacy Profile and SavedAddress metadata is optional and no parser call migrates it', () => {
  const legacy = { shippingAddress1: '123 Main Street', shippingAddress2: '', ...locality } as unknown as Profile;
  const saved = { address1: '1455 Valley Road', address2: 'Apartment 320', ...locality } as SavedAddress;
  const before = JSON.stringify([legacy, saved]);
  parseUsAddress({ address1: legacy.shippingAddress1, address2: legacy.shippingAddress2, ...locality });
  parseUsAddress(saved);
  assert.equal(JSON.stringify([legacy, saved]), before);
  assert.equal(legacy.shippingAddressMetadata, undefined);
  assert.equal(saved.addressMetadata, undefined);
});

test('seeded generation now obeys the component policy across enumeration, planning, legacy and wizard entries', () => {
  for (const seed of [1, 7, 42]) for (const address2 of ['', 'Apartment 320', 'Bldg B Apt 00320A']) {
    const s = { address1:'1455 Valley Road',address2,...locality,addressType:'auto' as const };
    const plan = planAddressBatch(s,50,[],true,seededRandom(seed));
    assert.deepEqual(plan,planAddressBatch(s,50,[],false,seededRandom(seed)));
    const group={id:'audit-group',name:'Fictional',color:'#fff',createdAt:''};
    const c=createProfileConfiguration(group.id);c.quantity=plan.variants.length;c.method='custom';c.shipping={...s,mode:'custom',phone:'2025550142'};
    const rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(seed));
    assert.equal(rows.length,plan.variants.length);
    for (const a of [...propertyAddressVariants(s.address1,address2),...generateAddressJigs(s.address1,address2,50,{},seededRandom(seed))]) {
      assert.equal(a.synthetic,false);
      assert.equal(parseUsAddress({address1:a.address1,address2:a.address2}).street.primaryNumber?.value,'1455');
      if (!address2) assert.equal(a.address2,'');
    }
  }
});
