import test from'node:test';import assert from'node:assert/strict';import type{Profile}from'../src/types';
import{benchmarkProfiles,benchmarkGroup,benchmarkCard}from'./performance-fixture.mjs';
import{prepareProfileSave,checkGroupDuplicates,equivalentAddressKey,classifyAddressMatch}from'../src/utils/profileWorkflow';
import{manualAddressWarning,confirmManualAddressCorrection,cancelAddressCorrection}from'../src/utils/manualAddressCorrection';
import{billingAddressValue,paymentFields}from'../src/utils/profileIdentity';
import{mergeProfileUpdates}from'../src/utils/profileUpdates';import{generateBulkProfiles}from'../src/utils/jigEngine';
import{parseLibraryBackup}from'../src/utils/libraryBackup';import{reviewExport}from'../src/utils/transferReview';
import{exportProfilesToCsv}from'../src/utils/csvHandler';import{exportProfiles}from'../src/utils/profileExport';import{AYCD_TEMPLATE}from'../src/data/templates';
import{reviewGroupDuplicates,prepareDuplicateDeletion}from'../src/utils/duplicateReview';
const memory=new Map<string,string>();let fail=false;const storage={getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{if(fail)throw Error('Fictional write failure');memory.set(k,v);},removeItem:(k:string)=>memory.delete(k)};Object.assign(globalThis,{localStorage:storage,window:{localStorage:storage}});const{useProfileStore:s}=await import('../src/store/useProfileStore');
function fixture(origin='unified'):Profile{return {...benchmarkProfiles(3)[origin==='unified'?0:origin==='legacy'?1:2],shippingAddress1:'123 Main Street',shippingAddress2:'Apartment 320',shippingCity:'Wayne',shippingState:'NJ',shippingZip:'07470',shippingCountry:'US',shippingPhone:'8455550100',billingPhone:'8455550199'} as Profile;}
const payer=(p:Profile)=>Object.fromEntries(['billingName','billingFirstName','billingLastName','billingPhone',...paymentFields].map(k=>[k,p[k as keyof Profile]]));
function seed(p=fixture()){fail=false;s.setState({profiles:[p],groups:[benchmarkGroup],cards:[benchmarkCard as import('../src/types').CardReference],savedAddresses:[],savedLists:[],history:[],preview:null});}
for(const origin of['unified','legacy','imported']){
 test('pending review survives Incomplete, reopen, backup and blocks Complete/export: '+origin,async()=>{
  const p=fixture(origin);seed(p);assert.equal(s.getState().updateProfile(p.id,{shippingCity:'Troy',shippingState:'NY',shippingZip:'12180',status:'incomplete'}),undefined);
  let pending=s.getState().profiles[0];assert.ok(pending.addressReview);assert.equal(pending.addressReview?.state,'pending');assert.deepEqual(payer(pending),payer(p));await s.persist.rehydrate();
  const backup=s.getState().exportAllDataJson();assert.ok(parseLibraryBackup(backup).profiles[0].addressReview);assert.equal(s.getState().importAllDataJson(backup),true);pending=s.getState().profiles[0];
  assert.match(s.getState().updateProfile(p.id,{status:'complete'})!,/address.*review|review.*address/i);assert.equal(s.getState().profiles[0].status,'incomplete');
  assert.ok(manualAddressWarning(pending,pending)?.includes('Wayne'));assert.equal(reviewExport([pending],true,[benchmarkCard as import('../src/types').CardReference]).profiles.length,0);assert.throws(()=>exportProfilesToCsv([pending]),/review/i);assert.throws(()=>exportProfiles([pending],AYCD_TEMPLATE),/review/i);
  assert.equal(s.getState().updateProfile(p.id,{shippingAddress1:'123 Main St',status:'incomplete'}),undefined);pending=s.getState().profiles[0];assert.equal(pending.addressReview?.state,'pending');
  const accepted=confirmManualAddressCorrection(pending,pending);assert.equal(accepted.addressManualCorrection?.previousLocality?.city,'Wayne');assert.equal(s.getState().updateProfile(p.id,{...accepted,status:'complete'}),undefined);assert.equal(s.getState().profiles[0].shippingCity,'Troy');assert.deepEqual(payer(s.getState().profiles[0]),payer(p));
 });
 test('pending Cancel restores approved address/provenance, retaining unrelated edits: '+origin,()=>{
  const p={...fixture(origin),sourceAddressId:'fictional-source',addressJigDescription:'Original source',billingSameAsShipping:true};seed(p);
  assert.equal(s.getState().updateProfile(p.id,{shippingCity:'Troy',shippingState:'NY',shippingZip:'12180',status:'incomplete'}),undefined);const pending=s.getState().profiles[0];
  for(const suffix of['Address1','Address2','City','State','Zip','Country']as const)assert.equal(billingAddressValue(pending,suffix),billingAddressValue(p,suffix));
  const cancelled=cancelAddressCorrection(pending,{...pending,password:'edited-fictional'});for(const key of['shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip','shippingCountry','sourceAddressId','baseAddress','addressJigDescription']as const)assert.deepEqual(cancelled[key],p[key]);
  assert.equal(cancelled.password,'edited-fictional');assert.deepEqual(payer(cancelled),payer(p));assert.equal(s.getState().updateProfile(p.id,{...cancelled,status:'complete'}),undefined);
 });
 test('clone address preserves shipping and payer phones through Preview commit/cancel: '+origin,()=>{
  const p=fixture(origin);seed(p);const history=s.getState().history;s.getState().cloneAndJigProfile(p.id);const draft=s.getState().preview!.profiles[0];assert.equal(draft.shippingPhone,p.shippingPhone);assert.equal(draft.billingPhone,p.billingPhone);assert.notEqual(draft.id,p.id);assert.deepEqual(s.getState().profiles,[p]);s.getState().setPreview(null);assert.deepEqual(s.getState().history,history);
  s.getState().cloneAndJigProfile(p.id);const next=mergeProfileUpdates(s.getState().preview!.profiles[0],{shippingPhone:'8455550177'});assert.equal(s.getState().commitPreview([next],p.groupId),undefined);assert.equal(s.getState().profiles[0].shippingPhone,'8455550177');assert.equal(s.getState().profiles[0].billingPhone,p.billingPhone);assert.equal(s.getState().profiles.find(x=>x.id===p.id)?.shippingPhone,p.shippingPhone);
 });
 test('missing shipping phone stays missing in a clone: '+origin,()=>{const p={...fixture(origin),shippingPhone:''};const rows=generateBulkProfiles(p,1,{existingProfiles:[p]});assert.equal(rows[0].shippingPhone,'');assert.equal(rows[0].billingPhone,p.billingPhone);assert.ok(prepareProfileSave(rows[0],[benchmarkCard as import('../src/types').CardReference]).errors.length);});
 test('clone commits unchanged shipping phone and payer without an override: '+origin,()=>{const p=fixture(origin);seed(p);s.getState().cloneAndJigProfile(p.id);const draft=s.getState().preview!.profiles[0];assert.equal(s.getState().commitPreview([draft],p.groupId),undefined);const saved=s.getState().profiles.find(x=>x.id===draft.id)!;assert.equal(saved.shippingPhone,p.shippingPhone);assert.deepEqual(payer(saved),payer(p));});
 test('real apartment correction retains unit with building/floor context: '+origin,()=>{const p={...fixture(origin),shippingAddress2:'Building B Floor A Apartment 320'};const next=confirmManualAddressCorrection(p,{...p,shippingAddress2:'Building B Floor A Apartment B320'});assert.equal(next.shippingAddressType,'apartment');assert.equal(next.addressJigUnitId,'B320');assert.equal(next.shippingAddress2,'Building B Floor A Apartment B320');assert.deepEqual(payer(next),payer(p));});
 test('ambiguous address correction retains prior house classification: '+origin,()=>{const p={...fixture(origin),shippingAddress1:'39.2 Road',shippingAddress2:'',shippingAddressType:'house' as const};const next=confirmManualAddressCorrection(p,{...p,shippingAddress1:'39.2 Avenue'});assert.equal(next.shippingAddressType,'house');assert.equal(next.addressJigUnitId,undefined);});
 for(const[a,b]of[['Floor A','Floor B'],['Floor 1','Floor 2'],['Building A','Building B'],['Room A','Room B']])test('house correction keeps house type '+a+' -> '+b+' '+origin,()=>{
  const p={...fixture(origin),shippingAddressType:'house' as const,shippingAddress2:a,addressJigPropertyType:'house' as const,addressJigUnitId:undefined};const next=confirmManualAddressCorrection(p,{...p,shippingAddress2:b});assert.equal(next.shippingAddressType,'house');assert.equal(next.addressJigPropertyType,'house');assert.equal(next.addressJigOptions?.addressType,'house');assert.equal(next.addressJigUnitId,undefined);assert.equal(next.shippingAddress2,b);assert.deepEqual(payer(next),payer(p));
 });
}
for(const text of['STE 320','UNIT 320','# 320','Building C Apartment 320','Floor B Apartment 320'])test('different components are not confident formatting equivalents: '+text,()=>{const a={...fixture(),shippingAddress2:'Building B Floor A Apartment 320'},b={...a,id:'other',profileName:'Other',shippingAddress2:text};assert.notEqual(equivalentAddressKey(a),equivalentAddressKey(b));assert.equal(checkGroupDuplicates([a,b],a.groupId).equivalent.length,0);assert.deepEqual(reviewGroupDuplicates([a,b],a.groupId).suggested,[]);});
for(const[address1,address2]of[['123 Main St','Apt 320'],['123 Main Street Apt 320','']])test('confident aliases remain formatting matches: '+address1+' '+address2,()=>{const a=fixture(),b={...a,id:'other',profileName:'Other',shippingAddress1:address1,shippingAddress2:address2};assert.equal(equivalentAddressKey(a),equivalentAddressKey(b));assert.equal(checkGroupDuplicates([a,b],a.groupId).equivalent.length,1);});
test('ZIP+4 differences are only possible overlaps, not equivalent destinations',()=>{const a={...fixture(),shippingZip:'07470-0123'},b={...a,id:'other',profileName:'Other',shippingZip:'07470-9999'};const report=checkGroupDuplicates([a,b],a.groupId);assert.equal(report.equivalent.length,0);assert.equal(report.possible.length,1);assert.deepEqual(reviewGroupDuplicates([a,b],a.groupId).suggested,[]);});
test('ambiguous/grid inputs, group boundaries and exact deletion protections remain conservative',()=>{
 const a={...fixture(),shippingAddress1:'39.2 Road',shippingAddress2:''},b={...a,id:'other',profileName:'Other',shippingAddress1:'39.2 Rd'};assert.equal(checkGroupDuplicates([a,b],a.groupId).equivalent.length,0);assert.equal(checkGroupDuplicates([a,{...b,groupId:'elsewhere'}],a.groupId).possible.length,0);
 const identical={...a,id:'copy',profileName:'Copy'};assert.deepEqual(reviewGroupDuplicates([a,identical],a.groupId).suggested,[]);assert.deepEqual(prepareDuplicateDeletion([a,identical],a.groupId).targets,[]);assert.equal(reviewGroupDuplicates([a,{...b,status:'incomplete'}],a.groupId).possible.length,0);
});
test('pending review and resolution survive failed writes, retry and Undo without partial history',()=>{
 const p=fixture();seed(p);const initial=JSON.stringify(s.getState().profiles),history=s.getState().history;
 fail=true;assert.match(s.getState().updateProfile(p.id,{shippingCity:'Troy',shippingState:'NY',shippingZip:'12180',status:'incomplete'})!,/save/i);assert.equal(JSON.stringify(s.getState().profiles),initial);assert.deepEqual(s.getState().history,history);
 fail=false;assert.equal(s.getState().updateProfile(p.id,{shippingCity:'Troy',shippingState:'NY',shippingZip:'12180',status:'incomplete'}),undefined);
 const pending=s.getState().profiles[0],snapshot=JSON.stringify(pending),pendingHistory=s.getState().history;
 const reviewed=confirmManualAddressCorrection(pending,pending);fail=true;assert.match(s.getState().updateProfile(p.id,{...reviewed,status:'complete'})!,/save/i);assert.equal(JSON.stringify(s.getState().profiles[0]),snapshot);assert.deepEqual(s.getState().history,pendingHistory);
 fail=false;assert.equal(s.getState().updateProfile(p.id,{...reviewed,status:'complete'}),undefined);s.getState().undo();assert.equal(JSON.stringify(s.getState().profiles[0]),snapshot);assert.match(s.getState().updateProfile(p.id,{status:'complete'})!,/review/i);
});
test('shared bulk edits cannot clear pending review and remain atomic for Complete',()=>{
 const p=fixture(),other={...fixture('imported'),id:'other',profileName:'Other'};seed(p);s.setState({profiles:[p,other]});
 assert.equal(s.getState().bulkUpdateProfiles([p.id,other.id],{shippingCity:'Troy',shippingState:'NY',shippingZip:'12180',status:'incomplete'}),undefined);
 const before=JSON.stringify({profiles:s.getState().profiles,history:s.getState().history});assert.match(s.getState().bulkUpdateProfiles([p.id,other.id],{addressReview:undefined,status:'complete'})!,/review/i);assert.equal(JSON.stringify({profiles:s.getState().profiles,history:s.getState().history}),before);
 assert.equal(s.getState().updateProfile(p.id,{addressReview:undefined,shippingPhone:'8455550111',status:'incomplete'}),undefined);assert.equal(s.getState().profiles.find(x=>x.id===p.id)?.addressReview?.state,'pending');
});
for(const invalid of[null,{}, {version:1,state:'confirmed'}, {version:99,state:'pending'}])test('malformed address review fails closed: '+JSON.stringify(invalid),()=>{
 const p={...fixture(),status:'incomplete',addressReview:invalid}as unknown as Profile;seed(p);
 assert.match(prepareProfileSave(p,[],p).errors.join(' '),/metadata is invalid/i);assert.match(s.getState().updateProfile(p.id,{status:'complete'})!,/metadata is invalid/i);assert.equal(reviewExport([p],true).profiles.length,0);assert.throws(()=>parseLibraryBackup(s.getState().exportAllDataJson()),/invalid address review/i);
});
test('review metadata rejects credential-shaped additions and inconsistent resolution evidence',()=>{
 seed();const p=s.getState().profiles[0];s.getState().updateProfile(p.id,{shippingCity:'Troy',status:'incomplete'});const pending=s.getState().profiles[0];
 for(const mutate of[(x:Profile)=>Object.assign(x.addressReview!.provenance,{encryptedCardNumber:'fictional'}),(x:Profile)=>{x.addressReview!.state='confirmed';},(x:Profile)=>{x.addressReview!.approved.city=3 as unknown as string;}]) {
  const bad=structuredClone(pending);mutate(bad);bad.incompleteReasons=[];assert.ok(prepareProfileSave(bad,[],bad).errors.length);seed(bad);assert.throws(()=>parseLibraryBackup(s.getState().exportAllDataJson()),/invalid address review/i);
 }
});
test('older lossy review reasons cannot silently promote without an approved snapshot',()=>{
 const p={...fixture(),status:'incomplete' as const,incompleteReasons:['You are changing real delivery-location information. Confirm this correction?']};seed(p);assert.equal(s.getState().updateProfile(p.id,{password:'fictional unfinished edit'}),undefined);assert.match(s.getState().updateProfile(p.id,{status:'complete'})!,/snapshot is missing/i);assert.equal(reviewExport([p],true).profiles.length,0);
});
test('an empty legacy source reference is preserved in address review and Cancel',()=>{
 const p={...fixture('imported'),sourceAddressId:''};seed(p);assert.equal(s.getState().updateProfile(p.id,{shippingCity:'Troy',status:'incomplete'}),undefined);const pending=s.getState().profiles[0];assert.equal(parseLibraryBackup(s.getState().exportAllDataJson()).profiles[0].addressReview?.approved.sourceAddressId,'');
 const cancelled=cancelAddressCorrection(pending,pending);assert.equal(cancelled.sourceAddressId,'');assert.equal(s.getState().updateProfile(p.id,{...cancelled,status:'complete'}),undefined);
});
for(const origin of ['unified','legacy','imported'])for(const old of['Floor A','Floor 1','Building A','Room A','Building A Floor A Apt 320'])test('component correction metadata survives save, reopen, backup and both exports: '+origin+' '+old,async()=>{
 const unit=old.includes('Apt');const p={...fixture(origin),shippingAddress2:old,shippingAddressType:unit?'apartment' as const:'house' as const};seed(p);
 const next=confirmManualAddressCorrection(p,{...p,shippingAddress2:old.replace(/\bA\b/g,'B').replace('1','2')});assert.equal(s.getState().updateProfile(p.id,next),undefined);await s.persist.rehydrate();
 const saved=s.getState().profiles[0],restored=parseLibraryBackup(s.getState().exportAllDataJson()).profiles[0];assert.equal(restored.shippingAddressType,unit?'apartment':'house');assert.equal(restored.addressJigUnitId,unit?'320':undefined);assert.deepEqual(restored.addressManualCorrection,saved.addressManualCorrection);assert.ok(exportProfilesToCsv([restored]).includes(restored.shippingAddress2!));assert.ok(exportProfiles([restored],AYCD_TEMPLATE).includes(restored.shippingAddress2!));
});
for(const [a,b,expected]of[
 ['Apartment 320','Apt 320','formatting'],['Apartment 320','Suite 320','possible'],['Apartment 320','Unit 320','possible'],['Apartment 320','# 320','possible'],['Building B','Building C','possible'],['Floor A','Floor B','possible'],['Apartment 320','Apartment 320','exact']
]as const)test('address warning classifier: '+a+' / '+b,()=>{const p={...fixture(),shippingAddress2:a},q={...p,id:'other',shippingAddress2:b};assert.equal(classifyAddressMatch(p,q),expected);assert.deepEqual(reviewGroupDuplicates([p,q],p.groupId).suggested,[]);});
for(const[a,b,expected]of[['12 1/2 Main Street','12 1/2 Main St','formatting'],['12 1/2 Main Street','12-1/2 Main St','different-or-unresolved'],['N123W456 Main Street','N123W456 Main St','formatting'],['N123W456 Main St','N123 W456 Main St','different-or-unresolved'],['39.2 Road','39.2 Rd','different-or-unresolved']]as const)test('meaningful primary number syntax: '+a+' / '+b,()=>{assert.equal(classifyAddressMatch({...fixture(),shippingAddress1:a},{...fixture(),shippingAddress1:b}),expected);});
