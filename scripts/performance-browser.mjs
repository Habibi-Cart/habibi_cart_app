import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile, readFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, _electron as electron } from 'playwright-core';
import { benchmarkProfiles, benchmarkGroup, benchmarkCard } from './performance-fixture.mjs';
const label = process.argv[2] || 'baseline', origin = 'http://127.0.0.1:3448';
const packaged = process.argv.includes('--packaged');
const directory = packaged ? await mkdtemp(path.join(tmpdir(), 'habibi-packaged-benchmark-')) : null;
const server = packaged ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3448', '--strictPort'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, DISABLE_HMR: 'true' } });
let browser, app; const rows = [], errors = [];
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length/2)];
try {
  let page, runtime;
  if (packaged) {
    if (!process.env.HABIBI_TEST_EXE) throw new Error('Set HABIBI_TEST_EXE to the isolated candidate executable.');
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({ executablePath: path.resolve(process.env.HABIBI_TEST_EXE), args: [`--user-data-dir=${directory}`], env });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 1000 }); await page.locator('main').waitFor();
    const provenance = JSON.parse(await readFile(path.join(path.dirname(path.dirname(path.resolve(process.env.HABIBI_TEST_EXE))), 'build-provenance.json'), 'utf8'));
    const shared = provenance.sourceRenderer.find(f => /^assets\/jsx-runtime-.*\.js$/.test(f.path));
    await page.evaluate(async url => { const module = await import(url); globalThis.habibiBenchmarkStore = Object.values(module).find(v => typeof v === 'function' && v.getState && v.persist); if (!globalThis.habibiBenchmarkStore) throw new Error('Packaged store export not found.'); }, 'habibi://dashboard/' + shared.path);
    runtime = await app.evaluate(() => process.versions.chrome);
  } else {
    for (let i=0; i<100; i++) { try { if ((await fetch(origin)).ok) break; } catch {} if(i===99) throw new Error('Benchmark server not ready'); await new Promise(r=>setTimeout(r,100)); }
    browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); await page.goto(origin); runtime = browser.version();
  }
  page.setDefaultTimeout(30000); page.on('pageerror', e => errors.push(e.message));
  await page.locator('main').waitFor(); const cdp = await page.context().newCDPSession(page);
  const paint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function action(name, value) { return page.evaluate(async ({name,value}) => { const s=(globalThis.habibiBenchmarkStore || (await import('/src/store/useProfileStore.ts')).useProfileStore); const start=performance.now();
    if(name==='table') s.setState({activeTab:'profiles',viewMode:'table'});
    if(name==='card') s.getState().setViewMode('card');
    if(name==='selection') s.getState().toggleSelectProfile('bench-0');
    if(name==='multiSelection') s.getState().selectAllProfiles(s.getState().profiles.map(p=>p.id));
    if(name==='search') s.getState().setSearchQuery(value);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))); return performance.now()-start;
  },{name,value}); }
  async function timeUI(operation) { const start=await page.evaluate(()=>performance.now()); await operation(); await paint(); return await page.evaluate(start=>performance.now()-start,start); }
  for(const quantity of process.argv.includes('--diagnose') ? [] : [10,100,500,1000]) {
    const profiles=benchmarkProfiles(quantity), samples=[];
    for(let trial=0;trial<4;trial++) {
      await page.evaluate(async ({profiles,group,card})=>{ const store=(globalThis.habibiBenchmarkStore || (await import('/src/store/useProfileStore.ts')).useProfileStore); store.setState({profiles,groups:[group],cards:[card],savedAddresses:[],savedLists:[],history:[],preview:null,activeTab:'groups',filterGroupId:group.id,viewMode:'table',searchQuery:'',filterStatus:'all',incompleteView:false,selectedProfileIds:[],bulkEditModalOpen:false,singleModalOpen:false,toastMessage:null,persistenceError:null}); },{profiles,group:benchmarkGroup,card:benchmarkCard}); await paint();
      const table=await action('table'); assert.ok(await page.getByRole('button',{name:'Select profile Benchmark 00000',exact:true}).isVisible());
      const selection=await action('selection'); assert.equal(await page.getByRole('button',{name:'Select profile Benchmark 00000',exact:true}).getAttribute('aria-pressed'),'true');
      const multiSelection=await action('multiSelection');
      const search=await action('search',profiles.at(-1).profileName); assert.equal(await page.locator('tbody tr').count(),1); await action('search','');
      const card=await action('card'); const cardElements=await page.locator('[data-profile-card]').count(); assert.ok(cardElements>0);
      await page.evaluate(async()=>{const s=(globalThis.habibiBenchmarkStore || (await import('/src/store/useProfileStore.ts')).useProfileStore).getState();s.setViewMode('table');s.setBulkEditModalOpen(true);});
      const d=page.getByRole('dialog',{name:'Bulk Edit Profiles',exact:true}); await d.waitFor(); await d.getByLabel('Shipping first name action',{exact:true}).selectOption('set');await d.getByLabel('Shipping first name value',{exact:true}).fill('Michael');
      const review=await timeUI(()=>d.getByRole('button',{name:'Preview name changes',exact:true}).click());
      const correction=await timeUI(()=>d.getByLabel('First name proposal 1',{exact:true}).fill('David')); assert.equal(await d.getByLabel('First name proposal 1',{exact:true}).inputValue(),'David');
      await cdp.send('HeapProfiler.collectGarbage'); const heap=await cdp.send('Runtime.getHeapUsage');
      const sample={table,selection,multiSelection,search,card,review,correction,reviewElements:await page.locator('*').count(),cardElements,heapMiB:heap.usedSize/1048576}; if(trial) samples.push(sample);
    }
    const measurement={quantity,samples,medians:Object.fromEntries(Object.keys(samples[0]).map(key=>[key,median(samples.map(s=>s[key]))]))};rows.push(measurement);console.log(JSON.stringify({quantity,...measurement.medians}));
  }
  let diagnostics;
  if (process.argv.includes('--diagnose')) {
    await page.evaluate(async ({profiles,group,card}) => { const store=(globalThis.habibiBenchmarkStore || (await import('/src/store/useProfileStore.ts')).useProfileStore);store.setState({profiles,groups:[group],cards:[card],activeTab:'profiles',filterGroupId:group.id,viewMode:'table',searchQuery:'',filterStatus:'all',incompleteView:false,selectedProfileIds:[],bulkEditModalOpen:false}); }, {profiles:benchmarkProfiles(100),group:benchmarkGroup,card:benchmarkCard});await paint();await cdp.send('Performance.enable');
    const frames=[], search=[], script=[], task=[], layout=[];
    for(let i=0;i<9;i++) {
      await action('search','');frames.push(await action('noop'));
      const before=new Map((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));search.push(await action('search','Benchmark 00099'));
      const after=new Map((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
      script.push((after.get('ScriptDuration')-before.get('ScriptDuration'))*1000);task.push((after.get('TaskDuration')-before.get('TaskDuration'))*1000);layout.push((after.get('LayoutDuration')-before.get('LayoutDuration'))*1000);
    }
    diagnostics={quantity:100,repetitions:9,frameOnlyMedianMs:median(frames),searchPaintMedianMs:median(search),searchScriptMedianMs:median(script),searchTaskMedianMs:median(task),searchLayoutMedianMs:median(layout),samples:{frames,search,script,task,layout}};console.log(JSON.stringify(diagnostics));
  }
  assert.deepEqual(errors,[]);await writeFile(`${process.env.HABIBI_BENCHMARK_PREFIX || 'PHASE_1N'}_UI_${label.toUpperCase()}.json`,JSON.stringify({label,chrome:runtime,packaged,viewport:'1440x1000',environment:`${packaged ? 'Packaged production Electron, existing obfuscation enabled' : 'Vite development, HMR disabled'}; one warmup, median of three trials; two paint frames; review actions include Playwright overhead; heap after GC`,rows,diagnostics},null,2));
} finally {
  await browser?.close(); await app?.close(); server?.kill();
  if (directory) { const resolved = await realpath(directory); if (path.dirname(resolved) !== await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-packaged-benchmark-')) throw new Error('Unsafe benchmark cleanup'); await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
