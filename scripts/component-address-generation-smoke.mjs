import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium,_electron as electron} from 'playwright-core';

const desktop=process.argv.includes('--desktop'),origin='http://127.0.0.1:3454';
const directory=desktop?await mkdtemp(path.join(tmpdir(),'habibi-component-generation-')):null;
const server=desktop?null:spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3454','--strictPort'],{windowsHide:true,stdio:'ignore'});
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

 await shipping('123 Main Street','',2);await payment();await preview().waitFor();let saved=await save();
 assert.ok(saved.profiles.every(p=>!p.shippingAddress2&&!p.syntheticAddressDescriptor));assert.equal(new Set(saved.profiles.map(p=>p.shippingAddress1)).size,2);passed++;

 await shipping('1455 Valley Road','Apartment 00320A',3);await payment();await preview().waitFor();saved=await save();
 assert.ok(saved.profiles.every(p=>/00320A/.test(p.shippingAddress1+' '+p.shippingAddress2)&&!/(Suite|Ste|Unit)/i.test(p.shippingAddress1+' '+p.shippingAddress2)));passed++;

 await reset();await page.evaluate(()=>globalThis.componentTestStore.getState().openAddressJigWizard());
 await wizard().getByLabel('Jig Fictional source',{exact:true}).check();await wizard().getByLabel('Jigs per address',{exact:true}).fill('3');
 for(let i=0;i<3;i++)await next(); // group, email, names, then payment is next
 await payment();await preview().waitFor();
 const savedDrafts=(await state()).preview;
 assert.ok(savedDrafts.every(p=>p.sourceAddressId==='source'&&/00320A/.test(p.shippingAddress1+' '+p.shippingAddress2)&&/Bldg B|Building B/.test(p.shippingAddress1+' '+p.shippingAddress2)));
 // Saved source has a five-digit ZIP; keep it unchanged instead of asserting the custom ZIP+4 helper.
 await preview().getByRole('button',{name:/^Save All/}).click();const savedAnyway=preview().getByRole('button',{name:'Save anyway',exact:true});if(await savedAnyway.isVisible())await savedAnyway.click();await preview().waitFor({state:'hidden'});
 assert.equal((await state()).profiles.length,3);assert.ok((await state()).profiles.every(p=>p.shippingZip==='07470'&&p.cardId==='sandbox'));passed++;

 await shipping('123 Main Street','',10);await payment();await preview().waitFor();
 assert.equal((await state()).profiles.length,0);assert.equal((await state()).preview.length,10);assert.equal((await state()).preview.filter(p=>p.addressRepresentation?.reused).length,8);
 saved=await save();assert.equal(saved.profiles.length,10);assert.ok(saved.profiles.every(p=>!p.shippingAddress2));passed++;

 await shipping('1455 Valley Road','Apartment 320',1);await payment();await preview().waitFor();
 const original=(await state()).preview[0];await preview().getByLabel('Address line 1 1',{exact:true}).fill('12-14 New Road');await preview().getByLabel('Address line 2 1',{exact:true}).fill('Bldg C Apt 00320A');
 await preview().getByLabel('Select row 1',{exact:true}).check();await preview().getByRole('button',{name:'Rejig selected addresses',exact:true}).click();
 assert.match(await preview().getByLabel('Address line 1 1',{exact:true}).inputValue(),/^12-14 New /);
 assert.match((await preview().getByLabel('Address line 1 1',{exact:true}).inputValue())+' '+(await preview().getByLabel('Address line 2 1',{exact:true}).inputValue()),/00320A/);
 saved=await save();assert.equal(saved.profiles[0].id,original.id);passed++;

 for(const address of ['39.2 Road','PO Box 123']){
  await shipping(address,'',1);await wizard().getByText(/Only the original address is available/).waitFor();
  await payment();await preview().waitFor();saved=await save();assert.equal(saved.profiles[0].shippingAddress1,address);assert.equal(saved.profiles[0].shippingAddress2,'');passed++;
 }
 await shipping('123 Main Street','Leave by blue door',1);await next();
 await wizard().getByRole('alert').waitFor();assert.equal(await field('Apartment / unit').inputValue(),'Leave by blue door');assert.equal((await state()).profiles.length,0);passed++;
 await shipping('39.2 Road','',1);await payment();await preview().waitFor();saved=await save();
 await page.evaluate(id=>globalThis.componentTestStore.getState().openEditProfile(id),saved.profiles[0].id);
 const editor=page.getByRole('dialog',{name:'Edit Profile',exact:true});await editor.waitFor();
 const street=editor.getByPlaceholder('123 Main St',{exact:true});
 await editor.getByTitle('Quick format address (e.g. Street -> St)',{exact:true}).click();assert.equal(await street.inputValue(),'39.2 Road');passed++;
 await street.fill('12-14 New Street');await editor.getByPlaceholder('Apt 4B / Ste 200',{exact:true}).fill('Bldg C Apt 00320A');
 await editor.getByRole('button',{name:'Tools',exact:true}).click();
 const tools=page.getByRole('dialog',{name:'Address Jigging & Formatting Tools',exact:true});await tools.waitFor();
 const toolText=await tools.textContent();assert.ok(toolText.includes('12-14 New'));assert.ok(toolText.includes('00320A'));assert.ok(!toolText.includes('39.2 Road'));
 await tools.getByRole('button',{name:'Apply Jig',exact:true}).click();
 assert.match(await street.inputValue(),/^12-14 New /);await editor.getByRole('button',{name:'Save Changes',exact:true}).click();await editor.waitFor({state:'hidden'});
 const corrected=(await state()).profiles[0];assert.ok((corrected.shippingAddress1+' '+corrected.shippingAddress2).includes('00320A'));assert.equal(corrected.billingPhone,'8455550199');assert.equal(corrected.cardId,'sandbox');passed++;
 assert.deepEqual(errors,[]);
 console.log('PASS: '+passed+' component-generation '+(desktop?'current-production Electron':'browser')+' scenarios; house, apartment, saved source, shortage/Advanced, current-field regeneration, ambiguous/unsupported originals, invalid input, Preview/save, billing/cards/ZIP preserved.');
} catch(error) {
 console.error(JSON.stringify({completedScenarios:passed,alerts:await page?.getByRole('alert').allTextContents(),wizardStep:await page?.locator('[data-wizard-content] h3').allTextContents()}));
 throw error;
} finally {
 await app?.close();await browser?.close();server?.kill();
 if(directory){const resolved=await realpath(directory);assert.equal(path.dirname(resolved),await realpath(tmpdir()));assert.ok(path.basename(resolved).startsWith('habibi-component-generation-'));await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
}
