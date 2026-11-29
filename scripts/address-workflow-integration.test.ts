import test from 'node:test';
import assert from 'node:assert/strict';
import type {Profile} from '../src/types';
import {preserveCoreIdentity,paymentFields,billingAddressValue} from '../src/utils/profileIdentity';
import {reviewLinkedCard} from '../src/utils/cardConsistency';
import {componentSourceKey} from '../src/utils/componentAddressGeneration';
import {parseUsAddress} from '../src/utils/uspsAddressParser';
import {manualAddressWarning,confirmManualAddressCorrection,assessAddressChange,cancelAddressCorrection} from '../src/utils/manualAddressCorrection';
import {prepareProfileSave} from '../src/utils/profileWorkflow';
import {planAddressCardAssignments,addressCardAssignmentIssues} from '../src/utils/addressCardAssignments';
import {emptyBulkEditForm,planBulkEdit,confirmBulkAddressCorrections,bulkAddressWarnings} from '../src/utils/bulkEdit';
import {parseLibraryBackup} from '../src/utils/libraryBackup';
import {DEFAULT_TEMPLATE,exportProfilesToCsv,parseCsvFile} from '../src/utils/csvHandler';
import {exportProfiles} from '../src/utils/profileExport';
import {AYCD_TEMPLATE} from '../src/data/templates';

const memory=new Map<string,string>();let blocked=false;
Object.assign(globalThis,{localStorage:{getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{if(blocked)throw Error('Fictional storage failure');memory.set(k,v);},removeItem:(k:string)=>memory.delete(k)}});
Object.assign(globalThis,{window:{localStorage:globalThis.localStorage}});
const {useProfileStore:store}=await import('../src/store/useProfileStore');
const group={id:'home',name:'Fictional',color:'#fff',createdAt:''};
const card={id:'card',nickname:'Fictional reference',brand:'Visa' as const,last4:'0001',cardholderName:'Jane Doe',expirationMonth:'12',expirationYear:'2030',createdAt:'original',billing:{address1:'500 Billing Road',address2:'Suite 007',city:'Troy',state:'NY',zip:'12180',country:'US',phone:'8459999999'}};
const source={id:'source',label:'Fictional source',firstName:'John',lastName:'Smith',phone:'2025550142',address1:'123 Main Street',address2:'Building B Floor A Apartment 320',city:'Wayne',state:'NJ',zip:'07470-0123',country:'US',cardAssignment:{cardId:'card',allowReuse:true}};
function fixture(origin='unified'):Profile{
 const p:Profile={id:'p',profileName:'Fictional profile',groupId:'home',email:'profile@example.invalid',onlyOneCheckout:true,shippingFirstName:'John',shippingLastName:'Smith',shippingName:'John Smith',shippingPhone:source.phone,shippingAddress1:source.address1,shippingAddress2:source.address2,shippingCity:source.city,shippingState:source.state,shippingZip:source.zip,shippingCountry:source.country,shippingAddressType:'apartment',billingSameAsShipping:false,billingName:'Jane Doe',billingFirstName:'Jane',billingLastName:'Doe',billingPhone:card.billing.phone,billingAddress1:card.billing.address1,billingAddress2:card.billing.address2,billingCity:card.billing.city,billingState:card.billing.state,billingZip:card.billing.zip,billingCountry:card.billing.country,cardId:card.id,cardNickname:card.nickname,cardType:card.brand,cardNumberLast4:card.last4,nameOnCard:card.cardholderName,expirationMonth:card.expirationMonth,expirationYear:card.expirationYear,sourceAddressId:source.id,baseAddress:{address1:source.address1,address2:source.address2},addressJigMode:'standard',addressJigPropertyType:'apartment',addressJigUnitId:'320',addressVarianceRequired:true,status:'complete',uniqueFields:[],createdAt:'original',updatedAt:'original',...(origin==='unified'?{creationFlow:'unified' as const}:{})};
 p.addressJigSourceKey=componentSourceKey(parseUsAddress({address1:p.shippingAddress1,address2:p.shippingAddress2,city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry}));
 return reviewLinkedCard(origin==='imported'?p:preserveCoreIdentity(p),[card]);
}
const payer=(p:Profile)=>Object.fromEntries(['billingName','billingFirstName','billingLastName','billingPhone',...paymentFields].map(k=>[k,p[k as keyof Profile]]));
function seed(p=fixture()){blocked=false;store.setState({profiles:[p],groups:[group],cards:[card],savedAddresses:[source],savedLists:[],history:[],preview:null,persistenceError:null});}
for(const [text,kind] of [['Bldg B Fl A APT 320','formatting'],['Building B Floor A Apartment B320','secondary-identifier'],['Building B Floor A Apartment 00320A','secondary-identifier'],['Building B Floor A STE 320','secondary-designation'],['Building C Floor A Apartment 320','secondary-identifier'],['Building B Floor B Apartment 320','secondary-identifier']] as const)test('component-based review: '+text,()=>{
 const p=fixture(),next={...p,shippingAddress2:text},assessment=assessAddressChange(p,next);
 assert.equal(assessment.kind,kind);assert.equal(!!manualAddressWarning(p,next),kind!=='formatting');
 if(kind==='formatting'){const saved=confirmManualAddressCorrection(p,next);assert.equal(saved.sourceAddressId,source.id);assert.equal(saved.addressJigSourceKey,p.addressJigSourceKey);}
});
for(const [text,kind] of [['123 Main St','formatting'],['123 South Main Street','street'],['12 1/2 Main Street','street'],['12-14 Main Street','street'],['39.2 Road','ambiguous']] as const)test('street review preserves meaning and raw input: '+text,()=>{
 const p=fixture(),next={...p,shippingAddress1:text};assert.equal(assessAddressChange(p,next).kind,kind);
 assert.equal(!!manualAddressWarning(p,next),kind!=='formatting');
 const confirmed=confirmManualAddressCorrection(p,next);assert.equal(confirmed.shippingAddress1,text);assert.deepEqual(payer(confirmed),payer(p));
});
for(const [field,value] of [['shippingCity','Hoboken'],['shippingState','NY'],['shippingZip','07474-0123'],['shippingCountry','CA']] as const)test('locality changes require review and preserve all billing: '+field,()=>{
 const p={...fixture(),billingSameAsShipping:true},next={...p,[field]:value};const warning=manualAddressWarning(p,next)!;
 assert.match(warning,/locality|city|state|ZIP|country/i);
 const confirmed=confirmManualAddressCorrection(p,next);assert.equal(confirmed.billingSameAsShipping,false);
 for(const suffix of ['Address1','Address2','City','State','Zip','Country'] as const)assert.equal(confirmed[`billing${suffix}`],billingAddressValue(p,suffix));
 assert.equal(confirmed.addressManualCorrection?.locality?.zip,confirmed.shippingZip);
 assert.equal(confirmed.sourceAddressId,undefined);assert.deepEqual(payer(confirmed),payer(p));
});
for(const origin of ['unified','legacy','imported'])test('explicit confirmation and Complete/Incomplete validation: '+origin,()=>{
 const p=fixture(origin),next={...p,shippingAddress2:'Building C Floor B STE B320'};
 assert.ok(prepareProfileSave(next,[card],p).errors.length);
 const partial=prepareProfileSave({...next,status:'incomplete'},[card],p);assert.deepEqual(partial.errors,[]);assert.ok(partial.profile.incompleteReasons?.some(r=>/review|confirm/i.test(r)));
 const approved=confirmManualAddressCorrection(p,next);
 assert.deepEqual(prepareProfileSave(approved,[card],p).errors,[]);assert.equal(manualAddressWarning(p,approved),undefined);
 assert.deepEqual(payer(approved),payer(p));
});
test('cancellation restores all six address fields and provenance without undoing unrelated edits',()=>{
 const p=fixture(),next={...p,shippingAddress1:'39.2 Road',shippingAddress2:'Apt B320',shippingCity:'Hoboken',shippingState:'NY',shippingZip:'10001-0123',shippingCountry:'CA',email:'edited@example.invalid',shippingPhone:'2025550199',addressJigSourceKey:'stale'};
 const canceled=cancelAddressCorrection(p,next);
 for(const key of ['shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip','shippingCountry','baseAddress','sourceAddressId','addressJigSourceKey'] as const)assert.deepEqual(canceled[key],p[key]);
 assert.equal(canceled.email,next.email);assert.equal(canceled.shippingPhone,next.shippingPhone);assert.deepEqual(payer(canceled),payer(p));
});
test('unit confirmation chains retain earlier reviewed input through failed writes, retries, and further edits',()=>{
 const p=fixture();const first=confirmManualAddressCorrection(p,{...p,shippingAddress2:'APT B320'});
 const second=confirmManualAddressCorrection(first,{...first,shippingAddress2:'STE 00320A',shippingCity:'Hoboken'});
 assert.equal(manualAddressWarning(p,second),undefined);assert.deepEqual(prepareProfileSave(second,[card],p).errors,[]);
 assert.ok(second.addressManualCorrection?.reviewedFrom?.length===2);assert.equal(second.addressManualCorrection?.previousAddress2,p.baseAddress?.address2);
 assert.ok(manualAddressWarning(second,{...second,shippingAddress2:'STE 00320B'}));
});
test('formatting retains address-card association; a real correction retains payment and reuse but requires association review',()=>{
 const [p]=planAddressCardAssignments([fixture()],[source],[card]);
 const format={...p,shippingAddress1:'123 Main St',shippingAddress2:'Bldg B Fl A APT 320'};
 assert.equal(manualAddressWarning(p,format),undefined);assert.deepEqual(addressCardAssignmentIssues(format),[]);
 const changed=confirmManualAddressCorrection(p,{...p,shippingAddress2:'Building C Floor A Apt 320'});
 assert.deepEqual(changed.addressCardAssignment,p.addressCardAssignment);assert.equal(changed.cardId,p.cardId);assert.ok(addressCardAssignmentIssues(changed).length);
 assert.deepEqual(payer(changed),payer(p));assert.equal(source.cardAssignment.allowReuse,true);
});
test('Bulk Edit requires each semantic review and preserves exact type/identifier text atomically',()=>{
 const p=fixture(),second={...fixture(),id:'q',profileName:'Second'},form={...emptyBulkEditForm(),shippingAddress2:'Building C Floor B Suite 00320A'};
 const plan=planBulkEdit(form,[],[p,second],[p,second]);assert.equal(bulkAddressWarnings(plan,[p,second]).length,2);
 assert.throws(()=>confirmBulkAddressCorrections(plan,[p,second],new Set(['p'])),/Confirm every/);
 const approved=confirmBulkAddressCorrections(plan,[p,second],new Set(['p','q']));
 for(const row of approved.updates.values()){assert.equal(row.shippingAddress2,form.shippingAddress2);assert.deepEqual(payer(row),payer(p));}
});
test('persistence rejection keeps library/history and review; retry, Undo, backup restore and CSV/JSON retain approved text',()=>{
 const p=fixture();seed(p);store.getState().stagePreview([p],'home','edit',false);
 const next=confirmManualAddressCorrection(p,{...store.getState().preview!.profiles[0],shippingAddress1:'12-14 Main Road',shippingAddress2:'Building C Floor B Apartment 00320A',shippingCity:'Hoboken',shippingZip:'07030-0123'});
 const library=JSON.stringify(store.getState().profiles),history=JSON.stringify(store.getState().history);
 blocked=true;assert.match(store.getState().commitPreview([next],'home')!,/persist|save|storage/i);blocked=false;
 assert.equal(JSON.stringify(store.getState().profiles),library);assert.equal(JSON.stringify(store.getState().history),history);assert.ok(store.getState().preview);
 assert.equal(store.getState().commitPreview([next],'home'),undefined);
 const saved=store.getState().profiles[0];assert.equal(saved.id,p.id);assert.equal(saved.groupId,p.groupId);
 const restored=parseLibraryBackup(store.getState().exportAllDataJson()).profiles[0];assert.deepEqual(restored.addressManualCorrection,saved.addressManualCorrection);
 const csv=parseCsvFile(exportProfilesToCsv([saved],DEFAULT_TEMPLATE)).rows[0];assert.equal(csv['Shipping Address'],saved.shippingAddress1);assert.equal(csv['Shipping Address 2'],saved.shippingAddress2);
 const json=JSON.parse(exportProfiles([saved],AYCD_TEMPLATE));assert.equal(json[0].shippingAddress.line1,saved.shippingAddress1);assert.equal(json[0].shippingAddress.line2,saved.shippingAddress2);
 store.getState().undo();assert.equal(JSON.stringify(store.getState().profiles),JSON.stringify([p]));
});
test('changed/deleted saved source rejects a stale Preview before any write',()=>{
 const p=fixture();seed(p);store.setState({profiles:[]});store.getState().stagePreview([{...p,id:'new-profile',profileName:'New fictional profile'}],'home','new',false);
 const draft=store.getState().preview!.profiles[0];const before=JSON.stringify(store.getState().profiles);
 store.setState({savedAddresses:[{...source,address2:'Bldg C Apt 320'}]});
 assert.match(store.getState().commitPreview([draft],'home')!,/source.*changed|saved address/i);assert.equal(JSON.stringify(store.getState().profiles),before);
});
test('malformed locality/review provenance is rejected on restore while older optional-free backups remain supported',()=>{
 const p=fixture();seed(p);const backup=JSON.parse(store.getState().exportAllDataJson());
 assert.equal(parseLibraryBackup(JSON.stringify(backup)).profiles[0].id,p.id);
 const confirmed=confirmManualAddressCorrection(p,{...p,shippingAddress2:'APT B320'});
 backup.profiles=[confirmed];assert.ok(parseLibraryBackup(JSON.stringify(backup)).profiles[0].addressManualCorrection);
 backup.profiles[0].addressManualCorrection.locality.zip=123;
 assert.throws(()=>parseLibraryBackup(JSON.stringify(backup)),/address|locality|correction/i);
});


for(const address1 of ['123 Main Street','12 1/2 Main Street','12-14 Main Street','39.2 Main Street'])test('formatting preserves primary punctuation, source and unrelated history: '+address1,()=>{
 const p={...fixture(),shippingAddress1:address1,shippingAddress2:'',shippingAddressType:'house' as const,addressJigUnitId:undefined,addressJigSourceKey:undefined,addressManualCorrection:undefined};
 const next={...p,shippingAddress1:address1.replace('Street','St')};
 assert.equal(assessAddressChange(p,next).kind,'formatting');assert.equal(manualAddressWarning(p,next),undefined);assert.equal(confirmManualAddressCorrection(p,next).sourceAddressId,p.sourceAddressId);
 assert.deepEqual(payer(next),payer(p));
});
test('grid punctuation is significant rather than discarded by correction review',()=>{
 const p={...fixture(),shippingAddress1:'39.2 Main Street'};
 assert.equal(assessAddressChange(p,{...p,shippingAddress1:'392 Main Street'}).kind,'street');
 assert.match(manualAddressWarning(p,{...p,shippingAddress1:'392 Main Street'})!,/39\.2.*392/);
});
test('confirmed bare B320 can be safely reformatted around the same identifier without inventing a designator',()=>{
 const p=fixture(),bare=confirmManualAddressCorrection(p,{...p,shippingAddress2:'B320'});
 const formatted={...bare,shippingAddress1:'123 Main St'};
 assert.equal(manualAddressWarning(bare,formatted),undefined);assert.equal(formatted.shippingAddress2,'B320');
 assert.ok(manualAddressWarning(formatted,{...formatted,shippingAddress2:'00320A'}));
});
for(const text of ['Building C','Floor B'])test('confirmed '+text+' is not stored as an apartment identifier',()=>{
 const p=fixture(),next=confirmManualAddressCorrection(p,{...p,shippingAddress2:text});
 assert.equal(next.shippingAddress2,text);assert.equal(next.addressJigUnitId,undefined);assert.equal(next.addressManualCorrection?.unitIdentifier,undefined);
});
test('unchanged ambiguous legacy text and absent optional metadata do not demand new confirmation',()=>{
 const p={...fixture('imported'),shippingAddress1:'39.2 Road',shippingAddress2:'',shippingAddressType:'house' as const,baseAddress:undefined,addressJigMode:undefined,addressJigUnitId:undefined,addressJigSourceKey:undefined,addressVarianceRequired:false};
 assert.equal(manualAddressWarning(p,p),undefined);assert.deepEqual(prepareProfileSave(p,[card],p).errors,[]);
 const next={...p,shippingAddress1:'39.2 Rd'};assert.equal(assessAddressChange(p,next).kind,'ambiguous');assert.equal(confirmManualAddressCorrection(p,next).shippingAddress1,next.shippingAddress1);
});
test('deleted saved source also blocks an explicitly Incomplete stale Preview without a library write',()=>{
 const p=fixture();seed(p);store.getState().stagePreview([p],'home','edit',false);const next={...store.getState().preview!.profiles[0],status:'incomplete' as const};
 store.setState({savedAddresses:[]});const before=JSON.stringify(store.getState().profiles);assert.match(store.getState().commitPreview([next],'home')!,/Saved Library source address/);assert.equal(JSON.stringify(store.getState().profiles),before);assert.ok(store.getState().preview);
});
test('review provenance in backups accepts only address snapshots with string fields',()=>{
 const p=fixture();seed(p);const backup=JSON.parse(store.getState().exportAllDataJson());backup.profiles=[confirmManualAddressCorrection(p,{...p,shippingAddress2:'APT B320'})];
 backup.profiles[0].addressManualCorrection.reviewedFrom=[{address1:'123 Main Street'}];assert.throws(()=>parseLibraryBackup(JSON.stringify(backup)),/address correction review metadata/);
});

test('an approved correction stays approved after a safe formatting alias while awaiting validation or persistence retry',()=>{
 const p=fixture(),confirmed=confirmManualAddressCorrection(p,{...p,shippingAddress2:'Building C Floor B Apartment B320'});
 const alias={...confirmed,shippingAddress1:'123 Main St',shippingAddress2:'Bldg C Fl B APT B320'};
 assert.equal(manualAddressWarning(confirmed,alias),undefined);assert.equal(manualAddressWarning(p,alias),undefined);assert.deepEqual(prepareProfileSave(alias,[card],p).errors,[]);
 assert.ok(manualAddressWarning(p,{...alias,shippingAddress2:'Bldg C Fl B STE B320'}));
});
