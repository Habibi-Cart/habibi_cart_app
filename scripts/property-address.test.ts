import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePropertyAddress,propertyAddressVariants,shippingVariantKey,assertUniqueGeneratedAddresses,planAddressBatch} from '../src/utils/propertyAddress';
import {generateAddressJigs} from '../src/utils/addressVariations';
import {createProfileConfiguration,generateConfiguredProfiles,prepareConfiguredProfiles,completeConfiguredProfiles,rejigDraftAddress} from '../src/utils/profileCreation';
import {seededRandom} from '../src/utils/generationInputs';
import {draftCommitErrors} from '../src/utils/profileWorkflow';
import {exportProfilesToCsv,parseCsvFile} from '../src/utils/csvHandler';
import {exportProfiles} from '../src/utils/profileExport';
import {exportProfilesWithCards} from '../src/utils/cardCsv';
import {AYCD_TEMPLATE,DEFAULT_TEMPLATE} from '../src/data/templates';
import {shippingErrors} from '../src/utils/shippingValidation';
import {componentSourceKey} from '../src/utils/componentAddressGeneration';
import {parseUsAddress} from '../src/utils/uspsAddressParser';
const group={id:'g',name:'Home',color:'#fff',createdAt:''};
function config(unit='') {const c=createProfileConfiguration(group.id);c.quantity=2;c.method='custom';c.shipping={mode:'custom',address1:'24 Fisk Road',address2:unit,city:'Albany',state:'NY',zip:'01234',country:'US',phone:'9732345678',addressType:'auto'};return c;}

test('legacy property parsing remains compatible; ambiguous duplicate designators retain original text',()=>{
 for(const [a,b] of [['123 Main Street Apt 007A',''],['123 Main Street','#007A'],['123 Main Street, Suite: 007A','']]){const p=parsePropertyAddress(a,b,'house');assert.equal(p.type,'apartment');assert.equal(p.unitIdentifier,'007A');assert.equal(p.street,'123 Main Street');}
 assert.equal(parsePropertyAddress('123 Apartment Road').type,'house');
 assert.equal(parsePropertyAddress('123 Main Street Unit AA').unitIdentifier,'AA');
 const [original]=propertyAddressVariants('123 Main Street Apt 4B','Unit 4B');
 assert.equal(original.address1,'123 Main Street Apt 4B');assert.equal(original.address2,'Unit 4B');
});
test('house alternatives preserve a blank secondary and offer only suffix formatting',()=>{
 const rows=generateAddressJigs('123 Main Street','',200,{},seededRandom(7));assert.equal(rows.length,1);
 assert.equal(rows[0].address1,'123 Main St');assert.equal(rows[0].address2,'');assert.equal(rows[0].synthetic,false);
});
test('apartment formats retain actual type, identifier, building context and street',()=>{
 const input={address1:'12-14 St John Road',address2:'Bldg 1 Apt 007A'};
 const expected=componentSourceKey(parseUsAddress(input));const rows=propertyAddressVariants(input.address1,input.address2);
 assert.equal(rows.length,16);
 for(const a of rows){assert.equal(componentSourceKey(parseUsAddress(a)),expected);assert.equal((a.address1+' '+a.address2).match(/007A/g)?.length,1);}
});
test('permitted formats still pass existing structural shipping validation',()=>{
 for(const unit of ['','Apt 4B'])for(const a of propertyAddressVariants('24 Fisk Road',unit))assert.deepEqual(shippingErrors({...config().shipping,...a}),[]);
});
test('profile quantity reuses finite standard formats without inventing secondary details',()=>{
 const c=config();c.quantity=50;const p=prepareConfiguredProfiles(c,[group],[],[],seededRandom(9));
 assert.equal(p.standardPlan?.standardAvailable,2);assert.equal(p.standardPlan?.remaining,0);
 const rows=completeConfiguredProfiles(p,[group],[],[]);
 assert.equal(rows.length,50);assert.equal(rows.filter(a=>a.addressRepresentation?.reused).length,48);assert.ok(rows.every(a=>a.shippingAddress2===''));
});
test('Advanced and Standard have the same finite component-preserving pool',()=>{
 const s=config().shipping;assert.deepEqual(planAddressBatch(s,50,[],true,seededRandom(4)),planAddressBatch(s,50,[],false,seededRandom(4)));
});
test('used house representations are excluded across groups without inventing slots',()=>{
 const c=config();c.quantity=1;const first=generateConfiguredProfiles(c,[group],[],[],seededRandom(9));
 const used=first.map(p=>({...p,groupId:'other'}));const p=prepareConfiguredProfiles({...c,quantity:2},[group],[],used,seededRandom(10));
 assert.equal(p.standardPlan?.standardAvailable,1);
 const rows=completeConfiguredProfiles(p,[group],[],used,{allowPartialStandard:true});assert.equal(new Set([...first,...rows].map(shippingVariantKey)).size,2);
});
test('apartment capacity uses only same-type wording and supported layouts',()=>{
 const c=config('Apartment 932');const pool=planAddressBatch(c.shipping,50,[],true,seededRandom(3));
 assert.equal(pool.variants.length,8);assert.equal(pool.advancedCount,0);
 assert.ok(pool.variants.every(a=>parseUsAddress(a).secondary[0].type==='APT' && parseUsAddress(a).secondary[0].identifier?.value==='932'));
});
test('remaining counts exclude used case-equivalent representations',()=>{
 const c=config('Apt 4B');c.quantity=3;const first=generateConfiguredProfiles(c,[group],[],[],seededRandom(3));
 assert.equal(planAddressBatch(c.shipping,50,first, false,seededRandom(3),undefined,true).standardAvailable,13);
});
test('live reservation changes while confirmation is open block stale generation',()=>{
 const c={...config(),quantity:50};const p=prepareConfiguredProfiles(c,[group],[],[],seededRandom(2));
 const rows=completeConfiguredProfiles(p,[group],[],[],{allowPartialStandard:true});
 assert.throws(()=>completeConfiguredProfiles(p,[group],[],[rows[0]],{allowAdvanced:true}),/Saved address variations changed/);
});
test('existing Advanced consent and typed component changes are guarded at save and export',async()=>{
 const row=generateConfiguredProfiles(config('Apt 932'),[group],[],[],seededRandom(3))[0];
 const advanced={...row,addressJigMode:'advanced' as const,addressAdvancedConfirmed:true};
 assert.throws(()=>exportProfilesToCsv([{...advanced,addressAdvancedConfirmed:false}]),/requires explicit confirmation/);
 const modified={...row,shippingAddress1:row.shippingAddress1.replace('932','933'),shippingAddress2:row.shippingAddress2?.replace('932','933')};
 assert.match(draftCommitErrors([modified],[],group.id,[]).join(' '),/representation changed|components changed/);
 await assert.rejects(exportProfilesWithCards([modified],DEFAULT_TEMPLATE),/representation changed|components changed/);
});
test('address mode never weakens billing/payment integrity',()=>{
 const [row]=generateConfiguredProfiles(config(),[group],[],[],seededRandom(3));
 assert.throws(()=>exportProfilesToCsv([{...row,billingName:'Wrong Payer'}]),/Billing identity/);
});
test('duplicate edits remain blocked at commit and CSV/JSON export',async()=>{
 const rows=generateConfiguredProfiles(config(),[group],[],[],seededRandom(3));
 rows[1]={...rows[1],shippingAddress1:rows[0].shippingAddress1.toUpperCase(),shippingAddress2:''};
 assert.throws(()=>assertUniqueGeneratedAddresses(rows),/Duplicate generated shipping address|representation changed/);
 assert.match(draftCommitErrors(rows,[],group.id,[]).join(' '),/Duplicate generated shipping address|representation changed/);
 assert.throws(()=>exportProfilesToCsv(rows),/Duplicate generated shipping address|representation changed/);assert.throws(()=>exportProfiles(rows,AYCD_TEMPLATE),/Duplicate generated shipping address|representation changed/);
 await assert.rejects(exportProfilesWithCards(rows,DEFAULT_TEMPLATE),/Duplicate generated shipping address|representation changed/);
});
test('export retains reviewed raw text and existing CSV/JSON schemas',()=>{
 const rows=generateConfiguredProfiles(config(),[group],[],[],seededRandom(3));
 const csv=parseCsvFile(exportProfilesToCsv(rows));assert.deepEqual(csv.headers,DEFAULT_TEMPLATE.columns);
 assert.deepEqual(csv.rows.map(r=>r['Shipping Address']),rows.map(p=>p.shippingAddress1));
 assert.deepEqual(JSON.parse(exportProfiles(rows,AYCD_TEMPLATE)).map((p:any)=>p.shippingAddress.line1),rows.map(p=>p.shippingAddress1));
});
test('fully consumed supported pools report zero remaining formats in either mode',()=>{
 const c=config(),pool=planAddressBatch(c.shipping,5000,[],true);
 assert.equal(pool.variants.length,2);assert.equal(pool.remaining,4998);
 const [base]=generateConfiguredProfiles({...c,quantity:1},[group],[],[],seededRandom(1));
 const reserved=pool.variants.map((a,i)=>({...base,id:'used'+i,shippingAddress1:a.address1,shippingAddress2:a.address2,addressJigSourceKey:a.sourceKey}));
 assert.equal(planAddressBatch(c.shipping,1,reserved,true).variants.length,0);
});
test('rejig uses unused formats of current fields and retains metadata and identity',()=>{
 const c=config('Apt 932');c.quantity=3;const rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(11));const next=rejigDraftAddress(rows[0],rows,seededRandom(12));
 assert.notEqual(shippingVariantKey(next),shippingVariantKey(rows[0]));assert.equal(next.addressJigMode,'standard');
 assert.deepEqual(next.baseAddress,rows[0].baseAddress);assert.deepEqual(draftCommitErrors([next,...rows.slice(1)],[],group.id,[]),[]);
});
