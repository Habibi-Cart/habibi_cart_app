import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

if (process.platform !== 'darwin') throw new Error('Run the Mac desktop smoke test on macOS.');
const executablePath = path.resolve(process.argv[2] || 'release/mac/mac-universal/Habibi Cart.app/Contents/MacOS/Habibi Cart');
const testRoot = await mkdtemp(path.join(tmpdir(),'habibi-mac-smoke-'));
const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
let desktop;
const errors=[];
let stage='launch';
const watchdog=setTimeout(()=>{
  console.error(`Mac smoke timed out during ${stage}`);
  desktop?.process().kill('SIGKILL');
},120000);
watchdog.unref();
try {
  desktop=await electron.launch({executablePath,args:[`--user-data-dir=${testRoot}`],env,timeout:60000});
  let page=await desktop.firstWindow();
  page.on('pageerror',error=>errors.push(error.message));
  await page.locator('h1').waitFor();
  console.log('Mac dashboard opened.');
  assert.equal(page.url(),'habibi://dashboard/');
  assert.equal(await page.evaluate(()=>window.desktopApp.platform),'darwin');
  assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
  assert.equal(await page.getByRole('button',{name:'Maximize or restore',exact:true}).count(),0);
  assert.ok(await desktop.evaluate(({Menu})=>Menu.getApplicationMenu().items.length>=3));
  const update=await page.evaluate(()=>window.desktopApp.checkForUpdates());
  if (process.env.HABIBI_NOTARIZE !== '1') assert.match(update.message,/Mac build|Mac DMG/);
  await page.locator('nav').getByRole('button',{name:/^Groups/}).click();
  await page.getByRole('button',{name:'New Group',exact:true}).click();
  const groupEditor=page.getByRole('dialog',{name:'Create Group',exact:true});
  await groupEditor.getByPlaceholder('e.g. Nike SNKRS, Shopify EU, Target Drop 1').fill('Mac persistence check');
  await groupEditor.getByRole('button',{name:'Save Group',exact:true}).click();
  await page.getByRole('group',{name:'Group Mac persistence check',exact:true}).waitFor();
  stage='window reopening';
  // Electron closes a window asynchronously after renderer unload handlers.
  // Wait for closed before simulating the next Dock activation.
  await desktop.evaluate(({BrowserWindow})=>new Promise(resolve=>{
    const window=BrowserWindow.getAllWindows()[0];window.once('closed',resolve);window.close();
  }));
  const nextWindow=desktop.waitForEvent('window',{timeout:30000});
  await desktop.evaluate(({app})=>app.emit('activate'));
  page=await nextWindow;
  page.on('pageerror',error=>errors.push(error.message));
  await page.locator('h1').waitFor();
  await page.locator('nav').getByRole('button',{name:/^Groups/}).click();
  await page.getByRole('group',{name:'Group Mac persistence check',exact:true}).waitFor();
  console.log('Mac window reopened with saved data.');
  stage='Keychain encryption';
  const encryption=await page.evaluate(async()=>{
    const encrypted=await window.desktopApp.encryptCardNumber('4111111111111111');
    return encrypted.value ? {encrypted:encrypted.value,...await window.desktopApp.decryptCardNumber(encrypted.value)} : encrypted;
  });
  assert.equal(encryption.error,undefined,'Mac Keychain encryption must work');
  assert.equal(encryption.value,'4111111111111111');
  assert.ok(!encryption.encrypted.includes('4111111111111111'));
  await mkdir('release/mac',{recursive:true});
  await page.screenshot({path:'release/mac/mac-desktop-smoke.png'});
  assert.deepEqual(errors,[]);
  console.log(`PASS: macOS ${process.arch}, native menus/controls, isolated renderer, manual-update guard, Dock reopening, persistence, and real Keychain encryption.`);
} finally {
  if (desktop) {
    const kill=setTimeout(()=>desktop.process().kill('SIGKILL'),5000);
    await desktop.close().catch(()=>{});
    clearTimeout(kill);
  }
  clearTimeout(watchdog);
  const resolved=await realpath(testRoot);
  if (path.dirname(resolved)!==await realpath(tmpdir()) || !path.basename(resolved).startsWith('habibi-mac-smoke-')) throw new Error('Unexpected Mac smoke-test directory.');
  await rm(resolved,{recursive:true,force:true});
}
