import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { autoRenames, firstLastName, moveNameConflicts, moveNameErrors } from '../src/utils/profileMove';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore } = await import('../src/store/useProfileStore');

const base: Profile = { id: 'a', profileName: 'Home1', groupId: 'A', onlyOneCheckout: true, email: 'a@example.com', shippingFirstName: 'Dan', shippingLastName: 'Test', shippingName: 'Dan Test', shippingPhone: '2125550123', shippingAddress1: '1 Main Street', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', billingSameAsShipping: true, createdAt: 'c', updatedAt: 'u' };
const p = (id: string, profileName: string, groupId: string, changes: Partial<Profile> = {}): Profile => ({ ...base, id, profileName, groupId, email: `${id}@example.com`, ...changes });
const setup = (profiles: Profile[]) => useProfileStore.setState({ profiles, groups: [{ id: 'A', name: 'Home', color: '#fff', createdAt: '' }, { id: 'B', name: 'Work', color: '#000', createdAt: '' }], history: [], selectedProfileIds: profiles.map(x => x.id), toastMessage: null });

test('conflicts are names already in the destination, case-insensitively, or repeated within the move', () => {
  const library = [p('a', 'Home1', 'A'), p('b', 'home2', 'A'), p('c', 'Solo', 'A'), p('d', 'SOLO', 'A'), p('x', 'Home2', 'B')];
  assert.deepEqual(moveNameConflicts(library, ['a', 'b', 'c', 'd'], 'B'), ['b', 'd']);
  assert.deepEqual(moveNameConflicts(library, ['a', 'c'], 'B'), []);
});

test('auto-rename uses First.Last and numbers repeats against everything in the destination', () => {
  const library = [
    p('a', 'Shared', 'A'), p('b', 'Other', 'A', { shippingFirstName: 'Mary Ann', shippingLastName: 'Lee' }),
    p('c', 'Third', 'A', { shippingFirstName: '', shippingLastName: '' }),
    p('x', 'Shared', 'B'), p('y', 'Other', 'B'), p('z', 'Dan.Test', 'B'), p('w', 'Third', 'B')
  ];
  assert.equal(firstLastName(library[1]), 'MaryAnn.Lee');
  assert.deepEqual(autoRenames(library, ['a', 'b', 'c'], 'B'), { a: 'Dan.Test2', b: 'MaryAnn.Lee', c: 'Third2' });
  const twins = [p('a', 'Home1', 'A'), p('b', 'Home1', 'A'), p('x', 'Home1', 'B')];
  assert.deepEqual(autoRenames(twins, ['a', 'b'], 'B'), { a: 'Dan.Test', b: 'Dan.Test2' });
  assert.deepEqual(moveNameErrors(twins, ['a', 'b'], 'B', autoRenames(twins, ['a', 'b'], 'B')), {});
});

test('manual names must be filled in and unique in the destination and the move', () => {
  const library = [p('a', 'Home1', 'A'), p('b', 'Home2', 'A'), p('x', 'Home1', 'B'), p('y', 'Home2', 'B')];
  assert.deepEqual(Object.keys(moveNameErrors(library, ['a', 'b'], 'B', {})), ['a', 'b']);
  assert.match(moveNameErrors(library, ['a', 'b'], 'B', { a: ' ', b: 'Fresh' }).a, /Enter a profile name/);
  assert.match(moveNameErrors(library, ['a', 'b'], 'B', { a: 'Fresh', b: 'fresh ' }).b, /Another moved profile/);
  assert.match(moveNameErrors(library, ['a', 'b'], 'B', { a: 'home2', b: 'Fresh' }).a, /already used in the destination/);
});

test('the store moves, renames, keeps other fields, and can be undone', () => {
  const library = [p('a', 'Home1', 'A', { matchProfileNameToEmail: true, cardId: 'card', status: 'incomplete' }), p('b', 'Unique', 'A'), p('x', 'Home1', 'B'), p('k', 'Stay', 'A')];
  setup(library);
  const store = useProfileStore.getState();
  assert.match(store.moveProfilesToGroup(['a', 'b'], 'B') || '', /already used/);
  assert.equal(useProfileStore.getState().history.length, 0);
  assert.match(store.moveProfilesToGroup(['a'], 'missing') || '', /no longer exists/);
  assert.equal(store.moveProfilesToGroup(['a', 'b'], 'B', { a: '  Dan.Test  ' }), undefined);
  const after = new Map(useProfileStore.getState().profiles.map(x => [x.id, x]));
  assert.equal(after.get('a')!.groupId, 'B');
  assert.equal(after.get('a')!.profileName, 'Dan.Test');
  assert.equal(after.get('a')!.matchProfileNameToEmail, false);
  assert.equal(after.get('a')!.cardId, 'card');
  assert.equal(after.get('a')!.status, 'incomplete');
  assert.equal(after.get('b')!.profileName, 'Unique');
  assert.equal(after.get('b')!.matchProfileNameToEmail, undefined);
  assert.equal(after.get('k')!.groupId, 'A');
  assert.deepEqual(useProfileStore.getState().selectedProfileIds, []);
  assert.match(useProfileStore.getState().toastMessage || '', /Moved 2 profiles to Work \(1 renamed\)/);
  useProfileStore.getState().undo();
  assert.deepEqual(useProfileStore.getState().profiles.map(x => [x.id, x.groupId, x.profileName]), library.map(x => [x.id, x.groupId, x.profileName]));
});

test('copying adds renamed copies with new IDs, keeps the originals, and can be undone', () => {
  const library = [p('a', 'Home1', 'A', { cardId: 'card' }), p('b', 'Unique', 'A'), p('x', 'Home1', 'B')];
  setup(library);
  const store = useProfileStore.getState();
  assert.match(store.copyProfilesToGroup(['a', 'b'], 'B') || '', /already used/);
  assert.equal(store.copyProfilesToGroup(['a', 'b'], 'B', autoRenames(library, ['a', 'b'], 'B')), undefined);
  const after = useProfileStore.getState().profiles;
  assert.equal(after.length, 5);
  assert.deepEqual(after.filter(x => x.groupId === 'A').map(x => x.id).sort(), ['a', 'b']);
  const copies = after.filter(x => x.groupId === 'B' && x.id !== 'x');
  assert.deepEqual(copies.map(x => x.profileName).sort(), ['Dan.Test', 'Unique']);
  assert.ok(copies.every(x => x.id.startsWith('prof-')));
  assert.equal(copies.find(x => x.profileName === 'Dan.Test')!.cardId, 'card');
  assert.match(useProfileStore.getState().toastMessage || '', /Copied 2 profiles to Work \(1 renamed\)/);
  useProfileStore.getState().undo();
  assert.equal(useProfileStore.getState().profiles.length, 3);
});
