import type { CardReference, Profile, ProfileNote } from '../types';
import { captureCoreIdentity,billingAddressValue } from './profileIdentity';
import { linkedCardIssues } from './cardConsistency';
import { jigFirstName, jigLastName, type NameJigMode } from './jigEngine';
import { isValidNameComponent } from './nameControls';

export type QuickField = 'profileName'|'email'|'shippingPhone'|'shippingName'|'shippingFirstName'|'shippingLastName'|'groupId'|'status';
export function quickEditChanges(p: Profile, field: QuickField, value: string, groupIds: readonly string[]): Partial<Profile> {
  if (field==='groupId' && !groupIds.includes(value)) throw new Error('Choose an existing group.');
  if (field==='status' && !['complete','incomplete'].includes(value)) throw new Error('Choose Active or Incomplete.');
  if (p.status!=='incomplete' && ['shippingName','shippingFirstName','shippingLastName'].includes(field) && !isValidNameComponent(value)) throw new Error('Enter a valid shipping name, or save unfinished work as Incomplete.');
  const changes: Partial<Profile> = {[field]:value};
  if(field==='profileName')Object.assign(changes,{matchProfileNameToEmail:false,matchProfileNameToFullName:false});
  // An explicit mailbox edit updates its contact snapshot, never its payer/payment identity.
  if(field==='email' && p.coreIdentity) changes.coreIdentity={...structuredClone(p.coreIdentity),email:value.trim()};
  return changes;
}

/** Only names are proposed. No card binding, phone or address synchronization runs here. */
export function billingNameCorrection(p: Profile, cards: readonly CardReference[]): {name?: string; changes?: Partial<Profile>; reason?: string} {
  const card=cards.find(c=>c.id===p.cardId);
  if(!card)return {reason:'No linked Card Vault card is available. Review the payment reference.'};
  if(linkedCardIssues(p,cards).length)return {reason:'Refresh and review the linked card before fixing billing. Its payment reference is missing, stale or inconsistent.'};
  const name=card.cardholderName?.trim().replace(/\s+/g,' ');
  if(!name || !isValidNameComponent(name))return {reason:'The linked card has no trustworthy cardholder name. Review it in Card Vault.'};
  const [firstName='',...rest]=name.split(' '),lastName=rest.join(' '),core=captureCoreIdentity(p);
  if(!p.coreIdentity)core.phone=p.billingPhone??'';
  const key=(s='')=>s.trim().replace(/\s+/g,' ').toLowerCase();
  if(key(p.billingName)===key(name) && (!p.coreIdentity || (key(core.billingName)===key(name)&&key([p.billingFirstName,p.billingLastName].join(' '))===key(name))))return {};
  if(!p.coreIdentity&&p.billingSameAsShipping&&(['Address1','Address2','City','State','Zip','Country']as const).some(field=>billingAddressValue(p,field)!==(p[`shipping${field}`]||'')))return {reason:'Legacy billing and shipping addresses differ while linked. Review the billing-address link before an automatic name-only correction.'};
  return {name,changes:{billingName:name,billingFirstName:firstName,billingLastName:lastName,coreIdentity:{...core,firstName,lastName,billingName:name,payment:{...core.payment}}}};
}

export function proposedNameJig(p: Profile, component:'first'|'last'|'both', mode:NameJigMode='family'): string {
  return proposedNameComponents(p,component,mode).shippingName;
}
export function proposedNameComponents(p:Profile,component:'first'|'last'|'both',mode:NameJigMode='family'){
 const shippingFirstName=component==='last'?p.shippingFirstName:jigFirstName(p.shippingFirstName,undefined,mode),shippingLastName=component==='first'?p.shippingLastName:jigLastName(p.shippingLastName);
 return {shippingFirstName,shippingLastName,shippingName:[shippingFirstName,shippingLastName].filter(Boolean).join(' ')};
}
export function validProfileNotes(value:unknown): value is ProfileNote[] {
  if(!Array.isArray(value)||value.length>100)return false;
  const ids=new Set<string>();
  return value.every(n=>{if(!n||typeof n!=='object'||Array.isArray(n)||Object.keys(n).some(k=>!['id','text','createdAt','updatedAt'].includes(k))||['id','text','createdAt','updatedAt'].some(k=>typeof n[k]!=='string')||!n.id||!n.text.trim()||n.text.length>10000||ids.has(n.id))return false;ids.add(n.id);return true;});
}
