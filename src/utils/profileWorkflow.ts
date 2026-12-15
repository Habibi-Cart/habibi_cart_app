import { componentSourceKey, COMPONENT_POLICY } from './componentAddressGeneration';
import { parseUsAddress } from './uspsAddressParser';
import type { Profile } from '../types';
import { formatAddress } from './addressFormatter';
import type { CardReference } from '../types';
import { addressVariationKey, enumerateAddressVariations, getSmartAddressVariations, shuffle, type AddressJig, type AddressJigOptions } from './jigEngine';
import { billingContactConflicts, mergeProfileUpdates, synchronizeGeneratedProfile } from './profileUpdates';
import { FIRST_NAMES_MASCULINE, FIRST_NAMES_FEMININE, FIRST_NAMES_NEUTRAL } from '../data/sampleData';
import { validateProfile } from './validator';
import { addressCardReuseIssues } from './addressCardAssignments';
import { linkedCardIssues } from './cardConsistency';
import { preserveCoreIdentity, permitsFallback, bindPaymentCard, billingIdentityIssues } from './profileIdentity';
import { syntheticPhone, phoneComparisonKey } from './phoneNumbers';
import type { EmailAccount } from './quickGeneration';
import { assertUniqueGeneratedAddresses } from './propertyAddress';
import { manualAddressWarning, preserveAddressReview, addressReviewIssues } from './manualAddressCorrection';
import {validProfileNotes} from './profileQuickEdits';

export type DuplicateField = 'name' | 'email' | 'phone' | 'address';
export const DEFAULT_UNIQUE_FIELDS: DuplicateField[] = ['address'];
export const DUPLICATE_LABELS: Record<DuplicateField, string> = { name: 'Full name', email: 'Email', phone: 'Phone', address: 'Complete shipping address' };
export interface DuplicateMatch { field: DuplicateField; value: string; profileIds: string[]; groupId: string; equivalent?: boolean }
export interface DuplicateReport { exact: DuplicateMatch[]; equivalent: DuplicateMatch[]; possible: DuplicateMatch[] }
export const fullName = (p: Profile) => [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ').trim() || p.shippingName?.trim() || '';
export function fieldValue(p: Profile, field: DuplicateField): string {
  if (field === 'name') return fullName(p);
  if (field === 'email') return p.email?.trim() || '';
  if (field === 'phone') return p.shippingPhone?.trim() || '';
  if (![p.shippingAddress1, p.shippingCity, p.shippingState, p.shippingZip].every(v => v?.trim())) return '';
  return JSON.stringify([p.shippingAddress1, p.shippingAddress2 || '', p.shippingCity, p.shippingState, p.shippingZip, p.shippingCountry || 'US'].map(v => v.trim()));
}
/** Formatting identity ignores case/spacing; unit placement and suffixes remain useful variants. */
export function variationKey(p: Profile): string {
  return JSON.stringify([addressVariationKey(p.shippingAddress1 || '', p.shippingAddress2 || ''), p.shippingCity, p.shippingState, p.shippingZip, p.shippingCountry || 'US'].map(v => v.trim().replace(/\s+/g, ' ').toLowerCase()));
}
export function equivalentAddressKey(p: Profile): string {
  if (!fieldValue(p, 'address')) return '';
  return addressComparisonKeys(p).formatting;
}
const comparisonText = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase();
/** Warning classification only. Never used for generation reservations or deletion targets. */
function addressComparisonKeys(p: Profile): { formatting: string; overlap: string } {
  const a = parseUsAddress({address1:p.shippingAddress1,address2:p.shippingAddress2 || '',city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry || 'US'});
  const locality = [p.shippingCity,p.shippingState,p.shippingCountry || 'US'].map(comparisonText);
  const s=a.street;
  if(a.status!=='parsed')return {formatting:'unresolved:'+fieldValue(p,'address'),overlap:''};
  const street=[s.primaryNumber?.kind,s.primaryNumber?.value,s.predirectional?.value,s.name?.value,s.suffix?.value,s.postdirectional?.value].map(v=>comparisonText(v || ''));
  return {formatting:JSON.stringify([street,a.secondary.map(c=>[c.type,comparisonText(c.identifier?.value || '')]),...locality,comparisonText(p.shippingZip)]),
    overlap:JSON.stringify([street,...locality,comparisonText(p.shippingZip).slice(0,5)])};
}
export function classifyAddressMatch(a: Profile,b: Profile): 'exact' | 'formatting' | 'possible' | 'different-or-unresolved' {
  const raw=fieldValue(a,'address');if(!raw || !fieldValue(b,'address'))return 'different-or-unresolved';
  if(raw===fieldValue(b,'address'))return 'exact';
  const left=addressComparisonKeys(a),right=addressComparisonKeys(b);
  if(left.formatting===right.formatting)return 'formatting';
  return left.overlap && left.overlap===right.overlap ? 'possible' : 'different-or-unresolved';
}
const fields: DuplicateField[] = ['name', 'email', 'phone', 'address'];
/** Buckets keep large groups linear rather than building every matching pair. */
export function checkGroupDuplicates(profiles: readonly Profile[], groupId: string, options: { normalizePhones?: boolean } = {}): DuplicateReport {
  const buckets = new Map<string, DuplicateMatch>();
  const equivalents = new Map<string, { match: DuplicateMatch; values: Set<string> }>();
  const overlaps = new Map<string, { match: DuplicateMatch; values: Set<string> }>();
  for (const p of profiles) {
    if (p.groupId !== groupId || p.status === 'incomplete') continue;
    for (const field of fields) {
      const value = fieldValue(p, field); if (!value) continue;
      const key = JSON.stringify([field, field === 'email' || field === 'name' ? value.toLowerCase() : field === 'phone' ? options.normalizePhones ? phoneComparisonKey(value, p.shippingCountry) : value.replace(/\D/g, '') : value]);
      const bucket = buckets.get(key) || { field, value, profileIds: [], groupId };
      bucket.profileIds.push(p.id); buckets.set(key, bucket);
    }
    if(!fieldValue(p,'address'))continue;
    const comparison=addressComparisonKeys(p), equivalent=comparison.formatting;
    if(comparison.overlap) {
      const possible=overlaps.get(comparison.overlap) || {match:{field:'address' as const,value:fieldValue(p,'address'),profileIds:[],groupId},values:new Set<string>()};
      possible.match.profileIds.push(p.id);possible.values.add(equivalent);overlaps.set(comparison.overlap,possible);
    }
    const bucket = equivalents.get(equivalent) || { match: { field: 'address' as const, value: equivalent, profileIds: [], groupId, equivalent: true }, values: new Set<string>() };
    bucket.match.profileIds.push(p.id); bucket.values.add(fieldValue(p, 'address')); equivalents.set(equivalent, bucket);
  }
  return { exact: [...buckets.values()].filter(m => m.profileIds.length > 1), equivalent: [...equivalents.values()].filter(b => b.match.profileIds.length > 1 && b.values.size > 1).map(b => b.match), possible:[...overlaps.values()].filter(b=>b.values.size>1).map(b=>b.match) };
}
export class GroupDuplicateIndex {
  private buckets = new Map<string, Set<string>>();
  private variations = new Map<string, Set<string>>();
  constructor(readonly groupId: string, profiles: readonly Profile[] = []) { for (const p of profiles) this.add(p); }
  add(p: Profile) {
    if (p.groupId !== this.groupId || p.status === 'incomplete') return;
    for (const field of fields) {
      const value = fieldValue(p, field); if (!value) continue;
      const key = this.key(field, value); const ids = this.buckets.get(key) || new Set<string>(); ids.add(p.id); this.buckets.set(key, ids);
    }
    const key = variationKey(p); const ids = this.variations.get(key) || new Set<string>(); ids.add(p.id); this.variations.set(key, ids);
  }
  remove(p: Profile) {
    if (p.groupId !== this.groupId || p.status === 'incomplete') return;
    for (const field of fields) {
      const key = this.key(field, fieldValue(p, field)); const ids = this.buckets.get(key);
      ids?.delete(p.id); if (!ids?.size) this.buckets.delete(key);
    }
    const key = variationKey(p); const ids = this.variations.get(key); ids?.delete(p.id); if (!ids?.size) this.variations.delete(key);
  }
  conflicts(p: Profile, field: DuplicateField) {
    const value = fieldValue(p, field); if (!value) return false;
    for (const id of this.buckets.get(this.key(field, value)) || []) if (id !== p.id) return true;
    return false;
  }
  usedVariation(p: Profile) { for (const id of this.variations.get(variationKey(p)) || []) if (id !== p.id) return true; return false; }
  private key(field: DuplicateField, value: string) { return JSON.stringify([field, field === 'email' || field === 'name' ? value.toLowerCase() : field === 'phone' ? value.replace(/\D/g, '') : value]); }
}
/** Generate digits only in the supplied area code; assignment/control is unverified. */
export function generateUnverifiedPhone(original: string, random = Math.random): string | undefined {
  const digits = original.replace(/\D/g, '');
  const area = digits.length === 11 && digits.startsWith('1') ? digits.slice(1,4) : digits.length === 10 ? digits.slice(0,3) : '';
  if (!/^[2-9]\d{2}$/.test(area)) return undefined;
  return syntheticPhone(Math.min(99, Math.floor(random() * 100)), area);
}
export interface FixResult { profile: Profile; error?: string }
function mark(p: Profile, field: 'email' | 'phone' | 'address'): Profile { return { ...p, unverifiedFields: [...new Set([...(p.unverifiedFields || []), field])] }; }
/** Only the requested identity field changes; random replacement attempts are strictly bounded. */
export function autoFixField(p: Profile, field: DuplicateField, index: GroupDuplicateIndex, random = Math.random, domain?: string): FixResult {
  if (p.lockedFields?.includes(field) || p.keepGeneratedResult) return { profile: p, error: `${DUPLICATE_LABELS[field]} is locked. Unlock it or allow shared values.` };
  if (field === 'address') {
    const pool = availableAddressVariations(p, [], random);
    for (const a of pool) {
      const candidate = applyAddressVariation(p, a);
      if (variationKey(candidate) === variationKey(p) || index.conflicts(candidate, field) || index.usedVariation(candidate)) continue;
      return { profile: candidate };
    }
    return { profile: p, error: 'No unused formatting variation remains for this destination. Edit manually, move to Incomplete, or leave unchanged.' };
  }
  if (!permitsFallback(p)) return { profile: p, error: 'Primary identity is preserved. Allow shared values or explicitly enable fallback for this row.' };
  if (field === 'name') {
    for (const first of shuffle([...new Set([...FIRST_NAMES_MASCULINE, ...FIRST_NAMES_FEMININE, ...FIRST_NAMES_NEUTRAL])], random)) {
      const candidate = { ...p, shippingFirstName: first, shippingName: [first, p.shippingLastName].filter(Boolean).join(' ') };
      if (fullName(candidate) !== fullName(p) && !index.conflicts(candidate, field)) return { profile: candidate };
    }
    return { profile: p, error: 'All available first names are already used with this last name in this group. Edit manually or move to Incomplete.' };
  }
  const emailDomain = (domain || p.email?.split('@')[1] || '').trim();
  if (field === 'email' && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(emailDomain)) return { profile: p, error: 'Enter your email domain or replace the email manually.' };
  const phone = p.shippingPhone?.replace(/\D/g, '') || '';
  const areaCode = phone.length === 11 && phone.startsWith('1') ? phone.slice(1, 4) : phone.length === 10 ? phone.slice(0, 3) : '';
  if (field === 'phone' && !/^[2-9]\d{2}$/.test(areaCode)) return { profile: p, error: 'A valid original 10-digit phone number is needed to preserve its area code. Edit manually.' };
  for (let attempt = 0; attempt < 64; attempt++) {
    let candidate = { ...p };
    if (field === 'email') {
      const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
      const username = Array.from({ length: 10 }, () => chars[Math.min(35, Math.floor(random() * 36))]).join('');
      candidate = mark({ ...p, email: `${username}@${emailDomain}` }, 'email');
    } else {
      const generated = generateUnverifiedPhone(p.shippingPhone, random);
      if (!generated) continue;
      candidate = mark({ ...p, shippingPhone: generated }, 'phone');
    }
    if (fieldValue(candidate, field) !== fieldValue(p, field) && !index.conflicts(candidate, field)) return { profile: candidate };
  }
  return { profile: p, error: 'No unique replacement was found within 64 attempts. Edit manually or move to Incomplete.' };
}
export function profileAddressOptions(p: Profile): AddressJigOptions {
  return { addressType: p.shippingAddressType, allowSyntheticDescriptors: p.allowSyntheticDescriptors, ...p.addressJigOptions };
}
export function originalAddress(p: Profile) {
  if (p.baseAddress) return p.baseAddress;
  return { address1: p.shippingAddress1, address2: p.shippingAddress2 || '' };
}
export function applyAddressVariation(p: Profile, a: AddressJig): Profile {
  if (a.sourceKey?.startsWith(COMPONENT_POLICY)) {
    const input = {address1:p.shippingAddress1,address2:p.shippingAddress2 || '',city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry};
    const expected = componentSourceKey(parseUsAddress(input));
    if (componentSourceKey(parseUsAddress({...input,address1:a.address1,address2:a.address2,zip:a.zip ?? p.shippingZip})) !== expected) throw new Error('This format changes supplied address components. Review a manual correction instead.');
    a = {...a,sourceKey:expected};
  }
  const result = mergeProfileUpdates(preserveCoreIdentity(p), { shippingAddress1: a.address1, shippingAddress2: a.address2, shippingZip: a.zip ?? p.shippingZip, baseAddress: originalAddress(p), addressJigOptions: profileAddressOptions(p), syntheticAddressDescriptor: p.syntheticAddressDescriptor || !!a.synthetic, addressVarianceRequired: true, addressJigDescription: a.description, addressJigTier: a.tier, generationTier: a.tier === 'additional' ? 'fallback_overflow' : 'base_jig', fallbackPermitted: p.fallbackPermitted ?? (p.addressJigOptions?.additionalMode !== undefined && p.addressJigOptions.additionalMode !== 'off') });
  Object.assign(result,{addressRepresentation:undefined,addressJigMode:a.mode,addressJigBand:a.band,addressJigSlot:a.slot,addressJigSourceKey:a.sourceKey,addressJigPropertyType:a.propertyType,addressJigUnitId:a.unitId,addressAdvancedConfirmed:undefined});
  return a.synthetic || a.tier === 'additional' ? mark(result, 'address') : result;
}
export function availableAddressVariations(base: Profile, existing: readonly Profile[], _random = Math.random) {
  const index = new GroupDuplicateIndex(base.groupId, existing);
  const original = {address1:base.shippingAddress1,address2:base.shippingAddress2 || ''}; const options = profileAddressOptions(base);
  const smart = getSmartAddressVariations({ ...base, shippingAddress1: original.address1, shippingAddress2: original.address2 }, base.smartVariationLimit ?? 250);
  const fallbackAllowed = base.fallbackPermitted ?? (options.additionalMode !== undefined && options.additionalMode !== 'off');
  return [...smart, ...(fallbackAllowed ? enumerateAddressVariations(original.address1, original.address2, options).filter(a => a.tier === 'additional') : [])]
    .filter(a => addressVariationKey(a.address1,a.address2) !== addressVariationKey(original.address1,original.address2) || (!!a.zip && a.zip !== base.shippingZip))
    .filter(a => !index.usedVariation({ ...base, id: 'availability', shippingAddress1: a.address1, shippingAddress2: a.address2, shippingZip: a.zip ?? base.shippingZip }));
}
/** What a profile created without enough emails or cards still needs. */
export function waitingNeeds(p: Profile): { email: boolean; card: boolean } {
  return { email: !!p.waitingFor?.includes('email') && !p.email?.trim(), card: !!p.waitingFor?.includes('card') && !p.cardId && !p.cardNumberLast4 };
}
export const isWaiting = (p: Profile) => { const needs = waitingNeeds(p); return needs.email || needs.card; };
const stillWaitingFor = (p: Profile): Array<'email' | 'card'> => { const needs = waitingNeeds(p); return [...(needs.email ? ['email' as const] : []), ...(needs.card ? ['card' as const] : [])]; };
/**
 * Re-check a waiting profile after any edit (an email typed in, a card assigned): once it has what it was
 * waiting for and nothing else is wrong, it is complete. Other profiles are returned unchanged.
 */
export function settleWaiting(p: Profile): Profile {
  if (!p.waitingFor?.length) return p;
  const waitingFor = stillWaitingFor(p);
  if (p.status !== 'incomplete') return { ...p, waitingFor };
  const reasons = completionReasons({ ...p, waitingFor });
  return { ...p, waitingFor, status: reasons.length ? 'incomplete' : 'complete', incompleteReasons: reasons };
}

/** An explicit card choice rechecks current fields, rather than keeping stale missing-card errors.
 * Ordinary edits and deliberate Save as Incomplete actions retain their existing review workflow. */
export function recheckCardAssignment(before: Profile, assigned: Profile, cards: readonly CardReference[], peers: readonly Profile[] = []): Profile {
  const next = preserveAddressReview(before, { ...assigned, ...(assigned.waitingFor ? { waitingFor: stillWaitingFor(assigned) } : {}) });
  const reasons = [...new Set(profileSaveReasons(next, cards, before, peers))];
  return { ...next, status: reasons.length ? 'incomplete' : 'complete', incompleteReasons: reasons };
}
const MISSING_EMAIL = new Set(['Email address is missing.', 'A valid primary email is required.']);
export function completionReasons(p: Profile): string[] {
  const waiting = waitingNeeds(p);
  // A profile waiting for its email says so once, instead of listing every check a blank email fails.
  const reasons = validateProfile(p).issues.filter(i => i.severity === 'error' && !(waiting.email && MISSING_EMAIL.has(i.message))).map(i => i.message);
  if (waiting.email) reasons.unshift('Waiting for an email. Use Fill waiting profiles in the Incomplete tab.');
  if (waiting.card) reasons.unshift('Waiting for a card. Use Fill waiting profiles in the Incomplete tab.');
  if (p.generationError) reasons.push(p.generationError);
  if (p.shippingAddressType === 'apartment' && !formatAddress(p.shippingAddress1, p.shippingAddress2 || '').formattedAddress2 && !parseUsAddress({address1:p.shippingAddress1,address2:p.shippingAddress2 || ''}).secondary.length) reasons.push('Apartment mode needs your existing apartment identifier on either address line.');
  return reasons;
}

/** Read-only save checks shared by editors and the store. Never repair entered profile values. */
export function profileSaveReasons(p: Profile, cards: readonly CardReference[], before?: Profile, peers: readonly Profile[] = []): string[] {
  p=preserveAddressReview(before,p);
  const reasons = [...completionReasons(p), ...linkedCardIssues(p, cards), ...addressCardReuseIssues(p, peers, before)];
  const addressReview = manualAddressWarning(before, p);
  if (addressReview) reasons.push(addressReview);
  if (p.cardId) {
    const card = cards.find(card => card.id === p.cardId);
    if (!card) reasons.push('A selected payment method was removed. Assign another method or choose None.');
    else {
      reasons.push(...billingContactConflicts(p, card, before ?? p));
      reasons.push(...billingIdentityIssues(bindPaymentCard(p, card, false)).filter(issue => issue.severity === 'error' && !(waitingNeeds(p).email && MISSING_EMAIL.has(issue.message))).map(issue => issue.message));
    }
  }
  return [...new Set(reasons)];
}

/** An explicit Incomplete save keeps every error; completion always requires a clean validation result. */
export function prepareProfileSave(p: Profile, cards: readonly CardReference[], before?: Profile, peers: readonly Profile[] = []): { profile: Profile; errors: string[] } {
  p=preserveAddressReview(before,p);
  const reasons = profileSaveReasons(p, cards, before, peers);
  const incomplete = p.status === 'incomplete';
  const previous = new Set(before ? profileSaveReasons(before, cards, before) : []);
  return {
    profile: { ...p, ...(incomplete && addressCardReuseIssues(p, peers, before).length ? { addressCardAssignment: { ...p.addressCardAssignment!, reason: 'reuse' as const } } : {}), ...(p.waitingFor ? { waitingFor: stillWaitingFor(p) } : {}), status: incomplete ? 'incomplete' : 'complete', incompleteReasons: incomplete ? [...new Set([...(p.incompleteReasons ?? []).filter(reason => !previous.has(reason)), ...reasons])] : [] },
    errors: [...(incomplete ? addressReviewIssues(p).filter(r=>r.includes('metadata is invalid')) : reasons),...(p.notes!==undefined&&!validProfileNotes(p.notes)?['Profile notes are invalid. Keep at most 100 nonempty notes of up to 10,000 characters.']:[])]
  };
}
export function prepareGeneration(drafts: readonly Profile[], existing: readonly Profile[], groupId: string): Profile[] {
  // Retried source entries do not conflict with their own IDs; incomplete records are excluded.
  const draftIds = new Set(drafts.map(p => p.id));
  const index = new GroupDuplicateIndex(groupId, existing.filter(p => !draftIds.has(p.id)));
  return drafts.map(draft => {
    let p: Profile = { ...draft, groupId, status: 'complete', incompleteReasons: [] };
    const reasons: string[] = [];
    for (const field of p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS) {
      if (p.generationError) break;
      if (!index.conflicts(p, field) && !(field === 'address' && index.usedVariation(p))) continue;
      const result = autoFixField(p, field, index); p = result.profile;
      if (result.error) reasons.push(`${DUPLICATE_LABELS[field]}: ${result.error}`);
    }
    reasons.push(...completionReasons(p));
    if (reasons.length) p = { ...draft, groupId, status: 'incomplete', incompleteReasons: reasons };
    else { p = synchronizeGeneratedProfile(draft, p); index.add(p); }
    return p;
  });
}
export function assessPreview(drafts: readonly Profile[], existing: readonly Profile[], groupId: string): DuplicateReport {
  const ids = new Set(drafts.map(p => p.id));
  const report = checkGroupDuplicates([...existing.filter(p => !ids.has(p.id)), ...drafts.map(p => ({ ...p, groupId }))], groupId);
  return { exact: report.exact.filter(m => m.profileIds.some(id => ids.has(id))), equivalent: report.equivalent.filter(m => m.profileIds.some(id => ids.has(id))), possible:report.possible.filter(m=>m.profileIds.some(id=>ids.has(id))) };
}

/** Problems that make a draft unsafe to save. Repeated emails and names are warnings, not errors. */
export function draftCommitErrors(drafts: readonly Profile[], existing: readonly Profile[], groupId: string, cards: readonly CardReference[], before: readonly Profile[] = existing): string[] {
  const errors: string[] = [];
  const ids = new Set(drafts.map(p => p.id));
  const others = existing.filter(p => !ids.has(p.id));
  const groupOthers = others.filter(p => p.groupId === groupId);
  try { assertUniqueGeneratedAddresses(drafts.filter(p => p.status !== 'incomplete'), drafts.every(p => !!p.sourceAddressId) ? groupOthers : others, { allowConfirmedManualDuplicates: true }); } catch (e) { errors.push((e as Error).message); }
  if (ids.size !== drafts.length) errors.push('Draft profile identifiers must be unique.');
  const seenNames = new Set(groupOthers.map(p => p.profileName.trim().toLowerCase()));
  for (const p of drafts) {
    if (p.status !== 'incomplete') errors.push(...addressCardReuseIssues(p, [...groupOthers, ...drafts], existing.find(original => original.id === p.id)).map(reason => `${p.profileName || 'Unnamed profile'}: ${reason}`));
    errors.push(...prepareProfileSave(p, cards, before.find(original => original.id === p.id)).errors.map(reason => `${p.profileName || 'Unnamed profile'}: ${reason}`));
    const name = p.profileName.trim().toLowerCase();
    if (name && seenNames.has(name)) errors.push(`Profile name "${p.profileName}" is already used in this group. Rename the draft and try again.`);
    if (name) seenNames.add(name);
  }
  return [...new Set(errors)];
}

/**
 * Repeated emails, full names and surnames, keyed by draft ID. These are allowed: the
 * review shows them so the user can decide, but they never block saving.
 */
export function draftCommitWarnings(drafts: readonly Profile[], existing: readonly Profile[], groupId: string): Record<string, string[]> {
  const ids = new Set(drafts.map(p => p.id));
  const others = existing.filter(p => !ids.has(p.id));
  const warnings: Record<string, string[]> = {};
  const warn = (id: string, message: string) => { (warnings[id] ||= []).includes(message) || warnings[id].push(message); };
  const owners = (entries: readonly Profile[], key: (p: Profile) => string) => {
    const map = new Map<string, string[]>();
    for (const p of entries) { const k = key(p); if (k) map.set(k, [...(map.get(k) || []), p.profileName]); }
    return map;
  };
  const email = (p: Profile) => p.email.trim().toLowerCase();
  const full = (p: Profile) => fullName(p).toLowerCase();
  const surname = (p: Profile) => p.shippingLastName.trim().toLowerCase();
  // Only the destination group matters: the same email in another group (another site) is normal.
  const group = others.filter(p => p.groupId === groupId && p.status !== 'incomplete');
  const savedEmails = owners(group, email), savedNames = owners(group, full);
  const batchEmails = owners(drafts, email), batchNames = owners(drafts, full), batchSurnames = owners(drafts, surname);
  // Jigs of one saved address sharing its name is intentional, not a repeat worth flagging.
  const nameSources = new Map<string, Set<string | undefined>>();
  for (const p of drafts) { const n = full(p); if (n) nameSources.set(n, (nameSources.get(n) ?? new Set()).add(p.sourceAddressId)); }
  const list = (names: string[]) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
  for (const p of drafts) {
    const e = email(p), n = full(p), s = surname(p);
    if (e && savedEmails.has(e)) warn(p.id, `Email already used in this group (${list(savedEmails.get(e)!)}).`);
    if (e && batchEmails.get(e)!.length > 1) warn(p.id, `Email repeated in this batch (${list(batchEmails.get(e)!.filter(x => x !== p.profileName))}).`);
    if (n && savedNames.has(n)) warn(p.id, `Full name already in this group (${list(savedNames.get(n)!)}).`);
    if (n && batchNames.get(n)!.length > 1 && !(p.sourceAddressId && nameSources.get(n)!.size === 1)) warn(p.id, `Full name repeated in this batch.`);
    else if (s && p.syntheticFields?.includes('name') && batchSurnames.get(s)!.length > 1) warn(p.id, `Last name repeated in this batch.`);
  }
  return warnings;
}

export interface FillWaitingResult { profiles: Profile[]; emailsUsed: number; cardsUsed: number; completed: number; stillWaiting: number }
/**
 * Give a group's waiting profiles the supplied emails and cards, one each, in fill order. Emails go first to
 * profiles that only need an email, and cards to profiles that have one, so as many as possible become
 * complete. Returns only the changed profiles.
 */
export function fillWaitingProfiles(profiles: readonly Profile[], groupId: string, emails: readonly EmailAccount[], cards: readonly CardReference[], { shippingBilling = false } = {}): FillWaitingResult {
  const byOrder = (a: Profile, b: Profile) => (a.fillOrder ?? 0) - (b.fillOrder ?? 0);
  const waiting = profiles.filter(p => p.groupId === groupId && p.status === 'incomplete' && isWaiting(p));
  const changed = new Map<string, Profile>();
  const current = (p: Profile) => changed.get(p.id) ?? p;
  const emailQueue = [...emails];
  for (const p of [...waiting].sort((a, b) => Number(waitingNeeds(a).card) - Number(waitingNeeds(b).card) || byOrder(a, b))) {
    if (!emailQueue.length) break;
    if (!waitingNeeds(p).email) continue;
    const account = emailQueue.shift()!;
    changed.set(p.id, mergeProfileUpdates(p, { email: account.email, ...(account.password ? { password: account.password } : {}) }));
  }
  const cardQueue = [...cards];
  for (const p of waiting.map(current).sort((a, b) => Number(waitingNeeds(a).email) - Number(waitingNeeds(b).email) || byOrder(a, b))) {
    if (!cardQueue.length) break;
    if (!waitingNeeds(p).card) continue;
    const card = cardQueue.shift()!;
    // A card saved without billing uses the profile's own address only when asked to.
    changed.set(p.id, { ...bindPaymentCard(p, card, shippingBilling ? 'or-shipping' : true), paymentPurpose: card.isTest ? 'test' : 'real' });
  }
  const now = new Date().toISOString();
  const updated = [...changed.values()].map(p => ({ ...settleWaiting(p), updatedAt: now }));
  const after = new Map(updated.map(p => [p.id, p]));
  const stillWaiting = waiting.filter(p => isWaiting(after.get(p.id) ?? p)).length;
  return { profiles: updated, emailsUsed: emails.length - emailQueue.length, cardsUsed: cards.length - cardQueue.length, completed: updated.filter(p => p.status === 'complete').length, stillWaiting };
}

/** Choose automatically from unused candidates; changing case never adds capacity. */
export function randomizeDraftAddress(p: Profile, existing: readonly Profile[]): Profile {
  if (p.generationError || p.generationTier === 'fallback_overflow') return p;
  if (p.keepGeneratedResult || p.lockedFields?.includes('address')) return p;
  const pool = availableAddressVariations(p, existing);
  const selected = pool.find(a => addressVariationKey(a.address1,a.address2) !== addressVariationKey(p.shippingAddress1,p.shippingAddress2 || '') || (!!a.zip && a.zip !== p.shippingZip));
  if (!selected) return p;
  return applyAddressVariation(p, selected);
}

export function displayDuplicateValue(field: DuplicateField, value: string): string {
  if (field !== 'address') return value;
  try { return (JSON.parse(value) as string[]).filter(Boolean).join(', '); } catch { return value; }
}

export function fixDuplicateFields(profiles: readonly Profile[], groupId: string, jobs: readonly { id: string; field: DuplicateField }[], domain?: string) {
  const index = new GroupDuplicateIndex(groupId, profiles);
  const working = new Map(profiles.map(p => [p.id, p]));
  const attempted = new Set<string>(); const changedIds = new Set<string>(); const errors: string[] = []; let count = 0;
  for (const job of jobs) {
    const key = JSON.stringify([job.id, job.field]); if (attempted.has(key)) continue; attempted.add(key);
    const p = working.get(job.id); if (!p || p.groupId !== groupId || p.status === 'incomplete' || !index.conflicts(p, job.field)) continue;
    const result = autoFixField(p, job.field, index, Math.random, job.field === 'email' ? domain : undefined);
    if (result.error) { errors.push(`${p.profileName}: ${result.error}`); continue; }
    const synchronized=synchronizeGeneratedProfile(p,result.profile);
    count++; changedIds.add(p.id); index.remove(p); index.add(synchronized); working.set(p.id, synchronized);
  }
  return { profiles: profiles.map(p => working.get(p.id)!), changedIds, count, errors };
}
