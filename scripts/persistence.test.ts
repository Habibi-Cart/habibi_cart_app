import test from 'node:test';
import assert from 'node:assert/strict';
import { createAddressJigConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation';
import { seededRandom } from '../src/utils/generationInputs';
import { mergeProfileUpdates } from '../src/utils/profileUpdates';
import type { CardReference } from '../src/types';
import { createStore } from 'zustand/vanilla';
import { durablePersist, type PersistenceFeedback } from '../src/store/durablePersist';

const memory = new Map<string, string>();
let writes = 0, failAt = Infinity, readBlocked = false, failureName = 'QuotaExceededError';
const storage = {
  getItem: (key: string) => { if (readBlocked) throw new DOMException('Fictional storage access failure', 'SecurityError'); return memory.get(key) ?? null; },
  setItem: (key: string, value: string) => { if (++writes === failAt) throw new DOMException('Fictional write failure', failureName); memory.set(key, value); },
  removeItem: (key: string) => memory.delete(key)
};
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const group = { id: 'home', name: 'Home', color: '#fff', createdAt: 'original' };
const card: CardReference = { id: 'card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Payer', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original', billing: { address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US', phone: '8459999999' } };
const address = { id: 'address', label: 'Fictional home', firstName: 'John', lastName: 'Smith', phone: '8452341111', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US', cardAssignment: { cardId: card.id, allowReuse: true } };
function setup(quantity = 1) {
  failAt = Infinity; writes = 0; readBlocked = false; failureName = 'QuotaExceededError';
  const c = createAddressJigConfiguration(group.id, 7); c.quantity = quantity; c.addressJigs!.addresses = [address]; c.addressJigs!.perAddress = quantity; c.payment.mode = 'address';
  const profiles = generateConfiguredProfiles(c, [group], [card], [], seededRandom(3));
  store.setState({ profiles, groups: [group], cards: [card], savedAddresses: [address], history: [], preview: null, restoreRecovery: null, selectedProfileIds: [], toastMessage: null });
  writes = 0;
  return profiles;
}
const snapshot = () => structuredClone({ profiles: store.getState().profiles, groups: store.getState().groups, cards: store.getState().cards, addresses: store.getState().savedAddresses, history: store.getState().history, preview: store.getState().preview, recovery: store.getState().restoreRecovery });

test('deferred final serialization still removes plaintext payment keys, including nested direct-state values', async () => {
  const [p] = setup();
  const unsafe = { ...p, cardNumber: 'fictional-plaintext-placeholder', cvv: 'fictional-plaintext-placeholder', cvvNote: '000', coreIdentity: { ...p.coreIdentity!, payment: { ...p.coreIdentity!.payment, cardNumber: 'fictional-plaintext-placeholder', cardCvv: 'fictional-plaintext-placeholder' } } };
  store.setState({ profiles: [unsafe] });
  const accepted = JSON.parse(memory.get('profileforge_storage')!).state.profiles[0];
  assert.ok(!Object.hasOwn(accepted, 'cardNumber') && !Object.hasOwn(accepted, 'cvv') && !Object.hasOwn(accepted, 'cvvNote'), 'flat plaintext keys must not persist');
  assert.ok(!Object.hasOwn(accepted.coreIdentity.payment, 'cardNumber') && !Object.hasOwn(accepted.coreIdentity.payment, 'cardCvv'), 'nested plaintext keys must not persist');
  assert.equal(accepted.cardId, card.id); assert.deepEqual(accepted.cardReview, p.cardReview);
  await store.persist.rehydrate(); assert.ok(!Object.hasOwn(store.getState().profiles[0], 'cardNumber'));
});
function attempt(fn: () => unknown) { try { return fn(); } catch (error) { return error instanceof Error ? error.message : String(error); } }

for (const kind of ['single', 'bulk', 'preview'] as const) test(`first failed ${kind} write preserves library, review, history, and durable data`, () => {
  const rows = setup(kind === 'bulk' ? 2 : 1);
  if (kind === 'preview') store.getState().stagePreview(rows, group.id, 'edit', false);
  const before = snapshot(), durable = memory.get('profileforge_storage');
  writes = 0; failAt = 1;
  const seen: string[] = [];
  const unsubscribe = store.subscribe(state => seen.push(JSON.stringify(state.profiles)));
  const result = attempt(() => kind === 'single' ? store.getState().updateProfile(rows[0].id, { shippingFirstName: 'Michael' }) : kind === 'bulk' ? store.getState().bulkUpdateProfiles(rows.map(p => p.id), { shippingLastName: 'Johnson' }) : store.getState().commitPreview(store.getState().preview!.profiles.map(p => mergeProfileUpdates(p, { shippingFirstName: 'Michael' })), group.id));
  unsubscribe();
  assert.deepEqual(snapshot(), before);
  assert.equal(memory.get('profileforge_storage'), durable);
  assert.ok(seen.every(value => value === JSON.stringify(before.profiles)), 'subscribers never see an unaccepted library');
  assert.match(String(result), /Unable to save|storage/i);
  assert.equal(store.getState().toastMessage, null);
  failAt = Infinity;
});

test('second backend write fails independently and preserves the first accepted operation', () => {
  const [p] = setup(); failAt = 2;
  assert.equal(store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }), undefined);
  assert.equal(writes, 1, 'history and library use one backend commit');
  const first = snapshot(), durable = memory.get('profileforge_storage');
  assert.match(String(attempt(() => store.getState().updateProfile(p.id, { shippingLastName: 'Johnson' }))), /Unable to save|storage/i);
  assert.deepEqual(snapshot(), first); assert.equal(memory.get('profileforge_storage'), durable);
  assert.equal(store.getState().history.length, 1); failAt = Infinity;
});

for (const name of ['QuotaExceededError', 'SecurityError']) test(`${name}: retry and rehydrate preserve IDs, card proof, metadata, and history`, async () => {
  const [p] = setup(); const before = snapshot(); failureName = name; failAt = 1;
  attempt(() => store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }));
  assert.deepEqual(snapshot(), before);
  failAt = Infinity; await store.persist.rehydrate();
  assert.equal(store.getState().profiles[0].shippingFirstName, p.shippingFirstName, 'restart/rehydrate reads old accepted value');
  assert.equal(store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.id, p.id); assert.equal(saved.groupId, p.groupId); assert.deepEqual(saved.cardReview, p.cardReview); assert.deepEqual(saved.addressCardAssignment, p.addressCardAssignment); assert.deepEqual(store.getState().cards, [card]);
  await store.persist.rehydrate();
  assert.equal(store.getState().profiles[0].shippingFirstName, 'Michael');
  assert.equal(store.getState().history.length, 1); assert.equal(store.getState().persistenceError, null);
});

test('failed backup restore preserves the prior full library and supports retry and recovery', () => {
  setup(); const before = snapshot(), durable = memory.get('profileforge_storage');
  const backup = JSON.parse(store.getState().exportAllDataJson()); backup.profiles[0].profileName = 'Reviewed restore';
  const json = JSON.stringify(backup); failAt = 1;
  assert.equal(store.getState().importAllDataJson(json), false);
  assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable); assert.equal(store.getState().toastMessage, null);
  failAt = Infinity;
  assert.equal(store.getState().importAllDataJson(json), true);
  assert.equal(store.getState().profiles[0].profileName, 'Reviewed restore'); assert.ok(store.getState().restoreRecovery);
  const accepted = snapshot(); writes = 0; failAt = 1;
  attempt(() => store.getState().recoverBeforeRestore());
  assert.deepEqual(snapshot(), accepted);
  failAt = Infinity; store.getState().recoverBeforeRestore();
  assert.deepEqual(store.getState().profiles, before.profiles); assert.deepEqual(store.getState().cards, before.cards);
});

for (const kind of ['card', 'address', 'direct-state', 'undo', 'reset'] as const) test(`${kind} mutations cannot publish failed persistence`, () => {
  const [p] = setup();
  if (kind === 'undo') store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' });
  const before = snapshot(), durable = memory.get('profileforge_storage'); writes = 0; failAt = 1;
  attempt(() => kind === 'card' ? store.getState().updateCard(card.id, { expirationMonth: '11' }) : kind === 'address' ? store.getState().updateSavedAddress(address.id, { ...address, label: 'Changed' }) : kind === 'direct-state' ? store.setState({ profiles: [] }) : kind === 'reset' ? store.getState().resetToEmptyLibrary() : store.getState().undo());
  assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable); failAt = Infinity;
});

test('unreadable storage blocks data replacement until a successful reload', async () => {
  const [p] = setup(); const before = snapshot(), durable = memory.get('profileforge_storage'); readBlocked = true;
  await store.persist.rehydrate();
  readBlocked = false;
  assert.match(String(attempt(() => store.getState().exportAllDataJson())), /Unable to read/);
  attempt(() => store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }));
  assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable);
  await store.persist.rehydrate();
  assert.equal(store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }), undefined);
});

test('UI-side history plus a direct state update is one transaction with no phantom undo on failure', () => {
  const [p] = setup(); const before = snapshot(), durable = memory.get('profileforge_storage'); failAt = 1;
  const action = () => store.getState().withPersistenceTransaction(() => {
    store.getState().pushHistory('Fictional UI operation');
    store.setState({ profiles: [{ ...p, profileName: 'Changed label' }] });
  });
  attempt(action); assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable);
  failAt = Infinity; writes = 0; action();
  assert.equal(writes, 1); assert.equal(store.getState().history.length, 1); assert.equal(store.getState().profiles[0].profileName, 'Changed label');
});

test('grouped card imports and saved-address updates never partially persist', () => {
  setup(); const before = snapshot(); failAt = 1;
  const action = () => store.getState().withPersistenceTransaction(() => {
    store.getState().addCard({ ...card, nickname: 'Fictional imported A' });
    store.getState().addCard({ ...card, nickname: 'Fictional imported B' });
    store.getState().updateSavedAddress(address.id, { ...address, label: 'Updated default' });
  });
  attempt(action); assert.deepEqual(snapshot(), before);
  failAt = Infinity; writes = 0; action();
  assert.equal(writes, 1); assert.equal(store.getState().cards.length, 3); assert.equal(store.getState().savedAddresses[0].label, 'Updated default');
});

test('transient feedback and retained review remain usable without storage writes', () => {
  const rows = setup(); failAt = 1;
  store.getState().stagePreview(rows, group.id, 'edit', false);
  store.getState().selectAllProfiles(rows.map(p => p.id));
  store.getState().setBulkEditModalOpen(true);
  store.getState().clearPersistenceError();
  assert.equal(writes, 0, 'selection, modal, Preview and error feedback do not attempt an unchanged payload write');
  assert.ok(store.getState().preview); assert.equal(store.getState().bulkEditModalOpen, true); failAt = Infinity;
});

for (const [unreadable, contents] of [
  ['blocked', '{"state":{"value":"Last accepted library"},"version":2}'],
  ['corrupt', '{invalid-json'],
  ['missing-state', '{"version":2,"value":"Last accepted library"}'],
  ['null-state', '{"state":null,"version":2}'],
  ['invalid-version', '{"state":{"value":"Last accepted library"},"version":"2"}'],
  ['future-version', '{"state":{"value":"Last accepted library"},"version":3}']
] as const) test(`fresh ${unreadable} storage cannot be overwritten by an unloaded default library`, () => {
  setup();
  interface Fixture extends PersistenceFeedback { value: string; saveValue: (value: string) => void }
  const key = `isolated-${unreadable}`;
  memory.set(key, contents);
  readBlocked = unreadable === 'blocked';
  const fresh = createStore<Fixture>()(durablePersist((set) => ({ value: 'Unloaded default', persistenceError: null, storageNeedsReload: false, toastMessage: null, saveValue: value => set({ value }) }), { name: key, version: 2, migrate: saved => saved as { value: string }, partialize: state => ({ value: state.value }) }));
  const durable = memory.get(key); readBlocked = false;
  attempt(() => fresh.getState().saveValue('Must not replace saved data'));
  assert.equal(memory.get(key), durable); assert.equal(fresh.getState().value, 'Unloaded default'); assert.equal(fresh.getState().storageNeedsReload, true);
  memory.set(key, JSON.stringify({ state: { value: 'Last accepted library' }, version: 2 }));
  fresh.persist.rehydrate();
  assert.equal(fresh.getState().value, 'Last accepted library');
  fresh.getState().saveValue('Accepted retry');
  assert.equal(JSON.parse(memory.get(key)!).state.value, 'Accepted retry'); assert.equal(fresh.getState().persistenceError, null);
});

test('an application exception after staging rolls back before any backend write', () => {
  const [p] = setup(); const before = snapshot();
  assert.throws(() => store.getState().withPersistenceTransaction(() => { store.getState().pushHistory('Aborted operation'); store.setState({ profiles: [{ ...p, profileName: 'Not accepted' }] }); throw new Error('Fictional input rejection'); }), /input rejection/);
  assert.deepEqual(snapshot(), before); assert.equal(writes, 0);
});

test('random creation cannot leak an internal success notification or duplicate records after a failed write', () => {
  setup(); const before = snapshot(); failAt = 1;
  attempt(() => store.getState().createRandomProfiles(1, group.id));
  assert.deepEqual(snapshot(), before); assert.equal(store.getState().toastMessage, null);
  failAt = Infinity; store.getState().createRandomProfiles(1, group.id);
  assert.equal(store.getState().profiles.length, before.profiles.length + 1);
  assert.equal(new Set(store.getState().profiles.map(p => p.id)).size, store.getState().profiles.length);
  assert.equal(store.getState().history.length, 1);
});

test('failed existing-version migration is marked and cannot overwrite data until rehydration succeeds', () => {
  setup();
  interface Fixture extends PersistenceFeedback { value: string; saveValue: (value: string) => void }
  const key = 'isolated-legacy-version';
  memory.set(key, JSON.stringify({ state: { value: 'Accepted legacy value' }, version: 1 })); failAt = 1;
  const fresh = createStore<Fixture>()(durablePersist(set => ({ value: 'Default', persistenceError: null, storageNeedsReload: false, toastMessage: null, saveValue: value => set({ value }) }), { name: key, version: 2, migrate: saved => saved as { value: string }, partialize: state => ({ value: state.value }) }));
  assert.equal(JSON.parse(memory.get(key)!).version, 1); assert.equal(fresh.getState().storageNeedsReload, true);
  attempt(() => fresh.getState().saveValue('Must not overwrite'));
  assert.equal(JSON.parse(memory.get(key)!).state.value, 'Accepted legacy value');
  failAt = Infinity; fresh.persist.rehydrate();
  assert.equal(fresh.getState().value, 'Accepted legacy value'); assert.equal(fresh.getState().storageNeedsReload, false); assert.equal(JSON.parse(memory.get(key)!).version, 2);
});

test('repeated failures stay retryable without accumulating history or phantom saves', () => {
  const [p] = setup(); const before = snapshot(), durable = memory.get('profileforge_storage');
  for (let i = 0; i < 3; i++) {
    failAt = writes + 1;
    attempt(() => store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }));
    assert.deepEqual(snapshot(), before); assert.equal(memory.get('profileforge_storage'), durable);
  }
  failAt = Infinity;
  assert.equal(store.getState().updateProfile(p.id, { shippingFirstName: 'Michael' }), undefined);
  assert.equal(store.getState().history.length, 1);
});
