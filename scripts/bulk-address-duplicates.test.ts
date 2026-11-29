import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile, CardReference, SavedAddress } from '../src/types';
import { emptyBulkEditForm, planBulkEdit, bulkAddressWarnings, confirmBulkAddressCorrections } from '../src/utils/bulkEdit';
import { preserveCoreIdentity, paymentFields, billingAddressValue, bindPaymentCard } from '../src/utils/profileIdentity';
import { checkGroupDuplicates } from '../src/utils/profileWorkflow';
import { reviewGroupDuplicates, prepareDuplicateDeletion, confirmedDuplicateDeletion } from '../src/utils/duplicateReview';
import { phoneComparisonKey } from '../src/utils/phoneNumbers';

const memory = new Map<string, string>();
let blocked = false;
const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { if (blocked) throw new DOMException('Fictional failure', 'QuotaExceededError'); memory.set(key, value); }, removeItem: (key: string) => memory.delete(key) };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const group = { id: 'home', name: 'Home', color: '#fff', createdAt: 'original' };
const source: SavedAddress = { id: 'source', label: 'Fictional source', firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' };
const card: CardReference = { id: 'card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Doe', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original' };
function setup(rows: Profile[]) { blocked = false; store.setState({ profiles: rows, groups: [group], cards: [card], savedAddresses: [source], history: [], persistenceError: null, selectedProfileIds: [] }); }
const snapshot = () => structuredClone({ profiles: store.getState().profiles, history: store.getState().history, cards: store.getState().cards, addresses: store.getState().savedAddresses });
const payer = (p: Profile) => Object.fromEntries([...paymentFields, 'billingName', 'billingFirstName', 'billingLastName', 'billingPhone'].map(key => [key, p[key as keyof Profile]]));

function profile(id = 'a', origin = 'unified', linked = true): Profile {
  const p: Profile = {
    id, profileName: id, groupId: 'home', email: `${id}@example.invalid`, onlyOneCheckout: true,
    shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111',
    shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', shippingAddressType: 'apartment',
    billingSameAsShipping: linked, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999',
    billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US', nameOnCard: 'Jane Doe',
    baseAddress: { address1: '123 Main Street', address2: 'Apt 100' }, sourceAddressId: 'source', addressJigMode: 'standard', addressJigUnitId: '100', addressJigPropertyType: 'apartment',
    ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {}), status: 'complete', uniqueFields: [], createdAt: 'original', updatedAt: 'original'
  };
  return JSON.parse(JSON.stringify(origin === 'imported' ? p : preserveCoreIdentity(p)));
}

test('bulk correction proposal keeps exact entered line 2 and existing raw billing until confirmation', () => {
  const p = profile(); const form = { ...emptyBulkEditForm(), shippingAddress2: '  Building B, Apt 200  ' };
  const next = planBulkEdit(form, [], [p], [p]).updates.get(p.id)!;
  assert.equal(next.shippingAddress2, form.shippingAddress2);
  assert.equal(next.billingAddress2, p.billingAddress2);
  assert.equal(next.addressManualCorrection, undefined);
  assert.equal(p.shippingAddress2, 'Apt 100');
});

test('manual duplicate comparison recognizes US formats without changing stored text or international countries', () => {
  const a = profile(), b = { ...profile('b'), shippingPhone: '+1 (845) 234-1111' };
  assert.ok(checkGroupDuplicates([a, b], 'home', { normalizePhones: true }).exact.some(m => m.field === 'phone'));
  assert.equal(b.shippingPhone, '+1 (845) 234-1111');
  const gb = { ...b, shippingCountry: 'GB', shippingPhone: '8452341111' };
  assert.ok(!checkGroupDuplicates([a, gb], 'home', { normalizePhones: true }).exact.some(m => m.field === 'phone'));
});

for (const origin of ['unified', 'legacy', 'imported']) for (const linked of [true, false]) test(`bulk confirmed correction preserves effective billing, exact text, metadata and payer: ${origin}, linked=${linked}`, () => {
  const p = profile('a', origin, linked); setup([p]); const before = snapshot();
  const entered = '  Building B, Apt 200  ';
  const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: entered }, [], [p], [p]);
  assert.deepEqual(snapshot(), before, 'planning/cancel is read-only');
  assert.match(bulkAddressWarnings(plan, [p])[0].warning, /delivery-location/);
  assert.throws(() => confirmBulkAddressCorrections(plan, [p], new Set()), /Confirm every/);
  const confirmed = confirmBulkAddressCorrections(plan, [p], new Set([p.id]));
  assert.equal(store.getState().bulkUpdateProfiles([p.id], row => confirmed.updates.get(row.id)!), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.shippingAddress2, entered); assert.equal(saved.billingSameAsShipping, false);
  for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) assert.equal(saved[`billing${field}`], billingAddressValue(p, field));
  assert.deepEqual(payer(saved), payer(p)); assert.equal(saved.id, p.id); assert.equal(saved.groupId, p.groupId);
  assert.equal(saved.sourceAddressId, undefined); assert.equal(saved.addressJigUnitId, '200'); assert.equal(saved.addressJigMode, undefined);
  assert.equal(saved.baseAddress!.address2, entered); assert.equal(saved.addressManualCorrection!.detachedSourceAddressId, source.id);
  assert.deepEqual(store.getState().savedAddresses, before.addresses); assert.deepEqual(store.getState().cards, before.cards);
  assert.equal(store.getState().history.length, 1);
  store.getState().undo(); assert.deepEqual(store.getState().profiles, before.profiles);
});

for (const entered of ['200', 'Building C, Apt 100', 'Floor 2', '', 'Unit B100']) test(`bulk line-2 proposal requires confirmation and keeps text: ${entered || '(clear)'}`, () => {
  const p = profile(); const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: entered, clearAddress2: !entered }, [], [p], [p]);
  assert.equal(bulkAddressWarnings(plan, [p]).length, 1);
  assert.equal(confirmBulkAddressCorrections(plan, [p], new Set([p.id])).updates.get(p.id)!.shippingAddress2, entered);
});

test('formatting alone uses existing behavior; non-address edits do not trigger correction reviews', () => {
  const p = profile();
  assert.deepEqual(planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apartment 100' }, [], [p], [p]).addressCorrectionIds, []);
  assert.deepEqual(planBulkEdit({ ...emptyBulkEditForm(), shippingPhone: '8452222222' }, [], [p], [p]).addressCorrectionIds, []);
});

test('conflicting billing/card-related settings and generation tools cannot overwrite a manual correction', () => {
  const p = profile();
  assert.throws(() => planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200', billing: 'shipping' }, [], [p], [p]), /separately/);
  for (const tool of ['address', 'suffix'] as const) assert.throws(() => planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200' }, [tool], [p], [p]), /separately/);
});

test('every applicable correction requires approval; invalid batch is atomic, repairable and retryable', () => {
  const rows = [profile(), profile('b', 'legacy'), profile('c', 'imported')]; setup(rows); const before = snapshot();
  const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200' }, [], rows, rows);
  assert.throws(() => confirmBulkAddressCorrections(plan, rows, new Set(['a', 'b'])), /Confirm every/);
  const bad = { ...plan, updates: new Map(plan.updates) }; bad.updates.set('b', { ...bad.updates.get('b')!, shippingAddress2: 'invalid unit text' });
  const approved = new Set(rows.map(p => p.id));
  const invalid = confirmBulkAddressCorrections(bad, rows, approved);
  assert.ok(store.getState().bulkUpdateProfiles([...approved], p => invalid.updates.get(p.id)!)); assert.deepEqual(snapshot(), before);
  const valid = confirmBulkAddressCorrections(plan, rows, approved);
  assert.equal(store.getState().bulkUpdateProfiles([...approved], p => valid.updates.get(p.id)!), undefined);
  assert.ok(store.getState().profiles.every(p => p.shippingAddress2 === 'Apt 200'));
});

test('address-specific cards remain assigned; association conflicts require Incomplete and stay visible', () => {
  const p = { ...bindPaymentCard(profile(), card), sourceAddressId: source.id, addressCardAssignment: { sourceAddressId: source.id, cardId: card.id, allowReuse: true } }; setup([p]);
  const before = snapshot(); const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200' }, [], [p], [p]);
  const corrected = confirmBulkAddressCorrections(plan, [p], new Set([p.id])).updates.get(p.id)!;
  assert.ok(store.getState().bulkUpdateProfiles([p.id], corrected)); assert.deepEqual(snapshot(), before);
  assert.equal(store.getState().bulkUpdateProfiles([p.id], { ...corrected, status: 'incomplete' }), undefined);
  const saved = store.getState().profiles[0]; assert.equal(saved.status, 'incomplete'); assert.ok(saved.incompleteReasons!.length);
  assert.deepEqual(saved.addressCardAssignment, p.addressCardAssignment); assert.deepEqual(payer(saved), payer(p)); assert.deepEqual(saved.cardReview, p.cardReview);
  assert.ok(store.getState().updateProfile(p.id, { status: 'complete' }));
});

test('failed bulk correction preserves disk, selection, library, history, and retry proposals; success rehydrates', async () => {
  const rows = [profile(), profile('b')]; setup(rows); store.setState({ selectedProfileIds: rows.map(p => p.id) });
  const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200' }, [], rows, rows);
  const approved = new Set(rows.map(p => p.id)); const corrected = confirmBulkAddressCorrections(plan, rows, approved);
  const before = snapshot(), durable = memory.get('profileforge_storage'); blocked = true;
  assert.match(store.getState().bulkUpdateProfiles([...approved], p => corrected.updates.get(p.id)!)!, /Unable to save/);
  assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable); assert.deepEqual(store.getState().selectedProfileIds, [...approved]);
  assert.equal(plan.updates.get('a')!.shippingAddress2, 'Apt 200'); blocked = false;
  assert.equal(store.getState().bulkUpdateProfiles([...approved], p => corrected.updates.get(p.id)!), undefined);
  const accepted = JSON.stringify(store.getState().profiles); await store.persist.rehydrate(); assert.equal(JSON.stringify(store.getState().profiles), accepted);
});

for (const origin of ['unified', 'legacy', 'imported']) test(`shared email policy never proposes the sharing-permitted record: ${origin}`, () => {
  const a = { ...profile('a', origin), uniqueFields: ['email' as const] };
  const b = { ...profile('b', origin), email: a.email, shippingAddress1: '900 Other Road', uniqueFields: [] };
  const report = reviewGroupDuplicates([a, b], 'home'); assert.deepEqual(report.suggested, []); assert.deepEqual(report.whole, []);
  assert.deepEqual(report.conflicts.find(m => m.field === 'email')!.requiredIds, ['a']);
  assert.deepEqual(report.shared.find(m => m.field === 'email')!.sharedIds, ['b']);
  assert.deepEqual(prepareDuplicateDeletion([a, b], 'home').targets, []);
});

test('transitive name/email/phone conflicts never imply whole-record deletion targets', () => {
  const a = { ...profile(), uniqueFields: ['name', 'email', 'phone'] as const };
  const b = { ...profile('b'), email: a.email, shippingPhone: '2015550101', uniqueFields: [...a.uniqueFields] };
  const c = { ...profile('c'), shippingFirstName: 'Ann', shippingName: 'Ann Smith', shippingPhone: b.shippingPhone, uniqueFields: [...a.uniqueFields] };
  const rows: Profile[] = [{ ...a, uniqueFields: [...a.uniqueFields] }, b, c];
  assert.equal(reviewGroupDuplicates(rows, 'home').conflicts.length, 3);
  assert.deepEqual(prepareDuplicateDeletion(rows, 'home').targets, []);
  const explicit = prepareDuplicateDeletion(rows, 'home', ['b']); assert.match(explicit.targets[0].reason, /does not prove/);
});

test('whole-record review compares billing/payment, metadata and sharing policy, not just shipping', () => {
  const a = { ...profile(), uniqueFields: ['address' as const] }; const b = { ...a, id: 'b', profileName: 'Copy', createdAt: 'later' };
  assert.deepEqual(reviewGroupDuplicates([a, b], 'home').suggested, ['b']);
  for (const change of [{ billingPhone: '2015550101' }, { nameOnCard: 'Other Payer' }, { cardId: 'different' }, { sourceAddressId: 'different' }, { uniqueFields: [] }]) {
    assert.deepEqual(reviewGroupDuplicates([a, { ...b, ...change }], 'home').suggested, []);
  }
  assert.deepEqual(reviewGroupDuplicates([profile(), { ...profile(), id: 'b' }], 'home').suggested, [], 'explicit fully shared copies are not preselected');
});

test('deletion review supports deselection, group isolation, Incomplete exclusion and stale protection', () => {
  const a = { ...profile(), uniqueFields: ['address' as const] }; const b = { ...a, id: 'b', profileName: 'Copy B' }, c = { ...a, id: 'c', profileName: 'Copy C' };
  const rows = [a, b, c, { ...a, id: 'other', groupId: 'other' }, { ...a, id: 'unfinished', status: 'incomplete' as const }];
  const review = prepareDuplicateDeletion(rows, 'home'); assert.deepEqual(review.targets.map(t => t.id), ['b', 'c']);
  assert.deepEqual(confirmedDuplicateDeletion(review, new Set(['b']), rows), ['b']);
  assert.throws(() => confirmedDuplicateDeletion(review, new Set(['other']), rows), /outside/);
  assert.throws(() => prepareDuplicateDeletion(rows, 'home', ['unfinished']), /completed/);
  assert.throws(() => prepareDuplicateDeletion(rows, 'home', ['other']), /completed/);
  assert.throws(() => confirmedDuplicateDeletion(review, new Set(['b']), rows.map(p => p.id === 'a' ? { ...p, shippingPhone: '2015550101' } : p)), /changed/);
  const all = prepareDuplicateDeletion(rows, 'home', ['a', 'b', 'c']); assert.throws(() => confirmedDuplicateDeletion(all, new Set(['a', 'b', 'c']), rows), /Keep at least one/);
});

test('reviewed deletion failure is atomic; retry and Undo retain unrelated and Incomplete records', async () => {
  const a = { ...profile(), uniqueFields: ['address' as const] }, b = { ...a, id: 'b', profileName: 'Copy B' };
  const rows = [a, b, { ...a, id: 'unfinished', status: 'incomplete' as const }, { ...a, id: 'foreign', groupId: 'other' }]; setup(rows);
  const review = prepareDuplicateDeletion(rows, 'home'), selection = new Set(['b']); const before = snapshot(), durable = memory.get('profileforge_storage'); blocked = true;
  assert.throws(() => store.getState().deleteMultipleProfiles(confirmedDuplicateDeletion(review, selection, store.getState().profiles)), /save|storage/i);
  assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable); blocked = false;
  store.getState().deleteMultipleProfiles(confirmedDuplicateDeletion(review, selection, store.getState().profiles));
  assert.deepEqual(store.getState().profiles.map(p => p.id), ['a', 'unfinished', 'foreign']);
  await store.persist.rehydrate(); assert.deepEqual(store.getState().profiles.map(p => p.id), ['a', 'unfinished', 'foreign']);
  store.getState().undo(); assert.deepEqual(store.getState().profiles, rows);
});

test('country-aware comparison retains extensions and international codes without changing generation comparisons', () => {
  for (const us of ['8452341111', '(845) 234-1111', '+1 (845) 234-1111', '1-845-234-1111']) assert.equal(phoneComparisonKey(us, 'United States'), '+18452341111');
  assert.equal(phoneComparisonKey('8452341111', 'CA'), '+18452341111');
  assert.equal(phoneComparisonKey('+44 (20) 7946 0018', 'GB'), '+442079460018');
  assert.notEqual(phoneComparisonKey('8452341111', 'GB'), phoneComparisonKey('8452341111', 'US'));
  assert.notEqual(phoneComparisonKey('+44 8452341111', 'GB'), phoneComparisonKey('8452341111', 'US'));
  assert.notEqual(phoneComparisonKey('8452341111 ext 2', 'US'), phoneComparisonKey('8452341111 ext 3', 'US'));
  const a = profile(), b = { ...profile('b'), shippingPhone: '+1 (845) 234-1111' };
  assert.ok(!checkGroupDuplicates([a, b], 'home').exact.some(m => m.field === 'phone'), 'generation reporting keeps its existing default behavior');
});

test('large duplicate review stays bucketed and preserves one keeper without transitive selection', () => {
  const a = { ...profile(), uniqueFields: ['address' as const] };
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...a, id: String(i), profileName: `Fictional ${i}` }));
  const report = reviewGroupDuplicates(rows, 'home'); assert.equal(report.whole.length, 1); assert.equal(report.suggested.length, 999);
  assert.ok(!report.suggested.includes('0'));
});

for (const origin of ['legacy', 'imported']) test(`bulk correction works without generated address metadata: ${origin}`, () => {
  const p = profile('a', origin); delete p.baseAddress; delete p.sourceAddressId; delete p.addressJigMode; delete p.addressJigUnitId; delete p.addressJigPropertyType;
  setup([p]); const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt B100' }, [], [p], [p]);
  assert.equal(plan.addressCorrectionIds.length, 1); const corrected = confirmBulkAddressCorrections(plan, [p], new Set([p.id]));
  assert.equal(store.getState().bulkUpdateProfiles([p.id], corrected.updates.get(p.id)!), undefined);
  assert.equal(store.getState().profiles[0].shippingAddress2, 'Apt B100'); assert.deepEqual(payer(store.getState().profiles[0]), payer(p));
});

for (const issue of ['name', 'phone', 'payment'] as const) test(`manual bulk confirmation preserves existing ${issue} errors for Complete and Incomplete validation`, () => {
  const p = profile();
  if (issue === 'name') p.billingName = 'Invalid 123';
  if (issue === 'phone') p.billingPhone = '2015550101';
  if (issue === 'payment') p.cardNickname = 'Inconsistent flat reference';
  setup([p]); const before = snapshot();
  const plan = planBulkEdit({ ...emptyBulkEditForm(), shippingAddress2: 'Apt 200' }, [], [p], [p]);
  const corrected = confirmBulkAddressCorrections(plan, [p], new Set([p.id])).updates.get(p.id)!;
  assert.deepEqual(payer(corrected), payer(p)); assert.ok(store.getState().bulkUpdateProfiles([p.id], corrected)); assert.deepEqual(snapshot(), before);
  assert.equal(store.getState().bulkUpdateProfiles([p.id], { ...corrected, status: 'incomplete' }), undefined);
  assert.deepEqual(payer(store.getState().profiles[0]), payer(p)); assert.ok(store.getState().profiles[0].incompleteReasons!.length);
});

test('combined independent name, phone and address corrections retain billing and cards', () => {
  const p = bindPaymentCard(profile(), card); setup([p]);
  const form = { ...emptyBulkEditForm(), shippingAddress2: 'Apt 200', shippingPhone: '8452222222', names: { firstName: { mode: 'set' as const, value: 'Michael', list: '' }, lastName: { mode: 'keep' as const, value: '', list: '' } } };
  const plan = planBulkEdit(form, [], [p], [p]); const corrected = confirmBulkAddressCorrections(plan, [p], new Set([p.id]));
  assert.equal(store.getState().bulkUpdateProfiles([p.id], corrected.updates.get(p.id)!), undefined);
  const saved = store.getState().profiles[0]; assert.equal(saved.shippingName, 'Michael Smith'); assert.equal(saved.shippingPhone, '8452222222'); assert.deepEqual(payer(saved), payer(p));
  assert.deepEqual(saved.cardReview, p.cardReview); assert.equal(saved.billingAddress2, billingAddressValue(p, 'Address2'));
});
