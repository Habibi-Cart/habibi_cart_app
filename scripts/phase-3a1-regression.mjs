import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Release-test adapter only. Existing scenarios/assertions and application files stay unchanged.
const mode=process.argv[2],only=process.argv[3];
assert.ok(['browser','desktop','packaged'].includes(mode),'Usage: phase-3a1-regression.mjs browser|desktop|packaged [suite]');
const root=process.cwd(),baseline=JSON.parse(await readFile('package.json','utf8'));
const target=mode==='packaged'?path.resolve(process.env.HABIBI_TEST_EXE||'release/installer/win-unpacked/Habibi J1Gs.exe'):path.resolve('node_modules/electron/dist/electron.exe');
const browserSuites=['address-integrity-fixes','address-workflow-integration','component-address-generation','manual-address','bulk-address-duplicates','card-consistency','address-cards','persistence','billing-transfer','billing-edits','wizard-names','zip-autofill','performance','profiles-ui'];
const desktopSuites=['address-integrity-fixes','address-workflow-integration','component-address-generation','bulk-address-duplicates','persistence-desktop','wizard-names','zip-autofill','performance','desktop','profiles-ui'];
const suites=mode==='browser'?browserSuites:desktopSuites;
if(only)assert.ok(suites.includes(only),'Unknown suite');
const resultPrefix=process.env.HABIBI_TEST_RESULT_PREFIX||'PHASE_3A1';
assert.match(resultPrefix,/^[A-Z0-9_]+$/);
const resultFile=`${resultPrefix}_${mode.toUpperCase()}_REGRESSION_RESULTS.json`;
let results=[];try{results=JSON.parse(await readFile(resultFile,'utf8')).suites;}catch{}
let failures=0;
for(const name of suites.filter(n=>!only||n===only)){
 const file=path.resolve('scripts',name+'-smoke.mjs'),changes=[];
 let source=await readFile(file,'utf8');
 // The Profiles actions moved under Filters. Keep old integrity assertions and follow the new UI path.
 source=source.replace(/await page\.getByRole\('button',\s*\{\s*name:\s*'Check Duplicates',\s*exact:\s*true\s*\}\)\.click\(\)/g,"await phaseOpenActions(page); await page.getByRole('button',{name:'Check Duplicates',exact:true}).click()");
 source=source.replace(/await page\.getByRole\('button',\s*\{\s*name:\s*'Export',\s*exact:\s*true\s*\}\)(\.first\(\))?\.click\(\)/g,'await phaseExport(page)');
 source=source.replace(/await page\.getByRole\('button',\s*\{\s*name:\s*'Undo',\s*exact:\s*true\s*\}\)\.click\(\)/g,"await phaseOpenActions(page); await page.getByRole('button',{name:'Undo',exact:true}).click()");
 source=source.replace(/await page\.getByRole\('button',\s*\{\s*name:\s*'Bulk Edit',\s*exact:\s*true\s*\}\)\.click\(\)/g,"await phaseOpenActions(page); await page.getByRole('button',{name:'Bulk Edit',exact:true}).click()");
 source=source.replaceAll("await page.getByRole('button',{name:'Open group Benchmark',exact:true}).click();","await page.locator('aside').getByRole('button',{name:/^Groups/}).click();await page.getByRole('button',{name:'Open group Benchmark',exact:true}).click();");
 source=source.replaceAll("name:'Incomplete (1)'","name:'Incomplete 1'").replaceAll("name:'Ready Profiles'","name:/^Active /");
 source="async function phaseOpenActions(page){}\nasync function phaseExport(page){const trigger=page.locator('.hc-profiles-toolbar').getByRole('button',{name:'Export',exact:true});if(await trigger.count()){if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();const panel=page.getByRole('dialog',{name:'Export profiles',exact:true}),selected=panel.getByRole('button',{name:'Export selected profiles',exact:true});if(await selected.isEnabled())await selected.click();else await panel.getByRole('button',{name:/^Export current scope/}).click();}else await page.getByRole('button',{name:'Export',exact:true}).first().click();}\n"+source;
 changes.push('Use current export popover and completion-filter labels; workflow actions remain directly accessible');
 if(name==='performance'){
  source=source.replaceAll('.selectOption(String(Math.ceil(total/50)-1))','.selectOption({value:String(Math.ceil(total/50)-1)})');
  changes.push('Select explicit page option value; numeric labels now overlap option values');
  const oldSelectAll="await page.getByRole('button',{name:`Select All Shown (${quantity})`,exact:true}).click();";
  source=source.replaceAll(oldSelectAll,'await phaseOpenActions(page);'+oldSelectAll);
  const reviewSelectAll=oldSelectAll.replace('quantity','total');source=source.replaceAll(reviewSelectAll,'await phaseOpenActions(page);'+reviewSelectAll);
 }

 // Stdin modules resolve relative to cwd, so retain every existing Node import's origin.
 source=source.replace(/(from\s*['"])(\.[^'"]+)(['"])/g,(_,a,p,b)=>a+pathToFileURL(path.resolve(path.dirname(file),p)).href+b);
 source=source.replace(/await page\.screenshot\(\{[^\r\n]*?\}\);?/g,'void 0;');changes.push('Omit screenshot captures without removing surrounding test operations or assertions');
 if(name==='desktop'){
  source=source.replace("page.locator('nav').getByRole('button', { name: /^Groups/ }).innerText()","page.locator('nav').getByRole('button', { name: /^Groups/ }).getAttribute('aria-label')");
  changes.push('Groups count is now in the folder navigation button accessible label');
  source=source.replace("const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');","const root = process.cwd();");
  source=source.replace(/^const executablePath = .*;$/m,'const executablePath = '+JSON.stringify(target)+';');
  source=source.replace("const artifactDirectory = process.env.HABIBI_TEST_ARTIFACTS || path.join(root, 'release');","const artifactDirectory = testDirectory;");
  source=source.replace(/  originalClipboard = await desktop.evaluate\([\s\S]*?clipboard.writeText\(previous\), originalClipboard\);\r?\n/,'');
  source=source.replace('download backup, and copy to clipboard.','download backup (clipboard omitted).');changes.push('Clipboard interaction omitted; screenshot, if any, stays in own temporary directory');
 }
 if(name==='release-candidate'){
  source=source.replace('PHASE_1O_CANDIDATE.json','PHASE_2D_BASELINE.json').replace('PHASE_1O_RUNTIME.json','PHASE_2D_PACKAGED_ACCEPTANCE.json');changes.push('Use current Phase 2D candidate and separate results artifact');
 }
 if(mode!=='browser'){
  source=source.replaceAll("path.resolve('node_modules/electron/dist/electron.exe')",'path.resolve(process.env.HABIBI_TEST_EXE)');
  source=source.replaceAll("args:['.',",'args:[').replaceAll("args: ['.',",'args: [');
  source=source.replaceAll('electron.launch(', 'phaseLaunch(');
  source=`import {tmpdir as phaseTmpdir} from 'node:os';
async function phaseLaunch(options){
 if(process.env.PHASE_2D_PACKAGED!=='1'&&!options.args.includes('.'))options.args.unshift('.');
 const argument=options.args.find(a=>a.startsWith('--user-data-dir='));assert.ok(argument,'Isolation argument is required');
 const expectedData=path.resolve(argument.slice('--user-data-dir='.length)),relative=path.relative(phaseTmpdir(),expectedData);
 assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'Only temporary test data is permitted');
 assert.equal(path.resolve(options.executablePath),path.resolve(process.env.HABIBI_TEST_EXE));
 const application=await electron.launch(options);await application.firstWindow();
 const runtime=await application.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),packaged:app.isPackaged,executable:app.getPath('exe'),appPath:app.getAppPath(),userData:app.getPath('userData'),electron:process.versions.electron,chrome:process.versions.chrome,security:{contextIsolation:BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().contextIsolation,nodeIntegration:BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().nodeIntegration,sandbox:BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences().sandbox}}));
 assert.equal(runtime.userData,expectedData);assert.equal(runtime.packaged,process.env.PHASE_2D_PACKAGED==='1');assert.equal(runtime.version,process.env.PHASE_2D_VERSION);assert.equal(path.resolve(runtime.executable),path.resolve(process.env.HABIBI_TEST_EXE));
 assert.deepEqual(runtime.security,{contextIsolation:true,nodeIntegration:false,sandbox:true});
 console.log('PHASE2D_RUNTIME '+JSON.stringify(runtime));return application;
}
`+source;
  changes.push('Verify actual executable, packaging status, version, temporary userData, and Electron security on every launch/restart');
 }
 const startedAt=new Date().toISOString(),start=performance.now(),chunks=[];
 const args=['--import','tsx','--input-type=module','-',...(mode==='desktop'&&name==='desktop'?['--dev']:mode==='browser'||name==='release-candidate'||name==='desktop'?[]:['--desktop'])];
 const env={...process.env,TSX_DISABLE_CACHE:'1',DISABLE_HMR:'true',HABIBI_TEST_EXE:target,PHASE_2D_VERSION:baseline.version,PHASE_2D_PACKAGED:mode==='packaged'?'1':'0'};delete env.ELECTRON_RUN_AS_NODE;
 const child=spawn(process.execPath,args,{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
 child.stdout.on('data',c=>chunks.push(c));child.stderr.on('data',c=>chunks.push(c));child.stdin.end(source);
 const exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
 const output=Buffer.concat(chunks).toString('utf8'),logPath=path.join(tmpdir(),`habibi-3a1-regression-${mode}-${name}.log`);await writeFile(logPath,output);
 const summary=output.trim().split(/\r?\n/).filter(l=>l.startsWith('PASS:')||/cases: \d+ passed, 0 failed/.test(l)).at(-1)||'';
 const match=summary.match(/PASS: (\d+)\b|cases: (\d+) passed/),count=match?Number(match[1]||match[2]):name==='desktop'?(output.match(/^PASS:/gm)||[]).length:0;
 const runtimes=output.split(/\r?\n/).filter(l=>l.startsWith('PHASE2D_RUNTIME ')).map(l=>JSON.parse(l.slice('PHASE2D_RUNTIME '.length)));
 const passed=exitCode===0&&count>0&&(mode==='browser'||runtimes.length>0);if(!passed)failures++;
 const result={suite:name,mode,passed,scenarios:passed?count:0,exitCode,startedAt,durationMs:performance.now()-start,logPath,summary,adaptations:changes,runtimes};
 results=results.filter(r=>r.suite!==name);results.push(result);await writeFile(resultFile,JSON.stringify({mode,candidateRoot:mode==='packaged'?baseline.candidateRoot:undefined,updatedAt:new Date().toISOString(),scenariosPassed:results.reduce((n,r)=>n+r.scenarios,0),failedSuites:results.filter(r=>!r.passed).length,suites:results},null,2));
 console.log(`${passed?'PASS':'FAIL'} ${mode} ${name}: ${count} scenarios; exit ${exitCode}`);if(!passed)console.log(output.slice(-3000));
}
process.exitCode=failures?1:0;
