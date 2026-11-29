import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultProfileLayout,normalizeProfileLayout,PROFILE_UI_KEY,useProfileUi,allowProfileNavigation,registerProfileNavigationGuard} from '../src/components/profiles/profileUiPreferences';
test('column layouts retain required identifiers and reject unsupported or injected columns',()=>{
 const p=normalizeProfileLayout({order:['email','email','invented','profileName'],visible:['email','retailer','notes','encryptedCardNumber'],widths:{email:999,shippingPhone:-10,profileName:NaN},density:'comfortable'});
 assert.deepEqual(p.order.slice(0,2),['email','profileName']);assert.equal(new Set(p.order).size,p.order.length);assert.deepEqual(p.visible,['profileName','email','notes']);assert.deepEqual(p.widths,{email:420,shippingPhone:88});assert.equal(p.density,'comfortable');
});
test('malformed preference input falls back to usable defaults',()=>{for(const p of[null,undefined,'bad',3])assert.deepEqual(normalizeProfileLayout(p),defaultProfileLayout());});
test('optional column order, width and density round trip without profile fields',()=>{const p=defaultProfileLayout();p.order.reverse();p.visible=['profileName','shippingAddress'];p.widths.shippingAddress=320;p.density='comfortable';assert.deepEqual(normalizeProfileLayout(JSON.parse(JSON.stringify(p))),p);});
test('UI preference writes use an isolated key, and failed writes retain the applied layout',()=>{
 const memory=new Map<string,string>();let blocked=false;Object.assign(globalThis,{localStorage:{getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{if(blocked)throw Error('Fictional storage failure');memory.set(k,v);}}});
 assert.equal(useProfileUi.getState().save({layout:defaultProfileLayout(),allProfilesOpen:true}),true);assert.deepEqual([...memory.keys()],[PROFILE_UI_KEY]);const before=useProfileUi.getState().layout;blocked=true;assert.equal(useProfileUi.getState().save({layout:{...before,visible:['profileName']}}),false);assert.equal(useProfileUi.getState().layout,before);assert.match(useProfileUi.getState().error,/could not be saved/);
});
test('unsaved navigation guard never accepts a declined discard and unregisters cleanly',()=>{const remove=registerProfileNavigationGuard(()=>false);assert.equal(allowProfileNavigation(),false);remove();assert.equal(allowProfileNavigation(),true);});
