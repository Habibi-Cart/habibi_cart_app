import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference, SavedAddress } from '../src/types';
import { createAddressJigConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation';
import { planSavedAddressJigs } from '../src/utils/addressJigBatch';
import { seededRandom } from '../src/utils/generationInputs';
import { linkedCardIssues } from '../src/utils/cardConsistency';
import { addressCardAssignmentIssues, addressCardCoverage, planAddressCardAssignments, savedAddressCardIds } from '../src/utils/addressCardAssignments';
import { recheckCardAssignment, profileSaveReasons } from '../src/utils/profileWorkflow';
import { bindPaymentCard } from '../src/utils/profileIdentity';
import { mergeProfileUpdates } from '../src/utils/profileUpdates';
import { confirmManualAddressCorrection } from '../src/utils/manualAddressCorrection';
import { reviewExport } from '../src/utils/transferReview';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const group = { id: 'home', name: 'Home', color: '#fff', createdAt: '' };
const card = (id: string): CardReference => ({ id, nickname: id, brand: 'Visa', cardholderName: 'Jane Payer', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: '', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8459999999' } });
const address = (id: string, cardId?: string, allowReuse = true): SavedAddress => ({ id, label: id, firstName: 'John', lastName: 'Smith', address1: `${id === 'A' ? 123 : 456} Main Street`, address2: 'Building B Floor A Room C Department 2 Apartment 320', city: 'Albany', state: 'NY', zip: '12207', country: 'US', phone: '8452341111', ...(cardId ? { cardAssignment: { cardId, allowReuse } } : {}) });
function config(addresses: SavedAddress[], count = 3) {
  const c = createAddressJigConfiguration('home', 7); c.addressJigs!.addresses = addresses; c.addressJigs!.perAddress = count;
  c.quantity = planSavedAddressJigs(c.addressJigs!, []).total;
  c.payment.mode = 'address'; return c;
}
test('address mode assigns five A and three B profiles only their mapped cards and authoritative billing', () => {
  const cards = [card('Card A'), card('Card B'), card('Unrelated')], snapshot = structuredClone(cards);
  const a = generateConfiguredProfiles(config([address('A', 'Card A')], 5), [group], cards, [], seededRandom(1));
  const b = generateConfiguredProfiles(config([address('B', 'Card B')], 3), [group], cards, a, seededRandom(2));
  assert.equal(a.length, 5); assert.equal(b.length, 3);
  for (const [rows, id] of [[a, 'Card A'], [b, 'Card B']] as const) for (const p of rows) {
    assert.equal(p.cardId, id); assert.equal(p.billingName, 'Jane Payer'); assert.equal(p.billingPhone, '8459999999');
    assert.equal(p.billingAddress1, '500 Billing Road'); assert.equal(p.billingSameAsShipping, false);
    assert.deepEqual(linkedCardIssues(p, cards), []); assert.equal(p.status, 'complete');
  }
  assert.deepEqual(cards, snapshot);
});
test('legacy/unmapped and missing card assignments wait without using unrelated cards', () => {
  for (const a of [address('A'), address('A', 'deleted')]) {
    const rows = generateConfiguredProfiles(config([a]), [group], [card('unrelated')], [], seededRandom(3));
    assert.ok(rows.every(p => !p.cardId && p.status === 'incomplete' && p.incompleteReasons?.some(r => /address.*card|assigned.*card/i.test(r))));
  }
});
test('reuse is opt-in and never rotates to another card when exhausted', () => {
  const rows = generateConfiguredProfiles(config([address('A', 'Card A', false)]), [group], [card('Card A'), card('Other')], [], seededRandom(3));
  assert.deepEqual(rows.map(p => p.cardId), ['Card A', undefined, undefined]);
  assert.deepEqual(rows.map(p => p.status), ['complete', 'incomplete', 'incomplete']);
});
test('cards without saved billing phone cannot inherit the shipping phone', () => {
  const c = card('Card A'); delete c.billing!.phone;
  const [p] = generateConfiguredProfiles(config([address('A', c.id)], 1), [group], [c], [], seededRandom(3));
  assert.equal(p.billingPhone, ''); assert.equal(p.coreIdentity?.phone, ''); assert.equal(p.status, 'incomplete');
});
test('missing billing and invalid payment references remain visible and cannot become Complete', () => {
  for (const change of [{ billing: undefined }, { expirationMonth: '99' }, { expirationYear: '' }, { last4: 'x' }, { cardholderName: 'Invalid 123' }]) {
    const c = { ...card('Card A'), ...change };
    const [p] = generateConfiguredProfiles(config([address('A', c.id)], 1), [group], [c], [], seededRandom(3));
    assert.equal(p.cardId, c.id); assert.equal(p.status, 'incomplete'); assert.ok(p.incompleteReasons!.length);
    store.setState({ profiles: [p], cards: [c], groups: [group], history: [] });
    const before = JSON.stringify(store.getState().profiles);
    assert.equal(typeof store.getState().updateProfile(p.id, { status: 'complete' }), 'string');
    assert.equal(JSON.stringify(store.getState().profiles), before);
  }
});
for (const origin of ['unified', 'legacy', 'imported']) test(`management preserves shipping, metadata and reviewed card selection (${origin})`, () => {
  const cards = [card('Card A'), card('Card B')], addresses = [address('A', 'Card A')];
  const [generated] = generateConfiguredProfiles(config(addresses, 1), [group], cards, [], seededRandom(3));
  const p = { ...generated, creationFlow: origin === 'unified' ? 'unified' as const : undefined };
  if (origin === 'imported') delete p.coreIdentity;
  const [assigned] = planAddressCardAssignments([p], [{ ...addresses[0], cardAssignment: { cardId: 'Card B', allowReuse: true } }], cards, [p]);
  for (const key of ['id', 'groupId', 'createdAt', 'sourceAddressId', 'shippingFirstName', 'shippingLastName', 'shippingPhone', 'shippingAddress1', 'shippingAddress2', 'baseAddress'] as const) assert.deepEqual(assigned[key], p[key]);
  assert.equal(assigned.cardId, 'Card B'); assert.deepEqual(linkedCardIssues(assigned, cards), []);
  store.setState({ profiles: [p], cards, groups: [group], history: [], preview: null });
  store.getState().stagePreview([assigned], 'home', 'edit', false);
  assert.equal(store.getState().commitPreview(store.getState().preview!.profiles, 'home'), undefined);
  assert.equal(store.getState().profiles[0].cardId, 'Card B'); assert.deepEqual(store.getState().cards, cards);
});
for (const mutation of ['change', 'delete']) test(`Preview rejects ${mutation}d cards and retains explicit Incomplete drafts`, () => {
  const cards = [card('Card A')], addresses = [address('A', 'Card A')];
  const rows = generateConfiguredProfiles(config(addresses, 1), [group], cards, [], seededRandom(3));
  store.setState({ profiles: [], cards, savedAddresses: addresses, groups: [group], preview: null, history: [] });
  store.getState().stagePreview(rows, 'home', 'new', false);
  const reviewed = structuredClone(store.getState().preview!.profiles);
  if (mutation === 'change') store.getState().updateCard('Card A', { expirationMonth: '11' }); else store.getState().deleteCard('Card A');
  assert.equal(typeof store.getState().commitPreview(reviewed, 'home'), 'string');
  assert.equal(store.getState().profiles.length, 0);
  assert.equal(store.getState().commitPreview(reviewed.map(p => ({ ...p, status: 'incomplete' })), 'home'), undefined);
  assert.equal(store.getState().profiles[0].expirationMonth, '12');
  assert.ok(store.getState().profiles[0].incompleteReasons!.length);
});
test('manual unit and locality corrections invalidate associations without altering payer or payment', () => {
  const c = card('Card A');
  const [p] = generateConfiguredProfiles(config([address('A', c.id)], 1), [group], [c], [], seededRandom(3));
  const unit = confirmManualAddressCorrection(p, { ...p, shippingAddress2: 'Apt 200' });
  const city = mergeProfileUpdates(p, { shippingCity: 'Boston' });
  for (const corrected of [unit, city]) {
    assert.ok(addressCardAssignmentIssues(corrected).some(r => /invalidated/.test(r)));
    assert.deepEqual(corrected.coreIdentity, p.coreIdentity); assert.deepEqual(corrected.cardReview, p.cardReview);
    assert.equal(reviewExport([corrected], true, [c]).profiles.length, 0);
    assert.equal(bindPaymentCard(corrected, c).addressCardAssignment, undefined, 'explicit manual assignment resolves mode');
  }
  const [retry] = planAddressCardAssignments([city], [address('A', c.id)], [c]);
  assert.ok(addressCardAssignmentIssues(retry).some(r => /invalidated/.test(r)), 'reapplying cannot legitimize a stale source association');
});
test('existing uses reserve a non-reusable address/card, and concurrent assignments are rechecked on commit', () => {
  const c = card('Card A'), a = address('A', c.id, false);
  const [first] = generateConfiguredProfiles(config([a], 1), [group], [c], [], seededRandom(3));
  const waiting = generateConfiguredProfiles(config([a], 1), [group], [c], [first], seededRandom(4));
  assert.equal(waiting[0].cardId, undefined); assert.equal(waiting[0].status, 'incomplete');
  const another = generateConfiguredProfiles(config([a], 1), [group], [c], [], seededRandom(5));
  store.setState({ profiles: [], cards: [c], groups: [group], preview: null, history: [] });
  store.getState().stagePreview(another, 'home', 'new', false);
  store.setState({ profiles: [{ ...first, profileName: 'Existing' }] });
  assert.match(store.getState().commitPreview(store.getState().preview!.profiles, 'home')!, /reuse/);
  const reviewed = store.getState().preview!.profiles;
  assert.equal(store.getState().commitPreview(reviewed.map(p => ({ ...p, status: 'incomplete' })), 'home'), undefined);
  const saved = store.getState().profiles.find(p => p.id === reviewed[0].id)!;
  assert.equal(saved.addressCardAssignment?.reason, 'reuse');
  assert.ok(saved.incompleteReasons!.some(r => /reuse/.test(r)));
  assert.match(store.getState().updateProfile(saved.id, { status: 'complete' })!, /reuse/);
});
test('saved mapping and reviewed metadata round-trip in backups; old addresses remain unmapped', () => {
  const c = card('Card A'), a = address('A', c.id);
  const [p] = generateConfiguredProfiles(config([a], 1), [group], [c], [], seededRandom(3));
  const backup = { profiles: [p], groups: [group], cards: [c], savedAddresses: [a, address('B')], savedLists: [] };
  const restored = parseLibraryBackup(JSON.stringify(backup));
  assert.deepEqual(restored.savedAddresses[0].cardAssignment, a.cardAssignment);
  assert.deepEqual(restored.profiles[0].addressCardAssignment, p.addressCardAssignment);
  assert.equal(restored.savedAddresses[1].cardAssignment, undefined);
  assert.throws(() => parseLibraryBackup(JSON.stringify({ ...backup, savedAddresses: [{ ...a, cardAssignment: { cardId: c.id, allowReuse: 'yes' } }] })), /assignment metadata/);
});

test('several cards per address rotate in selection order with each card’s own billing', () => {
  const cards = [card('A'), { ...card('B'), cardholderName: 'Other Payer', billing: { ...card('B').billing!, phone: '2125550101' } }, card('Unrelated')];
  const a = { ...address('A'), cardAssignment: { cardIds: ['B', 'A'], allowReuse: true } };
  const b = { ...address('B'), cardAssignment: { cardIds: ['A'], allowReuse: true } };
  const input = structuredClone([a, b]);
  const rows = generateConfiguredProfiles(config(input, 4), [group], cards, [], seededRandom(21));
  assert.deepEqual(rows.filter(p => p.sourceAddressId === 'A').map(p => p.cardId), ['B', 'A', 'B', 'A']);
  assert.deepEqual(rows.filter(p => p.sourceAddressId === 'B').map(p => p.cardId), ['A', 'A', 'A', 'A']);
  for (const p of rows) {
    assert.equal(p.status, 'complete');
    assert.deepEqual(profileSaveReasons(p, cards), []);
    assert.equal(p.billingName, cards.find(c => c.id === p.cardId)!.cardholderName);
    assert.equal(p.billingPhone, cards.find(c => c.id === p.cardId)!.billing!.phone);
  }
  assert.deepEqual(input, [a, b]);
});

test('twenty VCCs split ten per address survive generation, review and save without losing cards', () => {
  const cards = Array.from({ length: 20 }, (_, index) => ({ ...card(`vcc-${index + 1}`), nickname: `VCC ${index + 1}`, last4: String(1000 + index) }));
  const addresses = ['A', 'B'].map((id, index) => ({ ...address(id), cardAssignment: { cardIds: cards.slice(index * 10, index * 10 + 10).map(c => c.id), allowReuse: false } }));
  const rows = generateConfiguredProfiles(config(addresses, 10), [group], cards, [], seededRandom(41));
  assert.equal(rows.length, 20);
  for (const a of addresses) {
    const generated = rows.filter(p => p.sourceAddressId === a.id);
    assert.equal(generated.length, 10);
    assert.deepEqual(generated.map(p => p.cardId), a.cardAssignment.cardIds);
    assert.ok(generated.every(p => p.status === 'complete'));
    assert.deepEqual(addressCardCoverage(a.cardAssignment, a.id, 10, cards), { selected: 10, assigned: 10, waiting: 0, distinctCards: 10, alreadyUsed: 0 });
  }
  store.setState({ profiles: [], cards, savedAddresses: addresses, groups: [group], preview: null, history: [] });
  store.getState().stagePreview(rows, group.id, 'new', false);
  assert.equal(store.getState().commitPreview(store.getState().preview!.profiles, group.id), undefined);
  assert.equal(store.getState().profiles.length, 20);
  assert.equal(new Set(store.getState().profiles.map(p => p.cardId)).size, 20);
  for (const a of addresses) assert.deepEqual(store.getState().profiles.filter(p => p.sourceAddressId === a.id).map(p => p.cardId), a.cardAssignment.cardIds);
});

test('coverage shows actual card counts, shortages, reserved uses and explicit reuse', () => {
  const cards = [card('VCC 10'), ...Array.from({ length: 9 }, (_, i) => card(`Card ${i}`))];
  const a = { ...address('A'), cardAssignment: { cardIds: ['VCC 10'], allowReuse: false } };
  assert.equal(addressCardCoverage(a.cardAssignment, a.id, 10, cards).selected, 1, 'VCC 10 is one card, not ten');
  assert.equal(addressCardCoverage(a.cardAssignment, a.id, 10, cards).waiting, 9);
  assert.equal(addressCardCoverage({ ...a.cardAssignment, allowReuse: true }, a.id, 10, cards).assigned, 10);
  const prior = generateConfiguredProfiles(config([a], 1), [group], cards, [], seededRandom(42));
  const pool = { cardIds: cards.map(c => c.id), allowReuse: false };
  const coverage = addressCardCoverage(pool, a.id, 10, cards, prior);
  assert.equal(coverage.assigned, 9); assert.equal(coverage.alreadyUsed, 1);
  const actual = generateConfiguredProfiles(config([{ ...a, cardAssignment: pool }], 10), [group], cards, prior, seededRandom(43));
  assert.equal(actual.filter(p => p.cardId).length, coverage.assigned);
  assert.equal(addressCardCoverage(pool, a.id, 10, cards, prior, prior.map(p => p.id)).assigned, 10);
  for (const allowReuse of [false, true]) {
    const mapping = { cardIds: ['removed', cards[0].id], allowReuse };
    const actual = generateConfiguredProfiles(config([{ ...a, cardAssignment: mapping }], 4), [group], cards, [], seededRandom(44));
    assert.equal(addressCardCoverage(mapping, a.id, 4, cards).assigned, actual.filter(p => p.cardId).length);
  }
});
test('non-reusable multi-card pools use each available card once and reserve existing profiles', () => {
  const cards = [card('A'), card('B'), card('Unrelated')];
  const a = { ...address('A'), cardAssignment: { cardIds: ['B', 'A'], allowReuse: false } };
  const first = generateConfiguredProfiles(config([a], 3), [group], cards, [], seededRandom(23));
  assert.deepEqual(first.map(p => p.cardId), ['B', 'A', undefined]);
  assert.deepEqual(first.map(p => p.status), ['complete', 'complete', 'incomplete']);
  const next = generateConfiguredProfiles(config([a], 2), [group], cards, [first[0]], seededRandom(24));
  assert.deepEqual(next.map(p => p.cardId), ['A', undefined]);
});
test('a removed selected card keeps its place for review without silently substituting another', () => {
  const a = { ...address('A'), cardAssignment: { cardIds: ['deleted', 'B'], allowReuse: true } };
  const rows = generateConfiguredProfiles(config([a], 4), [group], [card('B'), card('Other')], [], seededRandom(25));
  assert.deepEqual(rows.map(p => p.cardId), [undefined, 'B', undefined, 'B']);
  assert.deepEqual(rows.map(p => p.status), ['incomplete', 'complete', 'incomplete', 'complete']);
  assert.equal(rows[0].addressCardAssignment?.cardId, 'deleted');
});
test('assigning a card completes a deferred profile and clears stale reasons, even without a waiting flag', () => {
  const c = card('Card A');
  const [waiting] = generateConfiguredProfiles(config([address('A')], 1), [group], [c], [], seededRandom(27));
  for (const waitingFor of [waiting.waitingFor, undefined]) {
    const p = { ...waiting, waitingFor };
    store.setState({ profiles: [p], cards: [c], groups: [group], history: [], preview: null });
    store.getState().assignCardToProfiles(c.id, [p.id]);
    const saved = store.getState().profiles[0];
    assert.equal(saved.status, 'complete'); assert.deepEqual(saved.incompleteReasons, []);
    assert.deepEqual(saved.waitingFor ?? [], []); assert.equal(saved.addressCardAssignment, undefined);
    assert.deepEqual(profileSaveReasons(saved, [c]), []);
    assert.equal(saved.shippingAddress1, p.shippingAddress1); assert.equal(saved.email, p.email);
  }
});
test('card assignment retains real unresolved shipping, email and billing errors', () => {
  const c = card('Card A');
  const [p] = generateConfiguredProfiles(config([address('A')], 1), [group], [c], [], seededRandom(28));
  const invalid = { ...p, shippingCity: '', email: '', coreIdentity: { ...p.coreIdentity!, email: '' }, waitingFor: ['email', 'card'] as Array<'email' | 'card'> };
  const assigned = recheckCardAssignment(invalid, bindPaymentCard(invalid, c), [c]);
  assert.equal(assigned.status, 'incomplete'); assert.deepEqual(assigned.waitingFor, ['email']);
  assert.ok(assigned.incompleteReasons!.some(r => /Shipping city/.test(r)));
  assert.ok(assigned.incompleteReasons!.some(r => /email/i.test(r)));
  assert.ok(!assigned.incompleteReasons!.some(r => /Waiting for a card|no assigned card/.test(r)));
  const bad = { ...c, billing: { ...c.billing!, address1: '' } };
  const needsBilling = recheckCardAssignment(p, bindPaymentCard(p, bad), [bad]);
  assert.equal(needsBilling.status, 'incomplete'); assert.ok(needsBilling.incompleteReasons!.some(r => /Billing street/.test(r)));
});
test('reviewed address pools and sequential bulk assignment resolve incomplete profiles at commit', () => {
  const cards = [card('Card A'), card('Card B')], a = address('A');
  const rows = generateConfiguredProfiles(config([a], 2), [group], cards, [], seededRandom(29));
  const planned = planAddressCardAssignments(rows, [{ ...a, cardAssignment: { cardIds: cards.map(c => c.id), allowReuse: false } }], cards, rows);
  const checked = planned.map((p, i) => recheckCardAssignment(rows[i], p, cards, planned));
  store.setState({ profiles: rows, cards, groups: [group], history: [], preview: null });
  assert.equal(store.getState().bulkUpdateProfiles(rows.map(p => p.id), p => checked.find(c => c.id === p.id)!), undefined);
  assert.ok(store.getState().profiles.every(p => p.status === 'complete' && !p.incompleteReasons?.length));
  store.setState({ profiles: rows });
  store.getState().assignCardsSequentially(cards.map(c => c.id), rows.map(p => p.id));
  assert.deepEqual(store.getState().profiles.map(p => p.cardId), cards.map(c => c.id));
  assert.ok(store.getState().profiles.every(p => p.status === 'complete' && !p.incompleteReasons?.length));
});
test('multi-card mappings survive backups alongside legacy mappings and reject malformed pools', () => {
  const mapping = { cardIds: ['B', 'A'], allowReuse: true };
  const backup = { profiles: [], groups: [group], cards: [card('A'), card('B')], savedAddresses: [{ ...address('A'), cardAssignment: mapping }, address('B', 'B')], savedLists: [] };
  const restored = parseLibraryBackup(JSON.stringify(backup));
  assert.deepEqual(restored.savedAddresses[0].cardAssignment, mapping);
  assert.deepEqual(savedAddressCardIds(restored.savedAddresses[1].cardAssignment), ['B']);
  for (const cardIds of ['B', ['B', 1], ['B', 'B'], [''], []]) assert.throws(() => parseLibraryBackup(JSON.stringify({ ...backup, savedAddresses: [{ ...address('A'), cardAssignment: { cardIds, allowReuse: false } }] })), /assignment metadata/);
});
