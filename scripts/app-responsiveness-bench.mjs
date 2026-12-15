import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {benchmarkProfiles,benchmarkGroup,benchmarkCard} from './performance-fixture.mjs';
const label=process.argv[2]||'before', origin='http://127.0.0.1:3492';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','3492','--strictPort'],{windowsHide:true,stdio:'ignore',env:{...process.env,DISABLE_HMR:'true'}});
let browser;const results=[],errors=[];
const median=xs=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
try{
 for(let i=0;i<100;i++){try{if((await fetch(origin)).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(30000);page.on('pageerror',e=>{errors.push(e.message);console.log('Renderer error: '+e.message);});page.on('console',m=>{if(m.type()==='error')console.log('Browser error: '+m.text());});await page.goto(origin,{waitUntil:'domcontentloaded'});try{await page.locator('main').waitFor({timeout:5000});}catch{await page.reload({waitUntil:'domcontentloaded'});await page.locator('main').waitFor();}
 const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');
 const paint=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const metrics=async()=>new Map((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
 const measure=async(name,fn)=>{const a=await metrics(),t=performance.now();await fn();await paint();const b=await metrics();return {name,elapsedMs:performance.now()-t,scriptMs:(b.get('ScriptDuration')-a.get('ScriptDuration'))*1000,taskMs:(b.get('TaskDuration')-a.get('TaskDuration'))*1000};};
 for(const count of [100,320,1000]){
  const samples=[];
  for(let run=0;run<5;run++){
   await page.evaluate(async({rows,group,card})=>{const {useProfileStore:s}=await import('/src/store/useProfileStore.ts');globalThis.perfStore=s;s.setState({profiles:rows,groups:[group],cards:[card],activeTab:'groups',filterGroupId:group.id,viewMode:'table',incompleteView:false,searchQuery:'',globalProfileSearch:'',selectedProfileIds:[],singleModalOpen:false,editingProfileId:null,bulkModalOpen:false,bulkEditModalOpen:false,preview:null,dupesGroupId:null,toastMessage:null,history:[]});},{rows:benchmarkProfiles(count),group:benchmarkGroup,card:benchmarkCard});await paint();
   const actions=[];
   actions.push(await measure('openProfiles',()=>page.evaluate(()=>perfStore.getState().setActiveTab('profiles'))));
   actions.push(await measure('selectOne',()=>page.evaluate(()=>perfStore.getState().toggleSelectProfile('bench-0'))));
   actions.push(await measure('search',()=>page.evaluate(()=>perfStore.getState().setSearchQuery('Benchmark 00099'))));
   assert.equal(await page.locator('[data-profile-card]').count(),1);
   await page.evaluate(()=>perfStore.getState().setSearchQuery(''));await paint();
   const details=page.getByRole('region',{name:'Selected profile details',exact:true});await details.waitFor();
   actions.push(await measure('openEditor',()=>details.getByRole('button',{name:'Edit',exact:true}).click()));
   const editor=page.getByRole('region',{name:'Selected profile editor',exact:true});await editor.waitFor();
   actions.push(await measure('editName',()=>editor.getByLabel('Profile Name',{exact:true}).fill('Fictional edited name')));
   await editor.getByLabel('Profile Name',{exact:true}).fill('Benchmark 00000');
   // Discard synthetic draft when returning to read-only details.
   page.once('dialog',d=>d.accept());
   await editor.getByRole('button',{name:'Cancel',exact:true}).click();await paint();
   if(run)samples.push(actions);
  }
  const names=samples[0].map(a=>a.name);const summary={count,medians:Object.fromEntries(names.map((name,i)=>[name,{scriptMs:median(samples.map(s=>s[i].scriptMs)),taskMs:median(samples.map(s=>s[i].taskMs)),elapsedMs:median(samples.map(s=>s[i].elapsedMs))}])),samples};results.push(summary);console.log(JSON.stringify({count,medians:summary.medians}));
 }
 assert.deepEqual(errors,[]);await writeFile('build/app-responsiveness-'+label+'.json',JSON.stringify({label,environment:'Chrome dev renderer, identical fixtures; one warmup, median of four; CDP ScriptDuration/TaskDuration include actual render work; elapsed includes two frames and automation.',results},null,2));
}finally{await browser?.close();server.kill();}
