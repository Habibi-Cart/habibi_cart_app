import { addressSnapshot, sameAddressSnapshot, validAddressReview, captureAddressProvenance, approvedAddressProfile, hasLegacyPendingReview, PENDING_ADDRESS_REVIEW, INVALID_ADDRESS_REVIEW, LEGACY_ADDRESS_REVIEW } from './addressReviewState';
﻿import type { Profile } from '../types';
import type { AddressReviewSnapshot } from '../types/address';
import { billingAddressValue } from './profileIdentity';
import { isBareUnitIdentifier, jigAddressIssues, parsePropertyAddress } from './propertyAddress';
import { shippingErrors } from './shippingValidation';
import { parseUsAddress } from './uspsAddressParser';

export const SHIPPING_ADDRESS_FIELDS = ['shippingAddress1', 'shippingAddress2', 'shippingCity', 'shippingState', 'shippingZip', 'shippingCountry'] as const;
export const MANUAL_CORRECTION_BILLING_FIELDS = ['billingSameAsShipping', 'billingName', 'billingFirstName', 'billingLastName', 'billingPhone', 'billingAddress1', 'billingAddress2', 'billingCity', 'billingState', 'billingZip', 'billingCountry'] as const;
const snapshot = addressSnapshot;
const locality = (p: Profile) => ({city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry});
const normalized = (s: string | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/** Validation must see entered billing values, including existing errors, after address metadata changes. */
export function confirmedCorrectionBilling(p: Partial<Profile>): Partial<Profile> {
  const correction = p.addressManualCorrection;
  if (!correction || correction.address1 !== p.baseAddress?.address1 || correction.address2 !== p.baseAddress?.address2) return {};
  return Object.fromEntries(MANUAL_CORRECTION_BILLING_FIELDS.filter(key => Object.hasOwn(p, key)).map(key => [key, p[key]]));
}

export function hasConfirmedBareUnit(p: Profile): boolean {
  const confirmation = p.addressManualCorrection;
  return !!confirmation && isBareUnitIdentifier(p.shippingAddress2 || '')
    && confirmation.unitIdentifier === p.shippingAddress2!.trim().toUpperCase()
    && p.addressJigUnitId === confirmation.unitIdentifier
    && p.baseAddress?.address1 === confirmation.address1 && p.baseAddress?.address2 === confirmation.address2
    && (!confirmation.locality || (['city','state','zip','country'] as const).every(key=>normalized(confirmation.locality![key])===normalized(locality(p)[key])));
}

export interface AddressChangeAssessment {
  kind: 'unchanged' | 'formatting' | 'secondary-designation' | 'secondary-identifier' | 'street' | 'locality' | 'ambiguous';
  changes: string[];
  requiresConfirmation: boolean;
}
/** Fresh flat fields are authoritative. Unknown syntax is never certified by a legacy formatter. */
export function assessAddressChange(before: Profile | undefined, next: Profile): AddressChangeAssessment {
  const result = (kind: AddressChangeAssessment['kind'], changes: string[] = []): AddressChangeAssessment => ({kind,changes,requiresConfirmation:kind !== 'unchanged' && kind !== 'formatting'});
  const bare = isBareUnitIdentifier(next.shippingAddress2 || '') && !hasConfirmedBareUnit(next);
  if (!before) return bare ? result('ambiguous',['Bare unit identifier needs explicit confirmation.']) : result('unchanged');
  if (SHIPPING_ADDRESS_FIELDS.every(key => (before[key] || '') === (next[key] || ''))) return bare ? result('ambiguous',['Bare unit identifier needs explicit confirmation.']) : result('unchanged');
  const a = parseUsAddress(snapshot(before)), b = parseUsAddress(snapshot(next));
  // An already confirmed bare identifier remains bare; only compare the street around it.
  const confirmedBare = hasConfirmedBareUnit(before) && normalized(before.shippingAddress2) === normalized(next.shippingAddress2);
  const left = confirmedBare ? parseUsAddress({...snapshot(before),address2:''}) : a;
  const right = confirmedBare ? parseUsAddress({...snapshot(next),address2:''}) : b;
  const changes: string[] = [];
  let kind: AddressChangeAssessment['kind'] = 'formatting';
  for (const [key,label] of [['city','City'],['state','State'],['zip','ZIP'],['country','Country']] as const) {
    if (normalized(a.original[key]) !== normalized(b.original[key])) { changes.push(`${label}: ${a.original[key] || '(blank)'} → ${b.original[key] || '(blank)'}`);kind='locality'; }
  }
  for (const [key,label] of [['primaryNumber','Primary number'],['predirectional','Street predirectional'],['name','Street name'],['suffix','Street suffix'],['postdirectional','Street postdirectional']] as const) {
    if (normalized(left.street[key]?.value) !== normalized(right.street[key]?.value) || (key === 'primaryNumber' && left.street.primaryNumber?.kind !== right.street.primaryNumber?.kind)) {
      changes.push(`${label}: ${left.street[key]?.raw || '(none)'} → ${right.street[key]?.raw || '(none)'}`);if(kind==='formatting')kind='street';
    }
  }
  const count=Math.max(left.secondary.length,right.secondary.length);
  for(let i=0;i<count;i++) {
    const old=left.secondary[i],current=right.secondary[i];
    if(old?.type!==current?.type) {changes.push(`Secondary designation: ${old?.type || '(none)'} → ${current?.type || '(none)'}`);if(kind==='formatting')kind='secondary-designation';}
    if(normalized(old?.identifier?.value)!==normalized(current?.identifier?.value)) {changes.push(`${current?.type || old?.type || 'Secondary'} identifier: ${old?.identifier?.raw || '(none)'} → ${current?.identifier?.raw || '(none)'}`);if(kind==='formatting')kind='secondary-identifier';}
  }
  const unit = b.secondary.find(c => ['APT','STE','UNIT','#'].includes(c.type))?.identifier?.value;
  if (before.addressJigUnitId && normalized(before.addressJigUnitId) !== normalized(unit ?? (confirmedBare ? next.shippingAddress2 : ''))) {
    changes.push(`Stored generation metadata expects unit ${before.addressJigUnitId}; confirming updates it to the entered unit.`);
    if(kind==='formatting')kind='secondary-identifier';
  }
  if(bare || left.status!=='parsed' || right.status!=='parsed') {
    changes.push('Address components are unresolved or ambiguous; exact entered text will be retained.');
    if(kind!=='locality')kind='ambiguous';
  }
  return result(kind,changes);
}

/** A later formatting alias may retain an already approved delivery identity. */
export function hasCurrentAddressCorrection(next: Profile): boolean {
  const c=next.addressManualCorrection;
  if(!c || c.address1!==next.baseAddress?.address1 || c.address2!==next.baseAddress?.address2)return false;
  if(!c.locality)return c.address1===next.shippingAddress1 && c.address2===(next.shippingAddress2 || '');
  const target={...next,shippingAddress1:c.address1,shippingAddress2:c.address2,shippingCity:c.locality.city,shippingState:c.locality.state,shippingZip:c.locality.zip,shippingCountry:c.locality.country};
  return !assessAddressChange(target,next).requiresConfirmation;
}
function reviewConfirmed(before: Profile | undefined, next: Profile): boolean {
  const c=next.addressManualCorrection;
  const from=before && snapshot(before);
  return !!from && !!c?.locality && !next.sourceAddressId && hasCurrentAddressCorrection(next)
    && !!c.reviewedFrom?.some(old=>['address1','address2','city','state','zip','country','sourceAddressId'].every(key=>old[key as keyof AddressReviewSnapshot]===from[key as keyof AddressReviewSnapshot]));
}


export function addressReviewIssues(p: Profile): string[] {
  const review=p.addressReview;
  if(review===undefined)return hasLegacyPendingReview(p)?[LEGACY_ADDRESS_REVIEW]:[];
  if(!validAddressReview(review))return [INVALID_ADDRESS_REVIEW];
  if(review.state==='pending')return [PENDING_ADDRESS_REVIEW];
  if(review.state==='cancelled')return sameAddressSnapshot(addressSnapshot(p),review.approved)?[]:[INVALID_ADDRESS_REVIEW];
  return hasCurrentAddressCorrection(p) && !!p.addressManualCorrection?.reviewedFrom?.some(a=>sameAddressSnapshot(a,review.approved))?[]:[INVALID_ADDRESS_REVIEW];
}
const reviewEnvelope=(p:NonNullable<Profile['addressReview']>)=>JSON.stringify({...p,state:'pending'});
/** Stage only the edited record. Nothing is inferred or migrated across the library. */
export function preserveAddressReview(before: Profile | undefined, next: Profile): Profile {
  const previous=before?.addressReview;
  if(previous!==undefined && !validAddressReview(previous))return {...next,addressReview:previous};
  if(previous && addressReviewIssues(before!).includes(INVALID_ADDRESS_REVIEW))return {...next,addressReview:previous};
  if(next.addressReview!==undefined && !validAddressReview(next.addressReview))return next;
  if(previous?.state==='pending') {
    const offered=next.addressReview;
    if(offered && offered.state!=='pending' && reviewEnvelope(offered)===reviewEnvelope(previous) && !addressReviewIssues(next).length)return next;
    return {...next,addressReview:previous};
  }
  let current=next;
  if(previous && next.addressReview && reviewEnvelope(previous)===reviewEnvelope(next.addressReview))current={...next,addressReview:undefined};
  if(current.addressReview || hasLegacyPendingReview(current))return current;
  if(!assessAddressChange(before,current).requiresConfirmation || reviewConfirmed(before,current))return current;
  const approved=before ?? current;
  return {...current,addressReview:{version:1,state:'pending',approved:addressSnapshot(approved),provenance:captureAddressProvenance(approved),billingAddress:{address1:billingAddressValue(approved,'Address1'),address2:billingAddressValue(approved,'Address2'),city:billingAddressValue(approved,'City'),state:billingAddressValue(approved,'State'),zip:billingAddressValue(approved,'Zip'),country:billingAddressValue(approved,'Country')},billingSameAsShipping:approved.billingSameAsShipping}};
}

const property = (p: Profile) => parsePropertyAddress(p.shippingAddress1, p.shippingAddress2 || '', isBareUnitIdentifier(p.shippingAddress2 || '') ? 'apartment' : p.addressJigOptions?.addressType ?? p.shippingAddressType);
const addressIssues = (p: Profile) => [...jigAddressIssues(p), ...shippingErrors({ address1: p.shippingAddress1, address2: p.shippingAddress2 || '', city: p.shippingCity, state: p.shippingState, zip: p.shippingZip, country: p.shippingCountry, phone: p.shippingPhone, addressType: p.shippingAddressType || 'auto' }, { unitConfirmed: hasConfirmedBareUnit(p) })];

export function manualAddressWarning(before: Profile | undefined, next: Profile): string | undefined {
  if(next.addressReview!==undefined && !validAddressReview(next.addressReview))return INVALID_ADDRESS_REVIEW;
  if(hasLegacyPendingReview(next))return LEGACY_ADDRESS_REVIEW;
  if(before?.addressReview?.state==='pending' && validAddressReview(next.addressReview) && next.addressReview.state!=='pending' && reviewEnvelope(before.addressReview)===reviewEnvelope(next.addressReview) && !addressReviewIssues(next).length)return undefined;
  const pending=validAddressReview(next.addressReview) && next.addressReview.state==='pending';
  if(pending)before=approvedAddressProfile(next);
  const assessment=assessAddressChange(before,next);
  if(!pending && (!assessment.requiresConfirmation || reviewConfirmed(before,next)))return undefined;
  const previous=before ? property(before).unitIdentifier || '(none)' : '(none)', unit=property(next).unitIdentifier || '(none)';
  const display=(p:Profile | undefined)=>p ? SHIPPING_ADDRESS_FIELDS.map(key=>p[key] || '(blank)').join(' | ') : '(none)';
  return [
    `You are changing real delivery-location information (unit ${previous} → ${unit}). Confirm that the entered address is correct.`,
    ...assessment.changes,
    `Previous (line 1 | line 2 | city | state | ZIP | country): ${display(before)}\nEntered: ${display(next)}`,
    isBareUnitIdentifier(next.shippingAddress2 || '') && !hasConfirmedBareUnit(next) ? `Treat "${next.shippingAddress2}" as the actual unit identifier.` : '',
    before && next.billingSameAsShipping ? 'Billing same as shipping will be turned off and the current billing address retained. Billing contact and payment details will stay unchanged.' : '',
    next.sourceAddressId ? 'The Saved Library source link will be removed from this profile. The saved source address will not change.' : '',
    next.addressCardAssignment ? 'The address-specific card association will need review after this correction. Payment data will be retained; explicitly select a manual card before completing.' : '',
    'Confirm this correction? Cancel restores the previous address.'
  ].filter(Boolean).join('\n\n');
}

/** Restore only address state, keeping unrelated edits and explicit payment choices. */
export function cancelAddressCorrection(before: Profile, next: Profile): Profile {
  const review=next.addressReview ?? before.addressReview;
  if(review!==undefined && !validAddressReview(review))throw new Error(INVALID_ADDRESS_REVIEW);
  if(review?.state==='pending')before=approvedAddressProfile({...next,addressReview:review});
  const result={...next,...(review?.state==='pending'?{addressReview:{...review,state:'cancelled' as const}}:{})};
  const keys=[...SHIPPING_ADDRESS_FIELDS,'baseAddress','addressManualCorrection','sourceAddressId','addressRepresentation','addressJigMode','addressJigBand','addressJigSlot','addressJigSourceKey','addressJigPropertyType','addressJigUnitId','addressAdvancedConfirmed','addressJigTier','addressJigDescription','addressVarianceRequired','shippingAddressType','addressJigOptions','syntheticAddressDescriptor'] as const;
  for(const key of keys) { if(Object.hasOwn(before,key)) Object.assign(result,{[key]:before[key]});else delete result[key]; }
  for(const key of ['syntheticFields','unverifiedFields','lockedFields'] as const) {
    const fields=[...(next[key] ?? []).filter(field=>field!=='address'),...(before[key] ?? []).filter(field=>field==='address')];
    if(before[key] || next[key])Object.assign(result,{[key]:fields});else delete result[key];
  }
  return result;
}

/** Call only after explicit confirmation. Never edits the saved source or payer. */
export function confirmManualAddressCorrection(before: Profile | undefined, next: Profile): Profile {
  if (!manualAddressWarning(before, next)) return next;
  const review=next.addressReview ?? before?.addressReview;
  if(review!==undefined && !validAddressReview(review))throw new Error(INVALID_ADDRESS_REVIEW);
  if(hasLegacyPendingReview(next))throw new Error(LEGACY_ADDRESS_REVIEW);
  if(review?.state==='pending')before=approvedAddressProfile({...next,addressReview:review});
  const components=parseUsAddress(snapshot(next));
  const hasUnit=components.secondary.some(c=>['APT','STE','UNIT','#'].includes(c.type));
  const type=components.status==='parsed' ? (hasUnit?'apartment':'house') : isBareUnitIdentifier(next.shippingAddress2 || '') ? 'apartment' : before?.shippingAddressType ?? before?.addressJigPropertyType ?? 'house';
  const unitIdentifier=isBareUnitIdentifier(next.shippingAddress2 || '') ? next.shippingAddress2!.trim().toUpperCase() : components.secondary.find(c=>['APT','STE','UNIT','#'].includes(c.type))?.identifier?.value;
  const old = before?.baseAddress ?? { address1: before?.shippingAddress1 || '', address2: before?.shippingAddress2 || '' };
  const prior = before?.addressManualCorrection;
  const reviewedFrom=[...(prior?.reviewedFrom ?? [])];
  if(before && !reviewedFrom.some(old=>JSON.stringify(old)===JSON.stringify(snapshot(before))))reviewedFrom.push(snapshot(before));
  const detachedSourceAddressId = next.sourceAddressId ?? prior?.detachedSourceAddressId;
  const result: Profile = {
    ...next,
    addressReview:review?.state==='pending'?{...review,state:'confirmed'}:undefined,
    baseAddress: { address1: next.shippingAddress1, address2: next.shippingAddress2 || '' },
    addressManualCorrection: {
      address1: next.shippingAddress1, address2: next.shippingAddress2 || '', unitIdentifier, locality:locality(next),
      previousAddress1: prior?.previousAddress1 ?? old.address1, previousAddress2: prior?.previousAddress2 ?? old.address2,
      ...(before ? {previousLocality:prior?.previousLocality ?? locality(before)} : {}), reviewedFrom,
      ...(detachedSourceAddressId ? { detachedSourceAddressId } : {})
    },
    sourceAddressId: undefined,
    addressJigUnitId: unitIdentifier, addressJigPropertyType: type,
    addressRepresentation: undefined, addressJigMode: undefined, addressJigBand: undefined, addressJigSlot: undefined,
    addressJigSourceKey: undefined, addressAdvancedConfirmed: undefined, addressJigTier: undefined,
    addressVarianceRequired: undefined,
    addressJigDescription: `Manual delivery-location correction confirmed.${detachedSourceAddressId ? ' Saved Library source link removed; saved source unchanged.' : ''}`,
    shippingAddressType: type, addressJigOptions: { ...next.addressJigOptions, addressType: type },
    syntheticAddressDescriptor: false, syntheticFields: next.syntheticFields?.filter(field => field !== 'address'),
    lockedFields: [...new Set([...(next.lockedFields ?? []), 'address' as const])]
  };
  if (before && next.billingSameAsShipping) {
    result.billingSameAsShipping = false;
    for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) result[`billing${field}`] = review?.state==='pending' ? review.billingAddress[({Address1:'address1',Address2:'address2',City:'city',State:'state',Zip:'zip',Country:'country'} as const)[field]] : billingAddressValue(before, field);
  }
  const previousIssues = new Set(addressIssues(next)), remainingIssues = new Set(addressIssues(result));
  result.incompleteReasons = next.incompleteReasons?.filter(reason => reason!==PENDING_ADDRESS_REVIEW && !reason.startsWith('You are changing real delivery-location information') && (!previousIssues.has(reason) || remainingIssues.has(reason)));
  return result;
}
