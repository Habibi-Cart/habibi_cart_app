import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeStarterData } from '../src/store/starterDataMigration';
import { LEGACY_PROFILES, LEGACY_CARDS, LEGACY_GROUPS, LEGACY_SAVED_ADDRESSES, LEGACY_SAVED_LISTS } from '../src/data/legacyStarterData';
import { DEFAULT_TEMPLATE } from '../src/utils/csvHandler';
import { STANDARD_TEMPLATES } from '../src/data/templates';

const oldLibrary = {
  profiles: LEGACY_PROFILES, cards: LEGACY_CARDS, groups: LEGACY_GROUPS,
  savedAddresses: LEGACY_SAVED_ADDRESSES, savedLists: LEGACY_SAVED_LISTS,
  templates: [DEFAULT_TEMPLATE], filterGroupId: 'group-target'
};

test('cleans an existing starter library and retains Personal and the export template', () => {
  const cleaned = removeStarterData(oldLibrary);
  for (const key of ['profiles', 'cards', 'savedAddresses', 'savedLists'] as const) assert.deepEqual(cleaned[key], []);
  assert.deepEqual(cleaned.groups, [LEGACY_GROUPS.find(group => group.id === 'group-personal')]);
  assert.deepEqual(cleaned.templates, [DEFAULT_TEMPLATE]);
  assert.equal(cleaned.filterGroupId, 'all');
  assert.deepEqual(removeStarterData(cleaned), cleaned);
});

test('preserves user additions, edited placeholders, and valid relationships', () => {
  const customProfile = { ...LEGACY_PROFILES[0], id: 'prof-custom', profileName: 'My profile' };
  const editedProfile = { ...LEGACY_PROFILES[1], shippingZip: '10001' };
  const editedCard = { ...LEGACY_CARDS[0], nickname: 'My real card' };
  const editedGroup = { ...LEGACY_GROUPS[0], name: 'My group' };
  const customAddress = { ...LEGACY_SAVED_ADDRESSES[0], id: 'addr-custom' };
  const editedList = { ...LEGACY_SAVED_LISTS[0], items: ['mine@example.com'] };
  const cleaned = removeStarterData({
    ...oldLibrary,
    profiles: [...LEGACY_PROFILES.filter(profile => profile.id !== editedProfile.id), editedProfile, customProfile],
    cards: [editedCard, ...LEGACY_CARDS.slice(1)],
    groups: [editedGroup, ...LEGACY_GROUPS.slice(1)],
    savedAddresses: [...LEGACY_SAVED_ADDRESSES, customAddress],
    savedLists: [editedList]
  });
  assert.equal(cleaned.profiles?.length, 2);
  assert.deepEqual(cleaned.profiles?.find(profile => profile.id === customProfile.id), customProfile);
  assert.equal(cleaned.profiles?.find(profile => profile.id === editedProfile.id)?.cardId, undefined);
  assert.deepEqual(cleaned.cards, [editedCard]);
  assert.deepEqual(cleaned.savedAddresses, [customAddress]);
  assert.deepEqual(cleaned.savedLists, [editedList]);
  assert.ok(cleaned.groups?.some(group => group.name === 'My group'));
});

test('moves user-created profiles out of removed demo groups', () => {
  const cleaned = removeStarterData({ ...oldLibrary, profiles: [{ ...LEGACY_PROFILES[0], id: 'prof-user' }] });
  assert.equal(cleaned.profiles?.[0].groupId, 'group-personal');
  assert.equal(cleaned.profiles?.[0].cardId, undefined);
});

test('new libraries and resets contain only Personal, with no example records', async () => {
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
  useProfileStore.setState(oldLibrary);
  useProfileStore.getState().resetToEmptyLibrary();
  assertEmpty();

  memory.set('profileforge_storage', JSON.stringify({ state: oldLibrary, version: 0 }));
  await useProfileStore.persist.rehydrate();
  assert.equal(useProfileStore.getState().profiles.length, oldLibrary.profiles.length);
  assert.equal(useProfileStore.getState().groups.length, oldLibrary.groups.length);
  assert.equal(JSON.parse(memory.get('profileforge_storage')!).version, 2);
});
