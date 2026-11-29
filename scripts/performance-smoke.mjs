import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, _electron as electron } from 'playwright-core';
import { benchmarkProfiles, benchmarkGroup, benchmarkCard } from './performance-fixture.mjs';
const desktop = process.argv.includes('--desktop'), origin = 'http://127.0.0.1:3449';
const directory = desktop ? await mkdtemp(path.join(tmpdir(), 'habibi-performance-')) : null;
const server = desktop ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3449','--strictPort'],{windowsHide:true,stdio:'ignore',env:{...process.env,DISABLE_HMR:'true'}});
const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
let browser,app,page,passed=0; const errors=[];
const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state);
const raw=()=>page.evaluate(()=>localStorage.getItem('profileforge_storage'));
async function launch(){
  if(desktop){app=await electron.launch({executablePath:path.resolve(process.env.HABIBI_TEST_EXE || 'node_modules/electron/dist/electron.exe'),args:[...(process.env.HABIBI_TEST_EXE ? [] : ['.']),`--user-data-dir=${directory}`],env}); assert.equal(await app.evaluate(({app})=>app.getPath('userData')),directory);page=await app.firstWindow();}
  else{browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});await page.goto(origin);}
  page.setDefaultTimeout(15000); page.on('pageerror',e=>errors.push(e.message));await page.locator('h1').waitFor();
}
async function seed(profiles){await page.evaluate(({profiles,group,card})=>{
  if(globalThis.phaseNNativeWrite)Storage.prototype.setItem=globalThis.phaseNNativeWrite;
  const saved=JSON.parse(localStorage.getItem('profileforge_storage')||'{"state":{},"version":2}');saved.state={...saved.state,profiles,groups:[group,{...group,id:'other',name:'Other'}],cards:[card],savedAddresses:[],savedLists:[],restoreRecovery:null,viewMode:'table'};localStorage.setItem('profileforge_storage',JSON.stringify(saved));
},{profiles,group:benchmarkGroup,card:benchmarkCard});await page.reload();await page.locator('main').waitFor();await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:/^Groups /}).click();await page.getByRole('button',{name:'Open group Benchmark',exact:true}).click();await page.locator('.hc-profiles').waitFor();}
async function gotoLast(label,total){if(total>50)await page.getByLabel(`${label} page`,{exact:true}).selectOption({value:String(Math.ceil(total/50)-1)});}
async function block(){await page.evaluate(()=>{globalThis.phaseNNativeWrite=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='profileforge_storage')throw new DOMException('Fictional failure','QuotaExceededError');return globalThis.phaseNNativeWrite.call(this,key,value);};});}
async function unblock(){await page.evaluate(()=>{Storage.prototype.setItem=globalThis.phaseNNativeWrite;});const dismiss=page.getByRole('button',{name:'Dismiss',exact:true});if(await dismiss.isVisible())await dismiss.click();}
async function openReview(total){await page.getByRole('button',{name:`Select All Shown (${total})`,exact:true}).click();await page.getByRole('button',{name:'Bulk Edit',exact:true}).click();const d=page.getByRole('dialog',{name:'Bulk Edit Profiles',exact:true});await d.getByLabel('Shipping first name action',{exact:true}).selectOption('set');await d.getByLabel('Shipping first name value',{exact:true}).fill('Michael');await d.getByRole('button',{name:'Preview name changes',exact:true}).click();return d;}
try{
  if(!desktop)for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}if(i===99)throw new Error('Performance smoke server not ready');await new Promise(r=>setTimeout(r,100));}
  await launch();
  for(const quantity of [10,100,500,1000]){
    const rows=benchmarkProfiles(quantity);await seed(rows);assert.equal(await page.locator('tbody tr').count(),Math.min(50,quantity));
    const first=page.getByRole('button',{name:`Select profile ${rows[0].profileName}`,exact:true});await first.click();assert.equal(await first.getAttribute('aria-pressed'),'true');
    await gotoLast('profiles',quantity);const last=page.getByRole('button',{name:`Select profile ${rows.at(-1).profileName}`,exact:true});await last.click();assert.equal(await last.getAttribute('aria-pressed'),'true');
    if(quantity>50)await page.getByLabel('profiles page',{exact:true}).selectOption('0');assert.equal(await first.getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:`Select All Shown (${quantity})`,exact:true}).click();await page.getByText(`${quantity} profile(s) selected`,{exact:true}).waitFor();passed++;
    const search=page.getByRole('textbox',{name:'Filter profiles',exact:true});await search.fill(rows.at(-1).profileName);assert.equal(await page.locator('tbody tr').count(),1);assert.ok(await last.isVisible());await search.fill('');assert.ok(await first.isVisible());
    await page.getByTitle('Card view',{exact:true}).click();assert.equal(await page.locator('[data-profile-card]').count(),Math.min(50,quantity));await gotoLast('profiles',quantity);assert.ok(await last.isVisible());await page.getByTitle('Table view',{exact:true}).click();passed++;
    if(quantity===1000&&!desktop)await page.screenshot({path:path.join(tmpdir(),'habibi-phase-n-table.png')});
    const before=await state(),d=await openReview(quantity);await gotoLast('proposals',quantity);const input=d.getByLabel(`First name proposal ${quantity}`,{exact:true});await input.fill('Invalid 123');
    if(quantity===1000&&!desktop)await page.screenshot({path:path.join(tmpdir(),'habibi-phase-n-bulk.png')});
    if(quantity>50)await d.getByLabel('proposals page',{exact:true}).selectOption('0');await d.getByRole('status').filter({hasText:/1 profiles have validation errors/}).waitFor();
    await d.getByRole('button',{name:'Save reviewed changes',exact:true}).click();await d.getByRole('alert').waitFor();assert.deepEqual((await state()).profiles,before.profiles);
    await d.getByRole('button',{name:'Review next profile with errors',exact:true}).click();await input.fill('David');await d.getByRole('button',{name:'Save reviewed changes',exact:true}).click();await d.waitFor({state:'hidden'});
    let accepted=await state();assert.equal(accepted.profiles.length,quantity);assert.equal(accepted.profiles.at(-1).shippingFirstName,'David');assert.ok(accepted.profiles.slice(0,-1).every(p=>p.shippingFirstName==='Michael'));
    for(const p of accepted.profiles){const original=rows.find(row=>row.id===p.id);assert.equal(p.groupId,original.groupId);assert.equal(p.billingName,original.billingName);assert.equal(p.billingPhone,original.billingPhone);assert.equal(p.cardId,original.cardId);}
    await page.getByRole('button',{name:'Undo',exact:true}).click();assert.deepEqual((await state()).profiles,before.profiles);passed++;
  }
  // Filtering starts on a valid page; imported/library order is retained rather than silently sorted.
  let rows=benchmarkProfiles(100);rows[99].status='incomplete';rows[99].incompleteReasons=['Fictional unfinished draft'];rows[50].shippingCity='';await seed([...rows].reverse());
  assert.ok(await page.getByRole('button',{name:`Select profile ${rows[98].profileName}`,exact:true}).isVisible());
  await page.getByRole('button',{name:/^Incomplete\s*1$/}).click();assert.equal(await page.locator('tbody tr').count(),1);await page.getByText('Fictional unfinished draft',{exact:true}).waitFor();await page.getByRole('button',{name:/^Active\s*99$/}).click();
  await page.locator('select').filter({has:page.locator('option[value="error"]')}).selectOption('error');assert.equal(await page.locator('tbody tr').count(),1);await page.locator('select').filter({has:page.locator('option[value="error"]')}).selectOption('all');passed++;
  // The cache must invalidate when a live profile or Card Vault reference changes.
  await page.getByRole('button',{name:'Check Duplicates',exact:true}).click();await page.getByRole('dialog',{name:'Check for Dupes',exact:true}).getByRole('button',{name:'Close',exact:true}).click();passed++;
  rows=benchmarkProfiles(1000);await seed(rows);let d=await openReview(rows.length);await gotoLast('proposals',rows.length);await d.getByLabel('First name proposal 1000',{exact:true}).fill('David');
  const durable=await raw();await block();await d.getByRole('button',{name:'Save reviewed changes',exact:true}).click();await d.getByRole('alert').filter({hasText:/Unable to save/}).waitFor();assert.equal(await raw(),durable);assert.equal(await d.getByLabel('First name proposal 1000',{exact:true}).inputValue(),'David');
  await unblock();await d.getByRole('button',{name:'Save reviewed changes',exact:true}).click();await d.waitFor({state:'hidden'});const accepted=await state();assert.equal(accepted.profiles.at(-1).shippingFirstName,'David');passed++;
  if(desktop){await app.close();app=undefined;await launch();}else{await page.reload();await page.locator('h1').waitFor();}assert.deepEqual((await state()).profiles,accepted.profiles);passed++;
  if(!desktop){
    await seed(benchmarkProfiles(100));await page.evaluate(async()=>{const s=(await import('/src/store/useProfileStore.ts')).useProfileStore;s.setState({cards:s.getState().cards.map(c=>({...c,expirationYear:'2031'}))});});
    const firstRow=page.locator('tbody tr').first();await firstRow.getByRole('button',{name:'Error',exact:true}).waitFor();passed++;
    await page.evaluate(async()=>{const s=(await import('/src/store/useProfileStore.ts')).useProfileStore;s.getState().stagePreview(s.getState().profiles,'benchmark','edit',false);});
    d=page.getByRole('dialog',{name:'Generation Preview',exact:true});await d.getByLabel('First name 1',{exact:true}).fill('David');await d.getByLabel('First name 1',{exact:true}).fill('John');await d.getByRole('button',{name:'Cancel review',exact:true}).click();passed++;
  }
  assert.deepEqual(errors,[]);console.log(`PASS: ${passed} Phase 1N ${desktop?'production Electron':'browser'} scenarios, including 10/100/500/1000 records; no renderer errors.`);
}finally{await browser?.close();await app?.close();server?.kill();if(directory){const resolved=await realpath(directory);if(path.dirname(resolved)!==await realpath(tmpdir())||!path.basename(resolved).startsWith('habibi-performance-'))throw new Error('Unsafe isolated cleanup');await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
