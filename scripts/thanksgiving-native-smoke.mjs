import assert from 'node:assert/strict';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

// Test an empty local library, never the user's installed application or data.
const root=process.cwd();
const testRoot=await mkdtemp(path.join(tmpdir(),'habibi-thanksgiving-ui-'));
const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
let desktop;
const errors=[];
try {
  desktop=await electron.launch({executablePath:path.join(root,'node_modules','electron','dist','electron.exe'),args:[root,`--user-data-dir=${testRoot}`],env,timeout:30000});
  const page=await desktop.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  assert.equal(await desktop.evaluate(({app})=>app.getPath('userData')),testRoot);
  await desktop.evaluate(({session})=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,callback)=>callback({cancel:true})));
  const intro=page.getByRole('button',{name:'Go to Dashboard',exact:true});
  if(await intro.isVisible())await intro.click();
  await page.getByRole('region',{name:'Dashboard workspace',exact:true}).waitFor();
  assert.equal(page.url(),'habibi://dashboard/');
  assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
  const sidebar=page.locator('aside.hc-sidebar');
  const footer=sidebar.locator('.hc-sidebar-footer');
  const checkFooter=async()=>{
    const update=footer.getByRole('button',{name:'Check for Updates',exact:true});
    await update.waitFor();
    const version=footer.locator('.hc-footer-version');
    await version.waitFor();
    const ub=await update.boundingBox(),vb=await version.boundingBox();
    assert.ok(ub&&vb&&vb.y>=ub.y+ub.height,'Version must be beneath update button');
    assert.ok(await update.evaluate(el=>el.scrollWidth<=el.clientWidth),'Update label must fit the button');
    assert.equal(await page.locator('.hc-brand>span').count(),0,'Version must not appear in title bar');
  };
  await checkFooter();
  const shared=(await readdir(path.join(root,'dist','assets'))).find(file=>/^jsx-runtime-.*\.js$/.test(file));
  assert.ok(shared,'Production store bundle is available');
  await page.evaluate(async shared=>{
    const module=await import('habibi://dashboard/assets/'+shared);
    const store=Object.values(module).find(value=>typeof value==='function'&&value.getState&&value.persist);
    if(!store)throw new Error('Production store unavailable');
    const group={id:'thanksgiving-personal',name:'Personal',color:'#7c3aed',createdAt:'2026-11-27T12:00:00.000Z'};
    const card={id:'thanksgiving-card',nickname:'Everyday Visa',brand:'Visa',last4:'1234',cardholderName:'Alex Morgan',expirationMonth:'12',expirationYear:'2030',createdAt:'2026-11-27T12:00:00.000Z',billing:{phone:'2015550100',address1:'25 Preview Lane',address2:'Apt 2',city:'Wayne',state:'NJ',zip:'07470',country:'US'}};
    const address={id:'thanksgiving-address',label:'Home',firstName:'Alex',lastName:'Morgan',phone:'2015550100',address1:'25 Preview Lane',address2:'Apt 2',city:'Wayne',state:'NJ',zip:'07470',country:'US',cardAssignment:{mode:'specific',cardId:card.id}};
    const profile={id:'thanksgiving-profile',groupId:group.id,profileName:'Personal #1',status:'complete',email:'alex@example.com',shippingFirstName:'Alex',shippingLastName:'Morgan',shippingName:'Alex Morgan',shippingPhone:'2015550100',shippingAddress1:'25 Preview Lane',shippingAddress2:'Apt 2',shippingCity:'Wayne',shippingState:'NJ',shippingZip:'07470',shippingCountry:'US',billingSameAsShipping:true,billingName:'Alex Morgan',billingPhone:'2015550100',cardId:card.id,cardNickname:card.nickname,cardNumberLast4:card.last4,cardType:card.brand,notes:[],onlyOneCheckout:false,createdAt:'2026-11-27T12:00:00.000Z',updatedAt:'2026-11-27T12:00:00.000Z'};
    store.setState({profiles:[profile],groups:[group],cards:[card],savedAddresses:[address],savedLists:[{id:'thanksgiving-list',name:'Target',type:'email',items:['orders@example.com:ExamplePassword123'],createdAt:'2026-11-27T12:00:00.000Z'}],history:[],preview:null,selectedProfileIds:[],singleModalOpen:false,editingProfileId:null,bulkEditModalOpen:false});
  },shared);
  const go=async(name)=>sidebar.getByRole('button',{name,exact:true}).click();
  const heading=async(name)=>page.getByRole('heading',{name,exact:true}).first().waitFor();
  await go('Orders');await heading('Orders');await page.getByRole('button',{name:'Delivery Tracker',exact:true}).click();await page.getByRole('region',{name:'Delivery calendar'}).waitFor();
  console.log('PASS native Orders and Delivery Tracker');
  await go('Emails');await heading('Emails');await page.getByRole('tab',{name:'Connected Accounts',exact:true}).click();await page.getByRole('region',{name:'Manage email accounts'}).waitFor();
  await page.getByRole('button',{name:'Add account',exact:true}).click();
  const accountWizard=page.getByRole('dialog',{name:'Add account',exact:true});
  await accountWizard.getByText('Step 1 of 4',{exact:true}).waitFor();
  await accountWizard.getByRole('radio',{name:/Outlook/}).check();await accountWizard.getByRole('button',{name:'Continue',exact:true}).click();
  await accountWizard.getByText('Step 2 of 4',{exact:true}).waitFor();await accountWizard.getByRole('radio',{name:/Single account/}).check();await accountWizard.getByRole('button',{name:'Continue',exact:true}).click();
  await accountWizard.getByText('Step 3 of 4',{exact:true}).waitFor();await accountWizard.getByLabel('Account group',{exact:true}).selectOption('new');await accountWizard.getByLabel('New account group name',{exact:true}).fill('Target');await accountWizard.getByRole('button',{name:'Continue',exact:true}).click();
  await accountWizard.getByText('Step 4 of 4',{exact:true}).waitFor();await accountWizard.getByLabel('Email address',{exact:true}).waitFor();await accountWizard.getByRole('button',{name:'Back',exact:true}).click();assert.equal(await accountWizard.getByLabel('New account group name',{exact:true}).inputValue(),'Target');await accountWizard.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('tab',{name:'Inbox',exact:true}).click();
  console.log('PASS native Emails, Connected Accounts and four-step Add Account flow');
  await sidebar.getByRole('button',{name:/^Card Vault/}).click();await heading('Card Vault');await page.getByRole('button',{name:'List',exact:true}).click();
  await page.getByRole('button',{name:'Columns',exact:true}).click();const columns=page.getByRole('dialog',{name:'Choose card columns',exact:true});await columns.getByRole('checkbox',{name:'Billing name',exact:true}).check();await columns.getByRole('button',{name:'Done',exact:true}).click();await page.getByRole('columnheader',{name:'Billing name',exact:true}).waitFor();await page.getByRole('button',{name:'Everyday Visa',exact:true}).click();const billing=page.getByRole('dialog',{name:'Billing information',exact:true});await billing.waitFor();await billing.getByText('Close',{exact:true}).click();
  await go('Saved Library');await heading('Saved Library');await page.getByRole('button',{name:/Saved Emails/}).click();await page.getByRole('button',{name:/Target/}).click();const groupView=page.getByRole('region',{name:'Email group Target',exact:true});await groupView.getByRole('button',{name:'Copy emails',exact:true}).waitFor();await groupView.getByRole('button',{name:'Copy credentials',exact:true}).waitFor();await groupView.getByRole('button',{name:'Export all',exact:true}).waitFor();await groupView.getByRole('button',{name:'Add email',exact:true}).click();const addEmail=page.getByRole('dialog',{name:'Add saved email',exact:true});await addEmail.getByLabel('Saved email address',{exact:true}).fill('second@example.com');await addEmail.getByLabel('Saved email password',{exact:true}).fill('SecondPassword123');await addEmail.getByRole('button',{name:'Add email',exact:true}).click();await groupView.getByText('second@example.com',{exact:true}).waitFor();await groupView.getByRole('button',{name:'Show password for second@example.com',exact:true}).click();await groupView.getByText('SecondPassword123',{exact:true}).waitFor();
  console.log('PASS native Card Vault billing/columns and Saved Library group/email flows');
  await sidebar.getByRole('button',{name:/^Personal/}).click();await page.getByRole('button',{name:'Review profile Personal #1',exact:true}).click();for(const name of ['Details','Shipping','Billing','Settings','Notes'])await page.getByRole('tab',{name,exact:true}).waitFor();await page.getByRole('button',{name:'Edit',exact:true}).click();await page.getByRole('region',{name:'Selected profile editor',exact:true}).waitFor();await page.getByRole('tab',{name:'Shipping',exact:true}).click();await page.getByRole('button',{name:'Cancel',exact:true}).click();
  console.log('PASS native compact Profiles read-only/edit flow and five approved tabs');
  await go('Proxies');await heading('Proxies');await page.locator('.proxy-workspace').getByRole('button',{name:'Add group',exact:true}).waitFor();
  await go('Settings & Backup');await heading('Settings & Backup');const nav=page.getByRole('navigation',{name:'Settings categories'});for(const name of ['Orders & tracking','Email connections','Backup & data','About Habibi Cart','Appearance'])await nav.getByRole('button',{name,exact:true}).click();
  for(const label of ['Compact','Comfortable','Default']){
    const size=page.getByRole('radio',{name:label,exact:true});
    await size.check();
    await page.waitForFunction(name=>{const radio=document.querySelector(`input[name="app-size"][aria-label="${name}"]`);return radio?.checked&&!radio.disabled;},label);
    assert.equal(await size.isChecked(),true);
    await checkFooter();
  }
  await nav.getByRole('button',{name:'Orders & tracking',exact:true}).click();
  await page.getByRole('button',{name:'Manage sources',exact:true}).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
  await nav.getByRole('button',{name:'Appearance',exact:true}).click();
  await page.getByRole('button',{name:'Dark Mode',exact:false}).click();assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),true);
  await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1024,768));
  await go('Orders');await heading('Orders');
  await checkFooter();
  // The deferred sections were not redesigned. Verify their empty-state
  // navigation without starting any external service, generation or export.
  for(const [name,title] of [['Finance','Spending'],['Checkout Analyzer','Checkout Analyzer'],['Creator','Creator'],['Import & Export','Import & Export'],['Bot Templates','Bot Templates']]){
    await go(name);await heading(title);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS native Proxies, Settings, source dialog, all three app size presets, dark theme, narrow window and deferred menu navigation; no renderer errors');
} finally {
  if(desktop)await desktop.close().catch(()=>{});
  const resolved=await realpath(testRoot);
  assert.equal(path.dirname(resolved),await realpath(tmpdir()));
  assert.ok(path.basename(resolved).startsWith('habibi-thanksgiving-ui-'));
  await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
