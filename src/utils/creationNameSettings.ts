import type {SavedAddress} from '../types';
import {firstNameCandidates,firstNameVariants,surnameCandidates,type NameConfiguration} from '../data/nameVariations';
import {shuffle} from './addressVariations';
import {seededRandom} from './generationInputs';
import type {AddressJigRow} from './addressJigBatch';
import {emptyNameControls,isValidNameComponent,nameControlErrors,nameList,type NameComponentControl,type NameControls} from './nameControls';

export type NameKey = keyof NameControls;
export type CreationNameSettings = NameConfiguration & {
  independent?: boolean; savedFirstVariations?: boolean;
  /** Wizard draft only, keyed by source Saved Library ID, never by profile/row index. */
  addressOverrides?: Record<string,Partial<NameControls>>;
  allowPartial?: boolean;
};
export const nameKeys = ['firstName','lastName'] as const;
export const sourceNameComponent=(address:SavedAddress|undefined,key:NameKey):string=>typeof address?.[key]==='string'?address[key].trim():'';
export const namePartLabel = (key:NameKey) => key==='firstName'?'first':'last';
export const nameMethod = (names:CreationNameSettings,c:NameComponentControl) => c.generationMethod??names.mode;
export function effectiveNameControl(names:CreationNameSettings,key:NameKey,addressId?:string):NameComponentControl {
  return (addressId?names.addressOverrides?.[addressId]?.[key]:undefined)??names.components?.[key]??emptyNameControls()[key];
}
export function nameReference(names:CreationNameSettings,key:NameKey,address?:SavedAddress):string {
  return (address?names.addressOverrides?.[address.id]?.[key]?.reference?.trim():undefined)||names.components?.[key].reference?.trim()||names[key].trim()||sourceNameComponent(address,key);
}
export function componentNameOptions(names:CreationNameSettings,key:NameKey,address?:SavedAddress):NameConfiguration {
  const c=effectiveNameControl(names,key,address?.id),reference=nameReference(names,key,address),mode=nameMethod(names,c);
  return {...names,components:undefined,mode,firstName:key==='firstName'?reference:'',lastName:key==='lastName'?reference:'',gender:key==='firstName'?(c.gender??names.gender):'mixed',sameInitial:key==='firstName'?(c.sameInitial??names.sameInitial):false};
}
export function componentNameSummary(names:CreationNameSettings,key:NameKey,addressId?:string):string {
  const c=effectiveNameControl(names,key,addressId);
  return c.mode==='generate'?`${nameMethod(names,c)==='smart'?'Smart Name Variation':'Random'}`:c.mode==='set'?`Set: ${c.value.trim()||'(unfinished)'}`:c.mode==='list'?'Custom list':'Keep saved';
}
export function updateAddressNameOverride(names:CreationNameSettings,id:string,key:NameKey,value?:NameComponentControl):CreationNameSettings {
  const addressOverrides={...names.addressOverrides},entry={...addressOverrides[id]};
  if(value)entry[key]={...value};else delete entry[key];
  if(Object.keys(entry).length)addressOverrides[id]=entry;else delete addressOverrides[id];
  return {...names,addressOverrides};
}
export const hasComponentNameSettings=(n:CreationNameSettings)=>nameKeys.some(k=>{const c=n.components?.[k];return !!c&&[c.generationMethod,c.reference,c.gender,c.sameInitial].some(v=>v!==undefined);});
export function savedAddressNameLabel(a:SavedAddress):string {
  return `${[a.address1,a.address2].filter(Boolean).join(' — ')} — ${nameKeys.map(k=>sourceNameComponent(a,k)).filter(Boolean).join(' ')||'Name incomplete'}`;
}
export interface CreationNameRow {firstName:string;lastName:string;generated:boolean;explicit:boolean;row?:AddressJigRow;plannedIndex:number}
export interface CreationNamePlan {rows:CreationNameRow[];requested:number;errors:string[];limitations:string[];warnings:string[];addresses:Array<{id:string;label:string;requested:number;available:number}>}

/** Select only existing engine candidates; no source name, spelling or fallback is invented here. */
export function planCreationNames(names:CreationNameSettings,quantity:number,addressRows:readonly AddressJigRow[]|undefined,random:()=>number=()=>0.5,existingNames:readonly string[]=[]):CreationNamePlan {
  // One draw per plan, then independent component/source streams. A first-name preference
  // cannot reshuffle surnames or advance the caller's phone/address random stream differently.
  const seed=Math.floor(random()*2**32);
  const componentRandom=(key:NameKey,id:string)=>{let value=seed;for(const ch of `${key}:${id}`)value=Math.imul(value^ch.charCodeAt(0),16777619);return seededRandom(value>>>0);};
  const planned=addressRows?.length??quantity,errors:string[]=[],warnings=new Set<string>(),limitations=new Map<string,string>();
  const controls=names.components??emptyNameControls();
  const counts=new Map<string,number>();addressRows?.forEach(r=>counts.set(r.address.id,(counts.get(r.address.id)||0)+1));
  // Global lists retain their original planned row positions even when an address overrides them.
  for(const key of nameKeys)if(!addressRows||addressRows.some(r=>!names.addressOverrides?.[r.address.id]?.[key]))errors.push(...nameControlErrors({...emptyNameControls(),[key]:controls[key]},planned));
  const sources=new Map(addressRows?.map(r=>[r.address.id,r.address])??[]);
  for(const [id,a] of sources)for(const key of nameKeys){const override=names.addressOverrides?.[id]?.[key];if(override){const one={...emptyNameControls(),[key]:override};errors.push(...nameControlErrors(one,counts.get(id)!).map(e=>`${a.label}: ${e}`));}}
  const totals=new Map([...sources].map(([id,a])=>[id,{id,label:a.label,requested:counts.get(id)!,available:0}]));
  const poolCache=new Map<string,string[]>(),listCache=new Map<NameComponentControl,string[]>(),surnameUse=new Map<string,Set<string>>(),sourceFullUse=new Map<string,Set<string>>(),sourceIndices=new Map<string,number>(),usedFull=new Set(existingNames.map(n=>n.trim().replace(/\s+/g,' ').toLowerCase()));
  const result:CreationNameRow[]=[];
  const candidates=(key:NameKey,a:SavedAddress|undefined):string[]=>{
    const options=componentNameOptions(names,key,a),cacheKey=JSON.stringify([key,a?.id,options.mode,options.firstName,options.lastName,options.gender,options.sameInitial]);
    const cached=poolCache.get(cacheKey);if(cached)return cached;
    const ref=nameReference(names,key,a);
    if(options.mode==='smart'&&!isValidNameComponent(ref)){limitations.set(`${a?.id}:${key}`,`${a?.label||'This batch'}: no usable ${namePartLabel(key)} name for Smart generation. Enter a reference ${namePartLabel(key)} name or choose another action.`);poolCache.set(cacheKey,[]);return [];}
    let pool=(key==='firstName'?firstNameCandidates(options):surnameCandidates(options)).filter(isValidNameComponent);
    const legacySavedOrder=!!(key==='firstName'&&options.mode==='smart'&&a&&names.savedFirstVariations&&!names.addressOverrides?.[a.id]?.firstName&&!controls.firstName.reference&&!names.firstName.trim());
    if(key==='firstName'&&options.mode==='smart'&&a){
      if(legacySavedOrder)pool=firstNameVariants(sourceNameComponent(a,'firstName'),options.sameInitial?'smart':'family');
      const original=pool.find(n=>n.toLowerCase()===ref.toLowerCase());if(original)pool=[original,...pool.filter(n=>n!==original)];
    }
    if(options.mode==='random'||(options.mode==='smart'&&!legacySavedOrder&&(key==='lastName'||options.sameInitial)))pool=shuffle(pool,componentRandom(key,a?.id??'regular'));
    poolCache.set(cacheKey,pool);return pool;
  };
  for(let i=0;i<planned;i++){
    const row=addressRows?.[i],a=row?.address,id=a?.id??'regular',ordinal=sourceIndices.get(id)||0;sourceIndices.set(id,ordinal+1);
    const effective={firstName:effectiveNameControl(names,'firstName',a?.id),lastName:effectiveNameControl(names,'lastName',a?.id)};
    const explicit=nameKeys.some(k=>effective[k].mode!=='generate'),generated=nameKeys.some(k=>effective[k].mode==='generate');
    const fixed=(key:NameKey):string=>{const c=effective[key];if(c.mode==='set')return c.value.trim();if(c.mode==='list'){let list=listCache.get(c);if(!list){list=nameList(c.list);listCache.set(c,list);}return list[a&&names.addressOverrides?.[a.id]?.[key]?ordinal:i]??'';}const value=a?sourceNameComponent(a,key):names[key].trim();if(!isValidNameComponent(value))warnings.add(`${a?.label||'This batch'}: no original ${namePartLabel(key)} name. Keep leaves it unfinished for Preview and Incomplete saving.`);return value;};
    const first=effective.firstName.mode==='generate'?candidates('firstName',a):[fixed('firstName')],last=effective.lastName.mode==='generate'?candidates('lastName',a):[fixed('lastName')];
    const usedSurnames=surnameUse.get(id)??new Set<string>();surnameUse.set(id,usedSurnames);
    const sourceFull=sourceFullUse.get(id)??new Set<string>();sourceFullUse.set(id,sourceFull);
    let chosen:{firstName:string;lastName:string}|undefined;
    for(const surname of last){
      if(effective.lastName.mode==='generate'&&usedSurnames.has(surname.toLowerCase()))continue;
      for(let offset=0;offset<first.length;offset++){
        const given=first[effective.firstName.mode==='generate'?(ordinal+offset)%first.length:0],full=`${given} ${surname}`.trim().replace(/\s+/g,' ').toLowerCase();
        // Explicit/kept components retain the existing shared-name policy across addresses.
        // Within one source, generated choices do not silently repeat. Fully generated names
        // also retain the existing group-wide full-name uniqueness rule.
        if(generated&&((!!a&&sourceFull.has(full))||(!explicit&&usedFull.has(full))))continue;
        chosen={firstName:given,lastName:surname};if(generated){sourceFull.add(full);if(!explicit)usedFull.add(full);}break;
      }
      if(chosen){if(effective.lastName.mode==='generate')usedSurnames.add(surname.toLowerCase());break;}
    }
    if(chosen){result.push({...chosen,row,plannedIndex:i,generated,explicit});if(a)totals.get(a.id)!.available++;}
    else if(!first.length||!last.length){const key=!first.length?'firstName':'lastName',issueKey=`${a?.id}:${key}`;if(!limitations.has(issueKey))limitations.set(issueKey,`${a?.label||'This batch'}: no supported ${namePartLabel(key)}-name choices for this reference and preferences. Change the reference, gender preference or generation method.`);}
    else {const key=effective.lastName.mode==='generate'?'lastName':'firstName';limitations.set(`${id}:capacity`,`${a?.label||'This batch'}: supported ${namePartLabel(key)}-name choices are exhausted for these effective rules. ${key==='lastName'?last.length:first.length} supported choices; no fabricated names or automatic repeats.`);}
  }
  return {rows:result,requested:planned,errors:[...new Set(errors)],limitations:[...limitations.values()],warnings:[...warnings],addresses:[...totals.values()]};
}
