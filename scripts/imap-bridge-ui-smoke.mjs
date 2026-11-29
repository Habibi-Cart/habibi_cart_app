import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { benchmarkProfiles } from './performance-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-bridge-ui-')), profile = path.join(directory, 'profile');
let desktop;
const errors = [];
const accounts = ['alpha', 'beta'].map(id => ({ id, email: id + '@outlook.com', provider: 'outlook', graphId: 'graph-' + id, refreshToken: 'fixture-' + id }));
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(accounts));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-bridge-ui', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const bridge = require(${JSON.stringify(path.join(root, 'desktop/imap-bridge.cjs'))});
    const createBridge = bridge.createImapBridge;
    bridge.createImapBridge = options => createBridge({...options,tlsPort:0,plainPort:0,refreshMs:100});
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const {safeStorage} = require(${JSON.stringify(path.join(root, 'scripts/email-message-move-fixture.cjs'))});
    const create = outlook.createOutlook;
    outlook.createOutlook = options => create({...options,safeStorage,async fetch(href,config){
      const url = new URL(href);
      if(url.pathname.endsWith('/token')) return Response.json({access_token:config.body.get('refresh_token'),expires_in:3600});
      if(url.origin!=='https://graph.microsoft.com') throw Error('Unexpected fixture origin');
      if(url.pathname.endsWith('/junkemail/messages')) return Response.json({value:[]});
      if(url.pathname.endsWith('/inbox/messages')) return Response.json({value:[{id:'fixture-message',subject:'Bridge fixture',receivedDateTime:'2026-11-15T12:00:00Z',from:{emailAddress:{address:'sender@example.test'}},toRecipients:[],isRead:false}]});
      throw Error('Unexpected fixture request');
    }});
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, '--user-data-dir=' + profile], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await desktop.firstWindow(); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).waitFor();
  await page.evaluate(profiles => localStorage.setItem('profileforge_storage', JSON.stringify({ version:2,state:{profiles,groups:[{id:'first',name:'First group',color:'#7c3aed'},{id:'second',name:'Second group',color:'#15803d'}],cards:[]} })), benchmarkProfiles(5).map((profile,index) => ({...profile,groupId:index<3?'first':'second'})));
  await page.reload();
  const sidebar = page.getByRole('complementary').filter({has:page.getByRole('navigation',{name:'Workspace',exact:true})});
  assert.equal(await sidebar.getByRole('button', { name:/^All Profiles/ }).count(),0);
  assert.equal(await sidebar.locator('.hc-profile-count').innerText(),'5');
  await sidebar.getByRole('button',{name:'First group 3',exact:true}).click();
  await sidebar.getByRole('button',{name:'Second group 2',exact:true}).click();
  await sidebar.getByRole('button',{name:'Settings & Backup',exact:true}).click();
  const main = page.getByRole('main');
  await main.getByRole('button',{name:'IMAP bridge settings',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'IMAP bridge',exact:true});
  await dialog.getByRole('button',{name:'Start bridge',exact:true}).click();
  await dialog.getByText('Bridge running',{exact:true}).waitFor();
  await page.waitForFunction(async()=> (await window.desktopApp.outlook.bridgeStatus()).value.messages===2);
  const initial = await page.evaluate(async()=> (await window.desktopApp.outlook.bridgeStatus()).value);
  await dialog.getByRole('tab',{name:/Shared inboxes/}).click();
  const beta = dialog.locator('.imap-bridge-inboxes label').filter({hasText:'beta@outlook.com'}).getByRole('checkbox');
  await beta.uncheck();
  await dialog.getByRole('status').filter({hasText:'Inboxes updated. Bridge is still running.'}).waitFor();
  assert.equal((await page.evaluate(async()=> (await window.desktopApp.outlook.bridgeStatus()).value)).running,true);
  await beta.check();
  await dialog.getByRole('status').filter({hasText:'Inboxes updated. Bridge is still running.'}).waitFor();
  // Simulate newly connected accounts while the bridge dialog is already open.
  const more = [...accounts,...Array.from({length:20},(_,index)=>({id:'new-'+index,email:'new'+index+'@outlook.com',provider:'outlook',graphId:'new-graph-'+index,refreshToken:'new-fixture-'+index}))];
  await writeFile(path.join(profile,'outlook-accounts.enc'),JSON.stringify(more));
  await dialog.getByText('22 of 22 included',{exact:true}).waitFor();
  const current = await page.evaluate(async()=> (await window.desktopApp.outlook.bridgeStatus()).value);
  assert.equal(current.running,true); assert.equal(current.password,initial.password); assert.equal(current.tlsPort,initial.tlsPort); assert.equal(current.certificate,initial.certificate);
  for(const viewport of [{width:1366,height:768},{width:1024,height:600},{width:800,height:500}]) {
    await page.setViewportSize(viewport);
    for(const tab of ['Connection',/Shared inboxes/,'Advanced']) {
      await dialog.getByRole('tab',{name:tab,exact:typeof tab==='string'}).click();
      const before = await dialog.getByRole('button',{name:'Stop bridge',exact:true}).boundingBox();
      await dialog.locator('[role=tabpanel]:not([hidden])').evaluate(panel=>panel.scrollTop=panel.scrollHeight);
      const after = await dialog.getByRole('button',{name:'Stop bridge',exact:true}).boundingBox();
      assert.equal(after.y,before.y); assert.ok(after.y>=0&&after.y+after.height<=viewport.height,'Stop bridge stays visible');
    }
  }
  await dialog.getByRole('tab',{name:'Connection',exact:true}).click();
  await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{value:async text=>{window.__bridgeCopy=text;}}));
  await dialog.getByRole('button',{name:'Copy details',exact:true}).click();
  assert.match(await page.evaluate(()=>window.__bridgeCopy),/Username: habibi@bridge.localhost/);
  await dialog.getByRole('button',{name:'Stop bridge',exact:true}).click();
  await dialog.getByText('Bridge stopped',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Start bridge',exact:true}).click();
  await dialog.getByText('Bridge running',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  const saved = JSON.parse(await page.evaluate(()=>localStorage.getItem('profileforge_storage')));
  assert.equal(saved.state.profiles.length,5);
  assert.deepEqual(errors,[]);
  console.log('PASS: profile total replaces All Profiles, group navigation preserves profiles, tabbed bridge settings copy real connection details, live inbox changes and automatic additions preserve credentials/ports, and Stop bridge remains visible in short windows.');
} finally {
  await desktop?.close();
  const target = await realpath(directory); assert.equal(path.dirname(target),await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-bridge-ui-'));
  await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
