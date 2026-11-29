const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFedExClient, parseShipment } = require('../desktop/tracking-fedex.cjs');
const { createOrders } = require('../desktop/orders.cjs');
const { parseOrderMessage, buildOrder, PARSER_VERSION } = require('../desktop/order-parser.cjs');

const credentials = { environment: 'production', apiKey: 'fixture_fedex_key_12345678', secretKey: 'fixture_fedex_secret_12345678' };
const token = 'private_token_fixture_12345678', tracking = '123456789012';
const resultFor = (number, code = 'IT', date = '2026-11-12T14:00:00-05:00') => ({ trackingNumber: number, trackResults: [{
  trackingNumberInfo: { trackingNumber: number }, latestStatusDetail: { code, derivedCode: code, description: 'Shipment update' },
  dateAndTimes: [{ type: 'ESTIMATED_DELIVERY', dateTime: '2026-11-14T20:00:00-08:00' }, ...(code === 'DL' ? [{ type: 'ACTUAL_DELIVERY', dateTime: date }] : [])],
  scanEvents: [{ date, eventType: code, derivedStatusCode: code }], recipientInformation: { contact: { personName: 'Private recipient' } }
}] });
const payload = (...results) => ({ output: { completeTrackResults: results } });
function service() {
  const calls = []; let code = 'IT', failure, trackUnauthorized = 0, changed;
  const fetch = async (url, request) => {
    calls.push({ url, request }); assert.equal(request.redirect, 'error');
    assert.ok(['https://apis.fedex.com', 'https://apis-sandbox.fedex.com'].includes(new URL(url).origin));
    if (url.endsWith('/oauth/token')) {
      const body = new URLSearchParams(request.body);
      assert.equal(body.get('client_id'), credentials.apiKey); assert.equal(body.get('client_secret'), credentials.secretKey);
      assert.equal(body.get('grant_type'), 'client_credentials');
      return Response.json({ access_token: token, token_type: 'bearer', expires_in: 3600 });
    }
    assert.equal(request.headers.Authorization, 'Bearer ' + token);
    if (trackUnauthorized-- > 0) return Response.json({ errors: [{ message: credentials.secretKey }] }, { status: 401 });
    if (failure) return Response.json({ errors: [{ message: credentials.secretKey }] }, { status: failure, headers: { 'retry-after': '120' } });
    const body = JSON.parse(request.body); assert.deepEqual(Object.keys(body).sort(), ['includeDetailedScans', 'trackingInfo']);
    assert.equal(body.includeDetailedScans, true); assert.ok(body.trackingInfo.length <= 30);
    return Response.json(changed || payload(...body.trackingInfo.map(p => resultFor(p.trackingNumberInfo.trackingNumber, code))));
  };
  return { fetch, calls, status: value => { code = value; }, failure: value => { failure = value; }, unauthorized: value => { trackUnauthorized = value; }, response: value => { changed = value; } };
}
function fixture(options = {}) {
  const server = options.server || service(); let time = Date.parse('2026-11-12T15:00:00Z');
  const event = parseOrderMessage({ id: 'receipt', accountId: 'a', from: 'orders@target.com', to: ['buyer@example.test'], receivedAt: '2026-11-11T12:00:00Z',
    subject: 'Order confirmation', body: 'Order number: 123456\nOrder total: USD 129.99\nProduct: Example box Qty: 2' });
  const order = buildOrder([event]);
  order.manualDetails = { revision: 'initial', packages: [{ carrier: 'FedEx', tracking }, { carrier: 'FedEx', tracking: '123456789013' }, { carrier: 'USPS', tracking: '9400115901047177598206' }] };
  let data = options.data || { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [order] };
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(data), writeEncrypted: async (_path, value) => { data = structuredClone(value); },
    listAccounts: async () => [], scanPage: async () => ({ messages: [] }), now: () => time, trackingFetch: server.fetch, intervalMs: 20 });
  return { api, server, data: () => structuredClone(data), advance: (delta = 31 * 60_000) => { time += delta; },
    connect: (environment = 'production', automatic = false) => api.ordersConfigureTracking({ provider: 'fedex', automatic, fedex: { ...credentials, environment } }) };
}

test('FedEx keys are private, paired with an environment and stored only in encrypted workspace data', async () => {
  const h = fixture(); const result = await h.connect();
  assert.equal(result.tracking.connected, true); assert.deepEqual(result.tracking.fedex, { connected: true, environment: 'production' });
  assert.equal(JSON.stringify(result).includes(credentials.apiKey), false); assert.equal(JSON.stringify(result).includes(credentials.secretKey), false);
  assert.deepEqual(h.data().fedex, { ...credentials });
  await assert.rejects(h.api.ordersConfigureTracking({ provider: 'fedex', automatic: false, fedex: { apiKey: credentials.apiKey } }), /both/);
  await assert.rejects(h.api.ordersConfigureTracking({ provider: 'fedex', automatic: false, fedex: { environment: 'sandbox' } }), /matching/);
  h.api.closeOrders();
});

test('sandbox authenticates only against the test endpoint and cannot write to real orders', async () => {
  const h = fixture(); await h.connect('sandbox'); const before = h.data();
  assert.ok(h.server.calls.every(call => call.url.startsWith('https://apis-sandbox.fedex.com/')));
  await assert.rejects(h.api.ordersRefreshTracking(), /test mode/i);
  assert.deepEqual(h.data(), before); assert.equal(h.server.calls.length, 1);
  await assert.rejects(h.connect('sandbox', true), /Test mode/); h.api.closeOrders();
});

test('direct tracking batches 30 packages, deduplicates shared numbers and has no Ship24 shipment cap', async () => {
  const h = fixture(), value = h.data(); h.api.closeOrders();
  value.orders[0].manualDetails.packages = Array.from({ length: 65 }, (_, i) => ({ carrier: 'FedEx', tracking: String(123456789000 + i) }));
  value.orders.push({ ...structuredClone(value.orders[0]), id: 'second-order' });
  value.trackingUsage = { '2026-11': 10 };
  const restored = fixture({ data: value }); await restored.connect(); const result = await restored.api.ordersRefreshTracking();
  const calls = restored.server.calls.filter(call => call.url.endsWith('/trackingnumbers'));
  assert.deepEqual(calls.map(call => JSON.parse(call.request.body).trackingInfo.length), [30, 30, 5]);
  assert.ok(result.orders.every(order => order.packages.every(p => p.status === 'in_transit')));
  assert.equal(result.tracking.used, 10); assert.equal(JSON.stringify(result).includes('Private recipient'), false);
  assert.equal(restored.server.calls.filter(call => call.url.endsWith('/oauth/token')).length, 1); restored.api.closeOrders();
});

test('only FedEx shipments are requested; failures keep prior status and ETA; manual choices win', async () => {
  const h = fixture(); const value = h.data(); h.api.closeOrders();
  value.orders[0].manualDetails.packages[0].expectedDelivery = '2026-11-17';
  value.orders[0].manualDetails.packages[1].status = 'shipped';
  const restored = fixture({ data: value }); await restored.connect(); restored.server.status('OD');
  let result = await restored.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'out_for_delivery'); assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-17');
  assert.equal(result.orders[0].packages[1].status, 'shipped'); assert.equal(result.orders[0].packages[2].lastChecked, undefined);
  restored.advance(); restored.server.failure(503); result = await restored.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'out_for_delivery'); assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-17');
  assert.match(result.tracking.error, /FedEx/); assert.equal(JSON.stringify(result).includes(credentials.secretKey), false); restored.api.closeOrders();
});

test('all packages must deliver; delivered shipments stop refreshing; disconnect keeps history', async () => {
  const h = fixture(), value = h.data(); h.api.closeOrders(); value.orders[0].manualDetails.packages.pop();
  const restored = fixture({ data: value }); await restored.connect(); restored.server.status('DL');
  let result = await restored.api.ordersRefreshTracking(); assert.equal(result.orders[0].status, 'delivered');
  const requests = restored.server.calls.length; restored.advance(); await restored.api.ordersRefreshTracking(); assert.equal(restored.server.calls.length, requests);
  result = await restored.api.ordersConfigureTracking({ automatic: false, provider: 'fedex', disconnect: true });
  assert.equal(restored.data().fedex, undefined); assert.equal(result.orders[0].packages[0].status, 'delivered'); restored.api.closeOrders();
});

test('FedEx rate limits pause the remaining batch and persist across restarts', async () => {
  const h = fixture(); await h.connect(); h.server.failure(429);
  const result = await h.api.ordersRefreshTracking(); assert.match(result.tracking.error, /pause/);
  assert.equal(h.server.calls.filter(c => c.url.endsWith('/trackingnumbers')).length, 1);
  const restored = fixture({ server: h.server, data: h.data() }); h.api.closeOrders();
  await assert.rejects(restored.api.ordersRefreshTracking(), /pause/); assert.equal(h.server.calls.length, 2); restored.api.closeOrders();
});

test('authorization tokens are cached, renewed before expiry, and a 401 gets just one renewal', async () => {
  let time = 0; const server = service(), client = createFedExClient({ fetch: server.fetch, now: () => time });
  const run = () => client.track({ credentials, shipments: [{ tracking }] });
  await run(); await run(); assert.equal(server.calls.filter(c => c.url.endsWith('/oauth/token')).length, 1);
  time += 3600_000; await run(); assert.equal(server.calls.filter(c => c.url.endsWith('/oauth/token')).length, 2);
  server.unauthorized(1); await run(); assert.equal(server.calls.filter(c => c.url.endsWith('/oauth/token')).length, 3);
  server.unauthorized(5); await assert.rejects(run(), error => error.code === 'FEDEX_AUTH');
  assert.equal(server.calls.filter(c => c.url.endsWith('/oauth/token')).length, 4); client.forget();
});

test('each shipment is matched by tracking number, unknown status and reused delivered history are rejected', () => {
  const input = { tracking, notBefore: '2026-11-11T12:00:00Z' };
  assert.equal(parseShipment(payload(resultFor(tracking, 'OD')), input).status, 'out_for_delivery');
  assert.equal(parseShipment(payload(resultFor(tracking, 'SE')), input).status, 'exception');
  assert.equal(parseShipment(payload(resultFor(tracking, 'OC')), input).status, 'pre_transit');
  assert.throws(() => parseShipment(payload(resultFor('111111111111')), input), error => error.code === 'FEDEX_IDENTITY');
  assert.throws(() => parseShipment(payload(resultFor(tracking), resultFor(tracking)), input), error => error.code === 'FEDEX_IDENTITY');
  assert.throws(() => parseShipment(payload(resultFor(tracking, 'UNKNOWN')), input), error => error.code === 'FEDEX_STATUS');
  assert.throws(() => parseShipment(payload(resultFor(tracking, 'DL', '2025-11-01T12:00:00Z')), input), error => error.code === 'FEDEX_OLD_HISTORY');
  const undated = resultFor(tracking, 'DL'); undated.trackResults[0].dateAndTimes = []; undated.trackResults[0].scanEvents = [];
  assert.throws(() => parseShipment(payload(undated), input), error => error.code === 'FEDEX_OLD_HISTORY');
  const badDate = resultFor(tracking); badDate.trackResults[0].dateAndTimes[0].dateTime = '2026-02-30T18:00:00Z';
  assert.equal(parseShipment(payload(badDate), input).expectedDelivery, undefined);
});

test('unknown, secured and failed individual responses cannot fabricate delivered orders or expose error text', () => {
  const secured = resultFor(tracking); secured.trackResults[0].error = { code: 'TRACKING.AUTHENTICATEDDELIVERY.ERROR', message: credentials.secretKey };
  assert.throws(() => parseShipment(payload(secured), { tracking }), error => error.code === 'FEDEX_SECURED' && !error.message.includes(credentials.secretKey));
  const failed = resultFor(tracking, 'DL'); failed.trackResults[0].error = { code: 'TRACKING.DATA.NOTFOUND' };
  assert.throws(() => parseShipment(payload(failed), { tracking }), error => error.code === 'FEDEX_NOT_FOUND');
});

test('canceling an in-flight FedEx request prevents late writes', async () => {
  const h = fixture(); await h.connect(); const value = h.data(); h.api.closeOrders();
  let finish, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const restored = fixture({ data: value, server: { ...h.server, fetch: async (url, request) => {
    if (url.endsWith('/oauth/token')) return h.server.fetch(url, request);
    started(); return new Promise(resolve => { finish = () => resolve(Response.json(payload(resultFor(tracking, 'DL'), resultFor('123456789013', 'DL')))); });
  } } });
  const pending = restored.api.ordersRefreshTracking(); await waiting; restored.api.ordersCancelTracking(); finish();
  await pending; assert.equal(restored.data().orders[0].trackingUpdates, undefined); restored.api.closeOrders();
});

test('invalid individual numbers cannot block good numbers in a batch', async () => {
  const h = fixture(), value = h.data(); h.api.closeOrders(); value.orders[0].manualDetails.packages.unshift({ carrier: 'FedEx', tracking: 'INVALID99999' });
  const restored = fixture({ data: value }); await restored.connect(); const result = await restored.api.ordersRefreshTracking();
  assert.match(result.orders[0].packages[0].error, /numeric/); assert.equal(result.orders[0].packages[1].status, 'in_transit'); restored.api.closeOrders();
});

test('live mode refuses virtualized sample results; credentials, malformed responses and redirects fail safely', async () => {
  const server = service(); server.response({ ...payload(resultFor(tracking)), output: { ...payload(resultFor(tracking)).output, alerts: [{code:'VIRTUAL.RESPONSE'}] } });
  const client = createFedExClient({fetch: server.fetch});
  await assert.rejects(client.track({credentials,shipments:[{tracking}]}), error=>error.code === 'FEDEX_TEST_DATA');
  for (const response of [() => new Response('not json'), () => new Response('{}', {headers:{'content-length':'2000001'}})]) {
    const unsafe = createFedExClient({fetch:async()=>response()}); await assert.rejects(unsafe.verify(credentials), error=>error.code === 'FEDEX_RESPONSE');
  }
  const redirected = createFedExClient({fetch:async(_url, request)=>{assert.equal(request.redirect,'error');throw new Error(credentials.secretKey);}});
  await assert.rejects(redirected.verify(credentials), error=>error.code === 'FEDEX_NETWORK' && !error.message.includes(credentials.secretKey));
  await assert.rejects(client.verify({...credentials,environment:'https://other.example'}), error=>error.code === 'FEDEX_KEY');
});
