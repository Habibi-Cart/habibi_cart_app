import { componentAddressFormats } from './componentAddressGeneration';
import { assertGenerationQuantity } from './generationLimits';
import { normalizeName } from './nameNormalizer';
import type { FallbackMode, Profile } from '../types';
import { addressVariationKey, type AddressJig } from './addressVariations';
import { billingIdentityIssues, preserveCoreIdentity } from './profileIdentity';
import { firstNameVariants, lastNameVariants, type NameJigMode } from '../data/nameVariations';
import { cleanDomainName, generateHandle } from './batchProfileGenerator';
import { seededRandom } from './generationInputs';
export * from './addressVariations';
export type { NameJigMode } from '../data/nameVariations';
const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
const safeIndex = (index: number) => Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;

/** Pick a form other than the original, deterministically by index or at random. */
function pickVariant(forms: readonly string[], original: string, index?: number): string {
  const base = normalizeName(original) || clean(original);
  const choices = [...new Set(forms.map(clean))].filter((v) => v && v.toLowerCase() !== base.toLowerCase());
  if (!choices.length) return base;
  return choices[index === undefined ? Math.floor(Math.random() * choices.length) : safeIndex(index) % choices.length];
}

export function jigFirstName(value: string, index?: number, mode: NameJigMode = 'family'): string {
  const base = normalizeName(value);
  return base ? pickVariant(firstNameVariants(base, mode), base, index) : '';
}
export function jigLastName(value: string, index?: number): string {
  const base = normalizeName(value);
  return base ? pickVariant(lastNameVariants(base), base, index) : '';
}
export function jigName(
  firstName: string,
  lastName: string,
  index?: number,
  mode: NameJigMode = 'family'
): { firstName: string; lastName: string; fullName: string } {
  const first = jigFirstName(firstName, index, mode);
  const last = jigLastName(
    lastName,
    index === undefined ? undefined : index + 1
  );
  return {
    firstName: first,
    lastName: last,
    fullName: [first, last].filter(Boolean).join(' ')
  };
}

const GMAIL_TAG_WORDS = ['mail', 'shop', 'box', 'post', 'home', 'desk', 'hub', 'note', 'life', 'acct'] as const;
const GENERATED_GMAIL_TAG_RE = new RegExp(`(?:^|\\.)(?:bah|${GMAIL_TAG_WORDS.join('|')})\\d+$`, 'i');

/** Number of dot-insertion aliases available for a Gmail local part before a +tag is needed. */
export function gmailDotCapacity(email: string): number {
  const match = email.trim().match(/^([^\s@]+)@([^\s@]+\.[^\s@]+)$/);
  if (!match) return 0;
  const [, local, domain] = match;
  if (!['gmail.com', 'googlemail.com'].includes(domain.toLowerCase())) return 0;
  const base = local.split('+')[0].replace(/\./g, '');
  if (!/^[a-z0-9]+$/i.test(base) || base.length < 2) return 0;
  const gaps = Math.min(base.length - 1, 20);
  return 2 ** gaps - 1;
}

/** Personal Gmail aliases retain their mailbox; other providers are left alone. */
export function jigEmail(email: string, index = 0): string {
  const match = email.trim().match(/^([^\s@]+)@([^\s@]+\.[^\s@]+)$/);
  if (!match) return email;
  const [, local, domain] = match;
  if (!['gmail.com', 'googlemail.com'].includes(domain.toLowerCase()))
    return email;
  const [username, ...tags] = local.split('+');
  const base = username.replace(/\./g, '');
  if (!/^[a-z0-9]+$/i.test(base)) return email;
  const tag = tags.join('+').replace(GENERATED_GMAIL_TAG_RE, '');
  const sequence = safeIndex(index);
  const gaps = Math.min(Math.max(base.length - 1, 0), 20);
  const patterns = 2 ** gaps - 1;
  const makeDotted = (mask: number) =>
    [...base]
      .map((letter, position) => letter + (position < gaps && mask & (2 ** position) ? '.' : ''))
      .join('');
  let mask = sequence + 1;
  if (mask <= patterns) {
    let candidate = `${makeDotted(mask)}${tag ? '+' + tag : ''}@${domain}`;
    if (candidate === email && mask + 1 <= patterns) {
      mask += 1;
      candidate = `${makeDotted(mask)}${tag ? '+' + tag : ''}@${domain}`;
    }
    if (candidate !== email) return candidate;
  }
  const tagWord = GMAIL_TAG_WORDS[sequence % GMAIL_TAG_WORDS.length];
  return `${base}+${tag ? tag + '.' : ''}${tagWord}${sequence + 1}@${domain}`;
}

/** Generate a realistic, non-repeating catch-all email for a custom domain. */
export function jigCatchAllEmail(
  domain: string,
  firstName = '',
  lastName = '',
  index?: number,
  random: () => number = Math.random
): string {
  const cleanDomain = cleanDomainName(domain);
  if (!cleanDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleanDomain)) return '';
  const rng = index !== undefined && Number.isFinite(index)
    ? seededRandom((((safeIndex(index) + 1) * 2654435761) ^ cleanDomain.length * 40503) >>> 0)
    : random;
  const handle = generateHandle(firstName || 'alex', lastName || 'smith', rng);
  return `${handle}@${cleanDomain}`;
}

/** Change presentation, never the actual phone number or extension. */
export function jigPhone(phone: string, index = 0): string {
  const match = phone
    .trim()
    .match(/^([+\d\s().-]+?)(\s*(?:ext\.?|x)\s*\d+)?$/i);
  if (!match) return phone;
  const digits = match[1].replace(/\D/g, '');
  const country = digits.length === 11 && digits.startsWith('1') ? '1 ' : '';
  const national = country ? digits.slice(1) : digits;
  if (national.length !== 10) return phone;
  const a = national.slice(0, 3),
    b = national.slice(3, 6),
    c = national.slice(6);
  const forms = [
    `${country}${a}-${b}-${c}`,
    `${country}(${a}) ${b}-${c}`,
    `${country}${a} ${b} ${c}`,
    `${country}${a}.${b}.${c}`
  ]
    .map((value) => value + (match[2] || ''))
    .filter((value) => value !== phone);
  return forms[safeIndex(index) % forms.length];
}

export const DEFAULT_SMART_VARIATION_LIMIT = 250;
export interface FallbackConfig {
  mode?: FallbackMode;
  maxSmartVariations?: number;
  existingProfiles?: readonly Profile[];
  /** Explicit secondary routes may carry their own real payer/payment identity. */
  secondaryProfiles?: readonly Profile[];
  preserveDestination?: boolean;
  generateFallback?: (overflowIndex: number, base: Profile) => Partial<Profile>;
}
export const generationAddressKey = (p: Profile) => JSON.stringify([
  addressVariationKey(p.shippingAddress1, p.shippingAddress2 || ''), p.shippingCity,
  p.shippingState, p.shippingZip, p.shippingCountry || 'US'
].map(value => clean(value).toLowerCase()));

export function getWaterfallAddressPool(base: Profile): AddressJig[] {
  return componentAddressFormats({address1:base.shippingAddress1,address2:base.shippingAddress2 || '',city:base.shippingCity,state:base.shippingState,zip:base.shippingZip,country:base.shippingCountry}, {
    addressType:base.shippingAddressType,allowSyntheticDescriptors:base.allowSyntheticDescriptors,...base.addressJigOptions
  }).candidates;
}

export function getSmartAddressVariations(base: Profile, limit = base.smartVariationLimit ?? DEFAULT_SMART_VARIATION_LIMIT, existing: readonly Profile[] = []) {
  const pool = getWaterfallAddressPool(base);
  const zip = base.shippingZip;
  const smart: Array<AddressJig & { zip: string }> = [];
  for (const tier of ['street', 'secondary'] as const) for (const a of pool.filter(a => a.tier === tier)) smart.push({ ...a, zip });
  const used = new Set(existing.map(generationAddressKey));
  return smart.filter(a => !used.has(generationAddressKey({ ...base, shippingAddress1: a.address1, shippingAddress2: a.address2, shippingZip: a.zip }))).slice(0, limit);
}

/** Pure, finite, and repeatable: the same original and index produce the same row. */
export function generateBulkProfiles(baseProfile: Profile, requestedCount: number, fallbackConfig: FallbackConfig = {}): Profile[] {
  assertGenerationQuantity(requestedCount, true);
  const mode = fallbackConfig.mode ?? 'disabled';
  if (!['disabled', 'overflow', 'forced'].includes(mode)) throw new Error('Invalid fallback mode.');
  const limit = fallbackConfig.maxSmartVariations ?? baseProfile.smartVariationLimit ?? DEFAULT_SMART_VARIATION_LIMIT;
  if (!Number.isInteger(limit) || limit < 0 || limit > 10000) throw new Error('Smart variation limit must be a whole number from 0 to 10,000.');
  const base = preserveCoreIdentity(baseProfile);
  const pool = fallbackConfig.preserveDestination ? [] : getWaterfallAddressPool(base);
  const original = base.baseAddress ?? { address1: base.shippingAddress1, address2: base.shippingAddress2 || '' };
  const seen = new Set((fallbackConfig.existingProfiles ?? []).filter(p => p.groupId === base.groupId && p.status !== 'incomplete').map(generationAddressKey));
  const available = fallbackConfig.preserveDestination ? [] : getSmartAddressVariations(base, limit, fallbackConfig.existingProfiles);
  const additional = pool.filter(a => a.tier === 'additional');
  const results: Profile[] = [];
  let smartCursor = 0, additionalCursor = 0, routeCursor = 0, overflowIndex = 0;
  for (let i = 0; i < requestedCount; i++) {
    let p: Profile = { ...base, id: `${base.id}-generated-${i}`, generationIndex: i, smartVariationLimit: limit, generationTier: 'base_jig', fallbackPermitted: mode !== 'disabled', generationError: undefined, fallbackReason: undefined, baseAddress: { ...original }, status: 'complete', incompleteReasons: [] };
    const selected = fallbackConfig.preserveDestination ? { address1: base.shippingAddress1, address2: base.shippingAddress2 || '', zip: base.shippingZip, tier: base.addressJigTier || 'street' as const, family: 'destination', synthetic: !!base.syntheticAddressDescriptor, description: base.addressJigDescription || 'Actual destination preserved; shared addresses are reported in review.' } : mode !== 'forced' ? available[smartCursor++] : undefined;
    if (selected) {
      const a = selected;
      p = { ...p, email: base.coreIdentity!.email, shippingPhone: base.shippingPhone, shippingAddress1: a.address1, shippingAddress2: a.address2, shippingZip: selected.zip, syntheticAddressDescriptor: base.syntheticAddressDescriptor || !!a.synthetic, addressVarianceRequired: fallbackConfig.preserveDestination ? base.addressVarianceRequired : true, addressJigDescription: a.description, addressJigTier: a.tier };
      if (!fallbackConfig.preserveDestination) {
        const jig = a as AddressJig;
        p = {...p,addressJigMode:jig.mode,addressJigBand:jig.band,addressJigSlot:jig.slot,addressJigSourceKey:jig.sourceKey,addressJigPropertyType:jig.propertyType,addressJigUnitId:jig.unitId,addressAdvancedConfirmed:undefined};
      }
      if (a.synthetic) p.unverifiedFields = [...new Set([...(p.unverifiedFields ?? []), 'address' as const])];
    } else if (mode === 'disabled' || mode === 'overflow') {
      p = { ...p, status: 'incomplete', generationError: 'Valid address formatting options are exhausted. Reduce the count or supply another actual destination.' };
      p.incompleteReasons = [p.generationError!];
    } else {
      p = { ...p, generationTier: 'fallback_overflow', fallbackReason: mode === 'forced' ? 'forced' : 'smart_exhausted' };
      let fallback: Profile | undefined;
      while (!fallback && additionalCursor < additional.length) {
        const a = additional[additionalCursor++];
        const candidate = { ...p, shippingAddress1: a.address1, shippingAddress2: a.address2, addressJigTier: a.tier, addressJigDescription: a.description };
        if (!seen.has(generationAddressKey(candidate))) fallback = candidate;
      }
      while (!fallback && routeCursor < (fallbackConfig.secondaryProfiles?.length ?? 0)) {
        const route = fallbackConfig.secondaryProfiles![routeCursor++];
        const candidate = { ...p, ...preserveCoreIdentity(route), baseAddress: route.baseAddress ?? { address1: route.shippingAddress1, address2: route.shippingAddress2 || '' }, id: p.id, groupId: p.groupId, generationTier: p.generationTier, generationIndex: i, fallbackPermitted: true, fallbackReason: p.fallbackReason, generationError: undefined, status: 'complete' as const, incompleteReasons: [] };
        if (!seen.has(generationAddressKey(candidate))) fallback = candidate;
      }
      // A callback/pool may be finite or return duplicates. Never loop indefinitely.
      for (let attempt = 0; !fallback && attempt < 64; attempt++) {
        const n = overflowIndex++;
        const generated = fallbackConfig.generateFallback?.(n, structuredClone(base));
        if (!generated) break;
        const candidate = preserveCoreIdentity({ ...p, ...generated, id: p.id, groupId: p.groupId, generationTier: p.generationTier, generationIndex: i, fallbackPermitted: true, fallbackReason: p.fallbackReason, generationError: undefined, status: 'complete', incompleteReasons: [], addressJigTier: 'additional', addressJigDescription: 'Fallback / Random Mode' }, base.coreIdentity);
        if (candidate.shippingAddress1.trim() && !seen.has(generationAddressKey(candidate))) fallback = candidate;
      }
      p = fallback ?? { ...p, status: 'incomplete', generationError: 'No unique fallback route was found within 64 attempts.' };
      p.unverifiedFields = [...new Set([...(p.unverifiedFields ?? []), 'address' as const])];
    }
    p = preserveCoreIdentity(p, p.coreIdentity);
    if (p.billingSameAsShipping) for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) p[`billing${field}`] = p[`shipping${field}`];
    // A profile still waiting for its email keeps its numbered name until the email arrives.
    if (p.matchProfileNameToEmail && p.email) p.profileName = p.email;
    else if (p.matchProfileNameToFullName) p.profileName = [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ').trim() || p.profileName;
    const reasons = [...(p.generationError ? [p.generationError] : []), ...billingIdentityIssues(p).filter(issue => issue.severity === 'error').map(issue => issue.message)];
    if (reasons.length) p = { ...p, status: 'incomplete', incompleteReasons: reasons };
    if (p.status !== 'incomplete') seen.add(generationAddressKey(p));
    results.push(structuredClone(p));
  }
  return results;
}
