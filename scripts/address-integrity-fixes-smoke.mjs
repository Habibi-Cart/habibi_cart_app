import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';
import { benchmarkProfiles, benchmarkGroup, benchmarkCard } from './performance-fixture.mjs';

// Fresh browser context / verified temporary Electron userData. No user library is opened.
const desktop=process.argv.includes('--desktop'),origin='http://127.0.0.1:3462';
const directory=desktop?await mkdtemp(path.join(tmpdir(),'habibi-address-integrity-')):undefined;
const server=desktop?undefined:spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3462','--strictPort'],{windowsHide:true,stdio:'ignore'});
let browser,app,page,passed=0,approve=true;
const errors=[],dialogs=[];
const modal=()=>page.getByRole('dialog',{name:'Edit Profile',exact:true});
const preview=()=>page.getByRole('dialog',{name:'Generation Preview',exact:true});
const payerKeys=['billingName','billingFirstName','billingLastName','billingPhone','cardId','cardNickname','cardType','nameOnCard','cardNumberLast4','expirationMonth','expirationYear'];
const addressKeys=['shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip','shippingCountry','sourceAddressId','baseAddress','addressJigDescription'];
const pick=(p,keys)=>Object.fromEntries(keys.map(k=>[k,p[k]??null]));
async function state(){return page.evaluate(()=>{const s=globalThis.integrityStore.getState();return {profiles:s.profiles,cards:s.cards,history:s.history};});}
async function reconnect(){
 if(desktop){const shared=(await readdir('dist/assets')).find(f=>/^jsx-runtime-.*\.js$/.test(f));await page.evaluate(async file=>{const m=await import('habibi://dashboard/assets/'+file);globalThis.integrityStore=Object.values(m).find(v=>typeof v==='function'&&v.getState&&v.persist);if(!globalThis.integrityStore)throw Error('Production store unavailable');},shared);}
 else await page.evaluate(async()=>globalThis.integrityStore=(await import('/src/store/useProfileStore.ts')).useProfileStore);
}
function listen(){page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',async d=>{assert.equal(d.type(),'confirm');assert.match(d.message(),/delivery-location/);dialogs.push(d.message());if(approve)await d.accept();else await d.dismiss();});}
async function launchDesktop(){const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;app=await electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron.exe'),args:['.','--user-data-dir='+directory],env});assert.equal(await app.evaluate(({app})=>app.getPath('userData')),directory);page=await app.firstWindow();await page.locator('main').waitFor();await reconnect();listen();}
async function seed(kind='unified',same=false,secondary='Apartment 320'){
 const p={...benchmarkProfiles(3)[kind==='unified'?0:kind==='legacy'?1:2],shippingAddress1:'123 Main Street',shippingAddress2:secondary,shippingCity:'Wayne',shippingState:'NJ',shippingZip:'07470-0123',billingSameAsShipping:same,sourceAddressId:'source',baseAddress:{address1:'123 Main Street',address2:secondary},addressJigDescription:'Approved fictional source',shippingAddressType:secondary.includes('Apartment')?'apartment':'house'};
 await page.evaluate(({p,card,group})=>globalThis.integrityStore.setState({profiles:[p],groups:[group],cards:[card],savedAddresses:[{id:'source',label:'Fictional source',firstName:'John',lastName:'Smith',address1:p.shippingAddress1,address2:p.shippingAddress2,city:p.shippingCity,state:p.shippingState,zip:p.shippingZip,country:p.shippingCountry}],savedLists:[],history:[],preview:null,selectedProfileIds:[],singleModalOpen:false,bulkEditModalOpen:false,dupesGroupId:null,editingProfileId:null,filterGroupId:group.id,incompleteView:false,activeTab:'profiles',filterStatus:'all',searchQuery:''}),{p,card:benchmarkCard,group:benchmarkGroup});
 dialogs.length=0;approve=true;return p;
}
async function open(){await page.evaluate(()=>{const s=globalThis.integrityStore.getState();s.openEditProfile(s.profiles[0].id);});await modal().waitFor();return modal();}
async function defer(){const d=await open();await d.getByPlaceholder('New York',{exact:true}).fill('Troy');await d.getByPlaceholder('NY',{exact:true}).first().fill('NY');await d.getByPlaceholder('Fills city & state',{exact:true}).first().fill('12180');await d.getByRole('button',{name:'Save pending as Incomplete',exact:true}).click();await d.waitFor({state:'hidden'});assert.equal(dialogs.length,0);const p=(await state()).profiles[0];assert.equal(p.addressReview.state,'pending');assert.equal(p.shippingCity,'Troy');assert.equal(p.status,'incomplete');return p;}
async function reload(){await page.reload();await page.locator('main').waitFor();await reconnect();}

try{
 if(desktop)await launchDesktop();else{
  for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}if(i===99)throw Error('Isolated server unavailable');await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:process.env.HABIBI_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1600,height:1080}});await page.goto(origin);await page.locator('main').waitFor();await reconnect();listen();
 }
 for(const kind of ['unified','legacy','imported']){
  const original=await seed(kind,true),pending=await defer();assert.deepEqual(pick(pending,payerKeys),pick(original,payerKeys));assert.equal(pending.billingSameAsShipping,true);passed++;
  await reload();assert.deepEqual((await state()).profiles[0].addressReview,pending.addressReview);
  const backup=await page.evaluate(()=>globalThis.integrityStore.getState().exportAllDataJson());
  await page.evaluate(backup=>{const s=globalThis.integrityStore.getState();if(!s.importAllDataJson(backup))throw Error('Fictional backup rejected');},backup);
  const blocked=await page.evaluate(()=>{const s=globalThis.integrityStore.getState();return s.updateProfile(s.profiles[0].id,{status:'complete'});});assert.match(blocked,/review/i);passed++;
  let d=await open();await d.getByRole('status').filter({hasText:'Address correction pending review'}).waitFor();await d.getByRole('button',{name:'Save as Incomplete',exact:true}).click();await d.waitFor({state:'hidden'});assert.equal(dialogs.length,0);assert.equal((await state()).profiles[0].addressReview.state,'pending');passed++;
  d=await open();approve=false;await d.getByRole('button',{name:'Save as Complete',exact:true}).click();assert.equal(dialogs.length,1);assert.match(dialogs[0],/Wayne/);assert.match(dialogs[0],/Troy/);assert.equal(await d.getByPlaceholder('New York',{exact:true}).inputValue(),'Wayne');assert.equal((await state()).profiles[0].shippingCity,'Troy');
  await d.getByRole('button',{name:'Save as Complete',exact:true}).click();await d.waitFor({state:'hidden'});const cancelled=(await state()).profiles[0];assert.deepEqual(pick(cancelled,addressKeys),pick(original,addressKeys));assert.deepEqual(pick(cancelled,payerKeys),pick(original,payerKeys));passed++;
  await seed(kind,true);await defer();d=await open();await d.getByRole('button',{name:'Save as Complete',exact:true}).click();await d.waitFor({state:'hidden'});const confirmed=(await state()).profiles[0];assert.equal(confirmed.status,'complete');assert.equal(confirmed.shippingCity,'Troy');assert.equal(confirmed.billingSameAsShipping,false);assert.equal(confirmed.billingCity,kind==='imported'?original.billingCity:'Wayne');assert.equal(confirmed.sourceAddressId,undefined);assert.equal(confirmed.addressManualCorrection.previousLocality.city,'Wayne');assert.deepEqual(pick(confirmed,payerKeys),pick(original,payerKeys));passed++;
  await seed(kind);await defer();
  await page.evaluate(()=>{const s=globalThis.integrityStore.getState();s.stagePreview(s.profiles,s.profiles[0].groupId,'edit',false);});await preview().waitFor();await preview().getByRole('button',{name:'Save all as Incomplete',exact:true}).click();await preview().waitFor({state:'hidden'});assert.equal(dialogs.length,0);assert.equal((await state()).profiles[0].addressReview.state,'pending');passed++;
  await page.evaluate(()=>{const s=globalThis.integrityStore.getState();s.stagePreview(s.profiles,s.profiles[0].groupId,'edit',false);});await preview().waitFor();await preview().getByRole('button',{name:'Edit details',exact:true}).click();await preview().getByRole('button',{name:'Mark ready after editing',exact:true}).click();await preview().getByRole('button',{name:'Save All (1)',exact:true}).click();await preview().waitFor({state:'hidden'});assert.equal(dialogs.length,1);assert.equal((await state()).profiles[0].status,'complete');assert.equal((await state()).profiles[0].addressManualCorrection.previousLocality.city,'Wayne');passed++;
  for(const [from,to]of[['Floor A','Floor B'],['Floor 1','Floor 2'],['Building A','Building B'],['Room A','Room B']]){
   await seed(kind,false,from);d=await open();await d.getByPlaceholder('Apt 4B / Ste 200',{exact:true}).fill(to);await d.getByRole('button',{name:'Save Changes',exact:true}).click();await d.waitFor({state:'hidden'});await reload();const house=(await state()).profiles[0];assert.equal(house.shippingAddressType,'house');assert.equal(house.addressJigPropertyType,'house');assert.equal(house.addressJigUnitId,undefined);assert.equal(house.shippingAddress2,to);passed++;
  }
  await seed(kind);const before=await state();await page.evaluate(()=>{const s=globalThis.integrityStore.getState();s.cloneAndJigProfile(s.profiles[0].id);});await preview().waitFor();let clone=await page.evaluate(()=>globalThis.integrityStore.getState().preview.profiles[0]);assert.equal(clone.shippingPhone,'8455550100');assert.equal(clone.billingPhone,'8455550199');assert.notEqual(clone.id,before.profiles[0].id);
  await preview().getByRole('button',{name:'Cancel review',exact:true}).click();assert.deepEqual(await state(),before);passed++;
 }
 // Failed writes retain both the saved pending record and the reviewed proposal for retry.
 await seed('unified',true);const retryPending=await defer();let retry=await open();
 await page.evaluate(()=>{globalThis.integrityWrite=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='profileforge_storage')throw Error('Fictional write failure');return globalThis.integrityWrite.call(this,k,v);};});
 await retry.getByRole('button',{name:'Save as Complete',exact:true}).click();await retry.getByRole('alert').filter({hasText:/Unable to save/}).waitFor();assert.deepEqual((await state()).profiles[0],retryPending);assert.equal(dialogs.length,1);
 await page.evaluate(()=>Storage.prototype.setItem=globalThis.integrityWrite);
 await retry.getByPlaceholder('New York',{exact:true}).fill('Hoboken');await retry.getByPlaceholder('NY',{exact:true}).first().fill('NJ');await retry.getByPlaceholder('Fills city & state',{exact:true}).first().fill('07030');
 await retry.getByRole('button',{name:'Save as Complete',exact:true}).click();await retry.waitFor({state:'hidden'});const retried=(await state()).profiles[0];assert.equal(retried.status,'complete');assert.equal(retried.shippingCity,'Hoboken');assert.equal(retried.addressManualCorrection.previousLocality.city,'Wayne');assert.equal(dialogs.length,2);passed++;
 // Warning-only UI semantics, independent of contacts and uniqueness/deletion policies.
 for(const [secondary,zip,label]of[['Apt 320','07470-0123','Matching address formatting (unverified)'],['STE 320','07470-0123','Possible address overlap - review components'],['Apartment 320','07470-9999','Possible address overlap - review components']]){
  const p=await seed();const q={...p,id:'other',profileName:'Other',shippingAddress1:'123 Main St',shippingAddress2:secondary,shippingZip:zip,email:'other@example.invalid',shippingFirstName:'Alex',shippingLastName:'Jones',shippingName:'Alex Jones',shippingPhone:'8455550122'};
  if(q.coreIdentity)q.coreIdentity={...q.coreIdentity,email:q.email};
  await page.evaluate(q=>{const s=globalThis.integrityStore.getState();s.stagePreview([q],q.groupId,'new',false);},q);await preview().waitFor();await preview().getByRole('button',{name:/Review address matches/}).click();await preview().getByText(label,{exact:true}).waitFor();assert.equal(await preview().getByText('Same destination',{exact:true}).count(),0);await preview().getByRole('button',{name:'Cancel',exact:true}).click();
  await page.evaluate(q=>globalThis.integrityStore.setState({profiles:[...globalThis.integrityStore.getState().profiles,q],dupesGroupId:q.groupId}),q);const dupes=page.getByRole('dialog',{name:'Check for Dupes',exact:true});await dupes.getByRole('heading',{name:label.startsWith('Matching')?'Equivalent-Address Warnings (1)':'Possible Address Overlaps (1)',exact:true}).waitFor();assert.equal(await dupes.getByText('Same destination',{exact:true}).count(),0);await dupes.getByRole('button',{name:'Close',exact:true}).click();passed++;
 }
 if(desktop){
  await seed('imported',true);const pending=await defer();await app.close();app=undefined;await launchDesktop();assert.deepEqual((await state()).profiles[0].addressReview,pending.addressReview);const d=await open();await d.getByRole('button',{name:'Save as Complete',exact:true}).click();await d.waitFor({state:'hidden'});assert.equal((await state()).profiles[0].status,'complete');assert.equal(dialogs.length,1);passed++;
 }
 assert.deepEqual(errors,[]);console.log(`PASS: ${passed} address-integrity ${desktop?'production Electron':'browser'} scenarios; pending review, restore, explicit Confirm/Cancel, house metadata, clone phone and visible warning categories.`);
}catch(error){console.error(JSON.stringify({completedScenarios:passed,alerts:await page?.getByRole('alert').allTextContents()}));throw error;}
finally{await app?.close();await browser?.close();server?.kill();if(directory){const resolved=await realpath(directory);assert.equal(path.dirname(resolved),await realpath(tmpdir()));assert.ok(path.basename(resolved).startsWith('habibi-address-integrity-'));await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
