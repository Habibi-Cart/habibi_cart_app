import type { Profile } from '../types';

const nameKey = (name: string) => name.trim().toLowerCase();

/** Names in the destination held by profiles that are staying put. */
function destinationNames(profiles: readonly Profile[], moving: ReadonlySet<string>, groupId: string) {
  return new Set(profiles.filter(p => p.groupId === groupId && !moving.has(p.id)).map(p => nameKey(p.profileName)));
}

function movingProfiles(profiles: readonly Profile[], ids: readonly string[]) {
  const moving = new Set(ids);
  return { moving, entries: profiles.filter(p => moving.has(p.id)) };
}

/**
 * IDs of moving profiles whose names clash with the destination group or with an
 * earlier moving profile. The first profile with a free name keeps it.
 */
export function moveNameConflicts(profiles: readonly Profile[], ids: readonly string[], groupId: string): string[] {
  const { moving, entries } = movingProfiles(profiles, ids);
  const used = destinationNames(profiles, moving, groupId);
  const conflicts: string[] = [];
  for (const p of entries) {
    const key = nameKey(p.profileName);
    if (used.has(key)) conflicts.push(p.id);
    else used.add(key);
  }
  return conflicts;
}

/** First.Last from the shipping name, or the current name when the profile has none. */
export function firstLastName(p: Profile): string {
  const parts = [p.shippingFirstName, p.shippingLastName].map(part => (part || '').replace(/\s+/g, '')).filter(Boolean);
  return parts.length ? parts.join('.') : p.profileName.trim();
}

/** Renames every conflicting profile to First.Last, numbering repeats: Dan.Test, Dan.Test2, Dan.Test3. */
export function autoRenames(profiles: readonly Profile[], ids: readonly string[], groupId: string): Record<string, string> {
  const { moving, entries } = movingProfiles(profiles, ids);
  const conflicts = new Set(moveNameConflicts(profiles, ids, groupId));
  const used = destinationNames(profiles, moving, groupId);
  for (const p of entries) if (!conflicts.has(p.id)) used.add(nameKey(p.profileName));
  const renames: Record<string, string> = {};
  for (const p of entries) {
    if (!conflicts.has(p.id)) continue;
    const base = firstLastName(p);
    let name = base;
    for (let n = 2; used.has(nameKey(name)); n++) name = `${base}${n}`;
    used.add(nameKey(name));
    renames[p.id] = name;
  }
  return renames;
}

/** Problems with the final names, keyed by profile ID. Empty when the move can go ahead. */
export function moveNameErrors(profiles: readonly Profile[], ids: readonly string[], groupId: string, renames: Readonly<Record<string, string>>): Record<string, string> {
  const { moving, entries } = movingProfiles(profiles, ids);
  const taken = destinationNames(profiles, moving, groupId);
  const finalName = (p: Profile) => renames[p.id] ?? p.profileName;
  const counts = new Map<string, number>();
  for (const p of entries) counts.set(nameKey(finalName(p)), (counts.get(nameKey(finalName(p))) || 0) + 1);
  const errors: Record<string, string> = {};
  for (const p of entries) {
    const key = nameKey(finalName(p));
    if (!key) errors[p.id] = 'Enter a profile name.';
    else if (taken.has(key)) errors[p.id] = 'This name is already used in the destination group.';
    else if ((counts.get(key) || 0) > 1) errors[p.id] = 'Another moved profile has this name.';
  }
  return errors;
}
