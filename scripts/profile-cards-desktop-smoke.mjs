import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { createAddressJigConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation.ts';
import { seededRandom } from '../src/utils/generationInputs.ts';

const directory = await mkdtemp(path.join(tmpdir(), 'habibi-profile-cards-'));
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
let app, page;
const group = {id:'fixture',name:'Card assignment test',color:'#7c3aed',createdAt:'original'};
const cards = ['A', 'B'].map(id => ({id,nickname:'Test card '+id,brand:'Visa',cardholderName:'Jane Payer',last4:id==='A'?'0000':'1111',expirationMonth:'12',expirationYear:'2030',createdAt:'original',billing:{address1:'500 Billing Road',city:'Albany',state:'NY',zip:'12207',country:'US',phone:'2025550142'}}));
const address = {id:'home',label:'Test home',firstName:'John',lastName:'Smith',phone:'2025550143',address1:'123 Main Street',address2:'Building B Floor A Apartment 320',city:'Albany',state:'NY',zip:'12207',country:'US'};
const config = createAddressJigConfiguration(group.id, 7);
config.quantity=2;config.addressJigs.addresses=[address];config.addressJigs.perAddress=2;config.payment.mode='address';
const rows = generateConfiguredProfiles(config, [group], cards, [], seededRandom(3));
rows[1].shippingCity='';
const saved = async () => JSON.parse(await page.evaluate(()=>localStorage.getItem('profileforge_storage'))).state;
async function launch() {
  app=await electron.launch({executablePath:path.resolve(process.env.HABIBI_TEST_EXE||'node_modules/electron/dist/electron.exe'),args:[...(process.env.HABIBI_TEST_EXE?[]:['.']),'--user-data-dir='+directory],env,timeout:30000});
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),directory);
  page=await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.locator('main').waitFor();
}
try {
  await launch();
  await page.evaluate(({rows,group,cards,address})=>{
    const value=JSON.parse(localStorage.getItem('profileforge_storage')||'{"state":{},"version":2}');
    value.state={...value.state,profiles:rows,groups:[group],cards,savedAddresses:[address],savedLists:[],activeTab:'profiles',filterGroupId:group.id,incompleteView:true,viewMode:'card',selectedProfileIds:[],searchQuery:'',globalProfileSearch:'',filterStatus:'all'};
    localStorage.setItem('profileforge_storage',JSON.stringify(value));
  },{rows,group,cards,address});
  await page.reload();
  await page.locator('aside').getByRole('button',{name:/^Card assignment test /}).click();
  await page.getByRole('button',{name:/^Incomplete/}).click();
  await page.getByRole('button',{name:'Compact',exact:true}).click();
  const editor=page.getByRole('region',{name:'Selected profile editor',exact:true});
  for (const [i,id] of ['A','B'].entries()) {
    await editor.getByRole('tab',{name:'Payment',exact:true}).click();
    await editor.getByLabel('Saved payment card',{exact:true}).selectOption(id);
    await editor.getByRole('tab',{name:'Details',exact:true}).click();
    assert.equal(await editor.getByLabel('Profile Status',{exact:true}).inputValue(),i===0?'complete':'incomplete');
    assert.equal(await editor.getByText(/This saved address has no assigned card/).count(),0);
    await editor.getByRole('button',{name:'Save Changes',exact:true}).click();
    await page.waitForFunction(({profileId,cardId})=>JSON.parse(localStorage.getItem('profileforge_storage')).state.profiles.some(p=>p.id===profileId&&p.cardId===cardId),{profileId:rows[i].id,cardId:id});
  }
  let stored=await saved();
  assert.deepEqual(stored.profiles.map(p=>p.status),['complete','incomplete']);
  assert.deepEqual(stored.profiles[0].incompleteReasons,[]);
  assert.ok(stored.profiles[1].incompleteReasons.some(r=>/Shipping city/.test(r)));
  assert.ok(!stored.profiles[1].incompleteReasons.some(r=>/no assigned card/.test(r)));
  await page.locator('aside').getByRole('button',{name:'Saved Library',exact:true}).click();
  await page.getByRole('article',{name:'Saved address Test home',exact:true}).getByTitle('Edit address',{exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Saved address',exact:true});
  await dialog.getByLabel('Choose cards for Saved address',{exact:true}).click();
  await dialog.getByLabel('Test card B for Saved address',{exact:true}).check();
  await dialog.getByLabel('Test card A for Saved address',{exact:true}).check();
  await dialog.getByLabel('Allow card reuse for Saved address',{exact:true}).check();
  await page.screenshot({path:'build/phase1-card-picker.png'});
  await dialog.getByRole('button',{name:'Save Address',exact:true}).click();await dialog.waitFor({state:'hidden'});
  stored=await saved();assert.deepEqual(stored.savedAddresses[0].cardAssignment,{cardIds:['B','A'],allowReuse:true});
  await app.close();app=undefined;await launch();
  const reopened=await saved();
  assert.deepEqual(reopened.profiles,stored.profiles);assert.deepEqual(reopened.savedAddresses,stored.savedAddresses);assert.deepEqual(reopened.cards,stored.cards);
  assert.deepEqual(errors,[]);
  console.log('PASS: production desktop editor completes deferred cards, preserves real incomplete reasons, saves multiple cards in selection order and retains all assignments after restart.');
} finally {
  await app?.close();
  const target=await realpath(directory);assert.equal(path.dirname(target),await realpath(tmpdir()));assert.ok(path.basename(target).startsWith('habibi-profile-cards-'));
  await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
