import type { Group, Profile } from '../types';
import { createPersonalGroup } from '../data/defaults';

const MAX_MIGRATION_DEPTH = 24;
const PROFILE_PAYMENT_REF = '$profile';

/** Remove plaintext card numbers and security codes; OS-encrypted values are kept. */
export function withoutSecurityCodes<T>(value: T, depth = 0): T {
  if (depth > MAX_MIGRATION_DEPTH) throw new Error('Saved library data is nested too deeply.');
  if (Array.isArray(value)) return value.map(item => withoutSecurityCodes(item, depth + 1)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key, entry]) =>
      !/^(cvv|cvc|cardCvv|cardCvc|securityCode|cardNumber|pan|cc_?number)$/i.test(key) &&
      !(key === 'cvvNote' && typeof entry === 'string' && /^\s*\d{3,4}\s*$/.test(entry))
    // Template mappings and blank JSON layouts name card fields but never hold card data.
    ).map(([key, entry]) => [key, key === 'mappings' || key === 'jsonShape' ? entry : withoutSecurityCodes(entry, depth + 1)])) as T;
  }
  return value;
}

function compactProfilePaymentTokens(profile: Profile): Profile {
  const payment = profile.coreIdentity?.payment;
  if (!payment) return profile;
  const compactNum = typeof profile.encryptedCardNumber === 'string' && profile.encryptedCardNumber.length > 0 && payment.encryptedCardNumber === profile.encryptedCardNumber;
  const compactCvv = typeof profile.encryptedCardCvv === 'string' && profile.encryptedCardCvv.length > 0 && payment.encryptedCardCvv === profile.encryptedCardCvv;
  if (!compactNum && !compactCvv) return profile;
  return {
    ...profile,
    coreIdentity: {
      ...profile.coreIdentity!,
      payment: {
        ...payment,
        ...(compactNum ? { encryptedCardNumber: PROFILE_PAYMENT_REF } : {}),
        ...(compactCvv ? { encryptedCardCvv: PROFILE_PAYMENT_REF } : {})
      }
    }
  };
}

function expandProfilePaymentTokens(profile: Profile): Profile {
  const payment = profile.coreIdentity?.payment;
  if (!payment) return profile;
  const expandNum = payment.encryptedCardNumber === PROFILE_PAYMENT_REF;
  const expandCvv = payment.encryptedCardCvv === PROFILE_PAYMENT_REF;
  if (!expandNum && !expandCvv) return profile;
  return {
    ...profile,
    coreIdentity: {
      ...profile.coreIdentity!,
      payment: {
        ...payment,
        ...(expandNum ? { encryptedCardNumber: profile.encryptedCardNumber } : {}),
        ...(expandCvv ? { encryptedCardCvv: profile.encryptedCardCvv } : {})
      }
    }
  };
}

/** Deduplicate identical DPAPI card tokens between profile.* and coreIdentity.payment.* before serialization. */
export function compactLibraryForStorage<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = { ...record };
  if (Array.isArray(record.profiles)) {
    next.profiles = (record.profiles as Profile[]).map(p => (p && typeof p === 'object' ? compactProfilePaymentTokens(p) : p));
    changed = true;
  }
  if (record.restoreRecovery && typeof record.restoreRecovery === 'object' && Array.isArray((record.restoreRecovery as { profiles?: unknown }).profiles)) {
    const recovery = record.restoreRecovery as { profiles: Profile[] };
    next.restoreRecovery = { ...recovery, profiles: recovery.profiles.map(p => (p && typeof p === 'object' ? compactProfilePaymentTokens(p) : p)) };
    changed = true;
  }
  return (changed ? next : value) as T;
}

/** Restore compacted DPAPI card token references when hydrating a persisted library. */
export function expandLibraryFromStorage<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = { ...record };
  if (Array.isArray(record.profiles)) {
    next.profiles = (record.profiles as Profile[]).map(p => (p && typeof p === 'object' ? expandProfilePaymentTokens(p) : p));
    changed = true;
  }
  if (record.restoreRecovery && typeof record.restoreRecovery === 'object' && Array.isArray((record.restoreRecovery as { profiles?: unknown }).profiles)) {
    const recovery = record.restoreRecovery as { profiles: Profile[] };
    next.restoreRecovery = { ...recovery, profiles: recovery.profiles.map(p => (p && typeof p === 'object' ? expandProfilePaymentTokens(p) : p)) };
    changed = true;
  }
  return (changed ? next : value) as T;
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
  return repairLibraryGroups(expandLibraryFromStorage(withoutSecurityCodes(value)));
}
