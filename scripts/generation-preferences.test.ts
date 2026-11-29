import test from 'node:test';
import assert from 'node:assert/strict';
import { createGenerationPreferences } from '../src/data/generationDefaults';

const memory = new Map<string, string>();
const storage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => memory.set(key, value),
  removeItem: (key: string) => memory.delete(key)
};
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
const { useProfileStore } = await import('../src/store/useProfileStore');

test('existing libraries receive initial generation settings without replacing their records', async () => {
  const groups = [{ id: 'my-group', name: 'My group', color: '#123456', createdAt: 'original' }];
  memory.set('profileforge_storage', JSON.stringify({ version: 1, state: { groups, savedLists: [{ id: 'my-list', name: 'My emails', type: 'email', items: ['mine@example.com'], createdAt: 'original' }] } }));
  await useProfileStore.persist.rehydrate();
  const state = useProfileStore.getState();
  assert.deepEqual(state.groups, groups);
  assert.deepEqual(state.savedLists[0].items, ['mine@example.com']);
  assert.deepEqual(state.generationPreferences.uniqueFields, ['address']);
  assert.equal(state.generationPreferences.emailMode, 'same');
  assert.equal(state.generationPreferences.firstNameMode, 'same');
  assert.equal(state.generationPreferences.lastNameMode, 'same');
  assert.equal(state.generationPreferences.shippingJigBaseAddress1, '');
  assert.equal(state.generationPreferences.shippingJigCity, '');
  assert.equal(state.generationPreferences.shippingJigState, '');
});

test('turning every no-repeat rule off and changing input settings survives rehydration', async () => {
  const store = useProfileStore.getState();
  store.setGenerationPreference('uniqueFields', []);
  store.setGenerationPreference('lockOverrides', { email: false, address: true });
  store.setGenerationPreference('emailMode', 'paste');
  store.setGenerationPreference('emailPasteVal', 'my-choice@example.com');
  store.setGenerationPreference('shippingJigBaseAddress1', '456 My Avenue');
  const saved = memory.get('profileforge_storage')!;
  useProfileStore.setState({ generationPreferences: createGenerationPreferences() });
  memory.set('profileforge_storage', saved);
  await useProfileStore.persist.rehydrate();
  const preferences = useProfileStore.getState().generationPreferences;
  assert.deepEqual(preferences.uniqueFields, []);
  assert.deepEqual(preferences.lockOverrides, { email: false, address: true });
  assert.equal(preferences.emailMode, 'paste');
  assert.equal(preferences.emailPasteVal, 'my-choice@example.com');
  assert.equal(preferences.shippingJigBaseAddress1, '456 My Avenue');
});

test('partial saved preferences keep explicit choices and fill only missing settings', async () => {
  memory.set('profileforge_storage', JSON.stringify({ version: 1, state: { generationPreferences: { uniqueFields: ['phone'], firstNameMode: 'paste', firstNamePasteVal: 'Alex', shippingJigCity: 'Albany' } } }));
  await useProfileStore.persist.rehydrate();
  const preferences = useProfileStore.getState().generationPreferences;
  assert.deepEqual(preferences.uniqueFields, ['phone']);
  assert.equal(preferences.firstNameMode, 'paste');
  assert.equal(preferences.firstNamePasteVal, 'Alex');
  assert.equal(preferences.shippingJigCity, 'Albany');
  assert.equal(preferences.emailMode, 'same');
  useProfileStore.getState().setGenerationPreference('uniqueFields', previous => [...previous, 'email']);
  assert.deepEqual(useProfileStore.getState().generationPreferences.uniqueFields, ['phone', 'email']);
});
