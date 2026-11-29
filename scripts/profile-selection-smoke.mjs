import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, _electron as electron } from 'playwright-core';
import { benchmarkProfiles, benchmarkCard, benchmarkGroup } from './performance-fixture.mjs';
const desktop=process.argv.includes('--desktop'), origin='http://127.0.0.1:3477';
const directory=desktop?await mkdtemp(path.join(tmpdir(),'habibi-profile-selection-')):null;
const server=desktop?null:spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3477','--strictPort'],{windowsHide:true,stdio:'ignore'});
let app,browser,page,passed=0;const errors=[];
const fixture=()=>benchmarkProfiles(125).map((p,i)=>({...p,status:'incomplete',incompleteReasons:['Moved manually to Incomplete'],...(i===2?{shippingCity:''}:{})}));
const name=i=>'Benchmark '+String(i).padStart(5,'0');
const select=i=>page.getByRole('button',{name:'Select profile '+name(i),exact:true});
const state=()=>page.evaluate(()=>{const s=globalThis.selectionStore.getState();return {profiles:s.profiles,selected:s.selectedProfileIds,history:s.history,report:s.profileCompletionReport};});
async function connect(){
  if(desktop){const shared=(await readdir('dist/assets')).find(f=>/^jsx-runtime-.*\.js$/.test(f));await page.evaluate(async shared=>{const m=await import('habibi://dashboard/assets/'+shared);globalThis.selectionStore=Object.values(m).find(v=>typeof v==='function'&&v.getState&&v.persist);},shared);}
  else await page.evaluate(async()=>globalThis.selectionStore=(await import('/src/store/useProfileStore.ts')).useProfileStore);
}
async function seed(view='table'){
  await page.evaluate(({profiles,card,group,view})=>{
    const s=globalThis.selectionStore;
    s.setState({profiles,cards:[card],groups:[group],history:[],preview:null,profileCompletionReport:null,selectedProfileIds:[],profileSelectionAnchor:null,activeTab:'profiles',filterGroupId:group.id,incompleteView:false,viewMode:view,searchQuery:'',globalProfileSearch:'',filterStatus:'all',singleModalOpen:false,editingProfileId:null});
  },{profiles:fixture(),card:benchmarkCard,group:benchmarkGroup,view});
  await page.getByRole('button',{name:/^All\s*125$/}).click();
  await page.locator('.hc-profiles').waitFor();
}
async function openMenu(i){const row=select(i).locator('xpath=ancestor::*[self::tr or @data-profile-card][1]');await row.click({button:'right'});return page.getByRole('menu');}
try {
  if(desktop){const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;app=await electron.launch({executablePath:path.resolve(process.env.HABIBI_TEST_EXE||'node_modules/electron/dist/electron.exe'),args:[...(process.env.HABIBI_TEST_EXE?[]:['.']),'--user-data-dir='+directory],env,timeout:30000});assert.equal(await app.evaluate(({app})=>app.getPath('userData')),directory);page=await app.firstWindow();await page.setViewportSize({width:1600,height:1000});}
  else {for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1600,height:1000}});await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});}
  page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.locator('main').waitFor();await connect();
  await seed();await select(0).click();await select(19).click({modifiers:['Shift']});
  assert.deepEqual(new Set((await state()).selected),new Set(Array.from({length:20},(_,i)=>'bench-'+i)));passed++;
  // Clear a range with Shift without changing rows outside that range.
  await select(9).click({modifiers:['Shift']});assert.deepEqual(new Set((await state()).selected),new Set(Array.from({length:10},(_,i)=>'bench-'+(10+i))));passed++;
  await seed();await page.getByRole('columnheader',{name:'Name',exact:true}).getByRole('button').click();await page.getByRole('columnheader',{name:'Name',exact:true}).getByRole('button').click();
  await select(124).click();await select(105).click({modifiers:['Shift']});assert.deepEqual(new Set((await state()).selected),new Set(Array.from({length:20},(_,i)=>'bench-'+(105+i))));passed++;
  // New view resets sorting; page changes preserve the anchor and include intermediate pages.
  await seed('card');await page.getByRole('button',{name:'Detailed',exact:true}).click();await select(3).click();await page.getByRole('button',{name:'Page 2',exact:true}).click();await select(74).click({modifiers:['Shift']});
  assert.equal((await state()).selected.length,72);assert.ok((await state()).selected.includes('bench-50'));passed++;
  await page.getByRole('button',{name:'Clear selection',exact:true}).click();await page.getByRole('button',{name:'Page 1',exact:true}).click();await select(0).click();
  await page.getByLabel('Filter profiles',{exact:true}).fill('Benchmark 0001');await select(19).click({modifiers:['Shift']});assert.deepEqual((await state()).selected,['bench-19']);passed++;
  // Bulk tools act on selected rows matching the current filters, including other pages.
  await seed();await select(0).click();await select(19).click({modifiers:['Shift']});
  await page.getByLabel('Filter profiles',{exact:true}).fill('Benchmark 0001');
  await page.getByText('10 profile(s) selected',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Assign Card',exact:true}).click();
  const assignment=page.getByRole('dialog',{name:'Assign Card to Profiles',exact:true});
  await assignment.getByRole('button',{name:'Assign to 10 Profiles',exact:true}).waitFor();
  assert.deepEqual((await state()).selected,Array.from({length:10},(_,i)=>'bench-'+(10+i)));
  const beforeAssignment=(await state()).profiles;
  await assignment.getByRole('button',{name:'Assign to 10 Profiles',exact:true}).click();
  await assignment.waitFor({state:'hidden'});
  const assigned=(await state()).profiles;
  for(let i=0;i<assigned.length;i++)if(i>=10&&i<20)assert.equal(assigned[i].status,'complete');else assert.deepEqual(assigned[i],beforeAssignment[i]);
  await page.getByRole('button',{name:'Undo',exact:true}).click();assert.deepEqual((await state()).profiles,beforeAssignment);passed++;
  await seed();await select(0).click();await select(1).click();
  await page.getByLabel('Filter profiles',{exact:true}).fill(name(1));
  await (await openMenu(1)).getByRole('menuitem',{name:'Edit profile',exact:true}).waitFor();
  await page.keyboard.press('Escape');passed++;
  await seed('card');await select(0).click();await select(19).click({modifiers:['Shift']});assert.equal((await state()).selected.length,20);
  const editor=page.getByRole('region',{name:'Selected profile editor',exact:true});const originalName=await editor.getByLabel('Profile Name',{exact:true}).inputValue();
  await page.getByRole('button',{name:'Review profile '+name(24),exact:true}).click({modifiers:['Shift']});assert.equal((await state()).selected.length,25);assert.equal(await editor.getByLabel('Profile Name',{exact:true}).inputValue(),originalName);passed++;
  await page.getByRole('button',{name:'Page 2',exact:true}).click();await select(54).click({modifiers:['Shift']});assert.equal((await state()).selected.length,55);passed++;
  // Partial completion reports issues and preserves exact blocked data; Undo restores the batch.
  await seed();await select(0).click();await select(2).click({modifiers:['Shift']});const before=await state();
  let menu=await openMenu(0);await menu.getByRole('menuitem',{name:'Move to Completed',exact:true}).click();
  const report=page.getByRole('dialog',{name:'Profiles needing attention',exact:true});await report.waitFor();await report.getByText(/Shipping city is required/).waitFor();
  let after=await state();assert.deepEqual(after.profiles.slice(0,3).map(p=>p.status),['complete','complete','incomplete']);assert.deepEqual(after.profiles[2],before.profiles[2]);
  assert.equal(after.report.completed,2);assert.equal(after.report.blocked.length,1);assert.deepEqual(after.selected,['bench-2']);passed++;
  await page.screenshot({path:'build/phase2-completion-details.png'});
  await report.getByRole('button',{name:'Review profile',exact:true}).click();await page.getByRole('dialog',{name:'Edit Profile',exact:true}).waitFor();
  await page.getByRole('dialog',{name:'Edit Profile',exact:true}).getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:'Undo',exact:true}).click();assert.deepEqual((await state()).profiles,before.profiles);passed++;
  // A context action on an unselected profile acts on that profile only.
  await seed();await select(0).click();menu=await openMenu(1);await menu.getByRole('menuitem',{name:'Move to Completed',exact:true}).click();after=await state();assert.equal(after.profiles[0].status,'incomplete');assert.equal(after.profiles[1].status,'complete');
  menu=await openMenu(1);assert.equal(await menu.getByRole('menuitem',{name:'Move to Completed',exact:true}).count(),0);await page.keyboard.press('Escape');passed++;
  // The bulk button uses the same action and respects a cancelled unsaved-draft guard.
  await seed('card');await editor.getByLabel('Profile Name',{exact:true}).fill('Unsaved fictional draft');await select(0).click();
  const deny=d=>d.dismiss();page.on('dialog',deny);
  await page.getByRole('button',{name:'Move to Completed',exact:true}).click();assert.equal((await state()).profiles[0].status,'incomplete');assert.equal(await editor.getByLabel('Profile Name',{exact:true}).inputValue(),'Unsaved fictional draft');page.off('dialog',deny);passed++;
  await seed();await select(0).click();await page.getByRole('button',{name:'Move to Completed',exact:true}).click();const persisted=(await state()).profiles;
  await page.reload();await page.locator('main').waitFor();await connect();assert.deepEqual(JSON.parse(JSON.stringify((await state()).profiles)),JSON.parse(JSON.stringify(persisted)));passed++;
  assert.deepEqual(errors,[]);console.log('PASS: '+passed+' selection/completion scenarios in '+(desktop?'production desktop':'browser')+'; no renderer errors.');
} catch(error){if(page)await page.screenshot({path:'build/phase2-selection-failure.png'}).catch(()=>{});throw error;}
finally {await app?.close();await browser?.close();server?.kill();if(directory){const target=await realpath(directory);assert.equal(path.dirname(target),await realpath(tmpdir()));assert.ok(path.basename(target).startsWith('habibi-profile-selection-'));await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}
