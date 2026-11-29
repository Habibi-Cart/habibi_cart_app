import type {AddressJigOptions} from '../types';
import type {UsAddressInput} from '../types/address';
import {componentAddressFormats,componentSuffixSpellings} from './componentAddressGeneration';
import {parseUsAddress} from './uspsAddressParser';
import {addressVariationKey} from './addressVariations';

/** Opt-in profile-draft formats. Parsing and explicit Address Tools retain their lossless policy. */
export function addressDraftFormats(input:UsAddressInput,options:AddressJigOptions={},advanced=false){
 const formats=componentAddressFormats(input,options),p=parseUsAddress(input);
 const candidates=[...formats.candidates],seen=new Set(candidates.map(a=>addressVariationKey(a.address1,a.address2)));
 if(p.status!=='parsed')return {...formats,candidates};
 const s=p.street,streets=componentSuffixSpellings(p,options.varySuffix!==false).map(suffix=>[s.primaryNumber!.raw,s.predirectional?.raw,s.name!.raw,suffix,s.postdirectional?.raw].filter(Boolean).join(' '));
 const add=(address1:string,address2:string,description:string,family:string,synthetic=false)=>{
  const identity=addressVariationKey(address1,address2);if(seen.has(identity)||candidates.length>=256)return;seen.add(identity);
  candidates.push({address1,address2,description,family,synthetic,tier:synthetic?'additional':'secondary',mode:synthetic?'advanced':'standard',band:synthetic?1:0,sourceKey:formats.sourceKey,propertyType:p.secondary.some(c=>['APT','STE','UNIT','#'].includes(c.type))?'apartment':'house',unitId:p.secondary.find(c=>['APT','STE','UNIT','#'].includes(c.type))?.identifier?.value});
 };
 // A known APT may use # without reclassifying suites/units or discarding other supplied components.
 const apartment=p.secondary.filter(c=>c.type==='APT');
 if(apartment.length===1&&apartment[0].identifier){
  const target=apartment[0],id=target.identifier!.raw;
  for(const label of ['Apartment '+id,'Apt '+id,'Apt. '+id,'#'+id])for(const street of streets){
   const secondary=p.secondary.map(c=>c===target?label:c.raw).join(' ');
   if(options.addUnitToLine2!==false)add(street,secondary,'Original apartment identity and identifier retained; delivery unverified.','apartment:'+label);
   if(options.addUnitToLine1!==false)add(street+' '+secondary,'','Original apartment identity and identifier retained; delivery unverified.','apartment:'+label);
  }
 }
 // Never add hypothetical descriptors to apartments, supplied secondary details, or uncertain input.
 if(advanced&&options.allowSyntheticDescriptors!==false&&options.addressType!=='apartment'&&!p.secondary.length){
  const families=options.descriptorFamilies??['floor','level','building','suite','room'];
  const patterns:{family:NonNullable<AddressJigOptions['descriptorFamilies']>[number];labels:string[]}[]=[
   {family:'floor',labels:['Floor 1','Floor 2','Floor A','Floor B','FL 1','FL 2','FL A','FL B']},
   {family:'level',labels:['Level 1','Level A','Level B']},
   {family:'building',labels:['Building A','Building B','BLDG A']},
   {family:'suite',labels:['Suite 1','Suite A','STE 1']},
   {family:'room',labels:['Room A','RM A']}
  ];
  for(const {family,labels} of patterns)if(families.includes(family))for(const label of labels){
   if(options.maxFloors===1&&family==='floor'&&/ 2$/.test(label))continue;
   for(const street of streets){
    const description='Hypothetical '+label+'; generated secondary detail, not confirmed delivery information.';
    if(options.addUnitToLine2!==false)add(street,label,description,'hypothetical:'+label,true);
    if(options.addUnitToLine1!==false)add(street+' '+label,'',description,'hypothetical:'+label,true);
   }
  }
 }
 return {...formats,candidates};
}
