import type { CardReference, Profile } from '../types';
import { billingAddressValue, billingContact, captureCoreIdentity, paymentFields, preserveCoreIdentity } from './profileIdentity';
import { normalizeCountry, normalizeState } from './regionNames';

/** Editing a profile never changes its linked card; return conflicts for the editor to display. */
export function billingContactConflicts(profile: Profile, card?: CardReference, before?: Profile): string[] {
  if (!card || profile.cardId !== card.id) return [];
  if (before && before.cardId === profile.cardId && (['billingName', 'billingFirstName', 'billingLastName', 'billingPhone'] as const).every(key => before[key] === profile[key])) return [];
  const conflicts: string[] = [];
  const nameKey = (value = '') => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const name = profile.billingName || [profile.billingFirstName, profile.billingLastName].filter(Boolean).join(' ');
  if (nameKey(name) !== nameKey(card.cardholderName)) conflicts.push('Billing name conflicts with the linked cardholder. Review the billing name or explicitly choose a different card.');
  const phoneKey = (value: string) => {
    const digits = value.replace(/\D/g, '');
    return ['US', 'CA'].includes(card.billing?.country?.toUpperCase() || '') && digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  };
  if (card.billing?.phone?.trim() && phoneKey(profile.billingPhone || '') !== phoneKey(card.billing.phone)) conflicts.push('Billing phone conflicts with the linked card\'s saved billing phone. Review the billing phone or explicitly choose a different card.');
  return conflicts;
}

/** Export reviews the live card's authority without loading its billing into the profile. */
export function billingExportConflicts(profile: Profile, card?: CardReference): string[] {
  if (!card || profile.cardId !== card.id) return [];
  const reviewCard = card.billing ? { ...card, billing: { ...card.billing, country: normalizeCountry(card.billing.country) } } : card;
  const conflicts = billingContactConflicts({ ...profile, ...billingContact(profile) }, reviewCard);
  if (!card.billing) return conflicts;
  const country = normalizeCountry(card.billing.country);
  const key = (value = '') => value.trim().replace(/\s+/g, ' ').toLowerCase();
  for (const [field, label] of [['Address1', 'street address'], ['Address2', 'address line 2'], ['City', 'city'], ['State', 'state'], ['Zip', 'postal code'], ['Country', 'country']] as const) {
    const actual = billingAddressValue(profile, field);
    const saved = card.billing[({ Address1: 'address1', Address2: 'address2', City: 'city', State: 'state', Zip: 'zip', Country: 'country' } as const)[field]] || '';
    const comparable = (value: string) => field === 'Country' ? normalizeCountry(value) : field === 'State' ? normalizeState(value, country) : value;
    if (key(comparable(actual)) !== key(comparable(saved))) conflicts.push(`Billing ${label} conflicts with the linked card's saved billing. Review the profile or explicitly choose a different card.`);
  }
  return conflicts;
}

/** Apply only changed fields while preserving the primary payer. */
export function synchronizeGeneratedProfile(before: Profile, after: Profile): Profile {
  const changes = Object.fromEntries(Object.entries(after).filter(([key,value]) => value !== before[key as keyof Profile])) as Partial<Profile>;
  return mergeProfileUpdates(before, changes);
}

/** Keep derived display/export fields consistent after any profile edit. */
export function mergeProfileUpdates(
  profile: Profile,
  updates: Partial<Profile>
): Profile {
  const merged = { ...profile, ...updates };
  // Historical string-only dismissals have no digest. Reassess them conservatively after contact edits.
  const warningInputs=['email','shippingName','shippingFirstName','shippingLastName','shippingPhone','shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip','shippingCountry','cardId','expirationMonth','expirationYear'];
  if(profile.ignoredWarnings?.length && warningInputs.some(key=>Object.hasOwn(updates,key)&&updates[key as keyof Profile]!==profile[key as keyof Profile]))merged.ignoredWarnings=profile.ignoredWarnings.filter(message=>!!profile.ignoredWarningContext?.[message]);
  // UI metadata/status/contact-only edits must not rebaseline an inconsistent payer or address.
  const passiveKeys=new Set(['notes','ignoredWarnings','ignoredWarningContext','status','incompleteReasons','groupId','onlyOneCheckout','updatedAt']);
  if(Object.entries(updates).every(([key,value])=>passiveKeys.has(key)||JSON.stringify(value)===JSON.stringify(profile[key as keyof Profile])))return merged;
  if (merged.matchProfileNameToEmail && merged.email) merged.profileName = merged.email;
  else if (merged.matchProfileNameToFullName) {
    const full = [merged.shippingFirstName, merged.shippingLastName].filter(Boolean).join(' ').trim() || merged.shippingName?.trim();
    if (full) merged.profileName = full;
  }
  if (
    updates.shippingName === undefined &&
    (updates.shippingFirstName !== undefined ||
      updates.shippingLastName !== undefined)
  ) {
    merged.shippingName = [merged.shippingFirstName, merged.shippingLastName]
      .filter(Boolean)
      .join(' ');
  }
  if (
    updates.email !== undefined &&
    profile.accountEmail === profile.email &&
    updates.accountEmail === undefined
  )
    merged.accountEmail = updates.email;
  // A mailbox-only edit must not manufacture missing legacy payer fields or resynchronize its address.
  const mailboxIdentity=profile.coreIdentity?{...structuredClone(profile.coreIdentity),email:merged.email}:undefined;
  if(updates.email!==undefined&&Object.entries(updates).every(([key,value])=>['email','accountEmail','groupId','updatedAt'].includes(key)||(key==='coreIdentity'&&JSON.stringify(value)===JSON.stringify(mailboxIdentity))||JSON.stringify(value)===JSON.stringify(profile[key as keyof Profile]))){
    if(mailboxIdentity)merged.coreIdentity=mailboxIdentity;
    return merged;
  }
  // Preserve even unfinished/imported payer snapshots verbatim on a name-only edit.
  // Full editor saves include unchanged fields, so compare values rather than key presence.
  const nameEditKeys = new Set(['shippingFirstName', 'shippingLastName', 'shippingName', 'profileName', 'matchProfileNameToFullName', 'matchProfileNameToEmail', 'status', 'incompleteReasons', 'updatedAt']);
  const hasShippingName = ['shippingFirstName', 'shippingLastName', 'shippingName'].some(key => Object.hasOwn(updates, key));
  if (hasShippingName && Object.entries(updates).every(([key, value]) => nameEditKeys.has(key) || JSON.stringify(value) === JSON.stringify(profile[key as keyof Profile]))) return merged;
  const contactIdentityOnly=!!updates.coreIdentity && Object.entries(updates).every(([key,value])=>['coreIdentity','billingName','billingFirstName','billingLastName','email','accountEmail','groupId','updatedAt','notes','status','incompleteReasons','ignoredWarnings','ignoredWarningContext'].includes(key)||JSON.stringify(value)===JSON.stringify(profile[key as keyof Profile]));
  if (merged.billingSameAsShipping && !contactIdentityOnly) {
    for (const field of [
      'Address1',
      'Address2',
      'City',
      'State',
      'Zip',
      'Country'
    ] as const) {
      merged[`billing${field}`] = merged[`shipping${field}`];
    }
  } else if (
    updates.billingName === undefined &&
    (updates.billingFirstName !== undefined ||
      updates.billingLastName !== undefined)
  ) {
    merged.billingName = [merged.billingFirstName, merged.billingLastName]
      .filter(Boolean)
      .join(' ');
  }
  // Billing identity and card tokens never follow shipping-name edits.
  const identity = updates.coreIdentity ?? profile.coreIdentity ?? captureCoreIdentity(profile);
  // Editing an explicitly configured mailbox/contact updates the contact snapshot, not the payer's name.
  const nextIdentity = structuredClone(identity);
  if (updates.email !== undefined) nextIdentity.email = merged.email;
  // Full editor saves include unchanged fields too; only changed name fields choose the name source.
  const nameChanged = updates.billingName !== undefined && updates.billingName !== profile.billingName;
  const partsChanged = (['billingFirstName', 'billingLastName'] as const).some(key => updates[key] !== undefined && updates[key] !== profile[key]);
  if (nameChanged) {
    nextIdentity.billingName = updates.billingName!.trim().replace(/\s+/g, ' ');
    const [first = '', ...rest] = nextIdentity.billingName.split(' ');
    nextIdentity.firstName = first;
    nextIdentity.lastName = rest.join(' ');
  } else if (partsChanged) {
    nextIdentity.firstName = merged.billingFirstName || '';
    nextIdentity.lastName = merged.billingLastName || '';
    nextIdentity.billingName = [nextIdentity.firstName, nextIdentity.lastName].filter(Boolean).join(' ');
  }
  // Full bulk/editor saves include unchanged billing fields; those must not rebaseline a stale payer snapshot.
  const phoneChanged = updates.billingPhone !== undefined && updates.billingPhone !== profile.billingPhone;
  if (phoneChanged) nextIdentity.phone = updates.billingPhone!;
  if ((nameChanged || partsChanged || phoneChanged) && !profile.coreIdentity && !updates.coreIdentity) {
    // Capturing an imported payer must not invent a cardholder name during a billing edit.
    nextIdentity.payment = Object.fromEntries(paymentFields.map(key => [key, profile[key]]));
  }
  const result=preserveCoreIdentity(merged, nextIdentity);
  // Existing flat/core disagreements remain validation errors until an explicit payer edit resolves them.
  // Unrelated/full-form saves must not silently restore an older payer snapshot over the flat fields.
  const retain=(key:'billingName'|'billingFirstName'|'billingLastName'|'billingPhone')=>{if(Object.hasOwn(profile,key))result[key]=profile[key];else delete result[key];};
  if(!nameChanged&&!partsChanged&&(profile.coreIdentity||contactIdentityOnly||['billingName','billingFirstName','billingLastName'].some(key=>Object.hasOwn(updates,key))))for(const key of ['billingName','billingFirstName','billingLastName']as const)retain(key);
  if(!phoneChanged&&(profile.coreIdentity||contactIdentityOnly||Object.hasOwn(updates,'billingPhone')))retain('billingPhone');
  if(contactIdentityOnly){if(Object.hasOwn(profile,'jiggedVariables'))result.jiggedVariables=profile.jiggedVariables;else delete result.jiggedVariables;}
  return result;
}
