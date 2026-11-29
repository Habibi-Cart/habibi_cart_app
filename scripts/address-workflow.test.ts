import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { enumerateAddressVariations, generateAddressJigs } from '../src/utils/jigEngine';
import { applyAddressVariation, availableAddressVariations, prepareGeneration, randomizeDraftAddress, equivalentAddressKey } from '../src/utils/profileWorkflow';
import { listValue, parsePastedAddresses } from '../src/utils/generationInputs';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
import { reviewExport, verifyExport } from '../src/utils/transferReview';
import { DEFAULT_TEMPLATE, exportProfilesToCsv } from '../src/utils/csvHandler';

const storage=new Map<string,string>();
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)}});
Object.assign(globalThis,{window:{localStorage:globalThis.localStorage}});
const {useProfileStore}=await import('../src/store/useProfileStore');
const base:Profile={id:'base',profileName:'Home',groupId:'home',onlyOneCheckout:true,email:'owner@gmail.com',shippingFirstName:'John',shippingLastName:'Smith',shippingName:'John Smith',shippingPhone:'8452346789',shippingAddress1:'123 Main Street',shippingAddress2:'',shippingCity:'Albany',shippingState:'NY',shippingZip:'01234',shippingCountry:'US',shippingAddressType:'house',billingSameAsShipping:true,createdAt:'original',updatedAt:'original'};
const house={addressType:'house' as const,allowSyntheticDescriptors:true};
const rng=(seed:number)=>()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};

test('house batches keep secondary blank and offer finite suffix alternatives',()=>{
  const batch=generateAddressJigs(base.shippingAddress1,'',10,house,rng(7));
  assert.equal(batch.length,1);assert.ok(batch.every(a=>a.address2==='' && !a.synthetic && /^123 Main (Street|St)$/.test(a.address1)));
  assert.equal(enumerateAddressVariations(base.shippingAddress1,'',house).length,2);
});

test('legacy street mutation settings cannot change the primary street',()=>{
  for (const mode of ['off','fallback','mixed'] as const) {
    const pool=generateAddressJigs(base.shippingAddress1,'',10000,{...house,additionalMode:mode,additionalTechniques:['prefix','digits','spelling','joinedSpacing','punctuation']},rng(4));
    assert.equal(pool.length,1); assert.ok(pool.every(a=>a.tier==='street' && !a.address2 && /^123 Main (Street|St)$/.test(a.address1)));
  }
});

test('all optional techniques preserve actual apartment identifiers and avoid extra descriptors',()=>{
  const all=enumerateAddressVariations('123 Main Street','Apartment 007A',{addressType:'apartment',allowSyntheticDescriptors:true,additionalMode:'mixed',additionalTechniques:['prefix','digits','joinedSpacing','spelling','punctuation']});
  assert.ok(all.every(a=>a.family!=='digits' && a.family!=='spelling' && a.tier!=='additional'));
  assert.ok(all.every(a=>(`${a.address1} ${a.address2}`.match(/007A/g)||[]).length===1&&!a.synthetic));
});
test('regeneration uses the immutable original and keeps provenance through repeated runs',()=>{
  const p={...base,addressJigOptions:house};
  const descriptor=availableAddressVariations(p,[],rng(9))[0];
  let generated=applyAddressVariation(p,descriptor);
  assert.deepEqual(generated.baseAddress,{address1:base.shippingAddress1,address2:''});
  assert.equal(equivalentAddressKey(generated),equivalentAddressKey(base));
  for(let i=0;i<12;i++) {
    generated=randomizeDraftAddress(generated,[generated]);
    assert.deepEqual(generated.baseAddress,{address1:base.shippingAddress1,address2:''});
    assert.ok((`${generated.shippingAddress1} ${generated.shippingAddress2}`.match(/\b(Floor|Fl|Suite|Ste|Room|Rm|Level)\b/g)||[]).length<=1);
    assert.equal(generated.billingAddress1,generated.shippingAddress1);
  }
  assert.equal(randomizeDraftAddress({...generated,keepGeneratedResult:true},[]).shippingAddress1,generated.shippingAddress1);
});
test('locked values never change; shared values and required uniqueness are separate choices',()=>{
  const locked:Profile={...base,id:'locked',lockedFields:['name','email','phone','address'],uniqueFields:['email','address']};
  const failed=prepareGeneration([locked],[base],'home')[0];
  assert.equal(failed.status,'incomplete');assert.equal(failed.email,base.email);assert.equal(failed.shippingAddress1,base.shippingAddress1);
  const shared=prepareGeneration([{...locked,uniqueFields:[]}],[base],'home')[0];
  assert.equal(shared.status,'complete');assert.equal(shared.shippingPhone,base.shippingPhone);assert.equal(shared.shippingName,base.shippingName);
});
test('pasted full addresses preserve line 2 and leading-zero ZIP; street-only rows require shared locality',()=>{
  const empty={city:'',state:'',zip:'',country:'US'};
  const parsed=parsePastedAddresses('"12 Cheri Lane",Apt 007A,Albany,NY,01234,US\n123 Main Street',empty);
  assert.equal(parsed[0].address2,'Apt 007A');assert.equal(parsed[0].zip,'01234');assert.equal(parsed[1].city,'');assert.equal(parsed[1].zip,'');
  const shared=parsePastedAddresses('123 Main Street',{city:'Albany',state:'NY',zip:'01234',country:'US'});
  assert.equal(shared[0].zip,'01234');assert.equal(shared[0].city,'Albany');
  assert.equal(listValue(['Jane'],1,'blank',()=> 'Generated'),'');assert.equal(listValue(['Jane'],1,'reuse',()=> 'Generated'),'Jane');assert.equal(listValue(['Jane'],1,'generate',()=> 'Generated'),'Generated');
});
test('exports exclude incomplete rows by default and verify actual headers and counts',()=>{
  const broken={...base,id:'broken',email:''};
  assert.equal(reviewExport([base,broken]).profiles.length,1);assert.equal(reviewExport([base,broken],true).profiles.length,2);
  const csv=exportProfilesToCsv([base],DEFAULT_TEMPLATE);verifyExport(csv,[base],DEFAULT_TEMPLATE);
  assert.throws(()=>verifyExport(csv,[],DEFAULT_TEMPLATE),/verification/);
});
test('backup validation is atomic and full restore undo recovers every library collection',()=>{
  const group={id:'home',name:'Home',color:'#fff',createdAt:'original'};
  useProfileStore.setState({profiles:[base],groups:[group],cards:[],savedAddresses:[],savedLists:[{id:'list',name:'Emails',type:'email',items:['owner@gmail.com'],createdAt:'original'}],templates:[DEFAULT_TEMPLATE],activeTemplateId:DEFAULT_TEMPLATE.id,history:[],restoreRecovery:null});
  const before=useProfileStore.getState().exportAllDataJson();
  const orphan=JSON.parse(before);orphan.profiles[0].groupId='missing';assert.ok(parseLibraryBackup(JSON.stringify(orphan)).groups.some(g=>g.id==='missing'));
  const invalid=JSON.parse(before);invalid.profiles[0].billingSameAsShipping='bad';assert.throws(()=>parseLibraryBackup(JSON.stringify(invalid)),/invalid settings/);
  assert.equal(useProfileStore.getState().importAllDataJson(JSON.stringify(invalid)),false);assert.equal(useProfileStore.getState().profiles[0].id,'base');
  const replacement={...JSON.parse(before),profiles:[],groups:[{...group,id:'replacement'}],savedLists:[]};
  assert.equal(useProfileStore.getState().importAllDataJson(JSON.stringify(replacement)),true);
  assert.equal(useProfileStore.getState().groups[0].id,'replacement');assert.ok(useProfileStore.getState().restoreRecovery);
  useProfileStore.getState().undo();
  assert.equal(useProfileStore.getState().groups[0].id,'home');assert.equal(useProfileStore.getState().savedLists[0].id,'list');assert.equal(useProfileStore.getState().profiles[0].shippingZip,'01234');
  assert.equal(useProfileStore.getState().importAllDataJson(JSON.stringify(replacement)),true);useProfileStore.getState().recoverBeforeRestore();assert.equal(useProfileStore.getState().savedLists[0].id,'list');
});


test('Habibi Cart exports its new name and restores legacy backups without losing encrypted cards',()=>{
  useProfileStore.setState({profiles:[base],groups:[{id:'home',name:'Home',color:'#fff',createdAt:'original'}],cards:[{id:'legacy-card',nickname:'Existing card',brand:'Visa',cardholderName:'John Smith',last4:'1111',encryptedCardNumber:'existing-encrypted-number',encryptedCardCvv:'existing-encrypted-cvv',expirationMonth:'09',expirationYear:'2030',createdAt:'original'}],savedAddresses:[],savedLists:[],templates:[DEFAULT_TEMPLATE],activeTemplateId:DEFAULT_TEMPLATE.id,history:[],restoreRecovery:null});
  const backup=JSON.parse(useProfileStore.getState().exportAllDataJson());
  assert.equal(backup.appName,'Habibi Cart');
  for(const appName of ['Habibi Cart','Habibi J1Gs','Build-A-Habibi']) {
    const restored=parseLibraryBackup(JSON.stringify({...backup,appName}));
    assert.equal(restored.profiles[0].id,base.id);
    assert.equal(restored.cards[0].encryptedCardNumber,'existing-encrypted-number');
    assert.equal(restored.cards[0].encryptedCardCvv,'existing-encrypted-cvv');
  }
  assert.throws(()=>parseLibraryBackup(JSON.stringify({...backup,appName:'Another app'})),/Habibi Cart profile library backup/);
});
