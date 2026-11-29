const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createUSPSClient,parseShipment}=require('../desktop/tracking-usps.cjs');
const {createOrders}=require('../desktop/orders.cjs');
const {parseOrderMessage,buildOrder,PARSER_VERSION}=require('../desktop/order-parser.cjs');
const credentials={apiKey:'usps_key_fixture_1234567890',secretKey:'usps_secret_fixture_1234567890'};
const tracking='9400115901047177598206', token='private_usps_token_fixture_12345678';
function shipment(number,category='In Transit',status='In Transit to Next Facility') {
  return {trackingNumber:number,statusCategory:category,status,accessControl:'FREE',
    deliveryDateExpectation:{expectedDeliveryDate:'2026-11-16'},
    trackingEvents:[{eventTimestamp:'2026-11-12T13:00:00-05:00',eventType:category==='Delivered'?'Delivered, In/At Mailbox':status}],
    recipientName:'Private recipient',destinationZIPCode:'12345'};
}
function service() {
  const calls=[]; let category='In Transit',status='In Transit to Next Facility',failure,reply,scope='tracking prices',unauthorized=0,authFailure=false;
  const fetch=async(url,request)=>{
    calls.push({url,request}); assert.equal(new URL(url).origin,'https://apis.usps.com'); assert.equal(request.redirect,'error'); assert.equal(request.method,'POST');
    const body=JSON.parse(request.body);
    if(url.endsWith('/oauth2/v3/token')){
      assert.deepEqual(body,{grant_type:'client_credentials',client_id:credentials.apiKey,client_secret:credentials.secretKey});
      if(authFailure)return Response.json({error:'invalid_client',error_description:credentials.secretKey},{status:401});
      return Response.json({access_token:token,token_type:'Bearer',expires_in:28800,scope});
    }
    assert.equal(url,'https://apis.usps.com/tracking/v3r2/tracking'); assert.equal(request.headers.Authorization,'Bearer '+token);
    assert.ok(body.length<=35); body.forEach(item=>assert.deepEqual(Object.keys(item),['trackingNumber']));
    if(unauthorized-->0)return Response.json({error:{message:credentials.secretKey}},{status:401});
    if(failure)return Response.json({error:{message:credentials.secretKey}},{status:failure,headers:{'retry-after':'120'}});
    return Response.json(reply||body.map(item=>shipment(item.trackingNumber,category,status)));
  };
  return {fetch,calls,status:(cat,label)=>{category=cat;status=label;},failure:value=>{failure=value;},reply:value=>{reply=value;},scope:value=>{scope=value;},unauthorized:value=>{unauthorized=value;},authFailure:()=>{authFailure=true;}};
}
function fixture(options={}) {
  const server=options.server||service(); let time=Date.parse('2026-11-12T15:00:00Z');
  const event=parseOrderMessage({id:'receipt',accountId:'a',from:'orders@target.com',to:['buyer@example.test'],receivedAt:'2026-11-11T12:00:00Z',subject:'Order confirmation',body:'Order number: 123456\nOrder total: USD 129.99\nProduct: Example box Qty: 2'});
  const order=buildOrder([event]); order.manualDetails={revision:'initial',packages:[{carrier:'USPS',tracking},{carrier:'USPS',tracking:'9400115901047177598207'},{carrier:'FedEx',tracking:'123456789012'}]};
  let data=options.data||{version:1,parserVersion:PARSER_VERSION,settings:{accountIds:[],days:30,automatic:false},checkpoints:{},orders:[order]};
  const api=createOrders({path:'fixture',readEncrypted:async()=>structuredClone(data),writeEncrypted:async(_path,value)=>{data=structuredClone(value);},listAccounts:async()=>[],scanPage:async()=>({messages:[]}),now:()=>time,trackingFetch:server.fetch,intervalMs:20});
  return {api,server,data:()=>structuredClone(data),advance:(delta=31*60_000)=>{time+=delta;},connect:(automatic=false)=>api.ordersConfigureTracking({provider:'usps',automatic,usps:credentials})};
}

test('USPS credentials are paired, verified, encrypted and never returned to the renderer',async()=>{
  const h=fixture(); const result=await h.connect(); assert.equal(result.tracking.connected,true); assert.equal(result.tracking.usps.connected,true);
  assert.deepEqual(h.data().usps,credentials); assert.equal(JSON.stringify(result).includes(credentials.apiKey),false); assert.equal(JSON.stringify(result).includes(credentials.secretKey),false);
  assert.equal(h.server.calls.length,1,'Connecting only requests a token; no shipment or paid subscription is created');
  await assert.rejects(h.api.ordersConfigureTracking({provider:'usps',automatic:false,usps:{apiKey:credentials.apiKey}}),/both/);h.api.closeOrders();
});
test('rejected credentials and missing tracking scope cannot be marked connected or expose upstream secrets',async()=>{
  for(const cause of ['auth','scope']){const h=fixture(); if(cause==='auth')h.server.authFailure(); else h.server.scope('addresses prices');
    await assert.rejects(h.connect(),error=>!error.message.includes(credentials.secretKey)&&/USPS/.test(error.message));
    assert.equal(h.data().usps,undefined); assert.equal(h.server.calls.length,1);h.api.closeOrders();}
});
test('USPS batches 35 numbers, deduplicates shared packages and does not consume Ship24 slots',async()=>{
  const original=fixture(),data=original.data();original.api.closeOrders();
  data.orders[0].manualDetails.packages=Array.from({length:72},(_,i)=>({carrier:'USPS',tracking:String(940011590100000000n+BigInt(i))}));
  data.orders.push({...structuredClone(data.orders[0]),id:'second-order'});data.trackingUsage={'2026-11':10};
  const h=fixture({data});await h.connect();const result=await h.api.ordersRefreshTracking();
  assert.deepEqual(h.server.calls.filter(c=>c.url.endsWith('/tracking')).map(c=>JSON.parse(c.request.body).length),[35,35,2]);
  assert.ok(result.orders.every(order=>order.packages.every(p=>p.status==='in_transit')));assert.equal(result.tracking.used,10);
  assert.equal(JSON.stringify(result).includes('Private recipient'),false);h.api.closeOrders();
});
test('tracking reads only USPS packages and keeps manual dates/statuses and prior results during failures',async()=>{
  const original=fixture(),data=original.data();original.api.closeOrders();data.orders[0].manualDetails.packages[0].expectedDelivery='2026-11-18';data.orders[0].manualDetails.packages[1].status='shipped';
  const h=fixture({data});await h.connect();h.server.status('Out for Delivery','Out for Delivery');let result=await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status,'out_for_delivery');assert.equal(result.orders[0].packages[0].expectedDelivery,'2026-11-18');
  assert.equal(result.orders[0].packages[1].status,'shipped');assert.equal(result.orders[0].packages[2].lastChecked,undefined);
  h.advance();h.server.failure(503);result=await h.api.ordersRefreshTracking();assert.equal(result.orders[0].packages[0].status,'out_for_delivery');assert.equal(result.orders[0].packages[0].expectedDelivery,'2026-11-18');
  assert.equal(JSON.stringify(result).includes(credentials.secretKey),false);h.api.closeOrders();
});
test('all packages must deliver; completed shipments stop checking and disconnect keeps history',async()=>{
  const original=fixture(),data=original.data();original.api.closeOrders();data.orders[0].manualDetails.packages.pop();
  const h=fixture({data});await h.connect();h.server.status('Delivered','Delivered, In/At Mailbox');let result=await h.api.ordersRefreshTracking();assert.equal(result.orders[0].status,'delivered');
  const calls=h.server.calls.length;h.advance();await h.api.ordersRefreshTracking();assert.equal(h.server.calls.length,calls);
  result=await h.api.ordersConfigureTracking({provider:'usps',automatic:false,disconnect:true});assert.equal(result.tracking.usps.connected,false);assert.equal(h.data().usps,undefined);assert.equal(result.orders[0].status,'delivered');h.api.closeOrders();
});
test('per-shipment 207 errors cannot replace good results or fabricate delivered orders',async()=>{
  const h=fixture();await h.connect();h.server.reply([{trackingNumber:tracking,statusCode:'403',error:{message:credentials.secretKey}},shipment('9400115901047177598207')]);
  const result=await h.api.ordersRefreshTracking();assert.match(result.orders[0].packages[0].error,/authorized/);assert.equal(result.orders[0].packages[1].status,'in_transit');assert.equal(JSON.stringify(result).includes(credentials.secretKey),false);h.api.closeOrders();
});
test('rate limits and service failures pause the batch and persist across restart',async()=>{
  const h=fixture();await h.connect();h.server.failure(429);let result=await h.api.ordersRefreshTracking();assert.match(result.tracking.error,/pause/);assert.equal(h.server.calls.length,2);
  const restored=fixture({data:h.data(),server:h.server});h.api.closeOrders();await assert.rejects(restored.api.ordersRefreshTracking(),/pause/);assert.equal(h.server.calls.length,2);restored.api.closeOrders();
});
test('billed access is reported and turns automatic refreshing off without continuing the batch',async()=>{
  const h=fixture();await h.connect(true);h.server.reply([{...shipment(tracking),accessControl:'IP_AGREEMENT'}]);
  const result=await h.api.ordersRefreshTracking();assert.match(result.tracking.error,/billed/);assert.equal(result.tracking.automatic,false);assert.equal(result.orders[0].packages[0].status,undefined);
  assert.equal(h.server.calls.length,2);h.api.closeOrders();
});
test('cached tokens renew before expiry and a 401 permits one renewal only',async()=>{
  const server=service();let time=0;const client=createUSPSClient({fetch:server.fetch,now:()=>time});const run=()=>client.track({credentials,shipments:[{tracking}]});
  await run();await run();assert.equal(server.calls.filter(c=>c.url.endsWith('/token')).length,1);
  time+=28800_000;await run();assert.equal(server.calls.filter(c=>c.url.endsWith('/token')).length,2);
  server.unauthorized(1);await run();assert.equal(server.calls.filter(c=>c.url.endsWith('/token')).length,3);
  server.unauthorized(3);await assert.rejects(run(),error=>error.code==='USPS_AUTH');assert.equal(server.calls.filter(c=>c.url.endsWith('/token')).length,4);client.forget();
});
test('shipment identity, ambiguity, unknown statuses and old/undated deliveries are rejected',()=>{
  const input={tracking,notBefore:'2026-11-11T12:00:00Z'};
  assert.throws(()=>parseShipment([shipment('wrong-number')],input),error=>error.code==='USPS_IDENTITY');
  assert.throws(()=>parseShipment([shipment(tracking),shipment(tracking)],input),error=>error.code==='USPS_IDENTITY');
  assert.throws(()=>parseShipment([shipment(tracking,'UNKNOWN','UNKNOWN')],input),error=>error.code==='USPS_STATUS');
  const old=shipment(tracking,'Delivered','Delivered');old.trackingEvents[0].eventTimestamp='2025-11-11T10:00:00Z';
  assert.throws(()=>parseShipment([old],input),error=>error.code==='USPS_OLD_HISTORY');old.trackingEvents=[];
  assert.throws(()=>parseShipment([old],input),error=>error.code==='USPS_OLD_HISTORY');
  const invalid=shipment(tracking);invalid.deliveryDateExpectation.expectedDeliveryDate='2026-02-30';assert.equal(parseShipment([invalid],input).expectedDelivery,undefined);
});
test('USPS status uses current data and correctly handles label creation, pickup, transit and negative delivery language',()=>{
  for(const [category,status,expected]of [['Pre-Shipment','Shipping Label Created, USPS Awaiting Item','pre_transit'],['Accepted','USPS in possession of item','in_transit'],['Out for Delivery','Out for Delivery','out_for_delivery'],['Alert','Available for Pickup','exception'],['Delivered','Not yet delivered','exception']]){
    const value=shipment(tracking,category,status);value.trackingEvents.push({eventTimestamp:'2026-11-10T10:00:00Z',eventType:'Delivered'});
    assert.equal(parseShipment([value],{tracking}).status,expected);
  }
});
test('cancelling an in-flight request prevents late shipment writes',async()=>{
  const original=fixture();await original.connect();const data=original.data();original.api.closeOrders();
  let finish,started;const waiting=new Promise(resolve=>{started=resolve;});
  const h=fixture({data,server:{...original.server,fetch:async(url,request)=>{if(url.endsWith('/token'))return original.server.fetch(url,request);started();return new Promise(resolve=>{finish=()=>resolve(Response.json([shipment(tracking,'Delivered','Delivered')]));});}}});
  const run=h.api.ordersRefreshTracking();await waiting;h.api.ordersCancelTracking();finish();await run;assert.equal(h.data().orders[0].trackingUpdates,undefined);h.api.closeOrders();
});
test('malformed responses, oversized data and redirects fail without exposing credentials',async()=>{
  for(const response of [()=>new Response('not json'),()=>new Response('{}',{headers:{'content-length':'2000001'}}),()=>Response.json(null)]){
    const client=createUSPSClient({fetch:async()=>response()});await assert.rejects(client.verify(credentials),error=>error.code==='USPS_RESPONSE');
  }
  const client=createUSPSClient({fetch:async(_url,request)=>{assert.equal(request.redirect,'error');throw new Error(credentials.secretKey);}});
  await assert.rejects(client.verify(credentials),error=>error.code==='USPS_NETWORK'&&!error.message.includes(credentials.secretKey));
});
