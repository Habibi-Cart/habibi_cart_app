import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readdir,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium,_electron as electron} from 'playwright-core';

const desktop=process.argv.includes('--desktop'),origin='http://127.0.0.1:3455';
const directory=desktop?await mkdtemp(path.join(tmpdir(),'habibi-address-integration-')):null;
const server=desktop?null:spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3455','--strictPort'],{windowsHide:true,stdio:'ignore'});
let browser,app,page,passed=0;
const errors=[];
const wizard=()=>page.getByRole('dialog',{name:'New Profile',exact:true});
const preview=()=>page.getByRole('dialog',{name:'Generation Preview',exact:true});
const next=()=>wizard().getByRole('button',{name:'Continue',exact:true}).click();
const field=name=>wizard().getByLabel('Shipping '+name,{exact:true});
async function state(){return page.evaluate(()=>{const s=globalThis.componentTestStore.getState();return {profiles:s.profiles,cards:s.cards,preview:s.preview?.profiles,savedAddresses:s.savedAddresses};});}
async function reset(){
 await page.evaluate(()=>{
  globalThis.componentTestStore.setState({profiles:[],groups:[{id:'home',name:'Home',color:'#6366f1',createdAt:''}],cards:[{id:'sandbox',nickname:'Fictional component reference',brand:'Visa',last4:'0001',cardholderName:'Jane Doe',expirationMonth:'12',expirationYear:'2030',createdAt:'original',billing:{phone:'8455550199',address1:'500 Billing Road',address2:'Suite 007',city:'Troy',state:'NY',zip:'12180',country:'US'}}],savedAddresses:[{id:'source',label:'Fictional source',firstName:'John',lastName:'Smith',phone:'2025550142',address1:'1455 Valley Road',address2:'Bldg B Apartment 00320A',city:'Wayne',state:'NJ',zip:'07470',country:'US'}],savedLists:[],preview:null,history:[],activeTab:'profiles',filterGroupId:'home',wizardMode:'standard',bulkModalOpen:false,singleModalOpen:false,bulkEditModalOpen:false,selectedProfileIds:[],incompleteView:false,filterStatus:'all',searchQuery:''});
 });await wizard().waitFor({state:'hidden'});await preview().waitFor({state:'hidden'});
}
async function shipping(address1,address2='',quantity=1){
 await reset();await page.evaluate(()=>globalThis.componentTestStore.getState().setBulkModalOpen(true));
 await wizard().getByRole('button',{name:'Smart Jig / Customized Generation',exact:false}).click();await next();
 await wizard().getByLabel('Email quantity',{exact:true}).fill(String(quantity));await next();await next();
 await wizard().getByRole('button',{name:'Custom Shipping',exact:false}).click();
 await field('Street address').fill(address1);await field('Apartment / unit').fill(address2);
 await field('City').fill('Wayne');await field('State').selectOption('NJ');await field('Postal code').fill('07470-0123');await field('Phone').fill('2025550142');
}
async function payment(){
 await next();await wizard().getByRole('button',{name:'Use Saved Cards',exact:false}).click();
 await wizard().getByLabel('Use Fictional component reference',{exact:true}).check();await next();
 await wizard().getByRole('button',{name:'Use Card Billing',exact:false}).click();
 await wizard().getByRole('button',{name:'Review Settings',exact:true}).click();
 await wizard().getByRole('button',{name:'Generate Profiles',exact:true}).click();
 const rotate=wizard().getByRole('button',{name:'Rotate the cards',exact:false});
 if(await rotate.isVisible()){await rotate.click();await wizard().getByRole('button',{name:/^Generate \d+ profiles$/}).click();}
}
async function save(){
 const before=await state();const addressFields=[];
 for(let i=1;i<=before.preview.length;i++)addressFields.push([await preview().getByLabel('Address line 1 '+i,{exact:true}).inputValue(),await preview().getByLabel('Address line 2 '+i,{exact:true}).inputValue()]);
 await preview().getByRole('button',{name:/^Save All/}).click();
 const anyway=preview().getByRole('button',{name:'Save anyway',exact:true});if(await anyway.isVisible())await anyway.click();
 await preview().waitFor({state:'hidden'});const after=await state();
 assert.deepEqual(after.cards,before.cards);assert.equal(after.profiles.length,before.preview.length);
 for(let i=0;i<after.profiles.length;i++){
  const p=after.profiles[i];assert.deepEqual([p.shippingAddress1,p.shippingAddress2||''],addressFields[i]);
  assert.equal(p.id,before.preview[i].id);assert.equal(p.groupId,'home');assert.equal(p.shippingZip,'07470-0123');
  assert.equal(p.billingName,'Jane Doe');assert.equal(p.billingPhone,'8455550199');assert.equal(p.billingZip,'12180');assert.equal(p.cardId,'sandbox');
 }
 return after;
}
try {
 if(desktop){
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron.exe'),args:['.', '--user-data-dir='+directory],env});
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),directory);
  page=await app.firstWindow();await page.locator('main').waitFor();
  const shared=(await readdir('dist/assets')).find(f=>/^jsx-runtime-.*\.js$/.test(f));
  await page.evaluate(async shared=>{const m=await import('habibi://dashboard/assets/'+shared);globalThis.componentTestStore=Object.values(m).find(v=>typeof v==='function'&&v.getState&&v.persist);if(!globalThis.componentTestStore)throw Error('Production store unavailable');},shared);
 }else{
  for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}if(i===99)throw Error('Component test server unavailable');await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:process.env.HABIBI_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  page=await browser.newPage({viewport:{width:1440,height:1000}});await page.goto(origin);await page.locator('main').waitFor();
  await page.evaluate(async()=>{globalThis.componentTestStore=(await import('/src/store/useProfileStore.ts')).useProfileStore;});
 }
 page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());


 const payerKeys=['billingName','billingFirstName','billingLastName','billingPhone','cardId','cardNickname','cardType','cardNumberLast4','nameOnCard','expirationMonth','expirationYear'];
 const addressKeys=['shippingAddress1','shippingAddress2','shippingCity','shippingState','shippingZip','shippingCountry'];
 const pick=(p,keys)=>Object.fromEntries(keys.map(k=>[k,p[k]??'']));
 let dialogs=[],approve=true;
 page.removeAllListeners('dialog');page.on('dialog',async d=>{dialogs.push(d.message());if(approve)await d.accept();else await d.dismiss();});
 async function seed(kind='unified',same=false){await reset();await page.evaluate(({kind,same})=>{
  const s=globalThis.componentTestStore.getState(),c=s.cards[0],a=s.savedAddresses[0];
  a.address1='123 Main Street';a.address2='Building B Floor A Apartment 320';a.zip='07470-0123';
  const p={id:'integration',profileName:'Fictional integration',groupId:'home',email:'review@example.invalid',onlyOneCheckout:true,shippingFirstName:'John',shippingLastName:'Smith',shippingName:'John Smith',shippingPhone:'2025550142',shippingAddress1:a.address1,shippingAddress2:a.address2,shippingCity:a.city,shippingState:a.state,shippingZip:a.zip,shippingCountry:a.country,shippingAddressType:'apartment',billingSameAsShipping:same,billingName:'Jane Doe',billingFirstName:'Jane',billingLastName:'Doe',billingPhone:c.billing.phone,billingAddress1:c.billing.address1,billingAddress2:c.billing.address2,billingCity:c.billing.city,billingState:c.billing.state,billingZip:c.billing.zip,billingCountry:c.billing.country,nameOnCard:c.cardholderName,cardId:c.id,cardNickname:c.nickname,cardType:c.brand,cardNumberLast4:c.last4,expirationMonth:c.expirationMonth,expirationYear:c.expirationYear,sourceAddressId:a.id,baseAddress:{address1:a.address1,address2:a.address2},addressJigUnitId:'320',addressJigPropertyType:'apartment',uniqueFields:[],status:'complete',createdAt:'original',updatedAt:'original',...(kind==='unified'?{creationFlow:'unified'}:{})};
  if(kind!=='imported')p.coreIdentity={firstName:'Jane',lastName:'Doe',billingName:'Jane Doe',phone:p.billingPhone,email:p.email,payment:Object.fromEntries(['nameOnCard','cardId','cardNickname','cardType','cardNumberLast4','expirationMonth','expirationYear'].map(k=>[k,p[k]]))};
  globalThis.componentTestStore.setState({profiles:[p],savedAddresses:[a]});
 },{kind,same});dialogs=[];approve=true;return (await state()).profiles[0];}
 async function open(flow){await page.evaluate(flow=>{const s=globalThis.componentTestStore.getState();if(flow==='single')s.openEditProfile('integration');else s.stagePreview(s.profiles,'home','edit',false);},flow);const d=flow==='single'?page.getByRole('dialog',{name:'Edit Profile',exact:true}):preview();await d.waitFor();return d;}
 const line=(d,flow,n)=>flow==='single'?d.getByPlaceholder(n===1?'123 Main St':'Apt 4B / Ste 200',{exact:true}):d.getByLabel('Address line '+n+' 1',{exact:true});
 const commit=(d,flow,incomplete=false)=>d.getByRole('button',{name:incomplete?(flow==='single'?'Save as Incomplete':'Save all as Incomplete'):(flow==='single'?'Save Changes':'Save All (1)'),exact:true}).click();

 await shipping('123 Main Street','',10);let capacity=wizard().getByLabel('Address formatting capacity',{exact:true});for(const [label,value]of [['Requested','10'],['Distinct representations','2'],['Can generate','10'],['Reused representations','8']])assert.equal(await capacity.locator('div').filter({has:page.locator('dt',{hasText:label})}).getByRole('definition').textContent(),value);
 if(process.argv.includes('--screenshots')){await capacity.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(tmpdir(),'habibi-2c4-capacity-'+(desktop?'electron':'browser')+'.png')});}
 await payment();await preview().waitFor();assert.equal((await state()).preview.length,10);assert.equal((await state()).preview.filter(p=>p.addressRepresentation?.reused).length,8);await preview().getByRole('button',{name:'Cancel review',exact:true}).click();assert.equal((await state()).profiles.length,0);passed++;
 await shipping('125 Main Street','',10);await payment();await preview().waitFor();assert.ok((await state()).preview.every(p=>p.baseAddress.address1==='125 Main Street'));await preview().getByRole('button',{name:'Cancel review',exact:true}).click();passed++;
 await shipping('123 Main Street','',10);await payment();await preview().waitFor();await preview().getByRole('button',{name:'Cancel review',exact:true}).click();assert.equal((await state()).profiles.length,0);passed++;
 await reset();await page.evaluate(()=>globalThis.componentTestStore.getState().openAddressJigWizard());await wizard().getByLabel('Jig Fictional source',{exact:true}).check();await wizard().getByLabel('Jigs per address',{exact:true}).fill('3');capacity=wizard().getByLabel('Saved address formatting capacity',{exact:true});assert.ok((await capacity.textContent()).includes('Can generate3'));await wizard().getByRole('button',{name:'Close profile creation',exact:true}).click();passed++;
 for(const kind of ['unified','legacy','imported'])for(const flow of ['single','preview']){
  let before=await seed(kind),d=await open(flow);await line(d,flow,1).fill('123 Main St');await line(d,flow,2).fill('Bldg B Fl A APT 320');await commit(d,flow);await d.waitFor({state:'hidden'});
  let after=(await state()).profiles[0];assert.equal(dialogs.length,0);assert.equal(after.sourceAddressId,'source');assert.equal(after.shippingAddress2,'Bldg B Fl A APT 320');assert.deepEqual(pick(after,payerKeys),pick(before,payerKeys));passed++;
  before=await seed(kind);d=await open(flow);await line(d,flow,2).fill('Building B Floor A STE 320');await commit(d,flow);await d.waitFor({state:'hidden'});
  after=(await state()).profiles[0];assert.ok(dialogs.some(x=>/designation.*APT.*STE/.test(x)));assert.equal(after.sourceAddressId,undefined);assert.equal(after.shippingAddress2,'Building B Floor A STE 320');assert.deepEqual(pick(after,payerKeys),pick(before,payerKeys));passed++;
 }
 for(const flow of ['single','preview']){
  const before=await seed('unified',true),d=await open(flow);await line(d,flow,1).fill('12-14 South Main Road');await line(d,flow,2).fill('Building C Floor B Apt 00320A');
  if(flow==='preview'){await d.getByLabel('City 1',{exact:true}).fill('Hoboken');await d.getByLabel('ZIP 1',{exact:true}).fill('07030-0123');await d.getByLabel('Email 1',{exact:true}).fill('edited@example.invalid');}
  else{await d.getByPlaceholder('New York',{exact:true}).first().fill('Hoboken');await d.getByPlaceholder('Fills city & state',{exact:true}).first().fill('07030-0123');await d.getByPlaceholder('user@example.com',{exact:true}).fill('edited@example.invalid');}
  approve=false;await commit(d,flow);assert.ok(dialogs.some(x=>x.includes('07470-0123')&&x.includes('07030-0123')));
  assert.equal(await line(d,flow,1).inputValue(),before.shippingAddress1);assert.equal(await line(d,flow,2).inputValue(),before.shippingAddress2);
  const city=flow==='preview'?d.getByLabel('City 1',{exact:true}):d.getByPlaceholder('New York',{exact:true}).first();assert.equal(await city.inputValue(),before.shippingCity);
  const email=flow==='preview'?d.getByLabel('Email 1',{exact:true}):d.getByPlaceholder('user@example.com',{exact:true});assert.equal(await email.inputValue(),'edited@example.invalid');
  assert.deepEqual(pick((await state()).profiles[0],addressKeys),pick(before,addressKeys));passed++;
 }

 await seed('legacy');await page.evaluate(()=>{const s=globalThis.componentTestStore; s.setState({profiles:s.getState().profiles.map(p=>({...p,shippingCountry:'',status:'incomplete'}))});});let unfinished=await open('single');assert.equal(await unfinished.getByPlaceholder('US',{exact:true}).first().inputValue(),'');await line(unfinished,'single',2).fill('APT B320');approve=false;await commit(unfinished,'single',true);assert.equal(await unfinished.getByPlaceholder('US',{exact:true}).first().inputValue(),'');approve=true;await commit(unfinished,'single',true);await unfinished.waitFor({state:'hidden'});assert.equal((await state()).profiles[0].shippingCountry,'');assert.equal((await state()).profiles[0].status,'incomplete');passed++;
 // A locality-only Preview edit must freeze the original effective billing before the first keystroke.
 let before=await seed('unified',true),d=await open('preview');await d.getByLabel('City 1',{exact:true}).fill('Hoboken');await d.getByLabel('ZIP 1',{exact:true}).fill('07030-0123');await commit(d,'preview');await d.waitFor({state:'hidden'});
 let after=(await state()).profiles[0];assert.equal(after.billingSameAsShipping,false);assert.equal(after.billingCity,before.shippingCity);assert.equal(after.billingZip,before.shippingZip);assert.deepEqual(pick(after,payerKeys),pick(before,payerKeys));passed++;
 // A failed persistence write leaves the confirmed proposal reviewable for retry, then survives reopen/export/restart.
 before=await seed();d=await open('preview');await line(d,'preview',1).fill('12-14 Main Road');await line(d,'preview',2).fill('Building C Floor B Apartment 00320A');await d.getByLabel('ZIP 1',{exact:true}).fill('07470-0199');
 await page.evaluate(()=>{globalThis.integrationWrite=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='profileforge_storage')throw Error('Fictional write failure');return globalThis.integrationWrite.call(this,k,v);};});
 await commit(d,'preview');await d.getByRole('alert').filter({hasText:/Unable to save/}).waitFor();assert.deepEqual(pick((await state()).profiles[0],addressKeys),pick(before,addressKeys));assert.equal(dialogs.length,1);
 await page.evaluate(()=>Storage.prototype.setItem=globalThis.integrationWrite);await line(d,'preview',1).fill('12-14 Main Rd');await line(d,'preview',2).fill('Bldg C Fl B APT 00320A');await commit(d,'preview');await d.waitFor({state:'hidden'});assert.equal(dialogs.length,1);after=(await state()).profiles[0];const approved=pick(after,addressKeys);passed++;
 await page.reload();await page.locator('main').waitFor();
 async function reconnect(){if(desktop){const shared=(await readdir('dist/assets')).find(f=>/^jsx-runtime-.*\.js$/.test(f));await page.evaluate(async shared=>{const m=await import('habibi://dashboard/assets/'+shared);globalThis.componentTestStore=Object.values(m).find(v=>typeof v==='function'&&v.getState&&v.persist);},shared);}else await page.evaluate(async()=>globalThis.componentTestStore=(await import('/src/store/useProfileStore.ts')).useProfileStore);}
 await reconnect();assert.deepEqual(pick((await state()).profiles[0],addressKeys),approved);d=await open('single');assert.equal(await line(d,'single',2).inputValue(),approved.shippingAddress2);await d.getByRole('button',{name:'Cancel',exact:true}).click();passed++;

 async function exportedText(){
  if(desktop){const dest=path.join(directory,'fictional-export.txt');await app.evaluate(({session},dest)=>{globalThis.integrationDownloaded=false;session.defaultSession.once('will-download',(_e,item)=>{item.setSavePath(dest);item.once('done',(_e,status)=>{globalThis.integrationDownloaded=status;});});},dest);await page.getByRole('button',{name:'Export',exact:true}).first().click();for(let i=0;i<150;i++){if(await app.evaluate(()=>globalThis.integrationDownloaded==='completed'))return readFile(dest,'utf8');await new Promise(r=>setTimeout(r,100));}throw Error('Fictional desktop export not completed');}
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Export',exact:true}).first().click();const stream=await(await pending).createReadStream(),chunks=[];for await(const c of stream)chunks.push(c);return Buffer.concat(chunks).toString('utf8');
 }
 await page.evaluate(()=>globalThis.componentTestStore.setState({selectedProfileIds:['integration']}));const csv=await exportedText();for(const [key,value] of Object.entries(approved))assert.ok(csv.includes(key==='shippingState'?'New Jersey':key==='shippingCountry'?'United States':value),'Export field '+key);passed++;
 await page.evaluate(()=>{const s=globalThis.componentTestStore.getState();s.setActiveTemplateId(s.templates.find(t=>t.name==='AYCD').id);});const json=JSON.parse(await exportedText());assert.equal(json[0].shippingAddress.line1,approved.shippingAddress1);assert.equal(json[0].shippingAddress.line2,approved.shippingAddress2);assert.equal(json[0].shippingAddress.postCode,approved.shippingZip);passed++;

 const backup=await page.evaluate(()=>globalThis.componentTestStore.getState().exportAllDataJson());await page.evaluate(backup=>{const s=globalThis.componentTestStore.getState();globalThis.componentTestStore.setState({profiles:[],savedAddresses:[],cards:[]});if(!s.importAllDataJson(backup))throw Error('Fictional backup restore failed');},backup);assert.deepEqual(pick((await state()).profiles[0],addressKeys),approved);passed++;
 if(desktop){await app.close();app=undefined;const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;app=await electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron.exe'),args:['.','--user-data-dir='+directory],env});page=await app.firstWindow();await page.locator('main').waitFor();await reconnect();assert.deepEqual(pick((await state()).profiles[0],addressKeys),approved);passed++;}
 for(const missing of [false,true]){
  before=await seed();d=await open('preview');await page.evaluate(missing=>{const s=globalThis.componentTestStore;const a=s.getState().savedAddresses[0];s.setState({savedAddresses:missing?[]:[{...a,address2:'Bldg C Apt 320'}]});},missing);await commit(d,'preview');await d.getByRole('alert').filter({hasText:/Saved Library source address/}).waitFor();assert.deepEqual(pick((await state()).profiles[0],addressKeys),pick(before,addressKeys));passed++;
 }
 assert.deepEqual(errors,[]);console.log('PASS: '+passed+' address-integration '+(desktop?'current-production Electron':'browser')+' scenarios; independent payer, format/type/locality review, cancellation, failed-write retry, reopen, export, backup restore and stale sources.');
} catch(error) {
 console.error(JSON.stringify({completedScenarios:passed,alerts:await page?.getByRole('alert').allTextContents(),wizardStep:await page?.locator('[data-wizard-content] h3').allTextContents()}));
 throw error;
} finally {
 await app?.close();await browser?.close();server?.kill();
 if(directory){const resolved=await realpath(directory);assert.equal(path.dirname(resolved),await realpath(tmpdir()));assert.ok(path.basename(resolved).startsWith('habibi-address-integration-'));await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
