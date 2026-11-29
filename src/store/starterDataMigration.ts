import type { ProfileStore } from './useProfileStore';
import { createPersonalGroup } from '../data/defaults';
import {
  LEGACY_PROFILES, LEGACY_CARDS, LEGACY_GROUPS,
  LEGACY_SAVED_ADDRESSES, LEGACY_SAVED_LISTS
} from '../data/legacyStarterData';

function contents(record: object): string {
  return JSON.stringify(Object.fromEntries(Object.entries(record)
    .filter(([key]) => key !== 'createdAt' && key !== 'updatedAt')
    .sort(([a], [b]) => a.localeCompare(b))));
}

function removeUnchanged<T extends { id: string }>(records: T[], examples: T[]): T[] {
  const originals = new Map(examples.map(record => [record.id, contents(record)]));
  return records.filter(record => originals.get(record.id) !== contents(record));
}

// Version 0 seeded demo records. Preserve user additions and edited examples.
export function removeStarterData(persisted: unknown): Partial<ProfileStore> {
  const state = persisted as Partial<ProfileStore>;
  const profiles = removeUnchanged(state.profiles || [], LEGACY_PROFILES);
  const cards = removeUnchanged(state.cards || [], LEGACY_CARDS);
  const groups = removeUnchanged(state.groups || [], LEGACY_GROUPS.filter(group => group.id !== 'group-personal'));
  if (!groups.some(group => group.id === 'group-personal')) groups.push(createPersonalGroup());

  const removedGroups = new Set((state.groups || []).filter(group => !groups.some(kept => kept.id === group.id)).map(group => group.id));
  const removedCards = new Set((state.cards || []).filter(card => !cards.some(kept => kept.id === card.id)).map(card => card.id));

  return {
    ...state,
    profiles: profiles.map(profile => ({
      ...profile,
      ...(removedGroups.has(profile.groupId) ? { groupId: 'group-personal' } : {}),
      ...(profile.cardId && removedCards.has(profile.cardId) ? { cardId: undefined, cardNickname: undefined } : {})
    })),
    cards,
    groups,
    savedAddresses: removeUnchanged(state.savedAddresses || [], LEGACY_SAVED_ADDRESSES),
    savedLists: removeUnchanged(state.savedLists || [], LEGACY_SAVED_LISTS),
    filterGroupId: removedGroups.has(state.filterGroupId || '') ? 'all' : (state.filterGroupId || 'all')
  };
}
