import type { Group, Profile } from '../types';
import { createPersonalGroup } from '../data/defaults';

/** Remove plaintext card numbers and security codes; OS-encrypted values are kept. */
export function withoutSecurityCodes<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutSecurityCodes) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key, entry]) =>
      !/^(cvv|cvc|cardCvv|cardCvc|securityCode|cardNumber|pan|cc_?number)$/i.test(key) &&
      !(key === 'cvvNote' && typeof entry === 'string' && /^\s*\d{3,4}\s*$/.test(entry))
    // Template mappings and blank JSON layouts name card fields but never hold card data.
    ).map(([key, entry]) => [key, key === 'mappings' || key === 'jsonShape' ? entry : withoutSecurityCodes(entry)])) as T;
  }
  return value;
}

/** Keep every profile and valid group ID, including recovering orphaned legacy groups. */
export function repairLibraryGroups<T extends { groups?: Group[]; profiles?: Profile[]; filterGroupId?: string }>(value: T): T & { groups: Group[]; profiles: Profile[] } {
  const groups = (Array.isArray(value.groups) ? value.groups : []).filter((g, i, all) => g && typeof g.id === 'string' && g.id.trim() && all.findIndex(other => other?.id === g.id) === i).map(g => ({ ...g, name: typeof g.name === 'string' && g.name.trim() ? g.name : 'Recovered group', color: typeof g.color === 'string' ? g.color : '#6366f1', createdAt: g.createdAt || new Date().toISOString() }));
  const profiles = (value.profiles ?? []).map(p => ({ ...p }));
  for (const profile of profiles) {
    if (typeof profile.groupId === 'string' && profile.groupId.trim() && !groups.some(g => g.id === profile.groupId)) {
      groups.push({ id: profile.groupId, name: 'Recovered group', color: '#6366f1', description: 'Recovered profiles from a missing group.', createdAt: new Date().toISOString() });
    }
  }
  if (!groups.length) groups.push(createPersonalGroup());
  for (const profile of profiles) if (!groups.some(g => g.id === profile.groupId)) profile.groupId = groups[0].id;
  return { ...value, groups, profiles, filterGroupId: value.filterGroupId === 'all' || groups.some(g => g.id === value.filterGroupId) ? value.filterGroupId : 'all' };
}

export function migrateProfileLibrary<T extends { groups?: Group[]; profiles?: Profile[]; filterGroupId?: string }>(value: T) {
  return repairLibraryGroups(withoutSecurityCodes(value));
}
