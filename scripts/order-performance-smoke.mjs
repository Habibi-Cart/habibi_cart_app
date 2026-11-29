import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
let browser;
let server;
const middleware=async(req,res,next)=>{
 if(req.url!=='/__order-performance')return next();
 res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/__order-performance', `<!doctype html><html><head></head><body><div id="root"></div><script type="module">
 import React,{useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import {OrderReports} from '/src/components/orders/OrderReports.tsx';
 import {OrdersView} from '/src/components/orders/OrdersView.tsx';
 import {presetRange} from '/src/utils/order-reporting.ts';
 const nativeInterval=window.setInterval;window.setInterval=(callback,delay,...args)=>nativeInterval(callback,delay===5000?100:delay,...args);
 const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==';
 const date=new Date().toISOString();
 const ws=globalThis.orderPerformanceWorkspace={orders:[{id:'a',key:'a',retailer:'Target',orderNumber:'a',status:'ordered',partial:false,checkoutOutcome:'succeeded',checkoutEvidence:'email',checkoutAt:date,orderedAt:date,amount:{cents:7999,currency:'USD'},products:[{name:'Synthetic performance product',quantity:2,photo:pixel}],packages:[],issues:[],needsReview:false,fingerprint:'same-fingerprint',sources:[]}],settings:{accountIds:[],days:30,automatic:false},checkpoints:{}};
 globalThis.orderListCalls=0;globalThis.orderStatusCalls=0;globalThis.orderListPending=0;globalThis.orderListPeak=0;globalThis.orderListDelay=0;
 const progress=globalThis.orderPerformanceProgress={running:false,checked:0,matched:0,accounts:[],errors:[]};
 window.desktopApp={outlook:{async ordersList(){globalThis.orderListCalls++;globalThis.orderListPending++;globalThis.orderListPeak=Math.max(globalThis.orderListPeak,globalThis.orderListPending);try{if(globalThis.orderListDelay)await new Promise(resolve=>setTimeout(resolve,globalThis.orderListDelay));return {value:structuredClone(ws)};}finally{globalThis.orderListPending--;}}
 ,async ordersStatus(){globalThis.orderStatusCalls++;return {value:structuredClone(progress)};}}};
 function Fixture() {
   const [page,setPage]=useState('dashboard'), [visible,setVisible]=useState(true);
   const [range,setRange]=useState(()=>presetRange('all'));
   globalThis.orderPerformancePage=setPage;
   globalThis.orderPerformanceVisible=setVisible;
   return React.createElement('div',{hidden:!visible},page==='orders'
     ? React.createElement(OrdersView,{sharedRange:range,onRangeChange:setRange})
     : React.createElement(OrderReports,{key:page,page,visible,range,onRangeChange:setRange,onOpenOrder:()=>{},onOpenOrders:()=>{}}));
 }
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));
 </script></body></html>`));
};
server=await createServer({root,cacheDir:root+'build/order-performance-smoke-cache',optimizeDeps:{entries:['index.html']},server:{host:'127.0.0.1',port:0,hmr:false,watch:null},plugins:[{name:'order-performance-fixture',configureServer(vite){vite.middlewares.use(middleware);}}]});
try{
 await server.listen();const address=server.httpServer.address();browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});const page=await browser.newPage({viewport:{width:1400,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);await page.goto('http://127.0.0.1:'+address.port+'/__order-performance',{waitUntil:'domcontentloaded'});
 const dashboard=page.getByRole('region',{name:'Dashboard workspace',exact:true});try{await dashboard.getByText('2×',{exact:true}).waitFor({timeout:10000});}catch{console.log('Retrying fixture after optimizer startup:',errors);errors.length=0;await page.reload({waitUntil:'domcontentloaded'});try{await dashboard.getByText('2×',{exact:true}).waitFor();}catch(error){console.log('Fixture renderer errors:',errors);console.log((await page.locator('body').innerText()).slice(0,1000));throw error;}}
 await page.evaluate(()=>{globalThis.orderPerformanceMutations=0;globalThis.orderPerformanceBase=globalThis.orderListCalls;globalThis.orderPerformanceObserver=new MutationObserver(records=>globalThis.orderPerformanceMutations+=records.length);globalThis.orderPerformanceObserver.observe(document.querySelector('.neon-dashboard'),{childList:true,characterData:true,subtree:true});});
 await page.waitForFunction(()=>globalThis.orderListCalls>=globalThis.orderPerformanceBase+3);
 assert.equal(await page.evaluate(()=>globalThis.orderPerformanceMutations),0,'Identical polls must leave rendered dashboard content untouched.');
 await page.evaluate(()=>globalThis.orderPerformanceWorkspace.orders[0].products[0].quantity=5);await dashboard.getByText('5×',{exact:true}).waitFor();assert.ok(await page.evaluate(()=>globalThis.orderPerformanceMutations)>0);await page.evaluate(()=>globalThis.orderPerformanceObserver.disconnect());
 await page.evaluate(()=>globalThis.orderPerformancePage('finance'));await page.getByRole('region',{name:'Finance workspace',exact:true}).waitFor();
 const before=await page.evaluate(()=>{globalThis.orderPerformanceVisible(false);return globalThis.orderListCalls;});await page.waitForTimeout(350);assert.equal(await page.evaluate(()=>globalThis.orderListCalls),before,'Hidden reports must not continue querying the workspace.');
 await page.evaluate(()=>globalThis.orderPerformanceVisible(true));await page.waitForFunction(before=>globalThis.orderListCalls>before,before);
 // Slow initial reads and later polls share one pending guard and one status request.
 await page.evaluate(()=>{globalThis.orderListCalls=0;globalThis.orderStatusCalls=0;globalThis.orderListPeak=0;globalThis.orderListDelay=350;globalThis.orderPerformancePage('orders');});
 const orders=page.getByRole('region',{name:'Orders workspace',exact:true});await orders.getByText('Synthetic performance product',{exact:true}).waitFor();
 await page.waitForFunction(()=>globalThis.orderListCalls>=3);
 assert.deepEqual(await page.evaluate(()=>({peak:globalThis.orderListPeak,balanced:globalThis.orderListCalls===globalThis.orderStatusCalls})),{peak:1,balanced:true},'Orders polling must not overlap a slow initial read or request scan status twice per refresh.');
 await page.evaluate(() => { globalThis.orderPerformanceWorkspace.settings.accountIds = ['fixture']; });
 await orders.getByRole('button', { name: 'Set up scanning', exact: true }).waitFor({ state: 'hidden' });
 const table = orders.getByRole('table', { name: 'Orders', exact: true });
 const idleTop = (await table.boundingBox()).y;
 const header = orders.locator('.ord-header');
 await page.evaluate(() => {
   Object.assign(globalThis.orderPerformanceProgress, {
     running: true,
     accountEmail: 'fixture@example.invalid',
     checked: 7,
     errors: [{ accountId: 'fixture', message: 'Synthetic inbox scan issue' }]
   });
 });
 await header.getByRole('button', { name: 'Stop scan', exact: true }).waitFor();
 await header.getByText('7 messages checked', { exact: true }).waitFor();
 await header.getByText('Scanning orders', { exact: true }).waitFor();
 assert.equal(await orders.getByText(/fixture@example\.invalid|Synthetic inbox scan issue/).count(), 0);
 assert.equal((await table.boundingBox()).y, idleTop, 'Scan activity does not push the order table down.');
 await page.evaluate(() => { globalThis.orderPerformanceProgress.running = false; });
 await orders.getByText('Scan finished with 1 issue', { exact: true }).waitFor();
 const issue = orders.getByText('Inbox: Synthetic inbox scan issue', { exact: true });
 assert.equal(await issue.isVisible(), false);
 await orders.getByText('Scan finished with 1 issue', { exact: true }).click();
 await issue.waitFor();
 await page.evaluate(() => {
   globalThis.orderPerformanceProgress.errors = [];
   globalThis.orderPerformanceWorkspace.tracking = { running: true, scraper: { state: 'preparing' } };
 });
 await header.getByText('Preparing tracking', { exact: true }).waitFor();
 assert.equal(await header.getByRole('button', { name: 'Stop scan', exact: true }).isVisible(), true);
 assert.deepEqual(errors, []);
 console.log('PASS: stable report polling, responsive Orders polling, compact scan and delivery progress, and expandable scan issues.');
}finally{await browser?.close();await server.close();}
