import type { AddressJigOptions, CardReference, Group, Profile } from '../types';
import { emailListErrors, generateQuickRandom, parseAccounts, parseQuickEmails, validateQuickEmails, type EmailAccount } from './quickGeneration';
import { generateBulkProfiles, jigCatchAllEmail } from './jigEngine';
import { cleanDomainName } from './batchProfileGenerator';
import { generateNames} from '../data/nameVariations';
import { assertGenerationQuantity, MAX_ADDRESS_JIG_PROFILES, MAX_GENERATION_QUANTITY } from './generationLimits';
import { addressJigErrors, addressJigNames, planSavedAddressJigs, savedAddressInput, shareOut, type AddressJigPlan, type AddressJigSettings, type ShortageChoice } from './addressJigBatch';
import { formatAddress } from './addressFormatter';
import { shippingErrors, type ShippingFields } from './shippingValidation';
import { areaCodeForState, formatPhoneInput, normalizePhone, northAmericanPhoneDigits, phoneAreaCode, randomPhoneInArea, syntheticPhone } from './phoneNumbers';
import type { AddressJig } from './addressVariations';
import { seededRandom } from './generationInputs';
import { AddressCapacityError, assertUniqueGeneratedAddresses, shippingVariantKey, parsePropertyAddress, planAddressBatch, type AddressBatchPlan } from './propertyAddress';
import { bindPaymentCard, captureCoreIdentity, preserveCoreIdentity, unlinkVaultCard } from './profileIdentity';
import { completionReasons, draftCommitErrors, randomizeDraftAddress } from './profileWorkflow';
import { planAddressCardAssignments, savedAddressCardIds } from './addressCardAssignments';
import { applyNameControls, emptyNameControls, nameControlErrors, assertNameListCapacity, hasNameControls, isValidNameComponent } from './nameControls';
import {componentNameSummary,effectiveNameControl,hasComponentNameSettings,nameMethod,nameReference,planCreationNames,sourceNameComponent,type CreationNameSettings} from './creationNameSettings';

export interface ProfileCreationConfiguration {
  groupId: string;
  method: 'random' | 'custom';
  quantity: number;
  /** 'group' numbers after the group name, 'email' copies each email, 'custom' numbers after the given text. */
  naming: ProfileNaming;
  /** 'saved' takes the first unused emails from a Saved Library list; 'catchall' generates realistic handles on a custom domain. */
  email: { mode: 'random' | 'catchall' | 'paste' | 'saved'; text: string; listId?: string; catchAllDomain?: string };
  // The wizard opts into literal Keep; existing API callers retain their legacy contract.
  names: CreationNameSettings;
  /** phoneMode 'jig' keeps the typed phone's area code and randomizes the rest for each profile. 'saved' jigs Saved Library addresses (addressJigs). */
  shipping: ShippingFields & { mode: 'random' | 'custom' | 'saved'; phoneMode?: 'keep' | 'jig'; addressJigOptions?: AddressJigOptions };
  /** Shipping mode 'saved': the saved addresses to jig and how many jigs each. */
  addressJigs?: AddressJigSettings;
  /** Shipping mode 'saved' with fewer supplied emails or cards than profiles. */
  shortage?: { emails: ShortageChoice; cards: ShortageChoice };
  /** Saved cards rotate across the batch (card i % n); 'add' uses one newly entered card that may not be in Card Vault. */
  payment: { mode: 'later' | 'saved' | 'add' | 'address'; cardIds: string[]; purpose: 'test' | 'real'; authorized: boolean; newCard?: CardReference };
  /**
   * 'card' uses the billing saved with each assigned card; with shippingFallback, a card saved without billing uses
   * the profile's own address instead. 'shipping' with cards uses each profile's address under the cardholder's name.
   */
  billing: ShippingFields & { mode: 'shipping' | 'custom' | 'card'; firstName: string; lastName: string; shippingFallback?: boolean };
}
export interface ProfileNaming { mode: 'group' | 'email' | 'fullName' | 'custom'; text: string }
/** Cards the batch will use, in rotation order. */
export function paymentCards(config: ProfileCreationConfiguration, cards: readonly CardReference[]): CardReference[] {
  if (config.payment.mode === 'add') return config.payment.newCard ? [config.payment.newCard] : [];
  if (config.payment.mode === 'address') return cards.filter(c => config.addressJigs?.addresses.some(a => savedAddressCardIds(a.cardAssignment).includes(c.id)));
  if (config.payment.mode !== 'saved') return [];
  return config.payment.cardIds.map(id => cards.find(c => c.id === id)).filter((c): c is CardReference => !!c);
}
const emptyShipping: ShippingFields = { address1: '', address2: '', city: '', state: '', zip: '', country: 'US', phone: '', addressType: 'auto' };
export const createProfileConfiguration = (groupId: string): ProfileCreationConfiguration => ({
  groupId, method: 'random', quantity: 1, naming: { mode: 'group', text: '' }, email: { mode: 'random', text: '' },
  names: { mode: 'random', gender: 'mixed', firstName: '', lastName: '', sameInitial: false },
  shipping: { ...emptyShipping, mode: 'random' },
  payment: { mode: 'later', cardIds: [], purpose: 'test', authorized: false },
  billing: { ...emptyShipping, mode: 'shipping', firstName: '', lastName: '' }
});
/** Jigging several saved addresses; the profile count comes from the addresses, not the emails. */
export const isAddressJigBatch = (config: ProfileCreationConfiguration): boolean => config.shipping.mode === 'saved' && !!config.addressJigs;
export function createAddressJigConfiguration(groupId: string, seed: number): ProfileCreationConfiguration {
  const base = createProfileConfiguration(groupId);
  return { ...base, method: 'custom', quantity: 0, shipping: { ...base.shipping, mode: 'saved' },
    addressJigs: { addresses: [], perAddress: 3, allowAdvanced: true, names: 'same', phone: 'keep', seed }, shortage: { emails: 'wait', cards: 'wait' } };
}
/** Explicit wizard choices; legacy callers retain their original Keep/generator contract. */
export function withWizardNameControls(config: ProfileCreationConfiguration, componentMethods = false): ProfileCreationConfiguration {
  const components = emptyNameControls();
  if (!isAddressJigBatch(config)) components.firstName.mode = components.lastName.mode = 'generate';
  if (componentMethods) {
    for (const key of ['firstName', 'lastName'] as const) components[key].generationMethod = config.names.mode;
    components.firstName.sameInitial = true;
  }
  return { ...config, names: { ...config.names, independent: true, components } };
}

export function creationNameSummary(names: ProfileCreationConfiguration['names']): string {
  return (['firstName', 'lastName'] as const).map(key => {
    const behavior = componentNameSummary(names,key);
    return `${key === 'firstName' ? 'First' : 'Last'} name: ${behavior}`;
  }).join('; ');
}

/** Translate wizard choices at the existing generation boundary. */
function resolvedCreationNames(config: ProfileCreationConfiguration, rows: AddressJigPlan['rows'] | undefined, random: () => number, existingNames: readonly string[]) {
  const names = config.names, controls = names.components!;
  const quantity = rows?.length ?? config.quantity;
  if(rows||hasComponentNameSettings(names)){
    const plan=planCreationNames(names,quantity,rows,random,existingNames);
    if(plan.errors.length||((!rows||!names.allowPartial||!plan.rows.length)&&plan.limitations.length))throw new Error([...plan.errors,...plan.limitations].join(' '));
    return plan.rows;
  }
  assertNameListCapacity(controls, quantity);
  const generates = (['firstName', 'lastName'] as const).filter(key => controls[key].mode === 'generate');
  const bases = Array.from({ length: quantity }, () => ({ firstName: names.firstName.trim(), lastName: names.lastName.trim(), generated: generates.length > 0 }));
  if (generates.length) {
    // The legacy generator treats Keep as Generate. Translate only at this boundary.
    const legacy = emptyNameControls();
    for (const key of ['firstName', 'lastName'] as const) if (!generates.includes(key)) legacy[key] = { mode: 'set', value: '', list: '' };
    const options = { ...names, components: generates.length === 2 ? undefined : legacy };
    const generated: Array<{ firstName: string; lastName: string }> = [];
    while (generated.length < quantity) {
      const size = quantity;
      if (!size) throw new Error('No names are available for these name settings.');
      generated.push(...generateNames(options, size, random, [...existingNames, ...generated.map(n => `${n.firstName} ${n.lastName}`)]));
    }
    bases.forEach((base, i) => { for (const key of generates) base[key] = generated[i][key]; });
  }
  return applyNameControls(bases, controls);
}

export type ConfigurationPatch = { [K in keyof ProfileCreationConfiguration]-?: { section: K; value: ProfileCreationConfiguration[K] } }[keyof ProfileCreationConfiguration];
export function updateConfiguration(config: ProfileCreationConfiguration, patch: ConfigurationPatch): ProfileCreationConfiguration {
  const next = { ...config, [patch.section]: patch.value } as ProfileCreationConfiguration;
  if (patch.section === 'email' && patch.value.mode === 'paste' && !isAddressJigBatch(next)) next.quantity = validateQuickEmails(patch.value.text).emails.length;
  return next;
}
export function nextProfileNames(group: Group, existing: readonly Profile[], quantity: number): string[] {
  return numberedProfileNames(group.name, group.id, existing, quantity);
}
/** Base + number, optionally separated by a space, dash or underscore (Target16, Group-05). */
const numberedName = (base: string) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([\\s_-]*)(\\d+)$`, 'i');
/**
 * Base1, Base2, ... continuing after the highest number already used with this base in the group.
 * The highest name's separator and zero padding are kept, so after Group-05 comes Group-06.
 */
export function numberedProfileNames(base: string, groupId: string, existing: readonly Profile[], quantity: number): string[] {
  const expression = numberedName(base);
  const used = new Set(existing.filter(p => p.groupId === groupId).map(p => p.profileName.trim().toLowerCase()));
  let highest = 0, separator = '', width = 0;
  for (const p of existing.filter(p => p.groupId === groupId)) {
    const match = p.profileName.trim().match(expression);
    if (!match || Number(match[2]) < highest) continue;
    highest = Number(match[2]); separator = match[1]; width = match[2].startsWith('0') ? match[2].length : 0;
  }
  if (!Number.isSafeInteger(highest + quantity)) throw new Error('Profile numbering is exhausted. Rename the group or existing numbered profiles.');
  return Array.from({ length: quantity }, () => {
    let name: string;
    do { name = `${base}${separator}${String(++highest).padStart(width, '0')}`; } while (used.has(name.toLowerCase()));
    used.add(name.toLowerCase()); return name;
  });
}
/** Whether a profile name is the group name plus a number. */
export const followsGroupNumbering = (name: string, group: Group) => numberedName(group.name).test(name.trim());
/** For editing one profile: keep its name when it already follows the group numbering, otherwise the next free number. */
export function groupProfileName(group: Group, profile: Pick<Profile, 'id' | 'groupId' | 'profileName'>, existing: readonly Profile[]): string {
  if (profile.groupId === group.id && followsGroupNumbering(profile.profileName, group)) return profile.profileName.trim();
  return numberedProfileNames(group.name, group.id, existing.filter(p => p.id !== profile.id), 1)[0];
}
/** Final profile names for a batch; email and full-name names get -2, -3 when already used in the group. */
export function batchProfileNames(naming: ProfileNaming, group: Group, existing: readonly Profile[], emails: readonly string[], fullNames: readonly string[] = []): string[] {
  if (naming.mode === 'custom') return numberedProfileNames(naming.text.trim(), group.id, existing, emails.length);
  if (naming.mode === 'group') return nextProfileNames(group, existing, emails.length);
  const used = new Set(existing.filter(p => p.groupId === group.id).map(p => p.profileName.trim().toLowerCase()));
  // A profile still waiting for its email is numbered after the group until the email arrives.
  const waiting = naming.mode === 'email' ? nextProfileNames(group, existing, emails.filter(email => !email).length) : [];
  return (naming.mode === 'email' ? emails : fullNames).map(value => {
    if (!value && naming.mode === 'email') return waiting.shift()!;
    let name = value, n = 1;
    while (used.has(name.toLowerCase())) name = `${value}-${++n}`;
    used.add(name.toLowerCase()); return name;
  });
}
/** Example names shown while choosing a naming option. */
export function profileNamePreview(naming: ProfileNaming, group: Group | undefined, existing: readonly Profile[], count = 3): string[] {
  if (!group || naming.mode === 'email' || naming.mode === 'fullName') return [];
  if (naming.mode === 'custom' && !naming.text.trim()) return [];
  try { return numberedProfileNames(naming.mode === 'custom' ? naming.text.trim() : group.name, group.id, existing, count); } catch { return []; }
}
export function configurationErrors(config: ProfileCreationConfiguration, groups: readonly Group[], cards: readonly CardReference[], existing: readonly Profile[], step?: number): string[] {
  const errors: string[] = [];
  const checks = (n: number) => step === undefined || step === n;
  // Address jigs: fewer emails than profiles is handled by the shortage choice, not an error.
  const jigBatch = isAddressJigBatch(config);
  if (checks(0) || checks(1)) {
    if (jigBatch) { if (!Number.isInteger(config.quantity) || config.quantity < 1 || config.quantity > MAX_ADDRESS_JIG_PROFILES) errors.push(`Go back to Addresses and choose saved addresses and a valid requested quantity (up to ${MAX_ADDRESS_JIG_PROFILES} profiles).`); }
    else try { assertGenerationQuantity(config.quantity); } catch (e) { errors.push((e as Error).message); }
  }
  if (checks(0) && !groups.some(g => g.id === config.groupId)) errors.push('Choose an existing destination group.');
  if (checks(0) && config.naming?.mode === 'custom' && !config.naming.text.trim()) errors.push('Enter the text to start each profile name with.');
  if (checks(1) && config.email.mode === 'catchall') {
    const cleanDomain = cleanDomainName(config.email.catchAllDomain || '');
    if (!cleanDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleanDomain)) {
      errors.push('Enter a valid catch-all domain, such as yourdomain.com.');
    }
  }
  if (checks(1) && config.email.mode === 'paste') {
    if (jigBatch) { const emails = parseQuickEmails(config.email.text); errors.push(...(emails.length ? [] : ['Paste at least one email, one per line.']), ...emailListErrors(emails)); }
    else {
      const result = validateQuickEmails(config.email.text); errors.push(...result.errors);
      if (result.emails.length !== config.quantity) errors.push('The email list changed. Review the recalculated quantity.');
    }
  }
  if (checks(1) && config.email.mode === 'saved') {
    const emails = parseQuickEmails(config.email.text);
    if (!config.email.listId) errors.push('Choose a saved email list.');
    else if (!emails.length) errors.push('Every email in this list is already used in this group. Add more emails to the list or choose another one.');
    else {
      if (emails.length < config.quantity && !jigBatch) errors.push(`Only ${emails.length} unused email${emails.length === 1 ? '' : 's'} left in this list for this group. Lower the quantity or add more emails.`);
      errors.push(...(jigBatch ? emailListErrors(emails) : validateQuickEmails(config.email.text).errors));
    }
  }
  if (checks(2)&&!(jigBatch&&config.names.independent)) try { assertNameListCapacity(config.names.components, config.quantity); } catch (e) { errors.push((e as Error).message); }
  const generatedNames = !jigBatch || config.addressJigs!.names === 'generate';
  if (checks(2) && config.names.independent) {
    if(!jigBatch)errors.push(...nameControlErrors(config.names.components, config.quantity));
    if (!jigBatch) for (const key of ['firstName', 'lastName'] as const) { const control=effectiveNameControl(config.names,key); if(control.mode==='generate'&&nameMethod(config.names,control)==='smart'&&!isValidNameComponent(nameReference(config.names,key)))errors.push(`Enter a reference ${key === 'firstName' ? 'first' : 'last'} name for Smart generation.`); }
    if (config.quantity > 0 && (jigBatch || config.quantity <= 50)) try { const groupExisting = existing.filter(p => p.groupId === config.groupId); resolvedCreationNames(config, jigBatch ? planSavedAddressJigs(config.addressJigs!, groupExisting).rows : undefined, () => 0.5, groupExisting.map(p => p.shippingName)); } catch (e) { errors.push((e as Error).message); }
  } else if (checks(2) && generatedNames) {
    if (config.names.mode === 'smart' && (['firstName', 'lastName'] as const).some(key => (!config.names.components || config.names.components[key].mode === 'keep') && !isValidNameComponent(config.names[key]))) errors.push('Enter a reference name using letters for each kept component.');
    if (!jigBatch && config.quantity > 0 && config.quantity <= 50) try { generateNames(config.names, config.quantity, () => 0.5, existing.filter(p => p.groupId === config.groupId).map(p => p.shippingName)); } catch (e) { errors.push((e as Error).message); }
  }
  if (checks(3) && config.shipping.mode === 'custom') {
    errors.push(...shippingErrors(config.shipping));
  }
  if (checks(3) && config.shipping.mode === 'saved') {
    if (!config.addressJigs) errors.push('Choose the saved addresses to jig.');
    else errors.push(...addressJigErrors(config.addressJigs, planSavedAddressJigs(config.addressJigs, existing.filter(p => p.groupId === config.groupId))));
  }
  const selected = paymentCards(config, cards);
  if (checks(4) && config.payment.mode === 'address' && !jigBatch) errors.push('Address-specific assignment requires selected Saved Library addresses. Choose Jig by Saved Addresses.');
  if (checks(4) && config.payment.mode === 'saved' && (!selected.length || selected.length !== config.payment.cardIds.length)) errors.push('Select at least one saved card or choose Assign Later.');
  if (checks(4) && config.payment.mode === 'add' && !selected.length) errors.push('Finish entering the new card or choose Assign Later before continuing.');
  if (checks(5) && config.payment.mode !== 'address') {
    if (config.billing.mode === 'card') {
      if (!selected.length) errors.push('Card billing needs a selected card.');
      if (!config.billing.shippingFallback) for (const c of selected) if (!c.billing) errors.push(`"${c.nickname}" has no saved billing. Add it in Card Vault, deselect the card, or choose to use the shipping address for it.`);
    }
    if (config.billing.mode === 'custom') {
      if (selected.length > 1) errors.push('Several cards each use their own saved billing. Choose Use Card Billing.');
      if (![config.billing.firstName, config.billing.lastName].every(n => /^(?=.*\p{L})[\p{L}\p{M} .'’-]+$/u.test(n.trim()))) errors.push('Enter the actual billing first and last name.');
      errors.push(...shippingErrors(config.billing).map(e => e.replace(/Shipping/g, 'Billing')));
      const payer = `${config.billing.firstName.trim()} ${config.billing.lastName.trim()}`.toLowerCase().replace(/\s+/g, ' ');
      if (selected.some(c => c.cardholderName.trim().toLowerCase().replace(/\s+/g, ' ') !== payer)) errors.push('Billing name must match the selected payment cardholder.');
    }
  }
  return [...new Set(errors)];
}

/** Things worth knowing that do not stop generation, such as emails already in the library. */
export function configurationWarnings(config: ProfileCreationConfiguration, existing: readonly Profile[], step?: number): string[] {
  const warnings: string[] = [];
  if ((step === undefined || step === 1) && config.email.mode !== 'random' && config.email.mode !== 'catchall') {
    const used = new Set(existing.filter(p => p.groupId === config.groupId).map(p => p.email.trim().toLowerCase()));
    const repeated = validateQuickEmails(config.email.text).emails.filter(email => used.has(email.toLowerCase()));
    if (repeated.length) warnings.push(`${repeated.length === 1 ? `${repeated[0]} is` : `${repeated.length} of these emails are`} already used in this group. You can still continue.`);
  }
  return warnings;
}

export interface PreparedProfileCreation {
  config: ProfileCreationConfiguration;
  seeds: Profile[];
  standardPlan?: AddressBatchPlan;
  /** Shipping mode 'saved': one row per seed, in the same order. */
  addressJigPlan?: AddressJigPlan;
  addressSeed: number;
}

/** Random starting profiles; batches of up to 50 keep each batch's names and addresses distinct. */
function randomSeeds(quantity: number, groupId: string, existing: readonly Profile[], random: () => number): Profile[] {
  const seeds: Profile[] = [];
  while (seeds.length < quantity) seeds.push(...generateQuickRandom(Math.min(MAX_GENERATION_QUANTITY, quantity - seeds.length), groupId, [...existing, ...seeds], random));
  return seeds;
}
export interface ProfileGenerationOptions { allowAdvanced?: boolean; allowPartialStandard?: boolean }

/** Orchestrate the existing random and bulk services; drafts never enter the profile store here. */
export function prepareConfiguredProfiles(config: ProfileCreationConfiguration, groups: readonly Group[], cards: readonly CardReference[], existing: readonly Profile[], random = Math.random): PreparedProfileCreation {
  const errors = configurationErrors(config, groups, cards, existing);
  if (errors.length) throw new Error(errors.join(' '));
  const group = groups.find(g => g.id === config.groupId)!;
  const groupExisting = existing.filter(p => p.groupId === config.groupId);
  let jigPlan = isAddressJigBatch(config) ? planSavedAddressJigs(config.addressJigs!, groupExisting) : undefined;
  let rows = jigPlan?.rows;
  let quantity = rows ? rows.length : config.quantity;
  const groupNames = existing.filter(p => p.groupId === config.groupId).map(p => p.shippingName);
  const names: Array<{ firstName: string; lastName: string; generated?: boolean;explicit?:boolean;row?:AddressJigPlan['rows'][number] }> = config.names.independent ? resolvedCreationNames(config, rows, random, groupNames) : rows ? addressJigNames(config.addressJigs!, config.names, rows, random, groupNames) : generateNames(config.names, quantity, random, groupNames);
  if(rows&&config.names.independent){
    rows=names.map(n=>({...n.row!}));
    [...rows].sort((a,b)=>a.jigIndex-b.jigIndex||a.addressIndex-b.addressIndex).forEach((row,rank)=>{row.spreadRank=rank;});
    quantity=rows.length;
    const counts=new Map<string,{planned:number;advanced:number}>();for(const r of rows){const count=counts.get(r.address.id)??{planned:0,advanced:0};count.planned++;if(r.jig.mode==='advanced')count.advanced++;counts.set(r.address.id,count);}
    jigPlan={...jigPlan!,rows,total:quantity,addresses:jigPlan!.addresses.map(a=>({...a,...(counts.get(a.address.id)??{planned:0,advanced:0})}))};
  }
  const labels = nextProfileNames(group, existing, quantity);
  // Supplied emails may carry an account password (email:password), which becomes the profile's password.
  const accounts: EmailAccount[] = config.email.mode === 'paste' || config.email.mode === 'saved' ? parseAccounts(config.email.text) : [];
  const usedEmails = new Set(existing.map(p => p.email.trim().toLowerCase()));
  const nonce = Math.floor(random() * 2 ** 32).toString(36);
  const catchAllDomain = config.email.mode === 'catchall' ? cleanDomainName(config.email.catchAllDomain || '') : '';
  const batchAccounts = names.map((name, i): EmailAccount => {
    // Address jigs hand supplied emails out in spread order; when there are too few, they repeat or the rest wait.
    if (config.email.mode === 'paste' || config.email.mode === 'saved') {
      return (rows ? shareOut(accounts, rows[i].spreadRank, config.shortage?.emails ?? 'wait') : accounts[i]) ?? { email: '' };
    }
    if (config.email.mode === 'catchall') {
      let email = jigCatchAllEmail(catchAllDomain, name.firstName, name.lastName, undefined, random);
      for (let attempt = 0; attempt < 16 && (!email || usedEmails.has(email.toLowerCase())); attempt++) {
        email = jigCatchAllEmail(catchAllDomain, name.firstName, name.lastName, undefined, random);
      }
      if (!email || usedEmails.has(email.toLowerCase())) {
        const base = (name.firstName || 'user').toLowerCase().replace(/[^a-z]/g, '') || 'user';
        email = `${base}.${nonce}${i + 1}@${catchAllDomain}`;
      }
      usedEmails.add(email.toLowerCase());
      return { email };
    }
    const email = `${name.firstName.toLowerCase().replace(/[^a-z]/g, '')}.${nonce}.${labels[i].replace(/[^a-z0-9]/gi, '').slice(-40).toLowerCase()}@example.invalid`;
    // Pasted emails may repeat saved ones (the review warns); generated ones never do.
    if (usedEmails.has(email.toLowerCase())) throw new Error('A generated email conflicts with an existing profile. Generate again.');
    usedEmails.add(email.toLowerCase());
    return { email };
  });
  const batchEmails = batchAccounts.map(account => account.email);
  const profileNames = batchProfileNames(config.naming ?? { mode: 'group', text: '' }, group, existing, batchEmails, names.map(n => `${n.firstName} ${n.lastName}`));
  const usedPhones = new Set(existing.map(p => northAmericanPhoneDigits(p.shippingPhone)).filter(digits => digits !== undefined));
  // A saved address without a phone gets one fictional number in its state's area code, shared by its jigs.
  const addressPhones = new Map(config.addressJigs?.addresses.map(a => {
    const input = savedAddressInput(a);
    return [a.id, a.phone.trim() ? formatPhoneInput(normalizePhone(a.phone, input.country), input.country) : formatPhoneInput(syntheticPhone(Math.floor(random() * 100), areaCodeForState(input.state, random)), input.country)] as const;
  }) ?? []);
  const seeds: Profile[] = randomSeeds(quantity, config.groupId, existing, random).map((generated, i) => {
    const name = names[i];
    const explicitNames=config.names.independent?(name.explicit??(['firstName','lastName'] as const).some(key=>config.names.components![key].mode!=='generate')):hasNameControls(config.names.components);
    const email = batchEmails[i];
    const row = rows?.[i];
    const phoneSynthetic = !!row && !row.address.phone.trim();
    let p: Profile = { ...generated, profileName: profileNames[i], ...(config.naming?.mode === 'email' && (profileNames[i] === email || !email) ? { matchProfileNameToEmail: true } : {}), ...(config.naming?.mode === 'fullName' && profileNames[i] === `${name.firstName} ${name.lastName}` ? { matchProfileNameToFullName: true } : {}), creationFlow: 'unified', creationMethod: config.method, paymentPurpose: config.payment.purpose, coreIdentity: undefined, nameOnCard: undefined,
      shippingFirstName: name.firstName, shippingLastName: name.lastName, shippingName: `${name.firstName} ${name.lastName}`, email, accountEmail: email,
      ...(batchAccounts[i].password ? { password: batchAccounts[i].password } : {}),
      // A name shared by an address's jigs is intentional, so it is not required to be unique.
      uniqueFields: explicitNames ? (config.shipping.mode === 'random' ? ['email'] : ['email', 'address']) : row ? (name.generated && (config.names.independent || config.addressJigs!.names === 'generate') ? ['email', 'name', 'address'] : ['email', 'address']) : config.shipping.mode === 'custom' ? ['email', 'name', 'address'] : ['email', 'name'], lockedFields: ['email', 'phone', 'address', ...(explicitNames ? ['name' as const] : [])], generationTier: 'base_jig', fallbackPermitted: false,
      syntheticFields: [...(!explicitNames && (!row || name.generated) ? ['name' as const] : []), ...(config.email.mode === 'random' ? ['email' as const] : []), ...(config.shipping.mode === 'random' ? ['phone' as const, 'address' as const] : []), ...(phoneSynthetic ? ['phone' as const] : [])],
      unverifiedFields: [...(config.email.mode === 'random' ? ['email' as const] : []), ...(config.shipping.mode === 'random' ? ['phone' as const, 'address' as const] : []), ...(phoneSynthetic ? ['phone' as const] : [])],
      ...(row ? { sourceAddressId: row.address.id, fillOrder: row.spreadRank, ...(email ? {} : { waitingFor: ['email' as const] }) } : {})
    };
    p.shippingPhone = formatPhoneInput(p.shippingPhone, p.shippingCountry);
    if (config.shipping.mode === 'custom') {
      const s = config.shipping;
      p = { ...p, shippingAddress1:s.address1.trim(), shippingAddress2:s.address2.trim(), shippingCity:s.city.trim(), shippingState:s.state.trim().toUpperCase(), shippingZip:s.zip.trim(), shippingCountry:s.country.toUpperCase(), shippingPhone:formatPhoneInput(normalizePhone(s.phone,s.country),s.country), shippingAddressType:parsePropertyAddress(s.address1,s.address2,s.addressType==='auto'?undefined:s.addressType).type };
    }
    if (row) {
      const a = savedAddressInput(row.address);
      p = { ...p, shippingAddress1: a.address1, shippingAddress2: a.address2, shippingCity: a.city, shippingState: a.state, shippingZip: a.zip, shippingCountry: a.country, shippingPhone: addressPhones.get(row.address.id)!, shippingAddressType: parsePropertyAddress(a.address1, a.address2, a.addressType === 'auto' ? undefined : a.addressType).type };
    }
    const custom = config.shipping.mode === 'custom' ? config.shipping : row ? savedAddressInput(row.address) : undefined;
    p.baseAddress = custom ? { address1: custom.address1, address2: custom.address2 } : { address1: p.shippingAddress1, address2: p.shippingAddress2 || '' };
    if (config.billing.mode === 'custom') {
      const b = config.billing, a = formatAddress(b.address1, b.address2);
      p = { ...p, billingSameAsShipping: false, billingFirstName: b.firstName.trim(), billingLastName: b.lastName.trim(), billingName: `${b.firstName.trim()} ${b.lastName.trim()}`, billingPhone: formatPhoneInput(normalizePhone(b.phone, b.country), b.country), billingAddress1: a.formattedAddress1, billingAddress2: a.formattedAddress2, billingCity: b.city.trim(), billingState: b.state.trim().toUpperCase(), billingZip: b.zip.trim(), billingCountry: b.country.toUpperCase() };
    } else {
      const payer=row&&config.names.independent?{firstName:sourceNameComponent(row.address,'firstName'),lastName:sourceNameComponent(row.address,'lastName')}:name;
      p = { ...p, billingFirstName: payer.firstName.trim(), billingLastName: payer.lastName.trim(), billingName: `${payer.firstName.trim()} ${payer.lastName.trim()}`, billingPhone: p.shippingPhone };
      if(row&&config.names.independent){const identity=captureCoreIdentity(p);p={...p,coreIdentity:{...identity,firstName:payer.firstName,lastName:payer.lastName,billingName:p.billingName!.trim(),payment:{...identity.payment,nameOnCard:p.nameOnCard||p.billingName!.trim()}}};}
    }
    // Billing keeps the real number above; only the shipping contact number is jigged.
    const jigPhone = (config.shipping.mode === 'custom' && config.shipping.phoneMode === 'jig') || (!!row && config.addressJigs!.phone === 'jig');
    const originalPhone = jigPhone ? northAmericanPhoneDigits(p.shippingPhone) : undefined;
    if (originalPhone) {
      usedPhones.add(originalPhone);
      const jigged = randomPhoneInArea(originalPhone.slice(0, 3), random, usedPhones);
      usedPhones.add(jigged);
      p = { ...p, shippingPhone: formatPhoneInput(jigged, p.shippingCountry), unverifiedFields: [...new Set([...(p.unverifiedFields ?? []), 'phone' as const])] };
    }
    return p;
  });
  const addressSeed = Math.floor(random() * 2 ** 32);
  const standardPlan = config.shipping.mode === 'custom' ? planAddressBatch(config.shipping,config.quantity,existing,config.shipping.addressJigOptions?.allowSyntheticDescriptors===true,seededRandom(addressSeed),undefined,true) : undefined;
  return {config:structuredClone(config),seeds,standardPlan,addressJigPlan:jigPlan,addressSeed};
}

/** Resume the same recipient seeds after consent, preserving every already prepared standard result. */
export function completeConfiguredProfiles(prepared: PreparedProfileCreation, groups: readonly Group[], cards: readonly CardReference[], existing: readonly Profile[], options: ProfileGenerationOptions = {}): Profile[] {
  const {config} = prepared;
  const errors = configurationErrors(config,groups,cards,existing);
  if (errors.length) throw new Error(errors.join(' '));
  const plan = config.shipping.mode === 'custom' ? planAddressBatch(config.shipping,config.quantity,existing,!!options.allowAdvanced||config.shipping.addressJigOptions?.allowSyntheticDescriptors===true,seededRandom(prepared.addressSeed),prepared.standardPlan?.variants,true) : undefined;
  const consentAdded=!!options.allowAdvanced&&config.shipping.addressJigOptions?.allowSyntheticDescriptors!==true;
  if(consentAdded&&prepared.standardPlan?.variants.some(a=>!a.representation?.reused&&existing.some(p=>shippingVariantKey(p)===a.representation?.key)))throw new Error('Saved address variations changed while confirmation was open. Go back and generate again.');
  if (plan && !consentAdded && (plan.standardCount !== prepared.standardPlan?.standardCount || plan.variants.some((a,i)=>a.representation?.reused!==prepared.standardPlan?.variants[i]?.representation?.reused))) throw new Error('Saved address variations changed while confirmation was open. Go back and generate again.');
  if (plan?.remaining && !options.allowPartialStandard) {
    if (options.allowAdvanced) throw new Error(`Advanced address options exhausted: ${plan.variants.length} of ${config.quantity} unused variations remain. Reduce the quantity.`);
    throw new AddressCapacityError(config.quantity,plan.standardAvailable);
  }
  const jigRows = prepared.addressJigPlan?.rows;
  const quantity = jigRows?.length ?? plan?.variants.length ?? config.quantity;
  const selected = paymentCards(config, cards);
  let results: Profile[] = prepared.seeds.slice(0,quantity).map((seed,i) => {
    let p = {...seed};
    const a: AddressJig | undefined = jigRows ? jigRows[i].jig : plan?.variants[i];
    if (a) { p={...p,addressJigOptions:jigRows?{...jigRows[i].address.addressJigOptions,...config.addressJigs?.secondaryOptions}:config.shipping.addressJigOptions};p = withAddressJig(p, a, jigRows ? !!config.addressJigs?.allowAdvanced : !!options.allowAdvanced||config.shipping.addressJigOptions?.allowSyntheticDescriptors===true); }
    p = generateBulkProfiles(p,1,{preserveDestination:true})[0];
    // Cards rotate: with 3 cards and 6 profiles, each card is used by 2 profiles. Address jigs follow
    // the spread order instead and, when told to, leave profiles waiting once every card is used.
    const card = config.payment.mode === 'address' ? undefined : jigRows ? shareOut(selected, jigRows[i].spreadRank, config.shortage?.cards ?? 'wait') : selected[i % selected.length];
    if (card) {
      // Card billing loads with each card; reviewed custom billing is kept as entered.
      p=bindPaymentCard(p,card,config.billing.mode === 'card' ? (config.billing.shippingFallback ? 'or-shipping' : true) : config.billing.mode === 'shipping' ? 'shipping' : false);
      if (config.payment.mode === 'add' && !cards.some(c=>c.id===card.id)) p=unlinkVaultCard(p);
    } else if (selected.length) p = { ...p, waitingFor: [...new Set([...(p.waitingFor ?? []), 'card' as const])] };
    const reasons=completionReasons(p);
    return {...p,generationIndex:i,status:reasons.length?'incomplete':'complete',incompleteReasons:reasons};
  });
  const scopedExisting = isAddressJigBatch(config) ? existing.filter(p => p.groupId === config.groupId) : existing;
  if (config.payment.mode === 'address') results = planAddressCardAssignments(results, config.addressJigs!.addresses, cards, scopedExisting).map(p => { const reasons = completionReasons(p); return { ...p, status: reasons.length ? 'incomplete' as const : 'complete' as const, incompleteReasons: reasons }; });
  assertUniqueGeneratedAddresses(results, scopedExisting);
  const failures=draftCommitErrors(results,existing,config.groupId,cards);
  if (failures.length) throw new Error(failures.join(' '));
  return results;
}

function withAddressJig(p: Profile, a: AddressJig, advancedConfirmed: boolean): Profile {
  const result: Profile = {...p,shippingAddress1:a.address1,shippingAddress2:a.address2,syntheticAddressDescriptor:p.addressRepresentation&&p.addressJigMode==='advanced' ? !!a.synthetic : p.syntheticAddressDescriptor || !!a.synthetic,addressVarianceRequired:true,
    addressRepresentation:a.representation,addressJigTier:a.tier,addressJigDescription:a.description,addressJigMode:a.mode,addressJigBand:a.band,addressJigSlot:a.slot,
    shippingAddressType:a.propertyType ?? p.shippingAddressType,addressJigSourceKey:a.sourceKey,addressJigPropertyType:a.propertyType,addressJigUnitId:a.unitId,addressAdvancedConfirmed:a.mode==='advanced' ? advancedConfirmed : undefined,generationError:undefined};
  if (a.synthetic || a.mode==='advanced') result.unverifiedFields=[...new Set([...(result.unverifiedFields || []),'address' as const])];
  return result;
}

/** Swap one wizard draft's address for another unused variant of its original, under the rules it was generated with. */
export function rejigDraftAddress(p: Profile, peers: readonly Profile[], random = () => 0.5): Profile {
  if (p.syntheticFields?.includes('address')) return regenerateSyntheticField(p, 'address', peers, random);
  if (!p.addressJigMode || !p.baseAddress) throw new Error('This address was not generated from a jig. Edit it directly.');
  const others = peers.filter(x => x.id !== p.id);
  if(p.addressRepresentation&&p.addressRepresentation.key===shippingVariantKey(p)){
    const input={...p.baseAddress,city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry,addressJigOptions:p.addressJigOptions};
    const a=planAddressBatch(input,1,[...others,p],p.addressAdvancedConfirmed===true,random,undefined,true).variants[0];
    if(a)return withAddressJig(p,a,p.addressAdvancedConfirmed===true);
  }
  const input = { address1: p.shippingAddress1, address2: p.shippingAddress2 || '', city: p.shippingCity, state: p.shippingState, zip: p.shippingZip, country: p.shippingCountry, phone: p.shippingPhone, addressType: p.addressJigPropertyType ?? 'auto' as const };
  // The draft's own address is included so a different variant is always chosen.
  const advanced = p.addressJigMode === 'advanced' && !!p.addressAdvancedConfirmed;
  const a = planAddressBatch(input, 1, [...others, p], advanced, random).variants[0];
  if (!a) throw new Error('No unused address variation is left for this address. Edit it directly or remove the draft.');
  return withAddressJig(p, a, advanced);
}

/**
 * An explicit "jig this address" request: wizard drafts follow their property rules; anything else
 * gets the next unused formatting variation. The address lock only guards automatic duplicate
 * fixes, so it does not apply here. Returns the profile unchanged when nothing unused is left.
 */
export function jigProfileAddress(p: Profile, reserved: readonly Profile[], random = () => 0.5): Profile {
  if (p.addressJigMode && p.baseAddress) {
    try { return rejigDraftAddress(p, reserved, random); } catch { /* fall back to formatting variations */ }
  }
  const unlocked: Profile = { ...p, keepGeneratedResult: false, generationError: undefined, lockedFields: p.lockedFields?.filter(f => f !== 'address'), generationTier: p.generationTier === 'fallback_overflow' ? 'base_jig' : p.generationTier };
  const result = randomizeDraftAddress(unlocked, reserved);
  if (result === unlocked) return p;
  return { ...result, lockedFields: p.lockedFields, keepGeneratedResult: p.keepGeneratedResult, generationTier: p.generationTier === 'fallback_overflow' ? 'fallback_overflow' : result.generationTier };
}

export function generateConfiguredProfiles(config: ProfileCreationConfiguration, groups: readonly Group[], cards: readonly CardReference[], existing: readonly Profile[], random = Math.random, options: ProfileGenerationOptions = {}): Profile[] {
  return completeConfiguredProfiles(prepareConfiguredProfiles(config,groups,cards,existing,random),groups,cards,existing,options);
}

/** Only explicitly synthetic draft fields may receive a random replacement. */
export function regenerateSyntheticField(profile: Profile, field: 'name' | 'email' | 'phone' | 'address', peers: readonly Profile[], random = Math.random): Profile {
  if (!profile.syntheticFields?.includes(field)) throw new Error('Only synthetic fields can be regenerated. Edit actual contact details manually.');
  for (let attempt = 0; attempt < 64; attempt++) {
    const [sample] = generateQuickRandom(1, profile.groupId, peers, random);
    if (field === 'name') {
      if (peers.some(p => p.id !== profile.id && p.shippingLastName.toLowerCase() === sample.shippingLastName.toLowerCase())) continue;
      return { ...profile, shippingFirstName: sample.shippingFirstName, shippingLastName: sample.shippingLastName, shippingName: sample.shippingName };
    }
    if (field === 'email') {
      if (peers.some(p => p.id !== profile.id && p.email.toLowerCase() === sample.email.toLowerCase())) continue;
      return preserveCoreIdentity({ ...profile, email: sample.email, accountEmail: sample.email }, { ...profile.coreIdentity!, email: sample.email });
    }
    if (field === 'phone') {
      const number = syntheticPhone(Math.floor(random() * 100), phoneAreaCode(profile.shippingPhone) ?? areaCodeForState(profile.shippingState, random));
      if (peers.some(p => p.id !== profile.id && p.shippingPhone.replace(/\D/g, '') === number)) continue;
      return { ...profile, shippingPhone: formatPhoneInput(number) };
    }
    const changes = { shippingAddress1: sample.shippingAddress1, shippingAddress2: sample.shippingAddress2, shippingCity: sample.shippingCity, shippingState: sample.shippingState, shippingZip: sample.shippingZip, shippingCountry: sample.shippingCountry };
    return { ...profile, ...changes, baseAddress: { address1: changes.shippingAddress1, address2: changes.shippingAddress2 || '' } };
  }
  throw new Error('No unused synthetic value was found within 64 attempts. Edit manually or remove the draft.');
}
