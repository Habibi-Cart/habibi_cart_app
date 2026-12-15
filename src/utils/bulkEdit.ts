import type { Profile } from '../types';
import { mergeProfileUpdates } from './profileUpdates';
import { jigEmail, jigName, type NameJigMode } from './jigEngine';
import { normalizeName } from './nameNormalizer';
import { formatComponentAddress as formatAddress } from './componentAddressGeneration';
import { jigPhoneKeepingArea, northAmericanPhoneDigits } from './phoneNumbers';
import { jigProfileAddress } from './profileCreation';
import { applyNameControls, emptyNameControls, hasNameControls, type NameControls } from './nameControls';
import { confirmManualAddressCorrection, manualAddressWarning, MANUAL_CORRECTION_BILLING_FIELDS } from './manualAddressCorrection';
import { paymentFields } from './profileIdentity';

export const BULK_BILLING_FIELDS = [
  ['billingFirstName', 'First name'], ['billingLastName', 'Last name'], ['billingPhone', 'Phone'],
  ['billingAddress1', 'Address line 1'], ['billingAddress2', 'Address line 2'], ['billingCity', 'City'],
  ['billingState', 'State'], ['billingZip', 'ZIP'], ['billingCountry', 'Country']
] as const;
export type BulkBillingKey = typeof BULK_BILLING_FIELDS[number][0];

/** keep: names stay; numbered: prefix + number; email / fullName: the name follows that value. */
export type BulkRenameMode = 'keep' | 'numbered' | 'email' | 'fullName';
/** Everything the bulk editor can set. Blank values and 'keep' leave each profile's own value alone. */
export interface BulkEditForm {
  names: NameControls;
  rename: { mode: BulkRenameMode; prefix: string; start: number; padding: number };
  shippingPhone: string;
  password: string;
  shippingAddress2: string;
  clearAddress2: boolean;
  shippingCity: string;
  shippingState: string;
  shippingZip: string;
  shippingCountry: string;
  billing: 'keep' | 'shipping' | 'set';
  billingValues: Partial<Record<BulkBillingKey, string>>;
  onlyOneCheckout: 'keep' | 'yes' | 'no';
}

/** One-click tools that run when Apply is pressed, in this order. */
export const BULK_JIGS = ['normalize', 'suffix', 'name', 'email', 'phone', 'address'] as const;
export type BulkJig = typeof BULK_JIGS[number];

export const emptyBulkEditForm = (): BulkEditForm => ({
  names: emptyNameControls(),
  rename: { mode: 'keep', prefix: '', start: 1, padding: 0 },
  shippingPhone: '', password: '', shippingAddress2: '', clearAddress2: false,
  shippingCity: '', shippingState: '', shippingZip: '', shippingCountry: '',
  billing: 'keep', billingValues: {}, onlyOneCheckout: 'keep'
});

export function bulkRenameName(rename: Pick<BulkEditForm['rename'], 'prefix' | 'start' | 'padding'>, index: number): string {
  return `${rename.prefix}${String(rename.start + index).padStart(rename.padding, '0')}`;
}
const renames = (form: BulkEditForm) => form.rename.mode === 'email' || form.rename.mode === 'fullName' || (form.rename.mode === 'numbered' && form.rename.prefix.trim() !== '');

/** Field updates shared by every selected profile (renaming is per profile). */
export function bulkEditChanges(form: BulkEditForm): Partial<Profile> {
  const changes: Partial<Profile> = {};
  const set = <K extends keyof Profile>(key: K, value: string, transform = (v: string) => v) => { if (value.trim()) changes[key] = transform(value.trim()) as Profile[K]; };
  set('shippingPhone', form.shippingPhone);
  if (form.password) changes.password = form.password;
  if (form.clearAddress2) changes.shippingAddress2 = '';
  else if (form.shippingAddress2.trim()) changes.shippingAddress2 = form.shippingAddress2;
  set('shippingCity', form.shippingCity);
  set('shippingState', form.shippingState, v => v.toUpperCase());
  set('shippingZip', form.shippingZip);
  set('shippingCountry', form.shippingCountry, v => v.toUpperCase());
  if (form.billing === 'shipping') changes.billingSameAsShipping = true;
  if (form.billing === 'set') {
    changes.billingSameAsShipping = false;
    for (const [key, value] of Object.entries(form.billingValues)) if (value?.trim()) changes[key as BulkBillingKey] = ['billingState', 'billingCountry'].includes(key) ? value.trim().toUpperCase() : value.trim();
  }
  if (form.onlyOneCheckout !== 'keep') changes.onlyOneCheckout = form.onlyOneCheckout === 'yes';
  return changes;
}

/** Per-profile numbered names and shared fields, or null when the form changes nothing. Email and full-name renames need `planBulkEdit`. */
export function bulkEditUpdates(form: BulkEditForm): ((profile: Profile, index: number) => Partial<Profile>) | null {
  const shared = bulkEditChanges(form);
  const numbered = form.rename.mode === 'numbered' && form.rename.prefix.trim() !== '';
  if (!numbered && !Object.keys(shared).length) return null;
  return (_profile, index) => ({ ...shared, ...(numbered ? { profileName: bulkRenameName(form.rename, index), matchProfileNameToEmail: false, matchProfileNameToFullName: false } : {}) });
}

const TOOL_LABELS: Record<BulkJig, string> = { normalize: 'clean names', suffix: 'standardize suffixes', name: 'jig names', email: 'jig emails', phone: 'jig phones', address: 'jig addresses' };
const JIG_LABELS: Record<BulkJig, string> = { normalize: 'names cleaned', suffix: 'suffixes standardized', name: 'names jigged', email: 'emails jigged', phone: 'phones jigged', address: 'addresses jigged' };
/** Human labels for what Apply will change, for the footer summary. */
export function bulkEditSummary(form: BulkEditForm, jigs: readonly BulkJig[] = []): string[] {
  const labels: Partial<Record<keyof Profile, string>> = { shippingPhone: 'phone', password: 'password', shippingAddress2: 'address line 2', shippingCity: 'city', shippingState: 'state', shippingZip: 'ZIP', shippingCountry: 'country', onlyOneCheckout: 'one checkout' };
  const summary = Object.keys(bulkEditChanges(form)).filter(key => labels[key as keyof Profile]).map(key => labels[key as keyof Profile]!);
  if (form.names?.firstName.mode !== undefined && form.names.firstName.mode !== 'keep') summary.push('shipping first names');
  if (form.names?.lastName.mode !== undefined && form.names.lastName.mode !== 'keep') summary.push('shipping last names');
  if (form.billing !== 'keep') summary.push(form.billing === 'shipping' ? 'billing = shipping' : 'billing');
  if (renames(form)) summary.unshift(form.rename.mode === 'email' ? 'names = email' : form.rename.mode === 'fullName' ? 'names = full name' : 'profile names');
  for (const jig of BULK_JIGS) if (jigs.includes(jig)) summary.push(TOOL_LABELS[jig]);
  return summary;
}

export interface BulkEditPlan {
  /** Explicit line-2 proposals must be reviewed before the existing correction helper is applied. */
  addressCorrectionIds: string[];
  /** The full updated profile for every selected profile, in selection order. */
  updates: Map<string, Profile>;
  /** What each jig changed, and why any profile was left alone. */
  report: { jig: BulkJig; changed: number; skipped: number; reason?: string }[];
  /** Names that already existed in the group and got a number added. */
  renamedWithSuffix: number;
}

/**
 * Everything Apply does, without touching the store: field changes, the selected jigs, then renaming.
 * Jigged addresses, emails and phones avoid values already used by other profiles and earlier picks.
 */
export function planBulkEdit(form: BulkEditForm, jigs: readonly BulkJig[], targets: readonly Profile[], library: readonly Profile[], nameJigStyle: NameJigMode = 'family', random = Math.random): BulkEditPlan {
  if (hasNameControls(form.names) && jigs.some(j => j === 'name' || j === 'normalize')) throw new Error('Use independent shipping-name controls or the name jig/cleanup tools in one operation, so Keep remains unchanged.');
  const names = applyNameControls(targets.map(p => ({ firstName: p.shippingFirstName, lastName: p.shippingLastName })), form.names);
  const ids = new Set(targets.map(p => p.id));
  const others = library.filter(p => !ids.has(p.id));
  const reservedAddresses: Profile[] = [...others];
  const usedEmails = new Set(others.map(p => p.email.trim().toLowerCase()));
  const usedPhones = new Set(library.map(p => northAmericanPhoneDigits(p.shippingPhone)).filter(digits => digits !== undefined));
  const counts = new Map<BulkJig, { changed: number; skipped: number; reason?: string }>(jigs.map(j => [j, { changed: 0, skipped: 0 }]));
  const tally = (jig: BulkJig, changed: boolean, reason?: string) => { const c = counts.get(jig)!; if (changed) c.changed++; else { c.skipped++; c.reason ??= reason; } };
  const shared = bulkEditChanges(form);
  const updates = new Map<string, Profile>();
  const addressCorrectionIds: string[] = [];

  targets.forEach((original, index) => {
    const correction = Object.hasOwn(shared, 'shippingAddress2') && manualAddressWarning(original, { ...original, ...shared });
    if (correction && (form.billing !== 'keep' || jigs.includes('address') || jigs.includes('suffix'))) throw new Error('Review delivery-location corrections separately from billing edits and address formatting tools.');
    let p = Object.keys(shared).length ? mergeProfileUpdates(original, shared) : { ...original };
    if (hasNameControls(form.names)) p = mergeProfileUpdates(p, { shippingFirstName: names[index].firstName, shippingLastName: names[index].lastName });
    if (jigs.includes('normalize')) {
      const next = mergeProfileUpdates(p, { shippingFirstName: normalizeName(p.shippingFirstName), shippingLastName: normalizeName(p.shippingLastName), shippingName: normalizeName(p.shippingName) });
      tally('normalize', next.shippingName !== p.shippingName || next.shippingFirstName !== p.shippingFirstName, 'already clean');
      p = next;
    }
    if (jigs.includes('suffix')) {
      const f = formatAddress(p.shippingAddress1, p.shippingAddress2 || '');
      const changed = f.formattedAddress1 !== p.shippingAddress1 || f.formattedAddress2 !== (p.shippingAddress2 || '');
      if (changed) p = mergeProfileUpdates(p, { shippingAddress1: f.formattedAddress1, shippingAddress2: f.formattedAddress2 });
      tally('suffix', changed, f.limitation || 'already standard');
    }
    if (jigs.includes('name')) {
      const j = jigName(p.shippingFirstName, p.shippingLastName, index, nameJigStyle);
      const changed = j.fullName !== [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ');
      if (changed) p = mergeProfileUpdates(p, { shippingFirstName: j.firstName, shippingLastName: j.lastName, shippingName: j.fullName });
      tally('name', changed, 'no name variation found');
    }
    if (jigs.includes('email')) {
      let email = p.email;
      const isGmail = /@(gmail|googlemail)\.com$/i.test(p.email.trim());
      if (isGmail) {
        for (let attempt = 0; attempt < 40; attempt++) {
          const candidate = jigEmail(p.email, index + attempt * targets.length + 1);
          if (candidate !== p.email && !usedEmails.has(candidate.toLowerCase())) { email = candidate; break; }
        }
      }
      // A Gmail alias is the same mailbox, so the primary email follows it.
      if (email !== p.email) p = mergeProfileUpdates(p, { email, ...(p.coreIdentity ? { coreIdentity: { ...p.coreIdentity, email } } : {}) });
      tally('email', email !== original.email, isGmail ? 'no unused Gmail alias left' : 'not a Gmail address');
    }
    usedEmails.add(p.email.trim().toLowerCase());
    if (jigs.includes('phone')) {
      try {
        const phone = jigPhoneKeepingArea(p.shippingPhone, p.shippingCountry || 'US', random, usedPhones);
        usedPhones.add(phone.replace(/\D/g, ''));
        p = mergeProfileUpdates(p, { shippingPhone: phone, unverifiedFields: [...new Set([...(p.unverifiedFields ?? []), 'phone' as const])] });
        tally('phone', true);
      } catch { tally('phone', false, 'no 10-digit phone'); }
    }
    if (jigs.includes('address')) {
      const next = jigProfileAddress(p, reservedAddresses, random);
      tally('address', next !== p, 'no unused variation left');
      p = next;
    }
    reservedAddresses.push(p);
    if (correction) {
      addressCorrectionIds.push(original.id);
      // A proposal must not synchronize billing before the user confirms the delivery correction.
      p = { ...p, ...Object.fromEntries([...MANUAL_CORRECTION_BILLING_FIELDS, ...paymentFields].map(key => [key, original[key]])) };
    }
    updates.set(original.id, p);
  });

  // Renaming last, so email and full-name names use the jigged values. Clashes in the group get a number.
  let renamedWithSuffix = 0;
  if (renames(form)) {
    const groupNames = new Map<string, Set<string>>();
    const taken = (groupId: string) => { if (!groupNames.has(groupId)) groupNames.set(groupId, new Set(others.filter(p => p.groupId === groupId).map(p => p.profileName.trim().toLowerCase()))); return groupNames.get(groupId)!; };
    targets.forEach((original, index) => {
      const p = updates.get(original.id)!;
      const mode = form.rename.mode;
      const base = mode === 'numbered' ? bulkRenameName(form.rename, index) : mode === 'email' ? p.email.trim() : [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ').trim() || p.shippingName.trim();
      const used = taken(p.groupId);
      let name = base || p.profileName, n = 1;
      while (used.has(name.toLowerCase())) name = `${base} ${++n}`;
      used.add(name.toLowerCase());
      if (n > 1) renamedWithSuffix++;
      // A name with an added number can't keep following the email or full name.
      const follows = n === 1 && mode !== 'numbered';
      updates.set(original.id, { ...p, profileName: name, matchProfileNameToEmail: follows && mode === 'email', matchProfileNameToFullName: follows && mode === 'fullName' });
    });
  }
  return { updates, addressCorrectionIds, report: BULK_JIGS.filter(j => jigs.includes(j)).map(jig => ({ jig, ...counts.get(jig)! })), renamedWithSuffix };
}

export function bulkAddressWarnings(plan: BulkEditPlan, sources: readonly Profile[]) {
  const originals = new Map(sources.map(p => [p.id, p]));
  return plan.addressCorrectionIds.flatMap(id => {
    const next = plan.updates.get(id), before = originals.get(id);
    if (!next || !before) throw new Error('The address review is missing a profile. Refresh the review.');
    const warning = manualAddressWarning(before, next);
    return warning ? [{ id, warning }] : [];
  });
}

/** Pure preparation: no confirmation or validation failure can publish part of the selection. */
export function confirmBulkAddressCorrections(plan: BulkEditPlan, sources: readonly Profile[], approved: ReadonlySet<string>): BulkEditPlan {
  const warnings = bulkAddressWarnings(plan, sources);
  if (warnings.some(w => !approved.has(w.id))) throw new Error('Confirm every delivery-location correction before saving. No profiles were changed.');
  const originals = new Map(sources.map(p => [p.id, p]));
  const updates = new Map(plan.updates);
  for (const { id } of warnings) updates.set(id, confirmManualAddressCorrection(originals.get(id), updates.get(id)!));
  return { ...plan, updates };
}

/** One line for the toast after Apply. */
export function describeBulkPlan(plan: BulkEditPlan, total: number): string {
  const parts = plan.report.map(r => `${JIG_LABELS[r.jig]} ${r.changed}/${total}${r.skipped && r.reason ? ` (${r.skipped} ${r.reason})` : ''}`);
  if (plan.renamedWithSuffix) parts.push(`${plan.renamedWithSuffix} name${plan.renamedWithSuffix === 1 ? '' : 's'} got a number to stay unique`);
  return `Updated ${total} profile${total === 1 ? '' : 's'}${parts.length ? ` · ${parts.join(' · ')}` : ''}.`;
}
