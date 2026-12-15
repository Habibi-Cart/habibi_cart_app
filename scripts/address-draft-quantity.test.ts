import test from 'node:test';
import assert from 'node:assert/strict';
import {planSavedAddressJigs} from '../src/utils/addressJigBatch';
import {createAddressJigConfiguration,createProfileConfiguration,prepareConfiguredProfiles,completeConfiguredProfiles,withWizardNameControls,generateConfiguredProfiles} from '../src/utils/profileCreation';
import {seededRandom} from '../src/utils/generationInputs';
import type {SavedAddress} from '../src/types';
import {addressDraftFormats} from '../src/utils/addressDraftFormats';
import {shippingVariantKey,jigAddressIssues,assertUniqueGeneratedAddresses} from '../src/utils/propertyAddress';
import {addressJigErrors} from '../src/utils/addressJigBatch';
import {assessPreview,draftCommitErrors} from '../src/utils/profileWorkflow';
import {updateAddressNameOverride} from '../src/utils/creationNameSettings';
import {confirmManualAddressCorrection,cancelAddressCorrection,preserveAddressReview} from '../src/utils/manualAddressCorrection';
import {parseLibraryBackup} from '../src/utils/libraryBackup';
import {exportProfilesToCsv,parseCsvFile} from '../src/utils/csvHandler';
import {exportProfiles} from '../src/utils/profileExport';
import {AYCD_TEMPLATE} from '../src/data/templates';
const group={id:'fictional',name:'Fictional',color:'#fff',createdAt:''};
const source=(id:string,apartment=false):SavedAddress=>({id,label:id,firstName:apartment?'Mary':'Bob',lastName:apartment?'Jean':'Fake',phone:'8455550100',address1:apartment?'989 Fake Street':'123 Main Street',address2:apartment?'Apartment 320':'',city:'Wayne',state:'NJ',zip:'07470',country:'US'});
for(const [label,addresses,perAddress] of [
 ['house',[source('house')],30],['apartment',[source('apartment',true)],30],['two sources',[source('house'),source('apartment',true)],30],
 ['ten sources',Array.from({length:10},(_,i)=>({...source('source-'+i,true),address1:(100+i)+' Fake Street'})),5]
] as const)test('requested draft quantity: '+label,()=>{
 const c=withWizardNameControls(createAddressJigConfiguration(group.id,17),true);
 c.addressJigs={...c.addressJigs!,addresses:[...addresses],perAddress,allowAdvanced:true};c.quantity=addresses.length*perAddress;
 assert.equal(planSavedAddressJigs(c.addressJigs,[]).total,c.quantity);
 const rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(19));
 assert.equal(rows.length,c.quantity);assert.ok(rows.every(p=>p.status==='complete'),rows.map(p=>p.incompleteReasons?.join(';')).join(' | '));assert.equal(new Set(rows.map(p=>p.id)).size,c.quantity);
 for(const a of addresses)assert.equal(rows.filter(p=>p.sourceAddressId===a.id).length,perAddress);
});
const input=(apartment=false)=>source('source',apartment);
function config(apartment=false,count=30){const c=withWizardNameControls(createAddressJigConfiguration(group.id,17),true);c.addressJigs={...c.addressJigs!,addresses:[input(apartment)],perAddress:count,allowAdvanced:true};c.quantity=count;return c;}
const generate=(c=config(),existing:any[]=[])=>generateConfiguredProfiles(c,[group],[],existing,seededRandom(22));
test('advanced house families contain residential descriptors by default and allow opt-in commercial tags without claiming verification',()=>{
 const pool=addressDraftFormats(input(),{},true).candidates;
 for(const label of ['Floor 1','Floor 2','Floor 3','Floor A','Floor B','Floor C','FL 1','FL 2','FL 3','FL A','FL B','FL C','Rear','Front','Side','Upper','Lower','Basement','Building A','Building B','BLDG A','Room A','Room B','RM A']){
  assert.ok(pool.some(a=>a.address2===label),`expected Line 2 label ${label}`);assert.ok(pool.some(a=>a.address1.endsWith(' '+label)&&!a.address2),`expected Line 1 label ${label}`);
 }
 assert.ok(!pool.some(a=>/Suite|STE|Level/.test(a.address2)),'commercial Suite and non-USPS Level stay off by default for houses');
 const optIn=addressDraftFormats(input(),{descriptorFamilies:['floor','level','building','suite','room']},true).candidates;
 for(const label of ['Level 1','Level A','Level B','Suite 1','Suite A','STE 1'])assert.ok(optIn.some(a=>a.address2===label));
 assert.ok(pool.filter(a=>a.synthetic).every(a=>a.mode==='advanced'&&/Hypothetical.*not confirmed/.test(a.description)));
 const rows=generate();assert.ok(new Set(rows.filter(p=>p.syntheticAddressDescriptor).map(p=>p.addressJigDescription)).size>15);
 assert.ok(rows.filter(p=>p.syntheticAddressDescriptor).every(p=>p.addressAdvancedConfirmed&&p.unverifiedFields?.includes('address')));
});
test('advanced generation is configurable and never applied to supplied secondary details',()=>{
 assert.ok(addressDraftFormats(input(),{},false).candidates.every(a=>!a.synthetic));
 assert.ok(addressDraftFormats(input(),{allowSyntheticDescriptors:false},true).candidates.every(a=>!a.synthetic));
 const restricted=addressDraftFormats(input(),{descriptorFamilies:['floor'],maxFloors:1,addUnitToLine1:false},true).candidates.filter(a=>a.synthetic);
 assert.ok(restricted.length);assert.ok(restricted.every(a=>/^(Floor|FL) (1|A|B|C)$/.test(a.address2)));
 for(const secondary of ['Floor A','Suite 7','Building B Apartment 320','Leave at blue door'])assert.ok(addressDraftFormats({...input(),address2:secondary},{},true).candidates.every(a=>!a.synthetic));
});
for(const unit of ['320','00320A','4B'])test('apartment identifier, type context and leading zeros survive every supported format: '+unit,()=>{
 const pool=addressDraftFormats({...input(true),address2:'Building B Apartment '+unit},{},true).candidates;
 assert.ok(pool.some(a=>(a.address1+' '+a.address2).includes('#'+unit)));
 assert.ok(pool.every(a=>a.unitId===unit&&a.propertyType==='apartment'&&!a.synthetic));
 assert.ok(pool.every(a=>/Building B|Bldg B|BLDG B/i.test(a.address1+' '+a.address2)));
 assert.ok(pool.every(a=>(a.address1+' '+a.address2).includes(unit)));
});
test('apartments use distinct representations first, then explicit reuse to fill every slot',()=>{
 const c=config(true),plan=planSavedAddressJigs(c.addressJigs!,[]),keys=plan.rows.map(r=>r.jig.representation!.key),capacity=plan.distinct!;
 assert.equal(capacity,20);assert.equal(new Set(keys.slice(0,capacity)).size,capacity);
 assert.ok(plan.rows.slice(0,capacity).every(r=>!r.jig.representation?.reused));assert.ok(plan.rows.slice(capacity).every(r=>r.jig.representation?.reused));
 assert.equal(plan.reused,10);assert.equal(new Set(keys).size,20);assert.equal(plan.total,30);
 const rows=generate(c);assert.deepEqual(draftCommitErrors(rows,[],group.id,[]),[]);assert.ok(assessPreview(rows,[],group.id).exact.length);
 assert.ok(assessPreview(rows,[],group.id).exact.some(m=>m.field==='address'));
});
test('saved representations are deferred until all unused formats are consumed, including across groups',()=>{
 const first=generate(config(true,5));const plan=planSavedAddressJigs(config(true).addressJigs!,first.map(p=>({...p,groupId:'other'})));
 const used=new Set(first.map(shippingVariantKey));assert.ok(plan.rows.slice(0,15).every(r=>!used.has(r.jig.representation!.key)));
 assert.ok(plan.rows.slice(15).every(r=>r.jig.representation?.reused));assert.equal(plan.total,30);
 const all=generate(config(true));assert.equal(planSavedAddressJigs(config(true).addressJigs!,all).reused,30);
});
test('reused formats never authorize a different apartment, street or forged advanced consent',()=>{
 const rows=generate(config(true));const reused=rows.find(p=>p.addressRepresentation?.reused)!;
 assert.ok(jigAddressIssues({...reused,shippingAddress1:reused.shippingAddress1.replace('989','990')}).length);
 assert.ok(jigAddressIssues({...reused,shippingAddress1:reused.shippingAddress1.replace('320','321'),shippingAddress2:reused.shippingAddress2?.replace('320','321')}).length);
 assert.throws(()=>assertUniqueGeneratedAddresses([{...reused,shippingAddress2:'Suite 320'}]));
 const house=generate().find(p=>p.syntheticAddressDescriptor)!;assert.ok(jigAddressIssues({...house,addressAdvancedConfirmed:false}).length);
 assert.doesNotThrow(()=>assertUniqueGeneratedAddresses([...rows].reverse()));
});
test('source links, names, email uniqueness, phones and custom billing remain independent of formatting reuse',()=>{
 const c=config(true);c.addressJigs!.phone='jig';c.names.components!.firstName={mode:'list',value:'',list:Array.from({length:30},(_,i)=>'Name'+String.fromCharCode(65+i%26)+String.fromCharCode(65+Math.floor(i/26))).join('\n')};
 c.names=updateAddressNameOverride(c.names,'source','lastName',{mode:'set',value:'Tester',list:''});
 c.billing={...c.billing,mode:'custom',firstName:'Jane',lastName:'Payer',phone:'8455550199',address1:'500 Billing Road',address2:'Suite 007',city:'Troy',state:'NY',zip:'12180',country:'US'};
 const before=structuredClone(c),rows=generate(c);
 assert.equal(rows.length,30);assert.equal(new Set(rows.map(p=>p.email)).size,30);assert.equal(new Set(rows.map(p=>p.shippingPhone)).size,30);
 assert.ok(rows.every(p=>p.shippingLastName==='Tester'&&p.sourceAddressId==='source'&&p.groupId===group.id&&p.billingName==='Jane Payer'&&p.billingPhone==='(845) 555-0199'&&p.billingAddress1==='500 Billing Rd'));
 assert.deepEqual(c,before);
 c.names.components!.firstName.list='Only';assert.throws(()=>generate(c),/never repeated|list/);
});
test('Smart names and per-address component overrides retain their own capacity rules',()=>{
 const c=config(true,5);c.addressJigs!.addresses=[{...input(true),id:'a',firstName:'Daniel',lastName:'Hamilton'},{...input(true),id:'b',address1:'991 Fake Street',firstName:'John',lastName:'Hamilton'}];c.quantity=10;
 c.names.components!.lastName={mode:'generate',value:'',list:'',generationMethod:'smart'};
 c.names=updateAddressNameOverride(c.names,'b','firstName',{mode:'set',value:'Pablo',list:''});
 const rows=generate(c);assert.equal(rows.length,10);assert.ok(rows.filter(p=>p.sourceAddressId==='a').every(p=>p.shippingFirstName==='Daniel'));assert.ok(rows.filter(p=>p.sourceAddressId==='b').every(p=>p.shippingFirstName==='Pablo'));
 c.names.components!.lastName.reference='Q';c.addressJigs!.perAddress=30;c.quantity=60;assert.throws(()=>generate(c),/exhaust|available|choices/);
});
test('missing emails and cards preserve every requested Incomplete draft',()=>{
 const c=config(true);c.email={mode:'paste',text:'fictional@example.invalid'};c.shortage={emails:'wait',cards:'wait'};
 const rows=generate(c);assert.equal(rows.length,30);assert.equal(rows.filter(p=>p.waitingFor?.includes('email')).length,29);assert.ok(rows.filter(p=>!p.email).every(p=>p.status==='incomplete'&&p.incompleteReasons?.length));
});
test('the 250-profile wizard limit is applied to requested quantity, not formatting capacity',()=>{
 const c=config(true,25);c.addressJigs!.addresses=Array.from({length:10},(_,i)=>({...input(true),id:'source-'+i,address1:(100+i)+' Fake Street'}));c.quantity=250;
 assert.equal(generate(c).length,250);c.addressJigs!.perAddress=26;c.quantity=260;
 const plan=planSavedAddressJigs(c.addressJigs!,[]);assert.match(addressJigErrors(c.addressJigs!,plan).join(' '),/250/);assert.throws(()=>generate(c),/250/);
});
const memory=new Map<string,string>();let failWrite=false;
Object.assign(globalThis,{localStorage:{getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{if(failWrite)throw Error('Fictional write failure');memory.set(k,v);},removeItem:(k:string)=>memory.delete(k)}});
const {useProfileStore}=await import('../src/store/useProfileStore');
test('Preview remains transactional; approved reuse and hypothetical provenance survive save, backup and restore',()=>{
 const c=config();c.addressJigs!.addresses.push({...input(true),id:'apartment'});c.quantity=60;const rows=generate(c),sources=structuredClone(c.addressJigs!.addresses);
 useProfileStore.setState({profiles:[],groups:[group],cards:[],savedAddresses:sources,history:[],preview:null});
 useProfileStore.getState().stagePreview(rows,group.id,'new',false,60);assert.equal(useProfileStore.getState().profiles.length,0);
 const staged=useProfileStore.getState().preview!.profiles;failWrite=true;
 try{assert.ok(useProfileStore.getState().commitPreview(staged,group.id));assert.equal(useProfileStore.getState().profiles.length,0);assert.equal(useProfileStore.getState().history.length,0);assert.equal(useProfileStore.getState().preview!.profiles.length,60);}finally{failWrite=false;}
 assert.equal(useProfileStore.getState().commitPreview(staged,group.id),undefined);
 const saved=useProfileStore.getState().profiles;assert.equal(saved.length,60);assert.deepEqual(useProfileStore.getState().savedAddresses,sources);
 const restored=parseLibraryBackup(useProfileStore.getState().exportAllDataJson());assert.deepEqual(restored.profiles,JSON.parse(JSON.stringify(saved)));assert.deepEqual(restored.savedAddresses,sources);
 const csv=parseCsvFile(exportProfilesToCsv(saved));assert.equal(csv.rows.length,60);
 assert.deepEqual(JSON.parse(exportProfiles(saved,AYCD_TEMPLATE)).map((p:any)=>p.shippingAddress.line1),saved.map(p=>p.shippingAddress1));
});
test('manual correction and cancel preserve the new provenance without editing the saved source',()=>{
 const before=generate(config(true))[0],changed={...before,shippingAddress1:before.shippingAddress1.replace('320','321'),shippingAddress2:before.shippingAddress2?.replace('320','321')};
 const pending=preserveAddressReview(before,changed);assert.deepEqual(cancelAddressCorrection(before,pending).addressRepresentation,before.addressRepresentation);
 const approved=confirmManualAddressCorrection(before,pending);assert.equal(approved.addressRepresentation,undefined);assert.equal(approved.sourceAddressId,undefined);assert.equal(approved.addressJigUnitId,'321');assert.equal(approved.billingPhone,before.billingPhone);
});
test('overlapping saved sources report global formatting availability without losing source associations',()=>{
 const c=config(true);c.addressJigs!.addresses.push({...input(true),id:'overlap'});c.quantity=60;
 const plan=planSavedAddressJigs(c.addressJigs!,[]);assert.equal(plan.total,60);assert.equal(plan.distinct,20);assert.equal(plan.reused,40);
 const rows=generate(c);assert.equal(rows.filter(p=>p.sourceAddressId==='overlap').length,30);assert.deepEqual(draftCommitErrors(rows,[],group.id,[]),[]);
});
test('address-specific cards and authorized rotation retain payer authority and reject stale Preview commits',()=>{
 const cards=[1,2].map(i=>({id:'card-'+i,nickname:'Fictional '+i,brand:'Visa' as const,last4:'000'+i,cardholderName:i===1?'Jane Payer':'Alex Payer',expirationMonth:'12',expirationYear:'2030',createdAt:'original',billing:{phone:'8455550199',address1:'500 Billing Road',address2:'Suite 007',city:'Troy',state:'NY',zip:'12180',country:'US'}}));
 const c=config();c.addressJigs!.addresses.push({...input(true),id:'apartment'});c.addressJigs!.addresses=c.addressJigs!.addresses.map((a,i)=>({...a,cardAssignment:{cardId:cards[i].id,allowReuse:true}}));c.quantity=60;c.payment={mode:'address',cardIds:[],purpose:'test',authorized:false};c.billing.mode='card';
 const snapshot=structuredClone({cards,sources:c.addressJigs!.addresses});const rows=generateConfiguredProfiles(c,[group],cards,[],seededRandom(3));
 for(const p of rows){const card=cards[p.sourceAddressId==='apartment'?1:0];assert.equal(p.cardId,card.id);assert.equal(p.billingName,card.cardholderName);assert.equal(p.nameOnCard,card.cardholderName);assert.equal(p.billingPhone,card.billing.phone);}
 assert.deepEqual({cards,sources:c.addressJigs!.addresses},snapshot);
 useProfileStore.setState({profiles:[],groups:[group],cards,history:[],preview:null});useProfileStore.getState().stagePreview(rows,group.id,'new',false,60);
 useProfileStore.setState({cards:[{...cards[0],expirationYear:'2031'},cards[1]]});assert.ok(useProfileStore.getState().commitPreview(useProfileStore.getState().preview!.profiles,group.id));assert.equal(useProfileStore.getState().profiles.length,0);
});
test('backup validation rejects malformed reuse metadata and pending correction restores the full provenance',()=>{
 const rows=generate(config(true));useProfileStore.setState({profiles:rows,groups:[group],cards:[],savedAddresses:[input(true)],history:[],preview:null});
 const backup=JSON.parse(useProfileStore.getState().exportAllDataJson());backup.profiles[0].addressRepresentation.reused='yes';assert.throws(()=>parseLibraryBackup(JSON.stringify(backup)),/representation metadata/);
 const before=rows[0],pending=preserveAddressReview(before,{...before,shippingAddress2:'Apartment 321',shippingAddress1:'989 Fake Street'});
 useProfileStore.setState({profiles:[{...pending,status:'incomplete'}]});const restored=parseLibraryBackup(useProfileStore.getState().exportAllDataJson()).profiles[0];assert.deepEqual(cancelAddressCorrection(before,restored).addressRepresentation,before.addressRepresentation);
});
test('adding Advanced consent after preparation uses unused advanced formats before any reused format',()=>{
 const c=withWizardNameControls(createProfileConfiguration(group.id),true);c.method='custom';c.quantity=30;c.shipping={...input(),address2:'',mode:'custom',addressType:'house'};
 const prepared=prepareConfiguredProfiles(c,[group],[],[],seededRandom(2));assert.equal(prepared.standardPlan!.reusedCount,28);
 const rows=completeConfiguredProfiles(prepared,[group],[],[],{allowAdvanced:true});assert.equal(rows.length,30);assert.equal(new Set(rows.map(shippingVariantKey)).size,30);assert.ok(rows.every(p=>!p.addressRepresentation?.reused));assert.equal(rows.filter(p=>p.syntheticAddressDescriptor).length,28);
 assert.deepEqual(rows.map(p=>p.email),prepared.seeds.map(p=>p.email));assert.deepEqual(rows.map(p=>p.shippingPhone),prepared.seeds.map(p=>p.shippingPhone));
});
