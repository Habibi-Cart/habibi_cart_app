import type { Profile, SavedAddress } from '../types';
import type { AddressJig } from './addressVariations';
import { planAddressBatch, type AddressGenerationInput } from './propertyAddress';
import { shippingErrors } from './shippingValidation';
import { seededRandom } from './generationInputs';
import { applyNameControls, assertNameListCapacity, hasNameControls } from './nameControls';
import { MAX_ADDRESS_JIG_PROFILES } from './generationLimits';
import { generateNames, surnameCandidates, type NameConfiguration } from '../data/nameVariations';
import { jigFirstName } from './jigEngine';

/** Jig several saved addresses in one batch, for example 30 addresses × 5 jigs = 150 profiles. */
export interface AddressJigSettings {
  addresses: SavedAddress[];
  perAddress: number;
  /** Use nonstandard formats for an address once its standard ones run out. */
  allowAdvanced: boolean;
  secondaryOptions?: Pick<import('../types').AddressJigOptions,'descriptorFamilies'|'maxFloors'|'addUnitToLine1'|'addUnitToLine2'|'addRandomPrefix'|'varyDirectionals'>;
  /** 'same' puts each address's saved name on all its jigs, 'jig' varies the first name per jig, 'generate' uses the Names step. */
  names: 'same' | 'jig' | 'generate';
  /** 'jig' keeps the area code of the address's phone and randomizes the rest for each profile. */
  phone: 'keep' | 'jig';
  /** Keeps the planned jigs the same between the address step and generation. */
  seed: number;
}
/** With fewer emails or cards than profiles: share them around again, or leave the rest waiting as Incomplete. */
export type ShortageChoice = 'rotate' | 'wait';
export const MAX_JIGS_PER_ADDRESS = 50;

export function savedAddressInput(a: SavedAddress): AddressGenerationInput & { addressType: 'auto' | 'house' | 'apartment' } {
  return { address1: a.address1, address2: a.address2 || '', city: a.city.trim(), state: a.state.trim().toUpperCase(), zip: a.zip.trim(), country: (a.country || 'US').trim().toUpperCase(), addressType: a.addressJigOptions?.addressType ?? 'auto', addressJigOptions:a.addressJigOptions };
}

/** Problems that keep a saved address from being jigged. A missing phone is generated instead. */
export function savedAddressProblems(a: SavedAddress): string[] {
  return shippingErrors({ ...savedAddressInput(a), phone: a.phone || '' }, { phoneOptional: true });
}

export interface AddressJigRow {
  address: SavedAddress;
  addressIndex: number;
  /** 0 for an address's first jig, 1 for its second, and so on. */
  jigIndex: number;
  jig: AddressJig;
  /** Order emails and cards are handed out in: the first jig of every address, then the second, and so on. */
  spreadRank: number;
}
export interface AddressJigSummary {
  address: SavedAddress;
  planned: number;
  advanced: number;
  problems: string[];
  diagnostics?: string[];
  distinct?: number;
  reused?: number;
  propertyType?: 'house' | 'apartment';
  uniqueInBatch?: number;
  formattingCount?: number;
  standardAvailable?: number;
}
export interface AddressJigPlan {
  rows: AddressJigRow[];
  addresses: AddressJigSummary[];
  total: number;
  requested: number;
  distinct?: number;
  reused?: number;
  uniqueInBatch?: number;
  formattingCount?: number;
  houseTagCount?: number;
}

/** Profiles retain source order. Unused formats precede explicit reuse, including overlapping saved sources. */
export function planSavedAddressJigs(settings: AddressJigSettings, existing: readonly Profile[]): AddressJigPlan {
  const random = seededRandom(settings.seed);
  const reserved: Profile[] = [...existing];
  const rows: AddressJigRow[] = [];
  const distinctKeys=new Set<string>();
  const batchUniqueKeys=new Set<string>();
  const addresses: AddressJigSummary[] = [];
  const perAddress = Number.isInteger(settings.perAddress) && settings.perAddress > 0 ? Math.min(settings.perAddress, MAX_JIGS_PER_ADDRESS) : 0;
  settings.addresses.forEach((address, addressIndex) => {
    const problems = savedAddressProblems(address);
    if (problems.length || !perAddress) { addresses.push({ address, planned: 0, advanced: 0, problems }); return; }
    const input = savedAddressInput(address);
    input.addressJigOptions={...input.addressJigOptions,...settings.secondaryOptions};
    const plan = planAddressBatch(input, perAddress, reserved, settings.allowAdvanced, random,undefined,true);
    for(const key of plan.distinctKeys??[])distinctKeys.add(key);
    const addrUniqueKeys = new Set<string>();
    plan.variants.forEach((jig, jigIndex) => {
      rows.push({ address, addressIndex, jigIndex, jig, spreadRank: 0 });
      if (jig.representation?.key) {
        batchUniqueKeys.add(jig.representation.key);
        addrUniqueKeys.add(jig.representation.key);
      }
      // Overlapping sources consume unused formats first; any necessary reuse is recorded.
      reserved.push({ shippingAddress1: jig.address1, shippingAddress2: jig.address2, shippingCity: input.city, shippingState: input.state, shippingZip: input.zip, shippingCountry: input.country, addressJigSourceKey: jig.sourceKey, addressJigPropertyType: jig.propertyType } as Profile);
    });
    const propType = plan.variants[0]?.propertyType;
    const fmtCount = plan.variants.filter(v => v.mode !== 'advanced').length;
    addresses.push({
      address,
      planned: plan.variants.length,
      advanced: plan.advancedCount,
      problems: [],
      diagnostics: plan.diagnostics,
      distinct: plan.distinctAvailable,
      reused: plan.reusedCount,
      propertyType: propType,
      uniqueInBatch: addrUniqueKeys.size,
      formattingCount: fmtCount,
      standardAvailable: plan.standardAvailable
    });
  });
  [...rows].sort((a, b) => a.jigIndex - b.jigIndex || a.addressIndex - b.addressIndex).forEach((row, rank) => { row.spreadRank = rank; });
  const reusedTotal = rows.filter(r=>r.jig.representation?.reused).length;
  const houseTagCount = rows.filter(r=>r.jig.mode === 'advanced').length;
  const formattingCount = rows.length - houseTagCount;
  return {
    rows,
    addresses,
    total: rows.length,
    requested: settings.addresses.length * perAddress,
    distinct: distinctKeys.size,
    reused: reusedTotal,
    uniqueInBatch: batchUniqueKeys.size,
    formattingCount,
    houseTagCount
  };
}

/** Why the address step cannot continue yet. */
export function addressJigErrors(settings: AddressJigSettings, plan: AddressJigPlan): string[] {
  if (!settings.addresses.length) return ['Select at least one saved address.'];
  const errors: string[] = [];
  if (!Number.isInteger(settings.perAddress) || settings.perAddress < 1 || settings.perAddress > MAX_JIGS_PER_ADDRESS) errors.push(`Choose 1 to ${MAX_JIGS_PER_ADDRESS} jigs per address.`);
  for (const { address, problems } of plan.addresses) if (problems.length) errors.push(`${address.label}: ${problems[0]} Edit it in Saved Library or deselect it.`);
  if (!errors.length && !plan.total) errors.push('None of the selected addresses has an unused supported format. Choose another actual address or reduce the request.');
  if (plan.requested > MAX_ADDRESS_JIG_PROFILES) errors.push(`That makes ${plan.requested} profiles; up to ${MAX_ADDRESS_JIG_PROFILES} can be created at a time. Select fewer addresses or fewer jigs.`);
  return errors;
}

/** Hand items out by spread rank: one each while they last, then share them again or leave the rest without. */
export function shareOut<T>(items: readonly T[], rank: number, choice: ShortageChoice): T | undefined {
  if (!items.length) return undefined;
  if (rank < items.length) return items[rank];
  return choice === 'rotate' ? items[rank % items.length] : undefined;
}

/** How many profiles end up complete; `null` means the item is not limited (random emails, cards assigned later). */
export function shortageOutcome(total: number, emails: number | null, cards: number | null, choice: { emails: ShortageChoice; cards: ShortageChoice }) {
  const covered = (available: number | null, how: ShortageChoice) => available === null ? total : how === 'rotate' && available > 0 ? total : Math.min(available, total);
  // Emails and cards follow the same order, so the profiles that get one also get the other first.
  const complete = Math.min(covered(emails, choice.emails), covered(cards, choice.cards));
  return { complete, waiting: total - complete };
}

/** Random names in batches, since each batch needs distinct surnames and there are fewer surnames than profiles allowed. */
function manyNames(config: NameConfiguration, quantity: number, random: () => number, existing: readonly string[]) {
  const result: Array<{ firstName: string; lastName: string }> = [];
  while (result.length < quantity) {
    const size = Math.min(quantity - result.length, surnameCandidates(config).length);
    if (!size) throw new Error('No names are available for these name settings.');
    result.push(...generateNames(config, size, random, [...existing, ...result.map(n => `${n.firstName} ${n.lastName}`)]));
  }
  return result;
}

/**
 * Shipping names for each row. From addresses: an address without a saved name gets one random name,
 * which all its jigs share. 'jig' keeps the name on the first jig and varies the first name on the others.
 */
export function addressJigNames(settings: AddressJigSettings, names: NameConfiguration, rows: readonly AddressJigRow[], random: () => number, existingNames: readonly string[] = []): Array<{ firstName: string; lastName: string; generated: boolean }> {
  if (hasNameControls(names.components)) {
    const controls = names.components!;
    assertNameListCapacity(controls, rows.length);
    const both = controls.firstName.mode !== 'keep' && controls.lastName.mode !== 'keep';
    const base = both ? rows.map(() => ({ firstName: '', lastName: '', generated: false })) : addressJigNames(settings, { ...names, components: undefined, firstName: controls.firstName.mode === 'keep' ? names.firstName : 'John', lastName: controls.lastName.mode === 'keep' ? names.lastName : 'Smith' }, rows, random, existingNames);
    return applyNameControls(base, controls).map(n => ({ ...n, generated: false }));
  }
  if (settings.names === 'generate') return manyNames(names, rows.length, random, existingNames).map(n => ({ ...n, generated: true }));
  const unnamed = settings.addresses.filter(a => !a.firstName.trim() && !a.lastName.trim());
  const generated = manyNames({ ...names, mode: 'random' }, unnamed.length, random, existingNames);
  const base = new Map(settings.addresses.map(a => {
    const i = unnamed.indexOf(a);
    return [a, i < 0 ? { firstName: a.firstName.trim(), lastName: a.lastName.trim(), generated: false } : { ...generated[i], generated: true }] as const;
  }));
  return rows.map(row => {
    const name = base.get(row.address)!;
    if (settings.names === 'same' || row.jigIndex === 0) return name;
    // The surname stays, so every jig is still addressed to the household; only the first name varies (nicknames + same-letter).
    return { firstName: jigFirstName(name.firstName, row.jigIndex - 1, 'smart') || name.firstName, lastName: name.lastName, generated: name.generated };
  });
}
