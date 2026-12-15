import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TEMPLATE } from '../src/utils/csvHandler';
import { STANDARD_TEMPLATES } from '../src/data/templates';
import { createPersonalGroup } from '../src/data/defaults';

const v0Library = {
  profiles: [{
    id: 'prof-v0-1',
    profileName: 'Legacy User',
    groupId: 'group-v0',
    onlyOneCheckout: true,
    email: 'legacy@example.com',
    shippingFirstName: 'Legacy',
    shippingLastName: 'User',
    shippingName: 'Legacy User',
    shippingPhone: '8455550100',
    shippingAddress1: '123 Main St',
    shippingAddress2: '',
    shippingCity: 'Troy',
    shippingState: 'NY',
    shippingZip: '12180',
    shippingCountry: 'US',
    billingSameAsShipping: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z'
  }],
  cards: [],
  groups: [
    createPersonalGroup(),
    { id: 'group-v0', name: 'Drops', color: '#6366f1', createdAt: '2025-01-01T00:00:00.000Z' }
  ],
  savedAddresses: [],
  savedLists: [],
  templates: [DEFAULT_TEMPLATE],
  filterGroupId: 'group-v0'
};

test('new libraries and resets contain only Personal, with no example records, and v0 libraries migrate to v2 intact', async () => {
  const memory = new Map<string, string>();
  Object.assign(globalThis, { window: { localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key)
  } } });
  const { useProfileStore } = await import('../src/store/useProfileStore');
  const assertEmpty = () => {
    const state = useProfileStore.getState();
    for (const key of ['profiles', 'cards', 'savedAddresses', 'savedLists'] as const) assert.deepEqual(state[key], []);
    assert.deepEqual(state.groups.map(group => group.name), ['Personal']);
    assert.deepEqual(state.templates, STANDARD_TEMPLATES);
  };
  assertEmpty();
  useProfileStore.setState(v0Library);
  useProfileStore.getState().resetToEmptyLibrary();
  assertEmpty();

  memory.set('profileforge_storage', JSON.stringify({ state: v0Library, version: 0 }));
  await useProfileStore.persist.rehydrate();
  assert.equal(useProfileStore.getState().profiles.length, v0Library.profiles.length);
  assert.equal(useProfileStore.getState().groups.length, v0Library.groups.length);
  assert.equal(JSON.parse(memory.get('profileforge_storage')!).version, 2);
});
