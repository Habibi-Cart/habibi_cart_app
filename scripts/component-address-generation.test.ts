import test from 'node:test';
import assert from 'node:assert/strict';
import { componentAddressFormats, componentSourceKey, formatComponentAddress } from '../src/utils/componentAddressGeneration';
import { parseUsAddress } from '../src/utils/uspsAddressParser';
import { propertyAddressVariants, planAddressBatch, streetSuffixForms } from '../src/utils/propertyAddress';
import { seededRandom } from '../src/utils/generationInputs';
const input = (address1 = '123 Main Street', address2 = '') => ({ address1, address2, city: 'Wayne', state: 'NJ', zip: '07470', country: 'US' });
for (const secondary of ['', 'Apt 00320A', 'Suite B320', 'Unit 320', '# 320', 'Building B Apartment 320', 'Floor A', 'Room B', 'FRNT']) test('all generation entries preserve typed components: ' + (secondary || 'house'), () => {
  const s = input(undefined, secondary), expected = componentSourceKey(parseUsAddress(s));
  for (const a of propertyAddressVariants(s.address1, s.address2)) {
    assert.equal(componentSourceKey(parseUsAddress({ ...s, address1: a.address1, address2: a.address2 })), expected);
    assert.equal(a.synthetic, false);
    if (!secondary) assert.equal(a.address2, '');
  }
  for (const advanced of [false, true]) for (const a of planAddressBatch(s, 500, [], advanced, seededRandom(7)).variants) {
    assert.equal(componentSourceKey(parseUsAddress({ ...s, address1: a.address1, address2: a.address2 })), expected);
    assert.ok(!/^XYZ|^123Main/.test(a.address1));
  }
});
for (const street of ['12 1/2 Main Street', '12-14 Main Street', '123A Main Street', '39.2 Road', '123 St John Road', '123 North South Street', 'PO Box 123']) test('generation preserves significant/uncertain street text: ' + street, () => {
  const s = input(street), p = parseUsAddress(s), forms = componentAddressFormats(s);
  assert.ok(forms.candidates.length);
  if (p.status !== 'parsed') {
    assert.deepEqual(forms.candidates.map(a => [a.address1, a.address2]), [[street, '']]);
    assert.ok(forms.diagnostics.length);
  } else for (const a of forms.candidates) assert.equal(componentSourceKey(parseUsAddress({ ...s, address1: a.address1, address2: a.address2 })), componentSourceKey(p));
});
test('unknown instructions retain exact original and no legacy fallback', () => {
  const s = input(' 123 Main Street ', 'Leave by blue door');
  for (const advanced of [false, true]) assert.deepEqual(planAddressBatch(s, 50, [], advanced).variants.map(a => [a.address1, a.address2]), [[s.address1, s.address2]]);
});
test('house capacity is two; Advanced cannot invent extra destinations', () => {
  for (const advanced of [false, true]) { const p = planAddressBatch(input(), 10, [], advanced); assert.equal(p.variants.length, 2); assert.equal(p.remaining, 8); assert.equal(p.advancedCount, 0); }
});
test('capacity, deterministic ordering, reservations and building provenance agree', () => {
  const s = input('1455 Valley Road', 'Apartment 320');
  const first = planAddressBatch(s, 50, [], false, seededRandom(8));
  assert.equal(first.variants.length, 8);
  assert.deepEqual(first, planAddressBatch(s, 50, [], true, seededRandom(8)));
  const reserved = first.variants.map((a, i) => ({ id: String(i), shippingAddress1: a.address1, shippingAddress2: a.address2, shippingCity:s.city,shippingState:s.state,shippingZip:s.zip,shippingCountry:s.country })) as any[];
  assert.equal(planAddressBatch(s, 1, reserved).variants.length, 0);
  assert.notEqual(componentAddressFormats(input(undefined, 'Bldg B Apt 320')).sourceKey, componentAddressFormats(input(undefined, 'Bldg C Apt 320')).sourceKey);
});
test('safe Address Tools formatter retains significant periods and does not invent context', () => {
  assert.equal(formatComponentAddress('39.2 Road').formattedAddress1, '39.2 Road');
  assert.equal(formatComponentAddress('123 Main Street', '', {standardizeStreetSuffix:true}).formattedAddress2, '');
  assert.equal(formatComponentAddress('12-14 Main Street', 'Apt 00320A', {standardizeStreetSuffix:true,formatUnitInfo:true,moveUnitToLine2:true}).formattedAddress2, 'APT 00320A');
});

import {createProfileConfiguration,prepareConfiguredProfiles,completeConfiguredProfiles,generateConfiguredProfiles,rejigDraftAddress} from '../src/utils/profileCreation';
import {planSavedAddressJigs} from '../src/utils/addressJigBatch';
import {getWaterfallAddressPool,generateBulkProfiles} from '../src/utils/jigEngine';
import {draftCommitErrors} from '../src/utils/profileWorkflow';
import {shippingErrors} from '../src/utils/shippingValidation';
const group={id:'components',name:'Fictional',color:'#fff',createdAt:''};
function configuration(address2='') {const c=createProfileConfiguration(group.id);c.method='custom';c.quantity=1;c.shipping={...input('1455 Valley Road',address2),mode:'custom',phone:'2025550142',addressType:'auto'};return c;}
for(const secondary of ['Floor A','Room B','FRNT','Bldg B Apt 00320A']) test('actual creation/save entry supports supplied secondary structure: '+secondary,()=>{
 const c=configuration(secondary),rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(9));
 assert.equal(rows[0].status,'complete');assert.deepEqual(draftCommitErrors(rows,[],group.id,[]),[]);
 assert.deepEqual(shippingErrors({...c.shipping,...input(rows[0].shippingAddress1,rows[0].shippingAddress2)}),[]);
});
test('stored parser snapshots and stale base addresses never override current fields during regeneration',()=>{
 const c=configuration('Apt 320'),[base]=generateConfiguredProfiles(c,[group],[],[],seededRandom(1));
 const current={...base,shippingAddress1:'12-14 New Road',shippingAddress2:'Bldg C Apt 00320A',shippingAddressMetadata:{...parseUsAddress(input('999 Old Street','STE 9')),schemaVersion:99} as any};
 const snapshot=JSON.stringify(current), expected=componentSourceKey(parseUsAddress({...input(current.shippingAddress1,current.shippingAddress2),city:current.shippingCity,state:current.shippingState,zip:current.shippingZip,country:current.shippingCountry}));
 const next=rejigDraftAddress(current,[current],seededRandom(8));
 assert.equal(next.id,base.id);assert.equal(next.groupId,base.groupId);
 assert.equal(next.billingPhone,base.billingPhone);assert.deepEqual(next.coreIdentity,base.coreIdentity);
 assert.equal(next.addressJigSourceKey,expected);assert.equal(JSON.stringify(current),snapshot);
 for(const candidate of getWaterfallAddressPool(current)) assert.ok(candidate.address1.startsWith('12-14 New '));
});
test('saved batches carry safe options, raw provenance and explicit reuse counts',()=>{
 const a={id:'fixture-source',label:'Fictional',firstName:'John',lastName:'Smith',phone:'2025550142',...input(' 123 Main Street ','') ,addressJigOptions:{varySuffix:false,allowSyntheticDescriptors:false}};
 const plan=planSavedAddressJigs({addresses:[a],perAddress:10,allowAdvanced:true,names:'same',phone:'keep',seed:4},[]);
 assert.equal(plan.total,10);assert.equal(plan.requested,10);assert.equal(plan.distinct,1);assert.equal(plan.reused,9);assert.equal(plan.rows[0].jig.address1,a.address1);
 assert.equal(plan.rows[0].jig.synthetic,false);
});
test('prepared candidates are rechecked against current policy before reuse',()=>{
 const c=configuration(),prepared=prepareConfiguredProfiles(c,[group],[],[],seededRandom(1));
 prepared.standardPlan!.variants[0]={...prepared.standardPlan!.variants[0],address1:'XYZ 1455 Valley Road'};
 assert.throws(()=>completeConfiguredProfiles(prepared,[group],[],[]),/Refresh and review/);
});
test('ambiguous creation preserves exact originals without claiming delivery verification',()=>{
 const c=configuration();c.shipping.address1='39.2 Road';
 const [row]=generateConfiguredProfiles(c,[group],[],[],seededRandom(1));
 assert.equal(row.shippingAddress1,'39.2 Road');assert.equal(row.baseAddress?.address1,'39.2 Road');
 assert.match(row.addressJigDescription!,/Original only/);
 const rows=generateBulkProfiles({...row,fallbackPermitted:true},4,{mode:'overflow',generateFallback:()=>{throw Error('No automatic fallback permitted');}});
 assert.ok(rows.slice(1).every(p=>p.status==='incomplete'));
});

test('formatting never removes existing synthetic/unverified provenance',()=>{
 const [base]=generateConfiguredProfiles(configuration('Floor A'),[group],[],[],seededRandom(1));
 const legacy={...base,syntheticAddressDescriptor:true,unverifiedFields:['address' as const]};
 const next=rejigDraftAddress(legacy,[legacy],seededRandom(2));
 assert.equal(next.syntheticAddressDescriptor,true);assert.deepEqual(next.unverifiedFields,['address']);
});
test('explicit formatting keeps original mixed line placement when move-to-line-2 is disabled',()=>{
 const p=formatComponentAddress('123 Main Street Bldg B','Apt 00320A',{moveUnitToLine2:false});
 assert.match(p.formattedAddress1,/BLDG B$/);assert.equal(p.formattedAddress2,'APT 00320A');
});
test('a fully parsed grid street can abbreviate its suffix without losing its primary period',()=>{
 const a=propertyAddressVariants('39.2 Main Road');
 assert.equal(a.length,2);assert.ok(a.every(p=>p.address1.startsWith('39.2 Main ')));
});

import {emptyBulkEditForm,planBulkEdit} from '../src/utils/bulkEdit';
test('bulk formatting retains an ambiguous original and reports its limitation',()=>{
 const c=configuration();c.shipping.address1='39.2 Road';const [p]=generateConfiguredProfiles(c,[group],[],[],seededRandom(1));
 const plan=planBulkEdit(emptyBulkEditForm(),['suffix'],[p],[p]);
 assert.equal(plan.updates.get(p.id)?.shippingAddress1,'39.2 Road');
 assert.match(plan.report[0].reason!,/needs review/);
 assert.equal(plan.updates.get(p.id)?.billingPhone,p.billingPhone);
});
test('the suffix-only entry never drops or rewords inline secondary components',()=>{
 assert.deepEqual(streetSuffixForms('123 Main Street Apt 00320A'),['123 Main Street Apt 00320A','123 Main St Apt 00320A']);
 assert.deepEqual(streetSuffixForms('39.2 Road'),['39.2 Road']);
});
