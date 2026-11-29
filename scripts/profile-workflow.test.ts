import test from 'node:test';
import { prepareDuplicateDeletion } from '../src/utils/duplicateReview';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { enumerateAddressVariations, generateAddressJigs, addressVariationKey, shuffle } from '../src/utils/jigEngine';
import { assessPreview, autoFixField, availableAddressVariations, checkGroupDuplicates, completionReasons, fieldValue, fixDuplicateFields, generateUnverifiedPhone, GroupDuplicateIndex, prepareGeneration, randomizeDraftAddress } from '../src/utils/profileWorkflow';
import { importProfileRows } from '../src/utils/cardCsv';
import { DEFAULT_TEMPLATE, exportProfilesToCsv } from '../src/utils/csvHandler';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key,value), removeItem: (key: string) => storage.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore } = await import('../src/store/useProfileStore');
const base: Profile = { id:'a', profileName:'Original', groupId:'A', onlyOneCheckout:true, email:'original@mydomain.com', shippingFirstName:'John', shippingLastName:'Smith', shippingName:'John Smith', shippingPhone:'8452346789', shippingAddressType:'apartment', shippingAddress1:'123 Main Street', shippingAddress2:'Apartment 1', shippingCity:'New York', shippingState:'NY', shippingZip:'10956', shippingCountry:'US', billingSameAsShipping:true, billingAddress1:'500 Other Road', nameOnCard:'John Smith', accountEmail:'login@mydomain.com', cardId:'card', cardType:'Visa', cardNumberLast4:'4242', expirationMonth:'12', expirationYear:'2030', createdAt:'created', updatedAt:'original' };
const copy = (id: string, changes: Partial<Profile> = {}): Profile => ({ ...base, id, profileName: `Original-${id}`, ...changes });
const setup = (profiles: Profile[] = []) => useProfileStore.setState({ profiles, cards: [{id:'card',nickname:'Reference',cardholderName:'John Smith',brand:'Visa',last4:'4242',expirationMonth:'12',expirationYear:'2030',createdAt:''}], groups: [{id:'A',name:'Group A',color:'#fff',createdAt:''},{id:'B',name:'Group B',color:'#000',createdAt:''}], preview:null, history:[], selectedProfileIds:[], filterGroupId:'A' });

test('indexed Preview metadata keeps first-match permission semantics and still rejects duplicate commit IDs', () => {
  setup([base]);
  const draft: Profile = { ...base, status: 'incomplete', generationTier: 'fallback_overflow', fallbackPermitted: true };
  useProfileStore.getState().stagePreview([{ ...draft, fallbackPermitted: false }, draft], 'A', 'edit', false);
  const staged = useProfileStore.getState().preview!.profiles;
  assert.match(useProfileStore.getState().commitPreview([staged[1]], 'A')!, /not permitted/);
  assert.match(useProfileStore.getState().commitPreview([staged[1], staged[1]], 'A')!, /duplicate IDs/);
  assert.deepEqual(useProfileStore.getState().profiles, [base]); assert.equal(useProfileStore.getState().history.length, 0);
});
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

test('house pools are finite, blank-secondary and independent of obsolete synthetic settings', () => {
  for (const allowSyntheticDescriptors of [true,false]) {
    const pool=enumerateAddressVariations('123 Main Street','',{addressType:'house',allowSyntheticDescriptors});
    assert.equal(pool.length,2);assert.ok(pool.every(a=>a.address2==='' && !a.synthetic));
    assert.equal(new Set(pool.map(a=>addressVariationKey(a.address1,a.address2))).size,2);
  }
  assert.equal(addressVariationKey('123 MAIN ST',''),addressVariationKey('123 Main St',''));
  assert.ok(enumerateAddressVariations('123 Main Street','Floor 2').every(a=>/2/.test(a.address1+a.address2)));
});
test('apartment labels and placement vary without changing number, street, city, or ZIP', () => {
  const pool = enumerateAddressVariations(base.shippingAddress1,base.shippingAddress2,{addressType:'apartment',allowSyntheticDescriptors:true});
  assert.equal(pool.length,8);
  assert.ok(pool.some(a => a.address2 === 'Apartment 1'));
  assert.ok(pool.some(a => !a.address2 && /Apt 1$/.test(a.address1)));
  for (const a of pool) { assert.ok(/^123 Main (Street|St)/.test(a.address1)); assert.equal((`${a.address1} ${a.address2}`.match(/\b1\b/g)||[]).length,1); assert.ok(!a.synthetic); }
  const result = autoFixField(copy('b'),'address',new GroupDuplicateIndex('A',[base]),rng(14));
  assert.ok(!result.error); assert.equal(result.profile.shippingZip,'10956'); assert.equal(result.profile.shippingCity,base.shippingCity);
});
test('inline alphanumeric units and unknown street names are preserved', () => {
  const pool=enumerateAddressVariations('12-14 St John Road #007A','',{addressType:'apartment'});
  assert.ok(pool.length > 2); assert.ok(pool.every(a => /^12-14 St John (Rd|Road)/.test(a.address1) && /007A/.test(a.address1+a.address2)));
  assert.ok(enumerateAddressVariations('123 West Street','Apt 1').every(a => /^123 West (St|Street)/.test(a.address1)));
  assert.ok(enumerateAddressVariations('99 Broadway','').every(a => a.address1 === '99 Broadway'));
});
test('randomized runs shuffle meaningful candidates without returning exact duplicates', () => {
  const one=generateAddressJigs(base.shippingAddress1,base.shippingAddress2,100,{},rng(1));
  const two=generateAddressJigs(base.shippingAddress1,base.shippingAddress2,100,{},rng(2));
  assert.notDeepEqual(one,two); assert.equal(new Set(one.map(a => addressVariationKey(a.address1,a.address2))).size,one.length);
  assert.notDeepEqual(shuffle([1,2,3,4,5],rng(1)),shuffle([1,2,3,4,5],rng(2)));
});
test('remaining variants ignore case-only copies of used addresses', () => {
  const house=copy('h',{shippingAddressType:'house',shippingAddress2:''});
  const available=availableAddressVariations(house,[]);
  assert.equal(available.length,1);
  const used={...house,id:'saved',shippingAddress1:available[0].address1.toUpperCase(),shippingAddress2:available[0].address2.toUpperCase()};
  assert.equal(availableAddressVariations(house,[used]).length,0);
  assert.equal(availableAddressVariations(house,[{...used,shippingZip:'10001'}]).length,1);
});
test('exhaustion stops with an explanation instead of silently cycling', () => {
  const existing=enumerateAddressVariations(base.shippingAddress1,base.shippingAddress2).map((a,i)=>copy('saved'+i,{shippingAddress1:a.address1,shippingAddress2:a.address2}));
  assert.equal(availableAddressVariations(copy('new'),existing).length,0);
  const result=autoFixField(copy('new'),'address',new GroupDuplicateIndex('A',existing));
  assert.match(result.error!,/No unused/);assert.deepEqual(result.profile,copy('new'));
});
test('all four identity matches are detected within a single group', () => {
  const report=checkGroupDuplicates([base,copy('b')],'A');
  assert.deepEqual(report.exact.map(m=>m.field).sort(),['address','email','name','phone']);
  assert.ok(report.exact.every(m=>m.groupId==='A' && m.profileIds.length===2));
});
test('identical profiles in independent groups and Incomplete entries do not collide', () => {
  assert.equal(checkGroupDuplicates([base,copy('b',{groupId:'B'}),copy('i',{status:'incomplete'})],'A').exact.length,0);
  assert.equal(new GroupDuplicateIndex('A',[copy('b',{groupId:'B'})]).conflicts(base,'email'),false);
});
test('addresses require all five components to match; billing/card/profile names are excluded', () => {
  const other=copy('b',{email:'different@example.com',shippingPhone:'2122345678',shippingFirstName:'Jane',shippingLastName:'Jones',shippingAddress2:'Apt 2'});
  assert.equal(checkGroupDuplicates([base,other],'A').exact.length,0);
  for (const key of ['shippingCity','shippingState','shippingZip','shippingAddress1','shippingAddress2'] as const) {
    const p=copy('b',{...other,[key]:'different'});assert.ok(!checkGroupDuplicates([base,p],'A').exact.some(m=>m.field==='address'));
  }
});
test('capitalization, suffix, and unit placement equivalents are warnings separate from exact matches', () => {
  const p=copy('b',{shippingAddress1:'123 MAIN ST Apt 1',shippingAddress2:'',shippingFirstName:'Jane',email:'jane@mydomain.com',shippingPhone:'2122345678'});
  const report=checkGroupDuplicates([base,p],'A');assert.equal(report.exact.length,0);assert.equal(report.equivalent.length,1);
  assert.equal(checkGroupDuplicates([base,{...p,shippingZip:'10001'}],'A').equivalent.length,0);
  assert.equal(checkGroupDuplicates([base,{...p,shippingAddress1:'123 MAIN ST Apt 2'}],'A').equivalent.length,0);
});
test('auto name fix keeps last name and changes only the full-name field', () => {
  const p=copy('b',{generationTier:'fallback_overflow',fallbackPermitted:true});const result=autoFixField(p,'name',new GroupDuplicateIndex('A',[base]));assert.ok(!result.error);
  assert.notEqual(result.profile.shippingFirstName,'John');assert.equal(result.profile.shippingLastName,'Smith');
  assert.deepEqual({...result.profile,shippingFirstName:p.shippingFirstName,shippingName:p.shippingName},p);
});
test('auto email fix uses the supplied domain, checks uniqueness, and marks the value unverified', () => {
  const p=copy('b',{generationTier:'fallback_overflow',fallbackPermitted:true});const result=autoFixField(p,'email',new GroupDuplicateIndex('A',[base]),rng(5),'userdomain.com');assert.ok(!result.error);
  assert.match(result.profile.email,/^[a-z0-9]{10}@userdomain\.com$/);assert.deepEqual(result.profile.unverifiedFields,['email']);
  assert.deepEqual({...result.profile,email:p.email,unverifiedFields:undefined},{...p,unverifiedFields:undefined});
  assert.ok(autoFixField({...p,email:''},'email',new GroupDuplicateIndex('A')).error);
  assert.ok(autoFixField(p,'email',new GroupDuplicateIndex('A'),Math.random,'bad domain').error);
});
test('auto phone fix preserves area code, emits ten digits, uses reserved fictional range, and changes only phone', () => {
  const p=copy('b',{shippingPhone:'+1 (845) 234-6789',generationTier:'fallback_overflow',fallbackPermitted:true});const result=autoFixField(p,'phone',new GroupDuplicateIndex('A',[base]),rng(5));
  assert.ok(!result.error);assert.match(result.profile.shippingPhone,/^845\d{7}$/);assert.match(result.profile.shippingPhone,/^84555501\d{2}$/);assert.deepEqual(result.profile.unverifiedFields,['phone']);
  assert.deepEqual({...result.profile,shippingPhone:p.shippingPhone,unverifiedFields:undefined},{...p,unverifiedFields:undefined});
  const generated=copy('taken',{email:'ssssssssss@mydomain.com'});const exhausted=autoFixField(copy('b',{generationTier:'fallback_overflow',fallbackPermitted:true}),'email',new GroupDuplicateIndex('A',[generated]),()=>0.5);assert.match(exhausted.error!,/64 attempts/);
});
test('auto address fix preserves identity, records original, and synchronizes matching billing', () => {
  const p=copy('b');const result=autoFixField(p,'address',new GroupDuplicateIndex('A',[base]),rng(3));assert.ok(!result.error);
  assert.notEqual(fieldValue(result.profile,'address'),fieldValue(p,'address'));
  assert.equal(result.profile.email,p.email);assert.equal(result.profile.shippingPhone,p.shippingPhone);assert.equal(result.profile.nameOnCard,p.nameOnCard);
  assert.deepEqual(result.profile.baseAddress,{address1:p.shippingAddress1,address2:p.shippingAddress2});
  assert.equal(result.profile.billingAddress1,result.profile.shippingAddress1);assert.equal(result.profile.billingAddress2,result.profile.shippingAddress2);
});
test('partial generation preserves unfinished information and unique addresses while sharing primary identity', () => {
  const drafts=Array.from({length:28},(_,i)=>copy('draft'+i));const result=prepareGeneration(drafts,[],'A');
  assert.equal(result.filter(p=>p.status!=='incomplete').length,8);assert.equal(result.filter(p=>p.status==='incomplete').length,20);
  assert.equal(checkGroupDuplicates(result,'A').exact.filter(m=>m.field==='address').length,0);
  assert.ok(result.every(p=>p.shippingName==='John Smith' && p.shippingPhone===base.shippingPhone));
  const failed=result.find(p=>p.status==='incomplete')!;assert.ok(failed.incompleteReasons!.some(r=>r.includes('No unused')));
  assert.deepEqual({...failed,status:undefined,incompleteReasons:undefined},{...drafts.find(p=>p.id===failed.id)!,status:undefined,incompleteReasons:undefined});
});
test('missing required details stay incomplete and apartments need an existing identifier', () => {
  const result=prepareGeneration([copy('new',{email:'',shippingAddress2:''})],[],'A')[0];assert.equal(result.status,'incomplete');assert.equal(result.email,'');assert.equal(result.shippingAddress2,'');
  assert.ok(completionReasons(result).some(r=>r.includes('apartment identifier')));
});
test('preview editing and destination changes revalidate only the chosen group', () => {
  const p=copy('draft');assert.equal(assessPreview([p],[base],'A').exact.length,4);
  assert.equal(assessPreview([p],[base],'B').exact.length,0);
  const edited={...p,email:'edited@mydomain.com'};assert.ok(!assessPreview([edited],[base],'A').exact.some(m=>m.field==='email'));
});
test('generation is unsaved before confirmation and commits once with stable IDs and Incomplete records', () => {
  setup();useProfileStore.getState().stagePreview(Array.from({length:7},(_,i)=>copy('draft'+i,{shippingAddressType:'house',shippingAddress2:'',smartVariationLimit:2})),'A');
  assert.equal(useProfileStore.getState().profiles.length,0);const preview=useProfileStore.getState().preview!;assert.equal(preview.shortageChoice,true);
  const ids=preview.profiles.map(p=>p.id);assert.equal(useProfileStore.getState().commitPreview(preview.profiles,'A'),undefined);
  assert.deepEqual(useProfileStore.getState().profiles.map(p=>p.id),ids);assert.equal(useProfileStore.getState().profiles.filter(p=>p.status==='incomplete').length,5);
  assert.ok(useProfileStore.getState().commitPreview(preview.profiles,'A'));assert.equal(useProfileStore.getState().profiles.length,7);
  const persisted=JSON.parse(storage.get('profileforge_storage')!);assert.equal(persisted.state.profiles.filter((p: Profile)=>p.status==='incomplete').length,5);assert.equal(persisted.state.preview,undefined);
});
test('Retry Selected and Retry All are scoped, preserve failed data, and do not duplicate source records', () => {
  const one=copy('i1',{status:'incomplete',incompleteReasons:['manual']});const two=copy('i2',{status:'incomplete',incompleteReasons:['manual'],email:''});const foreign=copy('i3',{groupId:'B',status:'incomplete'});
  setup([one,two,foreign]);useProfileStore.getState().retryIncomplete(['i1','i3'],'A');let preview=useProfileStore.getState().preview!;
  assert.equal(preview.profiles.length,1);assert.equal(preview.profiles[0].id,'i1');assert.deepEqual(useProfileStore.getState().profiles,[one,two,foreign]);
  assert.equal(useProfileStore.getState().commitPreview(preview.profiles,'A'),undefined);assert.equal(useProfileStore.getState().profiles.length,3);
  useProfileStore.getState().retryIncomplete(['i2','i3'],'A');preview=useProfileStore.getState().preview!;assert.equal(preview.profiles.length,1);assert.equal(preview.profiles[0].status,'incomplete');
  useProfileStore.getState().setPreview(null);assert.equal(useProfileStore.getState().profiles.find(p=>p.id==='i2')!.email,'');
  setup([one,copy('i2',{status:'incomplete',email:'second@mydomain.com'}),foreign]);useProfileStore.getState().retryIncomplete(['i1','i2','i3'],'A');preview=useProfileStore.getState().preview!;
  assert.equal(preview.profiles.filter(p=>p.status==='complete').length,2);assert.equal(useProfileStore.getState().commitPreview(preview.profiles,'A'),undefined);
  assert.equal(useProfileStore.getState().profiles.length,3);assert.deepEqual(useProfileStore.getState().profiles.find(p=>p.id==='i3'),foreign);
});
test('stale sources and deleted destination groups block atomic commits', () => {
  setup([base]);useProfileStore.getState().stagePreview([base],'A','edit',false);let preview=useProfileStore.getState().preview!;
  useProfileStore.setState({profiles:[{...base,email:'concurrent@mydomain.com'}]});assert.match(useProfileStore.getState().commitPreview(preview.profiles,'A')!,/changed/);assert.equal(useProfileStore.getState().profiles[0].email,'concurrent@mydomain.com');
  setup();useProfileStore.getState().stagePreview([base],'A');preview=useProfileStore.getState().preview!;useProfileStore.getState().deleteGroup('A');assert.match(useProfileStore.getState().commitPreview(preview.profiles,'A')!,/no longer/);assert.equal(useProfileStore.getState().profiles.length,0);
});
test('move-to-incomplete preserves IDs and values, scopes selection, and survives backup roundtrip', () => {
  const foreign=copy('foreign',{groupId:'B'});setup([base,foreign]);useProfileStore.getState().moveToIncomplete(['a','foreign'],'A','Duplicate address');
  const moved=useProfileStore.getState().profiles[0];assert.equal(moved.id,'a');assert.equal(moved.email,base.email);assert.equal(moved.shippingAddress2,base.shippingAddress2);assert.deepEqual(moved.incompleteReasons,['Duplicate address']);assert.deepEqual(useProfileStore.getState().profiles[1],foreign);
  const backup=useProfileStore.getState().exportAllDataJson();setup();assert.ok(useProfileStore.getState().importAllDataJson(backup));assert.equal(useProfileStore.getState().profiles.find(p=>p.id==='a')!.status,'incomplete');
});
test('duplicate imports bypass Preview and preserve raw values and template compatibility', async () => {
  setup([base]);const rows=[{ 'Profile Name':'Imported', 'Email Address':'Original@MyDomain.com', 'Shipping Name':'John Smith', 'Shipping Phone':'(845) 234-6789', 'Shipping Address':'123 MAIN STREET', 'Shipping Address 2':'Apartment 1', 'Shipping City':'New York', 'Shipping State':'NY', 'Shipping Post Code':'10956' }];
  const imported=await importProfileRows([...rows,...rows],'A');useProfileStore.getState().bulkAddProfiles(imported);assert.equal(useProfileStore.getState().preview,null);assert.equal(useProfileStore.getState().profiles.length,3);
  const p=useProfileStore.getState().profiles[0];assert.equal(p.email,rows[0]['Email Address']);assert.equal(p.shippingPhone,rows[0]['Shipping Phone']);assert.equal(p.shippingAddress1,rows[0]['Shipping Address']);
  const csv=exportProfilesToCsv([p],DEFAULT_TEMPLATE);assert.ok(csv.includes('Original@MyDomain.com'));assert.ok(checkGroupDuplicates(useProfileStore.getState().profiles,'A').exact.length);
});
test('connected field conflicts do not create whole-record deletion targets', () => {
  const a = { ...base, uniqueFields: ['email' as const] };
  const b = copy('b', { email: a.email, shippingAddress1: '900 Different Road', uniqueFields: [] });
  assert.deepEqual(prepareDuplicateDeletion([a, b], 'A').targets, []);
});

test('exhausted real destinations stay unchanged instead of receiving house descriptors', () => {
  const p=copy('new',{shippingAddressType:'house',shippingAddress2:'',allowSyntheticDescriptors:true});
  const used=enumerateAddressVariations(p.shippingAddress1,'',{addressType:'house'}).map((a,i)=>({...p,id:`used-${i}`,shippingAddress1:a.address1,shippingAddress2:a.address2}));
  const randomized=randomizeDraftAddress(p,used); assert.deepEqual(randomized,p); assert.equal(randomized.shippingAddress2,'');
});

test('retries and manual edits do not silently overwrite another group or discard unsuccessful fields', () => {
  const original=copy('i',{status:'incomplete',email:'',incompleteReasons:['Missing email']});
  const prepared=prepareGeneration([original],[base],'A')[0];assert.equal(prepared.status,'incomplete');assert.equal(prepared.shippingFirstName,original.shippingFirstName);assert.equal(prepared.shippingPhone,original.shippingPhone);assert.equal(prepared.email,'');
});
test('large groups use duplicate buckets without creating every matching pair', () => {
  const many=Array.from({length:10000},(_,i)=>copy('large'+i));const report=checkGroupDuplicates(many,'A');assert.equal(report.exact.length,4);assert.equal(report.exact[0].profileIds.length,10000);assert.equal(report.equivalent.length,0);
});


test('bulk fixing reuses a group index, fixes only matching fields, and leaves other groups intact', () => {
  const foreign=copy('foreign',{groupId:'B'});const all=[base,copy('b',{generationTier:'fallback_overflow',fallbackPermitted:true}),foreign];
  const report=checkGroupDuplicates(all,'A');const result=fixDuplicateFields(all,'A',report.exact.flatMap(m=>m.profileIds.slice(1).map(id=>({id,field:m.field}))));
  assert.equal(result.count,4);assert.equal(result.errors.length,0);assert.equal(checkGroupDuplicates(result.profiles,'A').exact.length,0);assert.deepEqual(result.profiles[0],base);assert.deepEqual(result.profiles[2],foreign);
  assert.equal(result.profiles[1].accountEmail,all[1].accountEmail);assert.equal(result.profiles[1].nameOnCard,all[1].nameOnCard);assert.equal(result.profiles[1].shippingLastName,'Smith');
});


test('generated phone candidates are ten digits, preserve original area, and use only reserved fictional 555 values', () => {
  for (let i=0;i<1000;i++) { const phone=generateUnverifiedPhone('+1 (845) 555-0123',rng(i))!; assert.match(phone,/^845\d{7}$/);assert.match(phone,/^84555501\d{2}$/); }
  assert.equal(generateUnverifiedPhone('invalid'),undefined);
});
