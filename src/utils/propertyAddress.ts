import {ALL_HOUSE_DESCRIPTOR_FAMILIES, addressDraftFormats} from './addressDraftFormats';
import {orderAddressVariations} from './addressVariations';
import { formatAddress } from './addressFormatter';
import type { AddressJigOptions, Profile } from '../types';
import type { AddressJig } from './addressVariations';
import { componentAddressFormats, componentSourceKey, componentSuffixSpellings, COMPONENT_POLICY } from './componentAddressGeneration';
import { parseUsAddress } from './uspsAddressParser';
import { addressReviewIssues, hasCurrentAddressCorrection } from './manualAddressCorrection';

const unitPattern = /(?:^|[\s,;])(apartment|apt|suite|ste|unit|level|lvl|floor|fl|room|rm|building|bldg|department|dept|#)\.?\s*(?:[:,\-]\s*)?([a-z0-9][a-z0-9\/-]*)(?=[\s,;]|$)/gi;
export const isBareUnitIdentifier = (value: string) => /^[a-z0-9][a-z0-9\/-]{0,19}$/i.test(value.trim()) && /\d/.test(value);
// Legacy saved-record validation only. These historical slots are never generated.
const STANDARD_HOUSE_DESCRIPTORS: ReadonlyArray<{ label: string; family: string; value: string }> = [
  ...['1', '2', '3'].map(value => ({ label: 'Floor', family: 'floor', value })),
  ...['A', 'B', 'C', '1', '2', '3', '1A', '2B', '3C'].map(value => ({ label: 'Unit', family: 'unit', value })),
  ...['1', '2', '3'].map(value => ({ label: 'Suite', family: 'suite', value })),
  ...['A', 'B', 'C'].map(value => ({ label: 'Room', family: 'room', value }))
];
const STANDARD_HOUSE_SLOTS = new Set(STANDARD_HOUSE_DESCRIPTORS.map(d => `${d.family}:${d.value.toLowerCase()}`));
// Historical constants remain exported for compatibility; Advanced cannot manufacture capacity.
export const HOUSE_VARIANT_CAPACITY = 2;
export const MAX_ADVANCED_ADDRESS_BANDS = 0;
export interface PropertyAddress {
  type: 'house' | 'apartment';
  street: string;
  unitIdentifier?: string;
  unitDesignator?: string;
  secondaryContext: string;
}

/** Existing units take precedence over a house override. Street spelling is retained. */
export function parsePropertyAddress(address1: string, address2 = '', override?: 'house' | 'apartment'): PropertyAddress {
  const formatted = formatAddress(address1, address2, { standardizeStreetSuffix: false, normalizeCapitalization: false, formatUnitInfo: true, moveUnitToLine2: true });
  const units = [...formatted.formattedAddress2.matchAll(unitPattern)];
  const target = units.slice().reverse().find(unit => /^(apartment|apt|suite|ste|unit|#)$/i.test(unit[1])) ?? units.at(-1);
  if (!target) {
    if (override === 'apartment' && isBareUnitIdentifier(formatted.formattedAddress2)) return { type: 'apartment', street: formatted.formattedAddress1, unitIdentifier: formatted.formattedAddress2.trim().toUpperCase(), unitDesignator: 'Unit', secondaryContext: '' };
    // An explicit house override wins even when line 2 carries a non-unit note
    // (e.g. "C/O", "Leave at door"); only then does residual text imply an apartment.
    const type = override === 'house' ? 'house' : (formatted.formattedAddress2 || override === 'apartment') ? 'apartment' : 'house';
    return { type, street: formatted.formattedAddress1, secondaryContext: formatted.formattedAddress2 };
  }
  const unitAlias = (label: string) => /^(apartment|apt|suite|ste|unit|#)$/i.test(label);
  let context = formatted.formattedAddress2;
  for (const unit of units.slice().reverse()) if (unit === target || (unitAlias(target[1]) && unitAlias(unit[1]) && unit[2].toUpperCase() === target[2].toUpperCase())) {
    context = `${context.slice(0, unit.index)} ${context.slice(unit.index! + unit[0].length)}`;
  }
  return { type: 'apartment', street: formatted.formattedAddress1, unitIdentifier: target[2].toUpperCase(), unitDesignator: target[1], secondaryContext: context.replace(/^[\s,;]+|[\s,;]+$/g, '').replace(/\s+/g, ' ') };
}

export interface AddressGenerationInput {
  address1: string; address2: string; city: string; state: string; zip: string; country: string;
  addressType?: 'auto' | 'house' | 'apartment';
  addressJigOptions?: AddressJigOptions;
}
export interface AddressBatchPlan {
  variants: AddressJig[]; requested: number; standardAvailable: number;
  standardCount: number; advancedCount: number; remaining: number; diagnostics?: string[]; distinctAvailable?: number; reusedCount?: number; distinctKeys?: string[];
}

/** Shared component-aware formats; ambiguous input retains only its exact original. */
export function streetSuffixForms(street: string): string[] {
  const p = parseUsAddress({address1:street}), suffix = p.street.suffix;
  if (p.status !== 'parsed' || !suffix) return [street];
  return componentSuffixSpellings(p).map(value=>street.slice(0,suffix.source.start)+value+street.slice(suffix.source.end));
}
export function propertyAddressVariants(address1: string, address2 = '', options: AddressJigOptions = {}): AddressJig[] {
  return componentAddressFormats({ address1, address2 }, options).candidates;
}

export function shippingVariantKey(p: Pick<Profile, 'shippingAddress1' | 'shippingAddress2' | 'shippingCity' | 'shippingState' | 'shippingZip' | 'shippingCountry'>): string {
  return JSON.stringify([p.shippingAddress1,p.shippingAddress2 || '',p.shippingCity,p.shippingState,p.shippingZip,p.shippingCountry || 'US'].map(value => value.trim().replace(/\s+/g,' ').toLowerCase()));
}

function sourceKey(property: PropertyAddress, input: Pick<AddressGenerationInput,'city'|'state'|'zip'|'country'>): string {
  return JSON.stringify([formatAddress(property.street).formattedAddress1,property.type,property.type === 'apartment' ? property.unitIdentifier || property.secondaryContext : '',input.city,input.state,input.zip,input.country || 'US'].map(value => value.trim().replace(/\s+/g,' ').toLowerCase()));
}

function houseSlot(line1: string, line2: string): string | undefined {
  const secondary = formatAddress(line1,line2).formattedAddress2;
  const match = secondary.match(/^(Unit|Rm|Room|Fl|Floor|Lvl|Level|Ste|Suite|#)\s*([a-z0-9]+)$/i);
  if (!match) return undefined;
  const label: Record<string,string> = {unit:'unit',rm:'room',room:'room',fl:'floor',floor:'floor',lvl:'level',level:'level',ste:'suite',suite:'suite','#':'hash'};
  return `${label[match[1].toLowerCase()]}:${match[2].toLowerCase()}`;
}

function houseReservation(p: Profile): string | undefined {
  // New policy reserves actual representations, not the legacy invented secondary slots.
  if (p.addressJigSourceKey?.startsWith(COMPONENT_POLICY)) return undefined;
  if (p.addressJigPropertyType === 'apartment') return undefined;
  const slot = houseSlot(p.shippingAddress1,p.shippingAddress2 || '');
  if (!slot) return undefined;
  if (p.addressJigSourceKey && p.addressJigPropertyType === 'house') return `${p.addressJigSourceKey}|${slot}`;
  if (!p.syntheticAddressDescriptor && p.shippingAddressType !== 'house') return undefined;
  const base = p.baseAddress || {address1:p.shippingAddress1,address2:p.shippingAddress2 || ''};
  const property = parsePropertyAddress(base.address1,base.address2);
  property.type = 'house';
  return `${sourceKey(property,{city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry})}|${slot}`;
}

/** Legacy formatting stays finite. Profile drafts opt into approved secondary details and explicit reuse. */
export function planAddressBatch(input: AddressGenerationInput, quantity: number, existing: readonly Profile[] = [], _allowAdvanced = false, random = () => 0.5, preferredStandard?: readonly AddressJig[], fillRequested = false): AddressBatchPlan {
  const formats = fillRequested ? addressDraftFormats(input,input.addressJigOptions,_allowAdvanced) : componentAddressFormats(input, input.addressJigOptions);
  const exact = new Set(existing.map(shippingVariantKey));
  const keyFor = (a: AddressJig) => shippingVariantKey({shippingAddress1:a.address1,shippingAddress2:a.address2,shippingCity:input.city,shippingState:input.state,shippingZip:input.zip,shippingCountry:input.country});
  const allowed = new Map(formats.candidates.map(a => [keyFor(a), a]));
  if (preferredStandard?.some(a => a.sourceKey !== formats.sourceKey || !allowed.has(keyFor(a)))) throw new Error('Address formats changed after preparation. Refresh and review the current address.');
  const pool = formats.candidates.filter(a => !exact.has(keyFor(a)));
  const ordered = pool.map((a, i) => ({a, rank:random(), i})).sort((a,b)=>a.rank-b.rank || a.i-b.i).map(v=>v.a);
  if(fillRequested){
    const unused=orderAddressVariations(pool,input.addressJigOptions,random);
    const used=orderAddressVariations(formats.candidates.filter(a=>exact.has(keyFor(a))),input.addressJigOptions,random);
    const preferredKeys=new Set<string>();const preferred=(preferredStandard??[]).filter(a=>{const key=keyFor(a);if(preferredKeys.has(key))return false;preferredKeys.add(key);return true;}).map(a=>allowed.get(keyFor(a))!);
    const cycle=[...preferred.filter(a=>!exact.has(keyFor(a))),...unused.filter(a=>!preferredKeys.has(keyFor(a))),...preferred.filter(a=>exact.has(keyFor(a))),...used.filter(a=>!preferredKeys.has(keyFor(a)))];
    if(preferredStandard?.some(a=>!allowed.has(keyFor(a))))throw new Error('Address formats changed after preparation. Refresh and review the current address.');
    const variants:AddressJig[]=[];const seen=new Set(exact);
    for(let i=0;i<quantity&&cycle.length;i++){
      const a=cycle[i%cycle.length];
      const reused=seen.has(keyFor(a));variants.push({...a,representation:{version:1,key:keyFor(a),reused}});seen.add(keyFor(a));
    }
    return {variants,requested:quantity,standardAvailable:pool.filter(a=>a.mode!=='advanced').length,standardCount:variants.filter(a=>a.mode!=='advanced').length,advancedCount:variants.filter(a=>a.mode==='advanced').length,remaining:quantity-variants.length,distinctAvailable:formats.candidates.length,distinctKeys:formats.candidates.map(keyFor),reusedCount:variants.filter(a=>a.representation?.reused).length,diagnostics:formats.diagnostics};
  }
  const chosen: AddressJig[] = [];
  for (const candidate of preferredStandard || ordered) {
    const a = allowed.get(keyFor(candidate));
    if (!a || exact.has(keyFor(a)) || chosen.length >= quantity) continue;
    chosen.push(a); exact.add(keyFor(a));
  }
  return { variants:chosen, requested:quantity, standardAvailable:pool.length, standardCount:chosen.length, advancedCount:0, remaining:quantity-chosen.length, diagnostics:formats.diagnostics };
}

export class AddressCapacityError extends Error {
  constructor(readonly requested: number, readonly available: number) { super(`Standard options exhausted: requested ${requested}, available ${available}. Review the available profiles, reduce the quantity, or supply another actual address. Advanced mode cannot invent address details.`); }
}

/** Metadata validates address consent only; payment/billing validation remains independent. */
export function jigAddressIssues(p: Profile): string[] {
  const errors: string[] = [];
  if (p.addressJigMode === 'advanced' && !p.addressAdvancedConfirmed) errors.push('Advanced address jigging requires explicit confirmation.');
  if(p.addressRepresentation){
    const metadata=p.addressRepresentation;
    if(metadata.version!==1||typeof metadata.reused!=='boolean'||typeof metadata.key!=='string'||!p.baseAddress){errors.push('Address representation changed. Refresh or confirm a manual address correction.');return errors;}
    const input={...p.baseAddress,city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry};
    const hasLine1Prefix=/^[BCDFGHJKLMNPQRSTVWXYZ]{3}\s+\d/.test((p.shippingAddress1||'').trim());
    const validateOptions: AddressJigOptions = p.addressJigOptions?.descriptorFamilies
      ? { ...p.addressJigOptions, ...(hasLine1Prefix ? { addRandomPrefix: true } : {}) }
      : { ...p.addressJigOptions, descriptorFamilies: [...ALL_HOUSE_DESCRIPTOR_FAMILIES], maxFloors: 3, ...(hasLine1Prefix ? { addRandomPrefix: true } : {}) };
    const formats=addressDraftFormats(input,validateOptions,p.addressAdvancedConfirmed===true);
    const keyFor=(a:AddressJig)=>shippingVariantKey({shippingAddress1:a.address1,shippingAddress2:a.address2,shippingCity:p.shippingCity,shippingState:p.shippingState,shippingZip:p.shippingZip,shippingCountry:p.shippingCountry});
    const match=formats.candidates.find(a=>keyFor(a)===shippingVariantKey(p));
    if(!formats.candidates.some(a=>keyFor(a)===metadata.key)||formats.sourceKey!==p.addressJigSourceKey||!match||match.mode!==p.addressJigMode||match.unitId!==p.addressJigUnitId||match.propertyType!==p.addressJigPropertyType||(!!match.synthetic&&!p.syntheticAddressDescriptor))errors.push('Supplied address components changed or generated formatting no longer matches its original source. Confirm a manual correction or refresh the draft.');
    return errors;
  }
  if (p.addressJigSourceKey?.startsWith(COMPONENT_POLICY)) {
    if (p.baseAddress) {
      const input = { ...p.baseAddress, city: p.shippingCity, state: p.shippingState, zip: p.shippingZip, country: p.shippingCountry };
      const hasLine1Prefix = /^[BCDFGHJKLMNPQRSTVWXYZ]{3}\s+\d/.test((p.shippingAddress1 || '').trim());
      const formats = addressDraftFormats(input, { ...p.addressJigOptions, descriptorFamilies: [...ALL_HOUSE_DESCRIPTOR_FAMILIES], maxFloors: 3, ...(hasLine1Prefix ? { addRandomPrefix: true } : {}) }, p.addressAdvancedConfirmed === true);
      const keyFor = (a: AddressJig) => shippingVariantKey({ shippingAddress1: a.address1, shippingAddress2: a.address2, shippingCity: p.shippingCity, shippingState: p.shippingState, shippingZip: p.shippingZip, shippingCountry: p.shippingCountry });
      if (formats.sourceKey === p.addressJigSourceKey && formats.candidates.some(a => keyFor(a) === shippingVariantKey(p))) return errors;
    }
    const parsed = parseUsAddress({address1:p.shippingAddress1,address2:p.shippingAddress2 || '',city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry});
    if (componentSourceKey(parsed) !== p.addressJigSourceKey) errors.push('Supplied address components changed. Confirm a manual delivery-location correction or refresh and review the current address.');
    return errors;
  }
  if (p.addressJigUnitId && parsePropertyAddress(p.shippingAddress1,p.shippingAddress2 || '', p.addressJigOptions?.addressType ?? p.shippingAddressType).unitIdentifier !== p.addressJigUnitId) errors.push(`The existing apartment identifier ${p.addressJigUnitId} must stay unchanged. Confirm a manual delivery-location correction to update it.`);
  if (p.addressJigMode === 'standard' && p.addressJigPropertyType === 'house') {
    const slot = houseSlot(p.shippingAddress1,p.shippingAddress2 || '');
    if (slot && !STANDARD_HOUSE_SLOTS.has(slot)) errors.push('Standard house jigging uses accepted Floor, Unit, Suite, or Room formats (A-C, 1-3, or 1A-3C).');
  }
  return errors;
}

/** Recheck after review edits and before exports; case or redundant spaces do not add capacity. */
export function assertUniqueGeneratedAddresses(profiles: readonly Profile[], existing: readonly Profile[] = [], options: { allowConfirmedManualDuplicates?: boolean } = {}): void {
  const ownIds = new Set(profiles.map(p=>p.id));
  const batchGroups = new Set(profiles.map(p=>p.groupId).filter(Boolean));
  const allSavedAddressBatch = profiles.length > 0 && profiles.every(p => !!p.sourceAddressId && !!p.groupId);
  const others = existing.filter(p => !ownIds.has(p.id) && (!allSavedAddressBatch || !p.groupId || batchGroups.has(p.groupId)));
  const seen = new Map(others.map(p=>[shippingVariantKey(p),p]));
  const reserved = new Map(others.map(p=>[houseReservation(p),p]).filter(([key])=>!!key) as [string,Profile][]);
  const manual = new Map<Profile, boolean>();
  const reviewed = (p: Profile) => {
    if (!options.allowConfirmedManualDuplicates) return false;
    if (!manual.has(p)) manual.set(p, !!p.addressManualCorrection && !addressReviewIssues(p).length && hasCurrentAddressCorrection(p));
    return manual.get(p)!;
  };
  for (const p of profiles) {
    const issues = jigAddressIssues(p);
    if (issues.length) throw new Error(issues.join(' '));
    const key = shippingVariantKey(p), previous = seen.get(key);
    if (previous && !reviewed(p) && !reviewed(previous) && !(p.addressRepresentation?.reused || (previous.addressRepresentation?.reused && !jigAddressIssues(previous).length)) && (p.addressVarianceRequired || previous.addressVarianceRequired)) throw new Error(`Duplicate generated shipping address: ${previous.profileName} and ${p.profileName}. Edit or regenerate before saving or exporting.`);
    const reservation = houseReservation(p), used = reservation ? reserved.get(reservation) : undefined;
    if (used && !reviewed(p) && !reviewed(used) && (p.addressVarianceRequired || used.addressVarianceRequired)) throw new Error(`Duplicate generated house secondary choice: ${used.profileName} and ${p.profileName}. Street/St does not release a used secondary choice.`);
    // A manual exception must not hide a collision between two other generated records.
    if (!previous || !reviewed(p) || reviewed(previous)) seen.set(key,p);
    if (reservation && (!used || !reviewed(p) || reviewed(used))) reserved.set(reservation,p);
  }
}
