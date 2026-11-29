import type { Profile } from '../types';
import { fieldValue, fullName } from './profileWorkflow';

/** Read-only lookup for one editor. Rebuild when the saved library, group or edited ID changes. */
export function createProfilePeerWarnings(profiles: readonly Profile[], groupId: string, editedId: string) {
  const emails = new Map<string, string[]>(), names = new Map<string, string[]>(), addresses = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, name: string) => {
    if (!key) return;
    const owners = map.get(key);
    if (owners) owners.push(name);
    else map.set(key, [name]);
  };
  for (const p of profiles) {
    if (p.id === editedId || p.groupId !== groupId || p.status === 'incomplete') continue;
    add(emails, p.email.trim().toLowerCase(), p.profileName);
    add(names, fullName(p).toLowerCase(), p.profileName);
    add(addresses, fieldValue(p, 'address'), p.profileName);
  }
  const list = (owners: string[]) => owners.slice(0, 3).join(', ') + (owners.length > 3 ? ` +${owners.length - 3}` : '');
  return (draft: Profile): string[] => {
    const warnings: string[] = [];
    const email = emails.get(draft.email.trim().toLowerCase()), name = names.get(fullName(draft).toLowerCase());
    if (email?.length) warnings.push(`Email already used in this group (${list(email)}).`);
    if (name?.length) warnings.push(`Full name already in this group (${list(name)}).`);
    if (draft.status !== 'incomplete' && draft.uniqueFields?.includes('address')) {
      const matches = addresses.get(fieldValue(draft, 'address'));
      if (matches?.length) warnings.push(`Shipping address already used in this group (${matches.join(', ')}).`);
    }
    return warnings;
  };
}
