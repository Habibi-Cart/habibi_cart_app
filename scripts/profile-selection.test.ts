import test from 'node:test';
import assert from 'node:assert/strict';
import { changeProfileSelection, type ProfileSelectionOptions } from '../src/utils/profileSelection';
import type { CardReference, Profile } from '../src/types';
import { profileSaveReasons } from '../src/utils/profileWorkflow';
import { preserveAddressReview } from '../src/utils/manualAddressCorrection';

const memory = new Map<string, string>();
let blocked = false, writes = 0;
const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { if (blocked) throw new Error('Fictional write failure'); writes++; memory.set(key, value); }, removeItem: (key: string) => memory.delete(key) };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const { profileMenuItems } = await import('../src/components/profiles/profileActions');
const group = { id: 'home', name: 'Home', color: '#7c3aed', createdAt: 'original' };
const card: CardReference = { id: 'card', nickname: 'Fictional reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original' };
const fixture = (id: string, changes: Partial<Profile> = {}): Profile => ({ id, profileName: id, groupId: 'home', email: `${id}@example.invalid`, onlyOneCheckout: true,
  shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '2025550142', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US',
  billingSameAsShipping: false, billingFirstName: 'Jane', billingLastName: 'Doe', billingName: 'Jane Doe', billingPhone: '2025550143', billingAddress1: '500 Billing Road', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
  cardId: 'card', cardNickname: card.nickname, cardType: 'Visa', nameOnCard: 'Jane Doe', cardNumberLast4: '0000', expirationMonth: '12', expirationYear: '2030', status: 'incomplete', incompleteReasons: ['Moved manually to Incomplete'], uniqueFields: [], createdAt: 'original', updatedAt: 'original', ...changes });
const setup = (profiles: Profile[]) => { blocked = false; store.setState({ profiles, groups: [group], cards: [card], history: [], selectedProfileIds: [], profileSelectionAnchor: null, profileCompletionReport: null, preview: null, persistenceError: null, toastMessage: null }); };
const options = (orderedIds: string[], shiftKey = false, scopeKey = 'table'): ProfileSelectionOptions => ({ orderedIds, shiftKey, scopeKey });

test('Shift-click includes both endpoints forward and backward, across pages', () => {
  const ids = Array.from({ length: 125 }, (_, i) => String(i));
  for (const [start, end] of [[0, 19], [19, 0], [3, 74]]) {
    const first = changeProfileSelection([], null, ids[start], options(ids));
    const result = changeProfileSelection(first.selectedProfileIds, first.profileSelectionAnchor, ids[end], options(ids, true));
    assert.deepEqual(new Set(result.selectedProfileIds), new Set(ids.slice(Math.min(start, end), Math.max(start, end) + 1)));
    assert.equal(result.profileSelectionAnchor?.id, ids[start]);
  }
});
test('ranges use current display order, exclude hidden records and preserve other visible selections', () => {
  const ids = ['z', 'a', 'b', 'y', 'x'];
  const first = changeProfileSelection(['x', 'hidden'], null, 'z', options(ids));
  const result = changeProfileSelection(first.selectedProfileIds, first.profileSelectionAnchor, 'b', options(ids, true));
  assert.deepEqual(new Set(result.selectedProfileIds), new Set(['x', 'z', 'a', 'b']));
});
test('Shift-click on a selected endpoint clears its range; plain clicks still toggle one record', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const first = changeProfileSelection([], null, 'a', options(ids));
  const all = changeProfileSelection(first.selectedProfileIds, first.profileSelectionAnchor, 'd', options(ids, true));
  const removed = changeProfileSelection(all.selectedProfileIds, all.profileSelectionAnchor, 'c', options(ids, true));
  assert.deepEqual(removed.selectedProfileIds, ['d']);
  assert.deepEqual(changeProfileSelection(removed.selectedProfileIds, removed.profileSelectionAnchor, 'd', options(ids)).selectedProfileIds, []);
});
test('missing anchors, changed scopes, cleared selections and removed endpoints cannot select a stale range', () => {
  const ids = ['a', 'b', 'c'];
  const first = changeProfileSelection([], null, 'a', options(ids));
  assert.deepEqual(changeProfileSelection(['a'], first.profileSelectionAnchor, 'c', options(ids, true, 'new filter')).selectedProfileIds, ['a', 'c']);
  assert.deepEqual(changeProfileSelection([], first.profileSelectionAnchor, 'c', options(ids, true)).selectedProfileIds, ['c']);
  assert.deepEqual(changeProfileSelection(['a'], { id: 'removed', scope: 'table' }, 'c', options(ids, true)).selectedProfileIds, ['a', 'c']);
  assert.deepEqual(changeProfileSelection(['a'], first.profileSelectionAnchor, 'removed', options(ids, true)).selectedProfileIds, ['a']);
});
test('selection changes never write the library or add Undo entries; clear resets the anchor', () => {
  setup([fixture('a'), fixture('b'), fixture('c')]); const before = writes;
  store.getState().toggleSelectProfile('a', options(['a', 'b', 'c']));
  store.getState().toggleSelectProfile('c', options(['a', 'b', 'c'], true));
  assert.deepEqual(store.getState().selectedProfileIds, ['a', 'b', 'c']);
  assert.equal(writes, before); assert.equal(store.getState().history.length, 0);
  store.getState().clearSelection(); assert.equal(store.getState().profileSelectionAnchor, null);
});
test('Move to Completed preserves exact profile fields and group, clears old reasons and supports Undo', () => {
  const rows = [fixture('a'), fixture('b'), fixture('other', { groupId: 'other' })]; setup(rows);
  const before = structuredClone(rows), writeCount = writes;
  assert.equal(store.getState().moveToCompleted(['a', 'b']), undefined);
  for (const [i, p] of store.getState().profiles.entries()) {
    if (i === 2) { assert.deepEqual(p, before[i]); continue; }
    assert.equal(p.status, 'complete'); assert.deepEqual(p.incompleteReasons, []);
    assert.deepEqual(profileSaveReasons(p, [card]), []);
    for (const key of Object.keys(before[i]) as Array<keyof Profile>) if (!['status', 'incompleteReasons', 'updatedAt'].includes(key)) assert.deepEqual(p[key], before[i][key], key);
  }
  assert.equal(writes, writeCount + 1); assert.equal(store.getState().history.length, 1);
  assert.match(store.getState().history[0].description, /Completed/);
  assert.equal(store.getState().profileCompletionReport, null);
  store.getState().undo(); assert.deepEqual(store.getState().profiles, before);
});
test('bulk completion moves eligible profiles and reports every remaining issue without changing blocked records', () => {
  const rows = [fixture('ready'), fixture('shipping', { shippingCity: '' }), fixture('billing', { billingZip: '' }), fixture('missing-card', { cardId: 'removed' })]; setup(rows);
  store.getState().selectAllProfiles(rows.map(p => p.id));
  assert.equal(store.getState().moveToCompleted(rows.map(p => p.id)), undefined);
  assert.equal(store.getState().profiles[0].status, 'complete');
  assert.deepEqual(store.getState().profiles.slice(1), rows.slice(1));
  const report = store.getState().profileCompletionReport!;
  assert.equal(report.completed, 1); assert.equal(report.blocked.length, 3);
  assert.ok(report.blocked.find(p => p.id === 'shipping')!.reasons.some(r => /Shipping city/.test(r)));
  assert.ok(report.blocked.find(p => p.id === 'billing')!.reasons.some(r => /Billing zip/.test(r)));
  assert.ok(report.blocked.find(p => p.id === 'missing-card')!.reasons.some(r => /removed|missing/i.test(r)));
  assert.deepEqual(store.getState().selectedProfileIds, rows.slice(1).map(p => p.id));
});
test('waiting fields, missing groups and changed vault references still block completion', () => {
  for (const p of [fixture('waiting', { cardId: undefined, cardNumberLast4: undefined, waitingFor: ['card'] }), fixture('email', { email: '', waitingFor: ['email'] }), fixture('group', { groupId: 'removed' }), fixture('review', { cardReview: { cardId: 'card', fingerprint: '0'.repeat(64) } })]) {
    setup([p]); const before = writes;
    assert.equal(store.getState().moveToCompleted([p.id]), undefined);
    assert.deepEqual(store.getState().profiles, [p]); assert.equal(store.getState().history.length, 0); assert.equal(writes, before);
    assert.ok(store.getState().profileCompletionReport!.blocked[0].reasons.length);
  }
});
test('a storage failure rolls back completion, report, selection and Undo together', () => {
  const rows = [fixture('a')]; setup(rows); store.getState().selectAllProfiles(['a']);
  const before = { profiles: structuredClone(store.getState().profiles), selected: [...store.getState().selectedProfileIds], history: [...store.getState().history] };
  blocked = true;
  assert.match(store.getState().moveToCompleted(['a'])!, /Unable to save/); blocked = false;
  assert.deepEqual(store.getState().profiles, before.profiles); assert.deepEqual(store.getState().selectedProfileIds, before.selected); assert.deepEqual(store.getState().history, before.history);
  assert.equal(store.getState().profileCompletionReport, null);
  assert.equal(store.getState().moveToCompleted(['a']), undefined); assert.equal(store.getState().profiles[0].status, 'complete');
});
test('completion never approves pending address corrections or changes their billing snapshot', () => {
  const original = fixture('pending');
  const pending = preserveAddressReview(original, { ...original, shippingAddress1: '987 Other Road' });
  assert.equal(pending.addressReview?.state, 'pending'); setup([pending]);
  assert.equal(store.getState().moveToCompleted([pending.id]), undefined);
  assert.deepEqual(store.getState().profiles, [pending]);
  assert.ok(store.getState().profileCompletionReport!.blocked[0].reasons.some(r => /review|confirm/i.test(r)));
});
test('context completion is scoped to visible selected profiles and a right-click on an unselected profile acts on that one', () => {
  const rows = [fixture('a'), fixture('b'), fixture('hidden')]; setup(rows);
  store.getState().selectAllProfiles(['a', 'b', 'hidden']);
  const menu = profileMenuItems(rows[0], rows.slice(0, 2));
  const action = menu.find(i => 'label' in i && i.label === 'Move to Completed')!;
  assert.ok('onSelect' in action); if ('onSelect' in action) action.onSelect();
  assert.deepEqual(store.getState().profiles.map(p => p.status), ['complete', 'complete', 'incomplete']);
  setup(rows); store.getState().selectAllProfiles(['a']);
  const one = profileMenuItems(rows[1], rows).find(i => 'label' in i && i.label === 'Move to Completed')!;
  if ('onSelect' in one) one.onSelect();
  assert.deepEqual(store.getState().profiles.map(p => p.status), ['incomplete', 'complete', 'incomplete']);
  assert.ok(!profileMenuItems({ ...rows[0], status: 'complete' }, []).some(i => 'label' in i && i.label === 'Move to Completed'));
});
