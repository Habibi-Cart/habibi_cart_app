import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { manualAddressWarning, confirmManualAddressCorrection, preserveAddressReview } from '../src/utils/manualAddressCorrection';
import { parsePropertyAddress, propertyAddressVariants, jigAddressIssues, planAddressBatch, assertUniqueGeneratedAddresses } from '../src/utils/propertyAddress';
import { shippingErrors, validSecondaryAddress } from '../src/utils/shippingValidation';
import { validateProfile } from '../src/utils/validator';
import { preserveCoreIdentity, paymentFields, billingAddressValue } from '../src/utils/profileIdentity';
import { jigProfileAddress } from '../src/utils/profileCreation';
import { seededRandom } from '../src/utils/generationInputs';
import { exportProfilesToCsv, parseCsvFile } from '../src/utils/csvHandler';
import { parseLibraryBackup } from '../src/utils/libraryBackup';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
function profile(origin: 'unified' | 'legacy' | 'imported', same = false): Profile {
  const p: Profile = {
    id: 'manual-address', profileName: 'Manual address', groupId: 'home', email: 'manual@example.invalid', onlyOneCheckout: true,
    shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111',
    shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US', shippingAddressType: 'apartment',
    billingSameAsShipping: same, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999',
    billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US', nameOnCard: 'Jane Doe',
    baseAddress: { address1: '123 Main Street', address2: 'Apt 100' }, sourceAddressId: 'saved-source',
    addressJigMode: 'standard', addressJigBand: 0, addressJigSourceKey: 'old-source', addressJigUnitId: '100', addressJigPropertyType: 'apartment', addressVarianceRequired: true,
    ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {}), status: 'complete', uniqueFields: [], createdAt: 'original', updatedAt: 'original'
  };
  return origin === 'imported' ? p : preserveCoreIdentity(p);
}
const source = { id: 'saved-source', label: 'Saved source', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '01234', country: 'US', phone: '8452341111', firstName: 'John', lastName: 'Smith', createdAt: 'original' };
const setup = (p: Profile) => store.setState({ profiles: [p], savedAddresses: [source], cards: [], history: [], preview: null, groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }] });
const payerKeys = ['billingName', 'billingFirstName', 'billingLastName', 'billingPhone', ...paymentFields] as const;
const shipping = (address2: string) => ({ address1: '123 Main Street', address2, city: 'Albany', state: 'NY', zip: '01234', country: 'US', phone: '8452341111', addressType: 'apartment' as const });

test('confirmed manual address overlapping a generated peer saves and exports in either order', () => {
  const before: Profile = { ...profile('unified'), shippingAddressType: 'house', shippingAddress2: 'Level A', baseAddress: { address1: '123 Main Street', address2: 'Level A' }, addressJigPropertyType: 'house', addressJigUnitId: undefined, addressJigMode: undefined, addressJigSourceKey: undefined };
  const peer: Profile = { ...before, id: 'peer', profileName: 'Address peer', email: 'peer@example.invalid', coreIdentity: before.coreIdentity ? { ...before.coreIdentity, email: 'peer@example.invalid' } : undefined, shippingAddress2: '', baseAddress: { address1: '123 Main Street', address2: '' } };
  const pending = preserveAddressReview(before, { ...before, shippingAddress2: '' });
  setup(pending); store.setState({ profiles: [pending, peer] });
  const confirmed = confirmManualAddressCorrection(pending, pending);
  assert.equal(store.getState().updateProfile(pending.id, confirmed), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.addressReview?.state, 'confirmed'); assert.equal(saved.shippingAddress2, '');
  assert.equal(saved.addressVarianceRequired, undefined);
  for (const rows of [[saved, peer], [peer, saved]]) assert.equal(parseCsvFile(exportProfilesToCsv(rows)).rows.length, 2);
  const another = { ...peer, id: 'another', profileName: 'Another generated profile' };
  for (const rows of [[saved, peer, another], [peer, saved, another], [peer, another, saved]]) assert.throws(() => exportProfilesToCsv(rows), /Duplicate generated/);
  for (const key of payerKeys) assert.equal(saved[key], before[key]);
  assert.throws(() => assertUniqueGeneratedAddresses([{ ...peer, id: 'new-generated' }], [saved]), /Duplicate generated/);
});

for (const text of ['Apt B100', 'Unit B100', 'Building B, Apt 100', 'C/O Jane Doe', 'Floor 2', 'C/O Jane Doe, Building B, Apt 100']) test(`secondary validation accepts legitimate ${text}`, () => {
  assert.deepEqual(shippingErrors(shipping(text)), []);
});
test('unknown strings, bare units without confirmation, missing labels and conflicting units remain invalid', () => {
  for (const text of ['random unknown text', 'B100', 'Apt', 'C/O', 'Building', 'Apt 100, Unit 200', 'Apt 100 garbage', '<script>']) assert.ok(shippingErrors(shipping(text)).length, text);
  assert.equal(validSecondaryAddress('random unknown text', true), false);
  for (const key of ['address1', 'city', 'state', 'zip', 'country'] as const) assert.ok(shippingErrors({ ...shipping('Apt B100'), [key]: '' }).some(reason => /required/.test(reason)));
  assert.ok(shippingErrors({ ...shipping('Apt B100'), zip: 'invalid' }).length);
});

for (const origin of ['unified', 'legacy', 'imported'] as const) {
  test(`unconfirmed edits fail; confirmed edits save exact text and detach source without changing payer (${origin})`, () => {
    const before = profile(origin); setup(before);
    const next = { ...before, shippingAddress2: 'Apt B100' };
    assert.ok(jigAddressIssues(next).some(reason => /100 must stay unchanged/.test(reason)));
    assert.match(manualAddressWarning(before, next)!, /delivery-location.*100.*B100/);
    assert.match(manualAddressWarning(before, next)!, /source link will be removed/);
    const snapshot = structuredClone(before);
    const confirmed = confirmManualAddressCorrection(before, next);
    assert.equal(confirmed.shippingAddress2, 'Apt B100');
    assert.equal(confirmed.addressJigUnitId, 'B100'); assert.equal(confirmed.addressJigMode, undefined);
    assert.deepEqual(confirmed.baseAddress, { address1: '123 Main Street', address2: 'Apt B100' });
    assert.equal(confirmed.sourceAddressId, undefined); assert.equal(confirmed.addressJigSourceKey, undefined);
    assert.equal(confirmed.addressManualCorrection!.detachedSourceAddressId, source.id);
    assert.equal(confirmed.addressManualCorrection!.previousAddress2, 'Apt 100');
    assert.deepEqual(jigAddressIssues(confirmed), []);
    for (const key of payerKeys) assert.equal(confirmed[key], before[key]);
    for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) assert.equal(confirmed[`billing${field}`], before[`billing${field}`]);
    assert.equal(store.getState().updateProfile(before.id, confirmed), undefined);
    const saved = store.getState().profiles[0];
    assert.equal(saved.shippingAddress2, 'Apt B100'); assert.equal(saved.billingPhone, '8459999999');
    assert.equal(saved.status, 'complete');
    assert.deepEqual(store.getState().savedAddresses, [source]); assert.deepEqual(before, snapshot);
    assert.equal(parseCsvFile(exportProfilesToCsv([saved])).rows[0]['Shipping Address 2'], 'Apt B100');
  });
  test(`same-as-shipping unlinks only on confirmation and freezes the effective billing address (${origin})`, () => {
    const before = profile(origin, true);
    const next = { ...before, shippingAddress2: 'Apt B100' };
    assert.match(manualAddressWarning(before, next)!, /turned off.*billing address retained/);
    const corrected = confirmManualAddressCorrection(before, next);
    assert.equal(corrected.billingSameAsShipping, false);
    for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) assert.equal(billingAddressValue(corrected, field), billingAddressValue(before, field));
    for (const key of payerKeys) assert.equal(corrected[key], before[key]);
    setup(before);
    assert.equal(store.getState().updateProfile(before.id, corrected), undefined);
    assert.equal(store.getState().profiles[0].billingAddress2, billingAddressValue(before, 'Address2'));
    assert.equal(before.billingSameAsShipping, true);
  });
  test(`manual confirmation cannot bypass unrelated errors; explicit Incomplete retains them (${origin})`, () => {
    const before = profile(origin); setup(before);
    const invalid = confirmManualAddressCorrection(before, { ...before, shippingAddress2: 'Apt B100', shippingCity: '', billingName: 'Invalid 123' });
    const snapshot = JSON.stringify(store.getState().profiles);
    assert.equal(typeof store.getState().updateProfile(before.id, invalid), 'string');
    assert.equal(JSON.stringify(store.getState().profiles), snapshot);
    assert.equal(store.getState().updateProfile(before.id, { ...invalid, status: 'incomplete' }), undefined);
    const saved = store.getState().profiles[0];
    assert.equal(saved.shippingAddress2, 'Apt B100'); assert.equal(saved.status, 'incomplete');
    assert.ok(saved.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
    assert.ok(saved.incompleteReasons!.some(reason => /billing/i.test(reason)));
  });
}

test('bare B100 requires explicit unit confirmation, retains raw text and remains safe during regeneration', () => {
  const before = profile('unified');
  const raw = { ...before, shippingAddress2: 'B100' };
  assert.ok(validateProfile(raw).issues.some(issue => /Bare unit/.test(issue.message)));
  assert.match(manualAddressWarning(before, raw)!, /Treat "B100" as the actual unit/);
  const confirmed = confirmManualAddressCorrection(before, raw);
  assert.notEqual(validateProfile(confirmed).status, 'error');
  assert.equal(confirmed.shippingAddress2, 'B100');
  for (let i = 0, p = confirmed; i < 10; i++) {
    p = jigProfileAddress(p, [], seededRandom(i + 1));
    assert.equal(parsePropertyAddress(p.shippingAddress1, p.shippingAddress2, 'apartment').unitIdentifier, 'B100');
    assert.equal(p.billingPhone, '8459999999');
  }
});

test('formatting alone needs no correction; building changes do, and generation never invents a building or apartment', () => {
  const before = profile('unified');
  assert.equal(manualAddressWarning(before, { ...before, shippingAddress1: '123 Main St', shippingAddress2: 'Apartment 100' }), undefined);
  const building = { ...before, shippingAddress2: 'Building B, Apt 100' };
  assert.ok(manualAddressWarning(building, { ...building, shippingAddress2: 'Building C, Apt 100' }));
  for (const a of propertyAddressVariants(building.shippingAddress1, building.shippingAddress2)) {
    const parsed = parsePropertyAddress(a.address1, a.address2);
    assert.equal(parsed.unitIdentifier, '100'); assert.equal(parsed.secondaryContext, 'Bldg B');
    assert.match(parsed.street, /^123 Main (Street|St)$/);
  }
  for (const text of ['Floor 2','Building B']) assert.ok(propertyAddressVariants('123 Main Street',text).every(a=>(a.address1+' '+a.address2).includes(text.split(' ')[1])));
  for (const a of propertyAddressVariants('123 Main Street','C/O Jane Doe',{addressType:'house'})) {assert.equal(a.address1,'123 Main Street');assert.equal(a.address2,'C/O Jane Doe');}
  assert.deepEqual(planAddressBatch({...shipping('C/O Jane Doe'),addressType:'house'},10,[],true).variants.map(a=>[a.address1,a.address2]),[['123 Main Street','C/O Jane Doe']]);
});

test('confirmed Incomplete corrections discard only resolved address errors, retaining unrelated problems', () => {
  const before = profile('unified'); setup(before);
  const pending = { ...before, status: 'incomplete' as const, shippingAddress2: 'B100', shippingCity: '' };
  pending.incompleteReasons = validateProfile(pending).issues.filter(issue => issue.severity === 'error').map(issue => issue.message);
  const confirmed = confirmManualAddressCorrection(before, pending);
  assert.ok(!confirmed.incompleteReasons!.some(reason => /must stay unchanged|Bare unit identifiers/.test(reason)));
  assert.ok(confirmed.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
  assert.equal(store.getState().updateProfile(before.id, confirmed), undefined);
  assert.ok(!store.getState().profiles[0].incompleteReasons!.some(reason => /must stay unchanged|Bare unit identifiers/.test(reason)));
});

test('manual corrections retain pre-existing flat billing and payment inconsistencies for validation', () => {
  const before = profile('unified'); before.billingName = 'Invalid 123'; before.cardNickname = 'Conflicting flat snapshot'; setup(before);
  const confirmed = confirmManualAddressCorrection(before, { ...before, shippingAddress2: 'Apt B100' });
  assert.equal(typeof store.getState().updateProfile(before.id, confirmed), 'string');
  assert.equal(store.getState().updateProfile(before.id, { ...confirmed, status: 'incomplete' }), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.billingName, before.billingName); assert.equal(saved.cardNickname, before.cardNickname);
  assert.deepEqual(saved.coreIdentity, before.coreIdentity);
});

for (const origin of ['legacy', 'imported'] as const) test(`profiles without generated metadata still require and preserve manual correction (${origin})`, () => {
  const before = profile(origin);
  for (const key of ['baseAddress', 'sourceAddressId', 'addressJigUnitId', 'addressJigMode', 'addressJigPropertyType', 'addressJigSourceKey'] as const) delete before[key];
  setup(before);
  const next = { ...before, shippingAddress2: 'Unit B100' };
  assert.ok(manualAddressWarning(before, next));
  const confirmed = confirmManualAddressCorrection(before, next);
  assert.equal(store.getState().updateProfile(before.id, confirmed), undefined);
  assert.equal(store.getState().profiles[0].shippingAddress2, 'Unit B100');
  assert.equal(store.getState().profiles[0].billingPhone, '8459999999');
  assert.equal(confirmed.addressJigUnitId, 'B100');
});

test('manual correction metadata survives backup restore and malformed confirmation metadata is rejected', () => {
  const before = profile('legacy'); setup(before);
  const confirmed = confirmManualAddressCorrection(before, { ...before, shippingAddress2: 'Apt B100' });
  assert.equal(store.getState().updateProfile(before.id, confirmed), undefined);
  const backup = JSON.parse(store.getState().exportAllDataJson());
  assert.deepEqual(parseLibraryBackup(JSON.stringify(backup)).profiles[0].addressManualCorrection, confirmed.addressManualCorrection);
  backup.profiles[0].addressManualCorrection.unitIdentifier = 123;
  assert.throws(() => parseLibraryBackup(JSON.stringify(backup)), /manual address correction metadata/);
});

test('explicit editing can repair older stale unit metadata, while an unchanged draft is never auto-repaired', () => {
  const before = { ...profile('legacy'), addressJigUnitId: '200', status: 'incomplete' as const };
  assert.equal(manualAddressWarning(before, before), undefined);
  assert.ok(jigAddressIssues(before).length);
  const edited = { ...before, shippingAddress2: 'Unit 100' };
  assert.match(manualAddressWarning(before, edited)!, /Stored generation metadata expects unit 200/);
  const confirmed = confirmManualAddressCorrection(before, edited);
  assert.equal(confirmed.addressJigUnitId, '100');
  assert.deepEqual(jigAddressIssues(confirmed), []);
  assert.equal(confirmed.status, 'incomplete');
});
