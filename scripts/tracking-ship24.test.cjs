const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createShip24Client, clientId, parseResults } = require('../desktop/tracking-ship24.cjs');
const { createOrders } = require('../desktop/orders.cjs');
const { parseOrderMessage, buildOrder, PARSER_VERSION } = require('../desktop/order-parser.cjs');

const key = 'apik_private_fixture_12345678', tracking = '9400115901047177598206';
function server() {
  const trackers = new Map(), calls = []; let status = 'in_transit', failure, pending = false, uncertain = false;
  const fetch = async (raw, options) => {
    const url = new URL(raw); calls.push({ url, options });
    assert.equal(url.origin, 'https://api.ship24.com'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    if (url.search === '?limit=1') return Response.json({ data: { trackers: [] } });
    if (failure && (!failure.onlyPost || options.method === 'POST')) return Response.json({ errors: [{ code: failure.code, message: 'Untrusted server text ' + key }] }, { status: failure.status, headers: { 'retry-after': '120' } });
    if (options.method === 'POST') {
      const body = JSON.parse(options.body); assert.deepEqual(Object.keys(body).sort(), ['clientTrackerId', 'courierCode', 'settings', 'trackingNumber']);
      const tracker = { ...body, trackerId: 'tracker_' + trackers.size };
      trackers.set(body.clientTrackerId, tracker);
      if (uncertain) { uncertain = false; throw new Error('Connection lost after server accepted registration'); }
      return Response.json({ data: { tracker } }, { status: 201 });
    }
    const id = decodeURIComponent(url.pathname.split('/').at(-2));
    const tracker = [...trackers.values()].find(t => t.trackerId === id || t.clientTrackerId === id);
    if (!tracker) return Response.json({ errors: [{ code: 'tracker_not_found' }] }, { status: 404 });
    return Response.json({ data: { trackings: [{ tracker, shipment: { statusMilestone: pending ? 'pending' : status,
      delivery: { courierEstimatedDeliveryDate: { to: '2026-11-16T18:00:00-05:00' } } },
      events: [{ trackingNumber: tracker.trackingNumber, statusMilestone: status, status: 'Current shipment update', occurrenceDatetime: '2026-11-12T10:00:00', order: 2 }] }] } });
  };
  return { fetch, trackers, calls, setStatus: value => { status = value; }, setFailure: value => { failure = value; }, setPending: value => { pending = value; }, uncertain: () => { uncertain = true; } };
}
function fixture(service = server(), saved) {
  const event = parseOrderMessage({ id: 'receipt', accountId: 'a', from: 'orders@target.com', to: ['buyer@example.test'], receivedAt: '2026-11-11T12:00:00Z', subject: 'Order confirmation', body: 'Order number: 123456\nOrder total: USD 129.99\nProduct: Example box Qty: 2' });
  const order = buildOrder([event]);
  order.manualDetails = { packages: [{ carrier: 'USPS', tracking }, { carrier: 'UPS', tracking: '1Z999AA10123456784' }], revision: 'initial' };
  let data = saved || { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [order] };
  let time = Date.parse('2026-11-11T14:00:00Z');
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(data), writeEncrypted: async (_path, value) => { data = structuredClone(value); },
    listAccounts: async () => [], scanPage: async () => ({ messages: [] }), now: () => time, trackingFetch: service.fetch });
  return { api, service, data: () => structuredClone(data), advance: (amount = 31 * 60_000) => { time += amount; },
    connect: () => api.ordersConfigureTracking({ provider: 'ship24', automatic: false, apiKey: key }) };
}

test('Ship24 registration sends only saved tracking, carrier and stable identity; key stays private', async () => {
  const h = fixture(); const connected = await h.connect();
  assert.equal(connected.tracking.connected, true); assert.equal(connected.tracking.hasKey, true);
  assert.equal(JSON.stringify(connected).includes(key), false); assert.equal(h.service.trackers.size, 0, 'Checking the key consumes no shipment slot');
  const result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'in_transit');
  assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-16');
  assert.equal(result.tracking.used, 2); assert.equal(result.tracking.running, false);
  assert.equal(JSON.stringify(result).includes(key), false);
  assert.equal(h.data().ship24.apiKey, key, 'Key is in encrypted storage only');
  assert.equal(h.service.trackers.get(clientId('USPS', tracking)).courierCode[0], 'us-post');
  h.api.closeOrders();
});

test('refreshes and restarts reuse registered shipments without consuming new slots', async () => {
  const h = fixture(); await h.connect(); await h.api.ordersRefreshTracking();
  h.advance(); await h.api.ordersRefreshTracking();
  const restored = fixture(h.service, h.data()); h.api.closeOrders();
  restored.advance(); await restored.api.ordersRefreshTracking();
  assert.equal(h.service.calls.filter(c => c.options.method === 'POST').length, 2);
  assert.equal((await restored.api.ordersList()).tracking.used, 2); restored.api.closeOrders();
});

test('an uncertain registration is recovered by stable client ID after restart', async () => {
  const h = fixture(); await h.connect(); h.service.uncertain();
  const first = await h.api.ordersRefreshTracking(); assert.match(first.orders[0].packages[0].error, /reach Ship24/);
  const restored = fixture(h.service, h.data()); h.api.closeOrders(); restored.advance();
  const result = await restored.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'in_transit');
  assert.equal(h.service.calls.filter(c => c.options.method === 'POST').length, 2);
  assert.equal(result.tracking.used, 2); restored.api.closeOrders();
});

test('local safety limit prevents the eleventh new registration, but existing shipments can refresh', async () => {
  const h = fixture(); await h.connect(); await h.api.ordersRefreshTracking();
  const value = h.data(); value.trackingUsage['2026-11'] = 10;
  value.orders[0].manualDetails.packages.push({ carrier: 'FedEx', tracking: '532981649667' });
  const restored = fixture(h.service, value); h.api.closeOrders(); restored.advance();
  const result = await restored.api.ordersRefreshTracking();
  assert.equal(h.service.trackers.size, 2); assert.match(result.orders[0].packages[2].error, /10 new shipments/);
  assert.equal(result.orders[0].packages[0].status, 'in_transit'); restored.api.closeOrders();
});

test('pending collection and outages retain prior carrier status and manual edits', async () => {
  const h = fixture(); await h.connect(); await h.api.ordersRefreshTracking(); h.advance(); h.service.setPending(true);
  let result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'in_transit'); assert.equal(result.orders[0].packages[0].pending, true);
  assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-16');
  h.service.setPending(false); h.service.setFailure({ status: 503 }); h.advance(); result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'in_transit'); assert.match(result.orders[0].packages[0].error, /could not complete/);
  assert.equal(JSON.stringify(result).includes(key), false); h.api.closeOrders();
});

test('provider quota stops new registrations but still permits reads of registered shipments', async () => {
  const h = fixture(); await h.connect(); await h.api.ordersRefreshTracking();
  const value = h.data(); value.orders[0].manualDetails.packages.push({ carrier: 'FedEx', tracking: '532981649667' });
  const restored = fixture(h.service, value); h.api.closeOrders(); restored.advance();
  h.service.setFailure({ status: 402, code: 'quota_limit_reached', onlyPost: true });
  const before = h.service.calls.filter(call => call.options.method === 'POST').length;
  const result = await restored.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].status, 'in_transit');
  assert.match(result.orders[0].packages[2].error, /quota/); assert.match(result.tracking.error, /quota/);
  assert.equal(h.service.calls.filter(call => call.options.method === 'POST').length - before, 1);
  assert.equal(result.tracking.used, 2, 'Provider quota rejection refunds the local safety slot instead of burning it');
  assert.equal(JSON.stringify(result).includes(key), false); restored.api.closeOrders();
});

test('invalid keys and missing API plans stop a batch without leaking upstream error text and refund local safety quota', async () => {
  for (const failure of [{ status: 401 }, { status: 403, code: 'no_active_subscription' }]) {
    const h = fixture(); await h.connect(); h.service.setFailure(failure);
    const before = h.service.calls.length; const result = await h.api.ordersRefreshTracking();
    assert.equal(h.service.calls.length - before, 1); assert.equal(JSON.stringify(result).includes(key), false);
    assert.equal(result.orders[0].packages.every(p => !!p.error), true);
    assert.equal(result.tracking.used, 0); h.api.closeOrders();
  }
  // When GET returns 404 and POST fails deterministically (e.g. 401 on POST), local safety quota is rolled back:
  const h = fixture(); await h.connect(); h.service.setFailure({ status: 401, onlyPost: true });
  const result = await h.api.ordersRefreshTracking();
  assert.equal(result.tracking.used, 0, 'Deterministic POST failure refunds the local safety quota reservation');
  assert.equal(h.data().ship24.trackers?.['USPS:' + tracking], undefined);
  h.api.closeOrders();
});

test('rate limits persist a pause across restart without retry storms', async () => {
  const h = fixture(); await h.connect(); h.service.setFailure({ status: 429 });
  await h.api.ordersRefreshTracking(); const before = h.service.calls.length;
  const restored = fixture(h.service, h.data()); h.api.closeOrders();
  await assert.rejects(restored.api.ordersRefreshTracking(), /pause/);
  assert.equal(h.service.calls.length, before); restored.api.closeOrders();
});

test('background checks return immediately and cancellation prevents late writes', async () => {
  const service = server(); const h = fixture(service); await h.connect();
  let finish, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const original = service.fetch;
  const waiting = fixture({ ...service, fetch: async (url, options) => { if (String(url).includes('/results')) { entered(); await new Promise(resolve => { finish = resolve; }); } return original(url, options); } }, h.data());
  h.api.closeOrders();
  const result = await waiting.api.ordersRefreshTracking({ background: true }); assert.equal(result.tracking.running, true);
  await started; await waiting.api.ordersCancelTracking(); finish();
  for (let i = 0; i < 20 && (await waiting.api.ordersList()).tracking.running; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(waiting.data().orders[0].trackingUpdates, undefined); assert.equal(service.trackers.size, 0);
  waiting.api.closeOrders();
});

test('manual status and date win, all packages must deliver, and completed shipments stop refreshing', async () => {
  const h = fixture(); await h.connect();
  const order = (await h.api.ordersList()).orders[0];
  await h.api.ordersEditDetails({ id: order.id, fingerprint: order.fingerprint, expectedRevision: 'initial', details: { packages: [
    { carrier: 'USPS', tracking, status: 'in_transit', expectedDelivery: '2026-11-20' }, order.manualDetails.packages[1]] } });
  h.service.setStatus('delivered'); let result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].status, 'shipped'); assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-20');
  assert.equal(result.orders[0].packages[0].status, 'in_transit');
  const before = h.service.calls.length; h.advance(); await h.api.ordersRefreshTracking();
  assert.equal(h.service.calls.length, before, 'Delivered carrier shipments stop even when a manual status is retained'); h.api.closeOrders();
});

test('disconnect removes the key without deleting shipment history or resetting the safety count', async () => {
  const h = fixture(); await h.connect(); await h.api.ordersRefreshTracking();
  const result = await h.api.ordersConfigureTracking({ automatic: false, disconnect: true });
  assert.equal(result.tracking.hasKey, false); assert.equal(h.data().ship24, undefined);
  assert.equal(result.tracking.used, 2); assert.equal(result.orders[0].packages[0].status, 'in_transit'); h.api.closeOrders();
});

test('result identity is checked and unknown statuses cannot fabricate delivered orders', () => {
  const input = { tracking, expectedId: 'test-id', byClientId: false };
  const body = { data: { trackings: [{ tracker: { trackerId: 'test-id', trackingNumber: tracking }, shipment: { statusMilestone: 'future_unknown_status' }, events: [] }] } };
  assert.throws(() => parseResults(body, input), /does not recognize/);
  body.data.trackings[0].tracker.trackingNumber = '9400115901047177599999';
  assert.throws(() => parseResults(body, input), /different shipment/);
  body.data.trackings.push(body.data.trackings[0]); assert.throws(() => parseResults(body, input), /one verified shipment/);
});

test('courier date keeps its calendar day and invalid calendar values are ignored', () => {
  const body = { data: { trackings: [{ tracker: { trackerId: 'test-id', trackingNumber: tracking }, shipment: { statusMilestone: 'out_for_delivery', delivery: { courierEstimatedDeliveryDate: { to: '2027-01-01T00:30:00+14:00' } } }, events: [] }] } };
  const input = { tracking, expectedId: 'test-id', byClientId: false };
  assert.equal(parseResults(body, input).expectedDelivery, '2027-01-01');
  body.data.trackings[0].shipment.delivery.courierEstimatedDeliveryDate.to = '2026-02-30T18:00:00';
  assert.equal(parseResults(body, input).expectedDelivery, undefined);
});

test('old or undated delivery history cannot mark a newer order delivered', () => {
  const body = { data: { trackings: [{ tracker: { trackerId: 'test-id', trackingNumber: tracking }, shipment: { statusMilestone: 'delivered' },
    events: [{ trackingNumber: tracking, statusMilestone: 'delivered', occurrenceDatetime: '2025-10-01T12:00:00' }] }] } };
  const input = { tracking, expectedId: 'test-id', byClientId: false, notBefore: '2026-11-11T12:00:00Z' };
  assert.throws(() => parseResults(body, input), /older shipment/);
  body.data.trackings[0].events = []; assert.throws(() => parseResults(body, input), /older shipment/);
  body.data.trackings[0] = null; assert.throws(() => parseResults(body, input), /one verified shipment/);
});

test('key validation, redirects, oversized and malformed responses fail safely', async () => {
  let calls = 0; const client = createShip24Client({ fetch: async () => { calls++; return new Response('bad', { headers: { 'content-length': '3000000' } }); } });
  await assert.rejects(client.verify('short'), /valid Ship24/); assert.equal(calls, 0);
  await assert.rejects(client.verify(key), /unreadable/);
  const malformed = createShip24Client({ fetch: async () => new Response('not json') }); await assert.rejects(malformed.verify(key), /unreadable/);
});
