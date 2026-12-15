import type { AddressReviewProvenance, Profile } from '../types';
import type { AddressReviewSnapshot } from '../types/address';

export const ADDRESS_PROVENANCE_FIELDS = ['baseAddress','sourceAddressId','addressManualCorrection','addressRepresentation','addressJigMode','addressJigBand','addressJigSlot','addressJigSourceKey','addressJigPropertyType','addressJigUnitId','addressAdvancedConfirmed','addressJigTier','addressJigDescription','addressVarianceRequired','shippingAddressType','addressJigOptions','syntheticAddressDescriptor','syntheticFields','unverifiedFields','lockedFields'] as const;
export const ADDRESS_PARTS = ['address1','address2','city','state','zip','country'] as const;
export const BILLING_ADDRESS_FIELDS = ['billingAddress1','billingAddress2','billingCity','billingState','billingZip','billingCountry'] as const;
export const PENDING_ADDRESS_REVIEW = 'Address correction pending review. Confirm or cancel it before completing or exporting this profile.';
export const INVALID_ADDRESS_REVIEW = 'Address review metadata is invalid. Restore a valid reviewed backup before completing or exporting this profile.';
export const LEGACY_ADDRESS_REVIEW = 'An earlier address correction still requires review, but its approved-address snapshot is missing. Restore the prior approved record before completing or exporting.';
const object = (v: unknown): v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const keys = (v: Record<string,unknown>, allowed: readonly string[]) => Object.keys(v).every(k=>allowed.includes(k));
const optionalString=(v:unknown)=>v===undefined || typeof v==='string';
const locality=(v:unknown)=>object(v) && keys(v,['city','state','zip','country']) && ['city','state','zip','country'].every(k=>typeof v[k]==='string');
export const validAddressSnapshot=(v:unknown): v is AddressReviewSnapshot => object(v) && keys(v,[...ADDRESS_PARTS,'sourceAddressId']) && ADDRESS_PARTS.every(k=>typeof v[k]==='string') && optionalString(v.sourceAddressId);
function correction(v:unknown): boolean {
  return object(v) && keys(v,['address1','address2','previousAddress1','previousAddress2','unitIdentifier','detachedSourceAddressId','locality','previousLocality','reviewedFrom'])
    && ['address1','address2','previousAddress1','previousAddress2'].every(k=>typeof v[k]==='string')
    && ['unitIdentifier','detachedSourceAddressId'].every(k=>optionalString(v[k]))
    && ['locality','previousLocality'].every(k=>v[k]===undefined || locality(v[k]))
    && (v.reviewedFrom===undefined || (Array.isArray(v.reviewedFrom) && v.reviewedFrom.every(validAddressSnapshot)));
}
function options(v:unknown): boolean {
  if(!object(v))return false;
  const booleans=['allowSyntheticDescriptors','addUnitToLine2','addUnitToLine1','varySuffix','varySpacing','varyCase','varyDirectionals','addRandomPrefix','addHashJig'];
  if(!keys(v,[...booleans,'addressType','maxFloors','descriptorFamilies','additionalMode','zipPlus4Extensions','additionalTechniques','unitType']))return false;
  if(booleans.some(k=>v[k]!==undefined && typeof v[k]!=='boolean'))return false;
  const choice=(k:string,allowed:unknown[])=>v[k]===undefined || allowed.includes(v[k]);
  const list=(k:string,allowed?:string[])=>v[k]===undefined || (Array.isArray(v[k]) && (v[k] as unknown[]).every(x=>typeof x==='string' && (!allowed || allowed.includes(x))));
  return choice('addressType',['house','apartment']) && choice('maxFloors',[1,2,3]) && choice('additionalMode',['off','fallback','mixed']) && choice('unitType',['floor','suite','apt','unit','mixed'])
    && list('descriptorFamilies',['floor','position','suite','room','level','building']) && list('additionalTechniques',['prefix','joinedSpacing','spelling','digits','punctuation']) && list('zipPlus4Extensions');
}
export function validAddressReview(value:unknown): value is NonNullable<Profile['addressReview']> {
  if(!object(value) || !keys(value,['version','state','approved','provenance','billingAddress','billingSameAsShipping']) || value.version!==1 || !['pending','confirmed','cancelled'].includes(String(value.state)) || !validAddressSnapshot(value.approved) || !validAddressSnapshot(value.billingAddress) || Object.hasOwn(value.billingAddress,'sourceAddressId') || typeof value.billingSameAsShipping!=='boolean' || !object(value.provenance) || !keys(value.provenance,ADDRESS_PROVENANCE_FIELDS))return false;
  const p=value.provenance;
  if(p.addressRepresentation!==undefined && (!object(p.addressRepresentation)||!keys(p.addressRepresentation,['version','key','reused'])||p.addressRepresentation.version!==1||typeof p.addressRepresentation.key!=='string'||typeof p.addressRepresentation.reused!=='boolean'))return false;
  if(['sourceAddressId','addressJigSlot','addressJigSourceKey','addressJigUnitId','addressJigDescription'].some(k=>!optionalString(p[k])))return false;
  for(const k of ['syntheticFields','unverifiedFields','lockedFields'])if(p[k]!==undefined && (!Array.isArray(p[k]) || (p[k] as unknown[]).some(x=>x!=='address')))return false;
  for(const k of ['addressAdvancedConfirmed','addressVarianceRequired','syntheticAddressDescriptor'])if(p[k]!==undefined && typeof p[k]!=='boolean')return false;
  for(const k of ['shippingAddressType','addressJigPropertyType'])if(p[k]!==undefined && !['house','apartment'].includes(String(p[k])))return false;
  if(p.addressJigMode!==undefined && !['standard','advanced'].includes(String(p.addressJigMode)))return false;
  if(p.addressJigTier!==undefined && !['street','secondary','additional'].includes(String(p.addressJigTier)))return false;
  if(p.addressJigBand!==undefined && (!Number.isInteger(p.addressJigBand) || Number(p.addressJigBand)<0 || Number(p.addressJigBand)>256))return false;
  if(p.baseAddress!==undefined && (!object(p.baseAddress) || !keys(p.baseAddress,['address1','address2']) || typeof p.baseAddress.address1!=='string' || typeof p.baseAddress.address2!=='string'))return false;
  if(p.addressManualCorrection!==undefined && !correction(p.addressManualCorrection))return false;
  return (p.addressJigOptions===undefined || options(p.addressJigOptions)) && p.sourceAddressId===value.approved.sourceAddressId;
}
export const addressSnapshot=(p:Profile): AddressReviewSnapshot=>({address1:p.shippingAddress1,address2:p.shippingAddress2 || '',city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry,...(p.sourceAddressId!==undefined?{sourceAddressId:p.sourceAddressId}:{})});
export const sameAddressSnapshot=(a:AddressReviewSnapshot,b:AddressReviewSnapshot)=>[...ADDRESS_PARTS,'sourceAddressId' as const].every(k=>a[k]===b[k]);
export function captureAddressProvenance(p:Profile): AddressReviewProvenance {
  const result=Object.fromEntries(ADDRESS_PROVENANCE_FIELDS.filter(k=>p[k]!==undefined).map(k=>[k,['syntheticFields','unverifiedFields','lockedFields'].includes(k) ? (p[k] as string[]).filter(x=>x==='address') : structuredClone(p[k])])) as AddressReviewProvenance;
  return result;
}
export function approvedAddressProfile(p:Profile): Profile {
  const review=p.addressReview;
  if(!validAddressReview(review))throw new Error(INVALID_ADDRESS_REVIEW);
  const result={...p};for(const k of ADDRESS_PROVENANCE_FIELDS)delete result[k];
  Object.assign(result,review.provenance);
  for(const k of ['syntheticFields','unverifiedFields','lockedFields'] as const)Object.assign(result,{[k]:[...(p[k]??[]).filter(x=>x!=='address'),...(review.provenance[k]??[])]});
  Object.assign(result,{shippingAddress1:review.approved.address1,shippingAddress2:review.approved.address2,shippingCity:review.approved.city,shippingState:review.approved.state,shippingZip:review.approved.zip,shippingCountry:review.approved.country});
  return result;
}
/** Pure metadata checks are also used by the payer accessor without a module cycle. */
export function pendingAddressReview(p:Profile) { return validAddressReview(p.addressReview) && p.addressReview.state==='pending' ? p.addressReview : undefined; }
export function hasLegacyPendingReview(p:Profile): boolean { return !p.addressReview && !!p.incompleteReasons?.some(r=>r.startsWith('You are changing real delivery-location information') && r.includes('Confirm this correction?')); }
