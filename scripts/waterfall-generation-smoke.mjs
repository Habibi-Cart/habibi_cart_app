import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:3417';
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '3417', '--strictPort'], { windowsHide:true, stdio:'ignore' });
let browser;
const errors = [];
const primary = {
  id:'primary',profileName:'Primary',groupId:'home',onlyOneCheckout:true,email:'daniel@catchall.example',
  shippingFirstName:'Daniel',shippingLastName:'Hatab',shippingName:'Daniel Hatab',shippingPhone:'2125550123',
  shippingAddress1:'123 Main Street',shippingAddress2:'',shippingCity:'Albany',shippingState:'NY',shippingZip:'01234',shippingCountry:'US',
  billingSameAsShipping:true,cardId:'card',nameOnCard:'Daniel Hatab',createdAt:'original',updatedAt:'original'
};

try {
  for (let i=0;i<100;i++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    if (i===99) throw new Error('Test server did not start.');
    await new Promise(resolve => setTimeout(resolve,100));
  }
  browser = await chromium.launch({executablePath:process.env.HABIBI_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const page = await browser.newPage({viewport:{width:1600,height:1100}});
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin);
  await page.locator('h1').waitFor();
  await page.evaluate(primary => {
    localStorage.setItem('profileforge_storage',JSON.stringify({version:1,state:{
      profiles:[primary],groups:[{id:'home',name:'Home',color:'#9333ea',createdAt:'original'}],filterGroupId:'home',
      cards:[{id:'card',nickname:'Primary card',cardholderName:'Daniel Hatab',brand:'Visa',last4:'1111',expirationMonth:'01',expirationYear:'2030',createdAt:'original'}],
      generationPreferences:{firstNameMode:'random',lastNameMode:'random',phoneMode:'random',emailMode:'random',uniqueFields:['address']}
    }}));
  },primary);
  await page.reload();
  const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('profileforge_storage')).state);
  const open = async count => {
    await page.locator('aside').getByRole('button',{name:'Batch Generator',exact:true}).click();
    const quantity = page.getByRole('dialog',{name:'Batch Profile Generator',exact:true});
    await quantity.getByLabel('Profile quantity',{exact:true}).fill(String(count));
    await quantity.getByRole('button').filter({has:page.getByRole('heading',{name:'Configure Manually',exact:true})}).click();
    return page.getByRole('dialog',{name:'Add Multiple Profiles',exact:true});
  };
  let form = await open(4);
  await form.getByLabel('Load saved base profile',{exact:true}).selectOption('primary');
  await form.getByLabel('Fallback permission',{exact:true}).selectOption('overflow');
  await form.getByLabel('Primary first name',{exact:true}).fill('Nickname');
  await form.getByRole('button',{name:'Preview & Generate (4)',exact:true}).click();
  await form.getByRole('alert').filter({hasText:'cardholder'}).waitFor();
  await form.getByLabel('Primary first name',{exact:true}).fill('Daniel');
  await form.getByRole('button',{name:'Preview & Generate (4)',exact:true}).click();
  let preview = page.getByRole('dialog',{name:'Generation Preview',exact:true});
  await preview.getByRole('button',{name:'Commit & Save (4 Ready Profiles)',exact:true}).waitFor();
  assert.equal(await preview.locator('[data-generation-tier=base_jig]').count(),2);
  assert.equal(await preview.locator('[data-generation-tier=fallback_overflow]').count(),2);
  assert.equal(await preview.getByLabel('First name 1',{exact:true}).inputValue(),'Daniel');
  assert.equal(await preview.getByLabel('Phone 1',{exact:true}).inputValue(),'2125550123');
  assert.match(await preview.getByLabel('Address line 1 3',{exact:true}).inputValue(),/^xyz /);
  await preview.getByLabel('First name 1',{exact:true}).fill('Nickname');
  await preview.getByRole('button',{name:'More fields',exact:true}).first().click();
  assert.equal(await preview.getByLabel('Billing first name',{exact:true}).inputValue(),'Daniel');
  assert.equal(await preview.getByLabel('Billing first name',{exact:true}).isDisabled(),true);
  assert.equal((await state()).profiles.length,1);
  await preview.getByRole('button',{name:'More fields',exact:true}).first().click();
  await preview.locator('div.min-h-0.flex-1.overflow-auto').evaluate(element=>{element.scrollLeft=0;});
  await mkdir('release',{recursive:true});
  await page.screenshot({path:'release/waterfall-generation-preview.png'});
  await preview.getByRole('button',{name:'Commit & Save (4 Ready Profiles)',exact:true}).click();
  await preview.waitFor({state:'hidden'});
  let rows = (await state()).profiles.filter(p=>p.id!=='primary');
  assert.equal(rows.length,4);
  assert.ok(rows.every(p=>p.billingName==='Daniel Hatab' && p.nameOnCard==='Daniel Hatab' && p.coreIdentity.phone==='2125550123'));
  await page.reload();
  assert.equal(await page.locator('[data-generation-tier=fallback_overflow]').count(),2);

  form = await open(1);
  await form.getByLabel('Fallback permission',{exact:true}).selectOption('forced');
  await form.getByRole('button',{name:'Preview & Generate (1)',exact:true}).click();
  preview = page.getByRole('dialog',{name:'Generation Preview',exact:true});
  await preview.getByRole('button',{name:'Commit & Save (1 Ready Profiles)',exact:true}).waitFor();
  assert.equal(await preview.locator('[data-generation-tier=base_jig]').count(),0);
  assert.equal(await preview.locator('[data-generation-tier=fallback_overflow]').count(),1);
  await preview.getByRole('button',{name:'Cancel',exact:true}).click();

  form = await open(1);
  await form.getByLabel('Fallback permission',{exact:true}).selectOption('disabled');
  await form.getByRole('button',{name:'Preview & Generate (1)',exact:true}).click();
  preview = page.getByRole('dialog',{name:'Generation Preview',exact:true});
  await preview.getByRole('button',{name:/keep 1 in Incomplete/}).click();
  await preview.getByText(/Smart address variations are exhausted/).first().waitFor();
  await preview.getByRole('button',{name:'Commit & Save (0 Ready Profiles)',exact:true}).click();
  await preview.waitFor({state:'hidden'});
  rows = (await state()).profiles;
  assert.equal(rows.length,6);
  assert.equal(rows.filter(p=>p.status==='incomplete').length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS: billing validation, smart-first waterfall, fallback badges, protected payer fields, exact count, forced mode, disabled overflow, and persistence.');
} finally {
  await browser?.close();
  server.kill();
}
