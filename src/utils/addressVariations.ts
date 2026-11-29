import { propertyAddressVariants } from './propertyAddress';
import type { AddressJigOptions } from '../types';
export type { AddressJigOptions } from '../types';

export type AddressJig = {
  address1: string; address2: string; description: string; synthetic?: boolean;
  representation?: { version: 1; key: string; reused: boolean };
  zip?: string;
  tier: 'street' | 'secondary' | 'additional'; family: string;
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

/** Shuffle within families, then rotate families for a balanced batch. */
function balanced(values: AddressJig[], random: () => number): AddressJig[] {
  const buckets = new Map<string,AddressJig[]>();
  for (const value of shuffle(values,random)) { const bucket=buckets.get(value.family) ?? []; bucket.push(value); buckets.set(value.family,bucket); }
  const groups = shuffle([...buckets.values()],random); const result: AddressJig[]=[];
  while (groups.some(g=>g.length)) for (const group of groups) { const next=group.pop(); if(next) result.push(next); }
  return result;
}
export function orderAddressVariations(pool: AddressJig[], _options: AddressJigOptions = {}, random = Math.random): AddressJig[] {
  const street=pool.filter(a=>a.tier==='street');
  const secondary=balanced(pool.filter(a=>a.tier==='secondary'),random);
  const additional=balanced(pool.filter(a=>a.tier==='additional'),random);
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
