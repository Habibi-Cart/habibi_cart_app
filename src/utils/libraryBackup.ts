import { validAddressReview } from './addressReviewState';
import {validProfileNotes} from './profileQuickEdits';
import { addressReviewIssues } from './manualAddressCorrection';
import type { Profile, Group, CardReference, SavedAddress, SavedList, Template } from '../types';
import { DEFAULT_TEMPLATE } from './csvHandler';
import { reconcileTemplates } from '../data/templates';
import { createPersonalGroup } from '../data/defaults';
import { migrateProfileLibrary, withoutSecurityCodes } from '../store/libraryMigration';

export interface LibrarySnapshot {
  profiles: Profile[]; groups: Group[]; cards: CardReference[]; savedAddresses: SavedAddress[];
  savedLists: SavedList[]; templates: Template[]; activeTemplateId: string; filterGroupId: string;
}
const object = (v: unknown): v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
const backupAppNames = new Set<unknown>(['Habibi Cart', 'Habibi J1Gs', 'Build-A-Habibi']);
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_BACKUP_PROFILES = 50_000;
const MAX_BACKUP_OTHER_RECORDS = 25_000;

function collection(value:unknown, name:string, required:string[], optional:string[]=[], maxCount = MAX_BACKUP_OTHER_RECORDS): Record<string,unknown>[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array.`);
  if (value.length > maxCount) throw new Error(`${name} exceeds the maximum supported backup size (${maxCount.toLocaleString()}).`);
  const seen=new Set<string>();
  for (const row of value) {
    if (!object(row) || required.some(k=>typeof row[k]!=='string') || optional.some(k=>row[k]!==undefined && typeof row[k]!=='string') || !row.id || seen.has(String(row.id))) throw new Error(`${name} contains an invalid record or duplicate ID.`);
    seen.add(String(row.id));
  }
  return value;
}
export function parseLibraryBackup(json:string): LibrarySnapshot {
  if (typeof json !== 'string' || json.length > MAX_BACKUP_BYTES) throw new Error('This backup file is too large to restore (25 MB limit).');
  const parsed:unknown=withoutSecurityCodes(JSON.parse(json));
  if (!object(parsed) || !Array.isArray(parsed.profiles) || (parsed.appName !== undefined && !backupAppNames.has(parsed.appName))) throw new Error('Choose a Habibi Cart profile library backup.');
  if (parsed.version!==undefined && (typeof parsed.version!=='string' || !/^1\./.test(parsed.version))) throw new Error('This backup version is not supported.');
  const profiles=collection(parsed.profiles,'Profiles',['id','profileName','groupId','email','shippingFirstName','shippingLastName','shippingName','shippingPhone','shippingAddress1','shippingCity','shippingState','shippingZip','shippingCountry'],['shippingAddress2','encryptedCardNumber','encryptedCardCvv'], MAX_BACKUP_PROFILES);
  const groups=collection(parsed.groups ?? [createPersonalGroup()],'Groups',['id','name','color']);
  const cards=collection(parsed.cards ?? [],'Cards',['id','nickname','last4','brand','expirationMonth','expirationYear'],['encryptedCardNumber','encryptedCardCvv']);
  const addresses=collection(parsed.savedAddresses ?? [],'Saved addresses',['id','label','address1','city','state','zip','country']);
  const lists=collection(parsed.savedLists ?? [],'Saved lists',['id','name','type']);
  const templates=collection(parsed.templates ?? [DEFAULT_TEMPLATE],'Templates',['id','name']);
  for (const address of addresses) {
    const a = address.cardAssignment;
    if (a !== undefined && (!object(a) || typeof a.allowReuse !== 'boolean'
      || (a.cardId !== undefined && (typeof a.cardId !== 'string' || !a.cardId))
      || (a.cardIds !== undefined && (!Array.isArray(a.cardIds) || !a.cardIds.length || a.cardIds.some(id => typeof id !== 'string' || !id) || new Set(a.cardIds).size !== a.cardIds.length))
      || (a.cardIds === undefined && a.cardId === undefined))) throw new Error('A saved address has invalid card assignment metadata.');
  }
  for (const p of profiles) {
    if(p.notes!==undefined&&!validProfileNotes(p.notes))throw new Error('A profile has invalid notes.');
    if(p.ignoredWarningContext!==undefined&&(!object(p.ignoredWarningContext)||Object.values(p.ignoredWarningContext).some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))))throw new Error('A profile has invalid warning preferences.');
    if(p.addressReview!==undefined && (!validAddressReview(p.addressReview) || addressReviewIssues(p as unknown as Profile).some(r=>r.includes('metadata is invalid'))))throw new Error('A profile has invalid address review metadata.');
    const a = p.addressCardAssignment;
    if (a !== undefined && (!object(a) || typeof a.allowReuse !== 'boolean' || (a.localityFingerprint !== undefined && (typeof a.localityFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(a.localityFingerprint))) || ['sourceAddressId', 'cardId'].some(key => a[key] !== undefined && typeof a[key] !== 'string') || (a.reason !== undefined && !['missing-source', 'missing-assignment', 'missing-card', 'reuse'].includes(String(a.reason))))) throw new Error('A profile has invalid address-card assignment metadata.');
    if (typeof p.billingSameAsShipping!=='boolean' || typeof p.onlyOneCheckout!=='boolean') throw new Error('A profile has invalid settings.');
    if (p.cardReview !== undefined && (!object(p.cardReview) || typeof p.cardReview.cardId !== 'string' || !p.cardReview.cardId || (p.cardReview.fingerprint !== undefined && (typeof p.cardReview.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(p.cardReview.fingerprint))))) throw new Error('A profile has invalid card review metadata.');
    for (const key of ['lockedFields','uniqueFields']) if (p[key]!==undefined && (!Array.isArray(p[key]) || (p[key] as unknown[]).some(v=>!['name','email','phone','address'].includes(String(v))))) throw new Error('A profile has invalid generation preferences.');
    if(p.baseAddress!==undefined && (!object(p.baseAddress) || typeof p.baseAddress.address1!=='string' || typeof p.baseAddress.address2!=='string')) throw new Error('A profile has an invalid original address.');
    if (p.addressManualCorrection !== undefined) {
      const correction = p.addressManualCorrection;
      if (!object(correction) || ['address1', 'address2', 'previousAddress1', 'previousAddress2'].some(key => typeof correction[key] !== 'string') || ['unitIdentifier', 'detachedSourceAddressId'].some(key => correction[key] !== undefined && typeof correction[key] !== 'string')) throw new Error('A profile has invalid manual address correction metadata.');
    }
    if (object(p.addressManualCorrection)) {
      const correction=p.addressManualCorrection;
      for (const key of ['locality', 'previousLocality']) {
        const value=correction[key];
        if(value!==undefined && (!object(value) || ['city','state','zip','country'].some(field=>typeof value[field]!=='string'))) throw new Error('A profile has invalid address correction locality metadata.');
      }
      if(correction.reviewedFrom!==undefined && (!Array.isArray(correction.reviewedFrom) || correction.reviewedFrom.some(value=>!object(value) || ['address1','address2','city','state','zip','country'].some(field=>typeof value[field]!=='string') || (value.sourceAddressId!==undefined && typeof value.sourceAddressId!=='string')))) throw new Error('A profile has invalid address correction review metadata.');
    }
    if (p.coreIdentity !== undefined) {
      const core = p.coreIdentity;
      if (!object(core) || ['firstName','lastName','billingName','phone','email'].some(k => typeof core[k] !== 'string') || !object(core.payment) || Object.values(core.payment).some(v => v !== undefined && typeof v !== 'string') || (core.catchAllDomain !== undefined && typeof core.catchAllDomain !== 'string')) throw new Error('A profile has an invalid primary identity.');
    }
    if (p.jiggedVariables !== undefined && (!object(p.jiggedVariables) || ['shippingAddress1','shippingAddress2','shippingZip'].some(k => typeof (p.jiggedVariables as Record<string,unknown>)[k] !== 'string'))) throw new Error('A profile has invalid jigged variables.');
    if (p.generationTier !== undefined && !['base_jig','fallback_overflow'].includes(String(p.generationTier))) throw new Error('A profile has an invalid generation tier.');
    if (p.fallbackPermitted !== undefined && typeof p.fallbackPermitted !== 'boolean') throw new Error('A profile has invalid fallback permission.');
    if(p.addressRepresentation!==undefined && (!object(p.addressRepresentation)||p.addressRepresentation.version!==1||typeof p.addressRepresentation.key!=='string'||typeof p.addressRepresentation.reused!=='boolean'))throw new Error('A profile has invalid address representation metadata.');
    if (p.addressJigMode !== undefined && !['standard','advanced'].includes(String(p.addressJigMode))) throw new Error('A profile has an invalid address jigging mode.');
    if (p.addressJigBand !== undefined && (!Number.isInteger(p.addressJigBand) || Number(p.addressJigBand)<0 || Number(p.addressJigBand)>256)) throw new Error('A profile has an invalid address jigging band.');
    if (p.addressAdvancedConfirmed !== undefined && typeof p.addressAdvancedConfirmed !== 'boolean') throw new Error('A profile has invalid advanced jigging confirmation.');
    if (p.addressJigPropertyType !== undefined && !['house','apartment'].includes(String(p.addressJigPropertyType))) throw new Error('A profile has an invalid jigging property type.');
    for (const key of ['addressJigSlot','addressJigSourceKey','addressJigUnitId']) if (p[key] !== undefined && typeof p[key] !== 'string') throw new Error('A profile has invalid address jigging metadata.');
    if (p.smartVariationLimit !== undefined && (!Number.isInteger(p.smartVariationLimit) || Number(p.smartVariationLimit) < 0 || Number(p.smartVariationLimit) > 10000)) throw new Error('A profile has an invalid smart variation limit.');
  }
  for(const a of [...profiles,...addresses]) if(a.addressJigOptions!==undefined) {
    const o=a.addressJigOptions;
    if(!object(o) || (o.addressType!==undefined && !['house','apartment'].includes(String(o.addressType))) || (o.maxFloors!==undefined && o.maxFloors!==1 && o.maxFloors!==2 && o.maxFloors!==3) || (o.additionalMode!==undefined && !['off','fallback','mixed'].includes(String(o.additionalMode)))) throw new Error('Invalid address generation preferences.');
    for(const key of ['allowSyntheticDescriptors','addUnitToLine1','addUnitToLine2','varySuffix','varySpacing','varyCase','varyDirectionals','addRandomPrefix','addHashJig']) if(o[key]!==undefined && typeof o[key]!=='boolean') throw new Error('Invalid address generation switch.');
    for(const [key,allowed] of [['descriptorFamilies',['floor','position','suite','room','level','building']],['additionalTechniques',['prefix','joinedSpacing','spelling','digits','punctuation']]] as const) if(o[key]!==undefined && (!Array.isArray(o[key]) || (o[key] as unknown[]).some(v=>!(allowed as readonly unknown[]).includes(v)))) throw new Error('Invalid address technique selection.');
    if (o.zipPlus4Extensions !== undefined && (!Array.isArray(o.zipPlus4Extensions) || o.zipPlus4Extensions.some(v => typeof v !== 'string' || !/^\d{4}$/.test(v)))) throw new Error('ZIP+4 extensions must contain four digits.');
  }
  for(const l of lists) if(!['email','phone','name'].includes(String(l.type)) || !Array.isArray(l.items) || l.items.some(v=>typeof v!=='string')) throw new Error('Invalid saved list.');
  for(const t of templates) if(!Array.isArray(t.columns) || t.columns.some(v=>typeof v!=='string') || !object(t.mappings) || Object.values(t.mappings).some(v=>typeof v!=='string')) throw new Error('Invalid template columns or mappings.');
  for(const t of templates) if(t.format!==undefined && t.format!=='csv' && t.format!=='json') throw new Error('Invalid template format.');
  const standards = reconcileTemplates(templates as unknown as Template[], typeof parsed.activeTemplateId === 'string' ? parsed.activeTemplateId : undefined);
  return migrateProfileLibrary({profiles,groups,cards,savedAddresses:addresses,savedLists:lists,...standards,filterGroupId:'all'} as unknown as LibrarySnapshot);
}
export const snapshotLibrary = (state:LibrarySnapshot):LibrarySnapshot => structuredClone({profiles:state.profiles,groups:state.groups,cards:state.cards,savedAddresses:state.savedAddresses,savedLists:state.savedLists,...reconcileTemplates(state.templates,state.activeTemplateId),filterGroupId:state.filterGroupId});
