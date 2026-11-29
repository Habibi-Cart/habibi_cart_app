import assert from 'node:assert/strict';
import { setOrderFilters } from './order-ui-helpers.mjs';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import parser from '../desktop/order-parser.cjs';
import fixture from './orders-fixture.cjs';

const root = process.cwd(), folder = await mkdtemp(path.join(tmpdir(), 'habibi-ship24-ui-'));
const profile = path.join(folder, 'profile'), screenshots = path.join(root, 'build/ship24-review');
const key = 'apik_private_smoke_fixture_12345678';
const fedexKey = 'fedex_private_smoke_fixture_12345678', fedexSecret = 'fedex_secret_smoke_fixture_12345678';
const uspsKey = 'usps_private_smoke_fixture_12345678', uspsSecret = 'usps_secret_smoke_fixture_12345678';
let desktop;
try {
  await mkdir(profile); await mkdir(screenshots, { recursive: true });
  const event = parser.parseOrderMessage({ id: 'confirmation', accountId: 'a', from: 'orders@target.com', to: ['sample@example.test'], receivedAt: new Date().toISOString(),
    subject: 'Order confirmation', body: 'Order number: 87654321\nOrder total: USD 129.99\nProduct: Example Elite Trainer Box Qty: 3' });
  const order = parser.buildOrder([event]);
  order.manualDetails = { packages: [{ carrier: 'USPS', tracking: '9400115901047177598206' }, { carrier: 'UPS', tracking: '1Z999AA10123456784' }, { carrier: 'FedEx', tracking: '532981649667' }], revision: 'initial' };
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(fixture.accounts));
  await writeFile(path.join(profile, 'email-orders.enc'), JSON.stringify({ version: 1, parserVersion: parser.PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [order] }));
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: 'habibi-ship24-ui-test', main: 'main.cjs' }));
  await writeFile(path.join(folder, 'main.cjs'), `
    const orders = require(${JSON.stringify(path.join(root, 'desktop/orders.cjs'))});
    const createOrders = orders.createOrders, trackers = new Map();
    orders.createOrders = options => createOrders({ ...options, trackingFetch: async (raw, request) => {
      const url = new URL(raw);
      if (url.origin === 'https://apis.usps.com') {
        const body = JSON.parse(request.body);
        if (url.pathname === '/oauth2/v3/token') {
          if (body.client_id !== ${JSON.stringify(uspsKey)} || body.client_secret !== ${JSON.stringify(uspsSecret)}) return Response.json({error:'invalid_client'},{status:401});
          return Response.json({access_token:'private_mock_usps_token_12345678',token_type:'Bearer',expires_in:28800,scope:'tracking'});
        }
        return Response.json(body.map(p=>({trackingNumber:p.trackingNumber,status:'Out for Delivery',statusCategory:'Out for Delivery',accessControl:'FREE',deliveryDateExpectation:{expectedDeliveryDate:new Date(Date.now()+86400000).toISOString().slice(0,10)},trackingEvents:[{eventType:'Out for Delivery',eventTimestamp:new Date().toISOString()}]})));
      }
      if (['https://apis-sandbox.fedex.com','https://apis.fedex.com'].includes(url.origin)) {
        if (url.pathname === '/oauth/token') {
          const body = new URLSearchParams(request.body);
          if (body.get('client_id') !== ${JSON.stringify(fedexKey)} || body.get('client_secret') !== ${JSON.stringify(fedexSecret)}) return Response.json({errors:[{code:'NOT.AUTHORIZED.ERROR'}]},{status:401});
          return Response.json({access_token:'private_mock_fedex_token_12345678',token_type:'bearer',expires_in:3600});
        }
        const body = JSON.parse(request.body);
        return Response.json({output:{completeTrackResults:body.trackingInfo.map(p=>({trackingNumber:p.trackingNumberInfo.trackingNumber,trackResults:[{trackingNumberInfo:p.trackingNumberInfo,latestStatusDetail:{code:'OD',derivedCode:'OD',description:'On FedEx vehicle for delivery'},dateAndTimes:[{type:'ESTIMATED_DELIVERY',dateTime:new Date(Date.now()+86400000).toISOString()}],scanEvents:[{date:new Date().toISOString(),eventType:'OD'}]}]}))}});
      }
      if (url.origin !== 'https://api.ship24.com') throw new Error('Unexpected test request');
      if (request.headers.Authorization !== 'Bearer ' + ${JSON.stringify(key)}) return Response.json({errors:[{code:'unauthorized'}]},{status:401});
      if (url.search === '?limit=1') return Response.json({data:{trackers:[]}});
      if (request.method === 'POST') { const body = JSON.parse(request.body), tracker = {...body,trackerId:'tracker_'+trackers.size}; trackers.set(body.clientTrackerId,tracker); return Response.json({data:{tracker}},{status:201}); }
      const id = url.pathname.split('/').at(-2), tracker = [...trackers.values()].find(t=>t.trackerId===id||t.clientTrackerId===id);
      if (!tracker) return Response.json({errors:[{code:'tracker_not_found'}]},{status:404});
      return Response.json({data:{trackings:[{tracker,shipment:{statusMilestone:'out_for_delivery',delivery:{courierEstimatedDeliveryDate:{to:new Date(Date.now()+86400000).toISOString()}}},events:[{trackingNumber:tracker.trackingNumber,statusMilestone:'out_for_delivery',status:'Out for delivery with carrier',occurrenceDatetime:new Date().toISOString(),order:1}]}]}});
    }});
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const createOutlook = outlook.createOutlook;
    outlook.createOutlook = options => createOutlook({...options,...require(${JSON.stringify(path.join(root, 'scripts/orders-fixture.cjs'))}).createOrdersFixture().options});
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(folder, 'dist'), emptyOutDir: true } });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const executablePath = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  desktop = await electron.launch({ executablePath, args: [folder, '--user-data-dir=' + profile], env });
  const page = await desktop.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 950));
  await page.getByRole('navigation', { name: 'Dashboard', exact: true }).getByRole('button', { name: 'Orders', exact: true }).click();
  await page.getByRole('button', { name: 'Delivery settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delivery settings', exact: true });
  await dialog.getByLabel('Service', {exact:false}).selectOption('ship24');
  const input = dialog.getByLabel('Ship24 API key', { exact: true });
  assert.equal(await input.getAttribute('type'), 'password');
  await input.fill('apik_invalid_fixture_12345678');
  await dialog.getByRole('button', { name: 'Save delivery settings', exact: true }).click();
  await dialog.getByRole('alert').filter({ hasText: /rejected the API key/ }).waitFor();
  await input.fill(key);
  await dialog.getByRole('button', { name: 'Save delivery settings', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  let saved = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.equal(JSON.stringify(saved).includes(key), false); assert.equal(saved.value.tracking.automatic, false);
  await page.getByRole('button', { name: 'Refresh tracking', exact: true }).click();
  await page.waitForFunction(async () => { const { value } = await window.desktopApp.outlook.ordersList(); return value.orders[0].packages.every(p => p.status === 'out_for_delivery'); });
  await setOrderFilters(page.getByRole('main'), { status: 'all' });
  await page.getByRole('button', { name: 'Target order 87654321', exact: true }).click();
  const detail = page.getByRole('complementary', { name: 'Order details', exact: true });
  await detail.getByText('Out for delivery', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Delivery settings', exact: true }).click();
  assert.equal(await input.inputValue(), '', 'Saved key is never returned to the form');
  await dialog.getByText(/3 slots used this month/).waitFor();
  await page.screenshot({ path: path.join(screenshots, 'day.png') });
  const bounds = await dialog.boundingBox(); assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 950, 'Dialog fits without clipping');
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await page.getByRole('button', { name: 'Delivery settings', exact: true }).click();
  await page.screenshot({ path: path.join(screenshots, 'night.png') });
  await dialog.getByRole('button', { name: 'Disconnect Ship24', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  saved = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.tracking.hasKey, false); assert.equal(saved.value.tracking.used, 3);
  assert.equal(saved.value.orders[0].packages[0].status, 'out_for_delivery');
  await page.getByRole('button', { name: 'Delivery settings', exact: true }).click();
  await dialog.getByLabel('Service', {exact:false}).selectOption('fedex');
  const fedexApi = dialog.getByLabel('FedEx API key', {exact:true}), fedexSecretInput = dialog.getByLabel('FedEx secret key', {exact:true});
  assert.equal(await fedexApi.getAttribute('type'), 'password'); assert.equal(await fedexSecretInput.getAttribute('type'), 'password');
  await fedexApi.fill(fedexKey); await fedexSecretInput.fill('wrong_secret_fixture_12345678');
  await dialog.getByRole('button', {name:'Save delivery settings',exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:/FedEx rejected/}).waitFor();
  await fedexSecretInput.fill(fedexSecret);
  assert.equal(await dialog.getByRole('checkbox').isDisabled(),true,'Test mode cannot enable live refreshes');
  await dialog.getByRole('button', {name:'Save delivery settings',exact:true}).click(); await dialog.waitFor({state:'hidden'});
  saved = await page.evaluate(() => window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.tracking.fedex.environment,'sandbox'); assert.equal(saved.value.tracking.automatic,false);
  assert.equal(JSON.stringify(saved).includes(fedexSecret),false); assert.equal(JSON.stringify(saved).includes(fedexKey),false);
  await page.locator('.ord-header-actions').getByRole('button', {name:'Refresh tracking',exact:true}).click();
  await page.getByRole('status').filter({hasText:/FedEx test mode/}).waitFor();
  await page.getByRole('button', {name:'Delivery settings',exact:true}).click();
  assert.equal(await fedexApi.inputValue(),''); assert.equal(await fedexSecretInput.inputValue(),'');
  await page.screenshot({path:path.join(screenshots,'fedex-night.png')});
  const fedexBounds = await dialog.boundingBox(); assert.ok(fedexBounds.y >= 0 && fedexBounds.y + fedexBounds.height <= 950, 'FedEx dialog fits');
  await dialog.getByRole('button', {name:'Close dialog',exact:true}).click();
  await page.getByRole('button', {name:'Toggle theme',exact:true}).click();
  await page.getByRole('button', {name:'Delivery settings',exact:true}).click();
  await dialog.getByLabel('FedEx environment',{exact:false}).selectOption('production');
  assert.equal(await dialog.getByRole('button', {name:'Save delivery settings',exact:true}).isDisabled(),true,'Live mode needs its own credentials');
  await fedexApi.fill(fedexKey); await fedexSecretInput.fill(fedexSecret);
  await page.screenshot({path:path.join(screenshots,'fedex-day.png')});
  await dialog.getByRole('button', {name:'Save delivery settings',exact:true}).click(); await dialog.waitFor({state:'hidden'});
  await page.locator('.ord-header-actions').getByRole('button', {name:'Refresh tracking',exact:true}).click();
  await page.waitForFunction(async()=>{const {value}=await window.desktopApp.outlook.ordersList();return value.orders[0].packages.find(p=>p.carrier==='FedEx').latestEvent==='On FedEx vehicle for delivery';});
  saved=await page.evaluate(()=>window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.tracking.used,3,'Direct FedEx does not use Ship24 registration slots');
  await page.getByRole('button', {name:'Delivery settings',exact:true}).click();
  await dialog.getByRole('button', {name:'Disconnect FedEx',exact:true}).click(); await dialog.waitFor({state:'hidden'});
  saved=await page.evaluate(()=>window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.tracking.fedex.connected,false); assert.equal(saved.value.orders[0].packages.find(p=>p.carrier==='FedEx').latestEvent,'On FedEx vehicle for delivery');
  await page.getByRole('button', {name:'Delivery settings',exact:true}).click();
  await dialog.getByLabel('Service',{exact:false}).selectOption('usps');
  const uspsApi=dialog.getByLabel('USPS Consumer Key',{exact:true}),uspsSecretInput=dialog.getByLabel('USPS Consumer Secret',{exact:true});
  assert.equal(await uspsApi.getAttribute('type'),'password');assert.equal(await uspsSecretInput.getAttribute('type'),'password');
  await uspsApi.fill(uspsKey);await uspsSecretInput.fill('invalid_usps_secret_fixture_12345678');
  await dialog.getByRole('button',{name:'Save delivery settings',exact:true}).click();await dialog.getByRole('alert').filter({hasText:/USPS rejected/}).waitFor();
  await uspsSecretInput.fill(uspsSecret);await dialog.getByRole('button',{name:'Save delivery settings',exact:true}).click();await dialog.waitFor({state:'hidden'});
  saved=await page.evaluate(()=>window.desktopApp.outlook.ordersList());
  assert.equal(saved.value.tracking.usps.connected,true);assert.equal(saved.value.tracking.automatic,false);assert.equal(JSON.stringify(saved).includes(uspsSecret),false);
  await page.locator('.ord-header-actions').getByRole('button',{name:'Refresh tracking',exact:true}).click();
  await page.waitForFunction(async()=>{const {value}=await window.desktopApp.outlook.ordersList();return value.orders[0].packages.find(p=>p.carrier==='USPS').latestEvent==='Out for Delivery';});
  await page.getByRole('button',{name:'Delivery settings',exact:true}).click();
  assert.equal(await uspsApi.inputValue(),'');assert.equal(await uspsSecretInput.inputValue(),'');
  await page.screenshot({path:path.join(screenshots,'usps-day.png')});
  const uspsBounds=await dialog.boundingBox();assert.ok(uspsBounds.y>=0&&uspsBounds.y+uspsBounds.height<=950,'USPS dialog fits');
  await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.getByRole('button',{name:'Toggle theme',exact:true}).click();
  await page.getByRole('button',{name:'Delivery settings',exact:true}).click();
  await page.screenshot({path:path.join(screenshots,'usps-night.png')});
  await dialog.getByRole('button',{name:'Disconnect USPS',exact:true}).click();await dialog.waitFor({state:'hidden'});
  saved=await page.evaluate(()=>window.desktopApp.outlook.ordersList());assert.equal(saved.value.tracking.usps.connected,false);assert.equal(saved.value.orders[0].packages.find(p=>p.carrier==='USPS').latestEvent,'Out for Delivery');
  assert.deepEqual(errors, []);
  console.log('PASS: Ship24 setup and limits; FedEx sandbox isolation and live setup; USPS private credentials and rejected-key feedback; direct tracking, disconnect preserving history, and day/night dialogs.');
} catch (error) {
  const page = desktop && await desktop.firstWindow();
  await page?.screenshot({path:path.join(screenshots,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await desktop?.close();
  const target = await realpath(folder); assert.equal(path.dirname(target), await realpath(tmpdir()));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
