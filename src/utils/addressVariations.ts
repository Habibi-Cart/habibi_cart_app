import { propertyAddressVariants } from './propertyAddress';
import type { AddressJigOptions } from '../types';
export type { AddressJigOptions } from '../types';

export type AddressJig = {
  address1: string; address2: string; description: string; synthetic?: boolean;
  representation?: { version: 1; key: string; reused: boolean };
  zip?: string;
  tier: 'street' | 'secondary' | 'additional'; family: string;
  semanticRoot?: string;
  mode?: 'standard' | 'advanced'; band?: number; slot?: string;
  sourceKey?: string; propertyType?: 'house' | 'apartment'; unitId?: string;
};
const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
export const addressVariationKey = (line1: string, line2 = '') => JSON.stringify([clean(line1).toLowerCase(), clean(line2).toLowerCase()]);
export function shuffle<T>(values: readonly T[], random = Math.random): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
/** Property-aware generation retains the primary street and any actual unit identifier. */
export function enumerateAddressVariations(address1: string, address2 = '', options: AddressJigOptions = {}): AddressJig[] {
  return propertyAddressVariants(address1, address2, options);
}

/** Rotate distinct semantic roots first (keeping each root's cleanest representation first) for maximum diversity. */
function balanced(values: AddressJig[], random: () => number): AddressJig[] {
  const buckets = new Map<string, AddressJig[]>();
  for (const value of values) {
    const key = value.semanticRoot ?? value.family;
    const bucket = buckets.get(key) ?? [];
    bucket.push(value);
    buckets.set(key, bucket);
  }
  // Keep each root's primary representation first (index 0) and shuffle secondary spellings within that root.
  const groups = shuffle(
    [...buckets.values()].map(bucket => [bucket[0], ...shuffle(bucket.slice(1), random)]),
    random
  );
  const result: AddressJig[] = [];
  let round = 0;
  let added = true;
  while (added) {
    added = false;
    for (const group of groups) {
      if (round < group.length) {
        result.push(group[round]);
        added = true;
      }
    }
    round++;
  }
  return result;
}
export function orderAddressVariations(pool: AddressJig[], options: AddressJigOptions = {}, random = Math.random): AddressJig[] {
  const street=pool.filter(a=>a.tier==='street');
  const secondaryAll=pool.filter(a=>a.tier==='secondary');
  // Keep the first (original supplied) secondary representation at the front when present so slot 0 preserves exact component type.
  const secondary = secondaryAll.length > 1 && secondaryAll[0].family === 'components'
    ? [secondaryAll[0], ...balanced(secondaryAll.slice(1), random)]
    : balanced(secondaryAll, random);
  const additionalAll = pool.filter(a => a.tier === 'additional');
  // When Line 1 prefixes are explicitly enabled, surface prefixed+tagged combinations first for maximum Line 1 diversity.
  const additional = options.addRandomPrefix
    ? [
        ...balanced(additionalAll.filter(a => a.family.startsWith('prefix:')), random),
        ...balanced(additionalAll.filter(a => !a.family.startsWith('prefix:')), random)
      ]
    : balanced(additionalAll, random);
  // Legacy "mixed" settings now follow the same strict waterfall as fallback.
  return [...street,...secondary,...additional];
}
export function generateAddressJigs(address1: string,address2='',count=10,options: AddressJigOptions={},random=()=>0.5): AddressJig[] {
  if(!Number.isFinite(count)||count<=0) return [];
  const key=addressVariationKey(address1,address2);
  return orderAddressVariations(enumerateAddressVariations(address1,address2,options).filter(a=>addressVariationKey(a.address1,a.address2)!==key),options,random).slice(0,Math.floor(count));
}
export function getDeterministicAddressJig(address1:string,address2='',index:number,options:AddressJigOptions={}): Pick<AddressJig,'address1'|'address2'|'synthetic'> & Partial<AddressJig> {
  const pool=generateAddressJigs(address1,address2,Number.MAX_SAFE_INTEGER,options,()=>0.5);
  return pool[Math.max(0,Math.floor(Number.isFinite(index)?index:0))] ?? {address1,address2};
}
