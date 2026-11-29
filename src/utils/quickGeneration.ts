import { assertGenerationQuantity } from './generationLimits';
import { generateNames } from '../data/nameVariations';
import { areaCodeForState, syntheticPhone } from './phoneNumbers';
import type { Profile } from '../types';
import { generateRandomAddress, generateRandomEmail } from '../data/sampleData';
import { generateBulkProfiles, jigName } from './jigEngine';
import { AddressCapacityError, planAddressBatch, type AddressGenerationInput } from './propertyAddress';
import { bindPaymentCard, preserveCoreIdentity, assertBillingIdentity } from './profileIdentity';
import { completionReasons } from './profileWorkflow';

export interface QuickJigOptions { allowAdvanced?: boolean; random?: () => number; }

function quickJigAddressInput(p: Profile): AddressGenerationInput {
  return { address1: p.shippingAddress1, address2: p.shippingAddress2 || '', city: p.shippingCity, state: p.shippingState, zip: p.shippingZip, country: p.shippingCountry || 'US', addressType: p.shippingAddressType };
}

function checkRequest(quantity: number, groupId: string) {
  assertGenerationQuantity(quantity);
  if (!groupId) throw new Error('Choose a destination group.');
}

export function parseQuickEmails(value: string): string[] {
  return parseAccounts(value).map(account => account.email);
}

export interface EmailAccount { email: string; password?: string }
/**
 * One account per line as email or email:password; the password is everything after the first colon.
 * email,password also works when the second value is not an email; otherwise commas or semicolons
 * separate several emails on one line.
 */
export function parseAccounts(value: string): EmailAccount[] {
  return value.split(/\r?\n/).flatMap(line => {
    const colon = line.indexOf(':');
    if (colon < 0) {
      const parts = line.split(/[,;]+/).map(part => part.trim());
      if (parts.length === 2 && parts[0].includes('@') && parts[1] && !parts[1].includes('@')) return [{ email: parts[0], password: parts[1] }];
      return parts.map(email => ({ email }));
    }
    const password = line.slice(colon + 1).trim();
    return [{ email: line.slice(0, colon).trim(), ...(password ? { password } : {}) }];
  }).filter(account => account.email);
}
export const formatAccount = (account: EmailAccount) => account.password ? `${account.email}:${account.password}` : account.email;
export function validateQuickEmails(value: string): { emails: string[]; errors: string[] } {
  const emails = parseQuickEmails(value);
  const errors: string[] = [];
  if (!emails.length) errors.push('Paste at least one email, one per line.');
  if (emails.length > 50) errors.push('Paste no more than 50 emails.');
  errors.push(...emailListErrors(emails));
  return { emails, errors };
}

/** Syntax and duplicate checks for any list of emails, with no size limit. */
export function emailListErrors(emails: readonly string[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  emails.forEach((email, i) => {
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.startsWith('.') || email.includes('..')) errors.push(`Line ${i + 1}: invalid email address.`);
    const key = email.toLowerCase();
    if (seen.has(key)) errors.push(`Line ${i + 1}: duplicate email (case-insensitive).`);
    seen.add(key);
  });
  return errors;
}

/** Random recipients have their own synthetic identity and never inherit a saved payment. */
export function generateQuickRandom(quantity: number, groupId: string, existing: readonly Profile[] = [], random = Math.random): Profile[] {
  checkRequest(quantity, groupId);
  const now = new Date().toISOString();
  const rows: Profile[] = [];
  const address = () => {
    const a = generateRandomAddress(random);
    return { shippingAddress1: a.address1, shippingAddress2: a.address2 || '', shippingCity: a.city, shippingState: a.state, shippingZip: a.zip, shippingCountry: a.country };
  };
  const names = generateNames({mode:'random', gender:'mixed', firstName:'', lastName:'', sameInitial:false}, quantity, random);
  for (let i = 0; i < quantity; i++) {
    const {firstName: first, lastName: last} = names[i];
    const email = generateRandomEmail(first, last, random);
    // The phone's area code matches the address's state; retries only draw a new address on a clash.
    const home = address();
    let draws = 0;
    const base: Profile = {
      id: crypto.randomUUID(), profileName: `RANDOM-${String(i + 1).padStart(3, '0')}`, groupId, onlyOneCheckout: true,
      email, accountEmail: email, shippingFirstName: first, shippingLastName: last, shippingName: `${first} ${last}`,
      shippingPhone: syntheticPhone(i, areaCodeForState(home.shippingState, random)), ...home, billingSameAsShipping: true,
      uniqueFields: ['email', 'name'], unverifiedFields: ['email', 'phone', 'address'], createdAt: now, updatedAt: now
    };
    const [row] = generateBulkProfiles(base, 1, { mode: 'forced', existingProfiles: [...existing, ...rows], generateFallback: () => draws++ ? address() : home });
    rows.push({ ...row, generationIndex: i });
  }
  return rows;
}

/** Each supplied mailbox is an explicit primary identity; shipping jigs preserve that payer.
 *  Runs on the shared address planner, so it works for houses and apartments alike:
 *  it raises AddressCapacityError when standard options run out, unless Advanced is allowed. */
export function generateQuickJig(baseProfile: Profile, emails: string[], quantity: number, existing: readonly Profile[] = [], options: QuickJigOptions = {}): Profile[] {
  checkRequest(quantity, baseProfile.groupId);
  if (emails.length < quantity) throw new Error(`Add ${quantity} emails (one per profile). You supplied ${emails.length}.`);
  const chosen = emails.slice(0, quantity);
  if (chosen.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new Error('Correct the invalid email addresses before generating.');
  if (new Set(chosen.map(email => email.toLowerCase())).size !== chosen.length) throw new Error('Use a different email for each profile.');
  const base = bindPaymentCard({
    ...baseProfile, id: crypto.randomUUID(), coreIdentity: undefined, jiggedVariables: undefined,
    email: chosen[0], accountEmail: chosen[0], generationError: undefined, generationTier: undefined,
    status: 'complete', incompleteReasons: [], uniqueFields: ['address'], lockedFields: ['name', 'email', 'phone'],
    baseAddress: { address1: baseProfile.shippingAddress1, address2: baseProfile.shippingAddress2 || '' }
  });
  assertBillingIdentity(base);
  const errors = completionReasons(base);
  if (errors.length) throw new Error(errors.join(' '));
  const plan = planAddressBatch(quickJigAddressInput(base), quantity, existing, !!options.allowAdvanced, options.random ?? Math.random);
  if (plan.remaining) {
    if (options.allowAdvanced) throw new Error(`Advanced address options exhausted: only ${plan.variants.length} of ${quantity} unique variations are available for this address. Reduce the quantity.`);
    throw new AddressCapacityError(quantity, plan.standardAvailable);
  }
  const now = new Date().toISOString();
  return plan.variants.map((a, i) => {
    const name = jigName(base.shippingFirstName, base.shippingLastName, i);
    let p: Profile = {
      ...base, id: `${base.id}-jig-${i}`, generationIndex: i, generationTier: 'base_jig', fallbackPermitted: false,
      shippingAddress1: a.address1, shippingAddress2: a.address2, syntheticAddressDescriptor: !!a.synthetic, addressVarianceRequired: true,
      addressJigTier: a.tier, addressJigDescription: a.description, addressJigMode: a.mode, addressJigBand: a.band, addressJigSlot: a.slot,
      addressJigSourceKey: a.sourceKey, addressJigPropertyType: a.propertyType, addressJigUnitId: a.unitId,
      addressAdvancedConfirmed: a.mode === 'advanced' ? true : undefined,
      shippingFirstName: name.firstName, shippingLastName: name.lastName, shippingName: name.fullName,
      email: chosen[i], accountEmail: chosen[i], profileName: `JIG-${String(i + 1).padStart(3, '0')}`, createdAt: now, updatedAt: now
    };
    if (a.synthetic || a.mode === 'advanced') p.unverifiedFields = [...new Set([...(p.unverifiedFields ?? []), 'address' as const])];
    p = preserveCoreIdentity(p, { ...base.coreIdentity!, email: chosen[i] });
    const reasons = completionReasons(p);
    return reasons.length ? { ...p, status: 'incomplete', incompleteReasons: reasons } : { ...p, status: 'complete', incompleteReasons: [] };
  });
}
