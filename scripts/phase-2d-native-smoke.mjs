import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import {benchmarkProfiles,benchmarkGroup,benchmarkCard} from './performance-fixture.mjs';

// Deliberately opens the real Windows picker. Selection is performed through native UI automation.
// Never use setInputFiles or fileChooser.setFiles in this test.
const baseline=JSON.parse(await readFile('PHASE_2D_BASELINE.json','utf8'));
const executable=path.resolve(baseline.candidateRoot,'win-unpacked/Habibi J1Gs.exe');
const provenance=JSON.parse(await readFile(path.join(baseline.candidateRoot,'build-provenance.json'),'utf8'));
const shared=provenance.sourceRenderer.find(f=>/^assets\/jsx-runtime-.*\.js$/.test(f.path)).path;
const directory=await mkdtemp(path.join(tmpdir(),'habibi-2d-native-')),backupFile=path.join(directory,'fictional-native-backup.json');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
let app,passed=0;const errors=[];
try{
 app=await electron.launch({executablePath:executable,args:['--user-data-dir='+directory],env});
 const runtime=await app.evaluate(({app})=>({packaged:app.isPackaged,exe:app.getPath('exe'),userData:app.getPath('userData')}));assert.equal(runtime.packaged,true);assert.equal(runtime.exe,executable);assert.equal(runtime.userData,directory);
 const page=await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.locator('main').waitFor();
 await page.evaluate(async({shared,profiles,group,card})=>{const m=await import('habibi://dashboard/'+shared);globalThis.nativeTestStore=Object.values(m).find(v=>typeof v==='function'&&v.getState&&v.persist);globalThis.nativeTestStore.setState({profiles,groups:[group],cards:[card],savedAddresses:[],savedLists:[],history:[],preview:null,activeTab:'groups'});},{shared,profiles:benchmarkProfiles(1),group:benchmarkGroup,card:benchmarkCard});
 const backup=await page.evaluate(()=>globalThis.nativeTestStore.getState().exportAllDataJson());await writeFile(backupFile,backup);
 await page.evaluate(()=>globalThis.nativeTestStore.setState({profiles:[]}));await page.locator('aside').getByRole('button',{name:'Settings & Backup',exact:true}).click();
 await page.evaluate(()=>window.addEventListener('change',e=>{if(e.target instanceof HTMLInputElement&&e.target.type==='file')globalThis.nativeChosenFile=e.target.files?.[0]?.name;},{capture:true,once:true}));
 await writeFile('PHASE_2D_NATIVE_READY.json',JSON.stringify({executable,directory,backupFile,revision:baseline.revision},null,2));
 // The click opens a real OS picker; emit its explicit path before handing off to computer use.
 console.log('NATIVE_PICKER_READY '+JSON.stringify({executable,directory,backupFile}));
 await page.getByText('Restore Profile Library Backup (.JSON)',{exact:true}).click({noWaitAfter:true});
 const review=page.getByRole('dialog',{name:'Review backup restore',exact:true});await review.waitFor({timeout:300000});
 // Settings intentionally clears the input after reading it; capture the real selection event.
 const chosen=await page.evaluate(()=>globalThis.nativeChosenFile);assert.equal(chosen,'fictional-native-backup.json');
 assert.equal((await page.evaluate(()=>globalThis.nativeTestStore.getState().profiles)).length,0);
 await review.getByRole('button',{name:'Confirm Restore',exact:true}).click();await review.waitFor({state:'hidden'});
 assert.deepEqual(await page.evaluate(()=>globalThis.nativeTestStore.getState().profiles),JSON.parse(backup).profiles);passed++;
 const before=await page.evaluate(()=>globalThis.nativeTestStore.getState().profiles);
 await app.close();app=undefined;app=await electron.launch({executablePath:executable,args:['--user-data-dir='+directory],env});const reopened=await app.firstWindow();await reopened.locator('main').waitFor();assert.deepEqual(await reopened.evaluate(()=>JSON.parse(localStorage.getItem('profileforge_storage')).state.profiles),before);passed++;
 assert.deepEqual(errors,[]);await writeFile('PHASE_2D_NATIVE_RESULTS.json',JSON.stringify({passed:true,scenariosPassed:passed,nativePicker:true,selectionMethod:'Real Windows Open dialog selected through computer-use UI automation',runtime,rendererErrors:errors,backupFileName:path.basename(backupFile)},null,2));
 console.log(`PASS: ${passed} actual packaged native file-selection/restore and restart scenarios.`);
}finally{await app?.close();const resolved=await realpath(directory);assert.equal(path.dirname(resolved),await realpath(tmpdir()));assert.ok(path.basename(resolved).startsWith('habibi-2d-native-'));await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
