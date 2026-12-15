const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { createScrapedTrackingReader, normalizeResult, trackingInput, ScraperError } = require('../desktop/tracking-scraper.cjs');
const { createOrders } = require('../desktop/orders.cjs');
const { parseOrderMessage, buildOrder, PARSER_VERSION } = require('../desktop/order-parser.cjs');
const number = '9400115901047177598206', date = Date.parse('2026-11-12T17:00:00Z');
const payload = (status = 'in_transit') => ({ tracking: number, stage: status, latestEvent: status,
  expectedDelivery: '2026-11-16', lastUpdate: '2026-11-12T09:56:00-05:00', events: [{ stage: status, time: '2026-11-12T09:56:00-05:00' }] });
function fixture(options = {}) {
  let now = date, calls = 0, prepared = 0;
  const read = options.read || Object.assign(async () => { calls++; return { status: 'out_for_delivery', latestEvent: 'Out for delivery', expectedDelivery: '2026-11-16' }; },
    { prepare: async () => { prepared++; }, status: () => ({ available: true, state: 'ready', carriers: ['USPS', 'UPS', 'FedEx'] }) });
  const event = parseOrderMessage({ id: 'receipt', accountId: 'a', from: 'orders@target.com', to: ['buyer@example.test'],
    receivedAt: '2026-11-10T12:00:00Z', subject: 'Order confirmation', body: 'Order number: 123456\nOrder total: USD 129.99\nProduct: Example box Qty: 2' });
  const order = buildOrder([event]); order.manualDetails = { packages: [{ carrier: 'USPS', tracking: number }] };
  let data = options.data || { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [order] };
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(data), writeEncrypted: async (_, value) => { data = structuredClone(value); },
    listAccounts: async () => [], scanPage: async () => ({ messages: [] }), readScrapedTracking: read, now: () => now });
  return { api, data: () => structuredClone(data), calls: () => calls, prepared: () => prepared, advance: ms => { now += ms; } };
}
test('free tracking uses only saved parcel data, deduplicates and never requires carrier credentials', async () => {
  const original = fixture(), data = original.data(); original.api.closeOrders();
  data.orders.push({ ...structuredClone(data.orders[0]), id: 'second' });
  const seen = [];
  const read = Object.assign(async input => { seen.push(input); return { status: 'in_transit', latestEvent: 'Arrived', expectedDelivery: '2026-11-16' }; }, { prepare: async () => {} });
  const h = fixture({ data, read }); const before = await h.api.ordersList(); assert.equal(before.tracking.provider, 'scraper');
  const result = await h.api.ordersRefreshTracking(); assert.equal(seen.length, 1);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['carrier', 'notBefore', 'signal', 'tracking']);
  assert.equal(result.orders[0].packages[0].status, 'in_transit'); assert.equal(result.orders[1].packages[0].status, 'in_transit');
  assert.equal(result.tracking.used, 0); h.api.closeOrders();
});
test('startup opt-in is respected and preparation does not run when no eligible shipments exist', async () => {
  const h = fixture(); await h.api.ordersRefreshTracking({ automatic: true }); assert.equal(h.calls(), 0); assert.equal(h.prepared(), 0);
  await h.api.ordersConfigureTracking({ provider: 'scraper', automatic: true }); await h.api.ordersRefreshTracking({ automatic: true });
  assert.equal(h.calls(), 1); assert.equal(h.prepared(), 1); h.api.closeOrders();
  const original = fixture(), data = original.data(); original.api.closeOrders(); data.orders[0].manualDetails.shippingStatus = 'delivered';
  const delivered = fixture({ data }); await delivered.api.ordersRefreshTracking(); assert.equal(delivered.prepared(), 0); delivered.api.closeOrders();
});
test('successful checks respect 30 minutes and failed checks respect an hour across restarts', async () => {
  const h = fixture(); await h.api.ordersRefreshTracking(); await h.api.ordersRefreshTracking(); assert.equal(h.calls(), 1);
  h.advance(30 * 60000); await h.api.ordersRefreshTracking(); assert.equal(h.calls(), 2);
  const data = h.data(); h.api.closeOrders(); data.orders[0].trackingUpdates['USPS:' + number].error = 'Carrier unavailable';
  const restored = fixture({ data }); restored.advance(60 * 60000); await restored.api.ordersRefreshTracking(); assert.equal(restored.calls(), 0);
  restored.advance(30 * 60000); await restored.api.ordersRefreshTracking(); assert.equal(restored.calls(), 1); restored.api.closeOrders();
});

test('browser setup failures leave saved shipments untouched and explain the recovery', async () => {
  const read = Object.assign(async () => assert.fail('Do not start tracking after setup fails'), {
    prepare: async () => { throw new ScraperError('Could not prepare the tracking browser. Check your connection and try again.', 'SCRAPER_SETUP', true); },
    status: () => ({ available: false, state: 'unavailable' })
  });
  const h = fixture({ read });
  const before = h.data();
  assert.equal((await h.api.ordersList()).tracking.connected, false);
  await assert.rejects(h.api.ordersRefreshTracking(), /prepare the tracking browser/);
  assert.deepEqual(h.data().orders, before.orders);
  assert.match((await h.api.ordersList()).tracking.error, /Check your connection/);
  h.api.closeOrders();
});
test('manual dates/statuses win; failures preserve previous results and block repeated carrier requests', async () => {
  const initial = fixture(), data = initial.data(); initial.api.closeOrders();
  data.orders[0].manualDetails.packages[0].expectedDelivery = '2026-11-20';
  data.orders[0].manualDetails.packages.push({ carrier: 'USPS', tracking: '9400115901047177598207', status: 'shipped' });
  let failing = false, calls = 0;
  const read = async () => { calls++; if (failing) throw new ScraperError('Carrier blocked this check.', 'SCRAPER_BLOCKED', true); return { status: 'out_for_delivery', expectedDelivery: '2026-11-16' }; };
  const h = fixture({ data, read }); let result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-20'); assert.equal(result.orders[0].packages[1].status, 'shipped');
  failing = true; h.advance(31 * 60000); result = await h.api.ordersRefreshTracking();
  assert.equal(calls, 3, 'one blocked request prevents additional requests for that carrier');
  assert.equal(result.orders[0].packages[0].status, 'out_for_delivery'); assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-20');
  assert.match(result.orders[0].packages[0].error, /blocked/); h.api.closeOrders();
});
test('cancelling in-flight setup or a lookup prevents late order writes', async () => {
  let started, release; const begin = new Promise(resolve => { started = resolve; });
  const read = async () => { started(); await new Promise(resolve => { release = resolve; }); return { status: 'delivered' }; };
  const h = fixture({ read }); const run = h.api.ordersRefreshTracking(); await begin; h.api.ordersCancelTracking(); release(); await run;
  assert.equal(h.data().orders[0].trackingUpdates, undefined); h.api.closeOrders();
});
test('parsers reject mismatched, reused, future or undated delivered history and invalid ETAs', () => {
  assert.equal(normalizeResult(payload(), { tracking: number }, date).status, 'in_transit');
  assert.throws(() => normalizeResult(payload(), { tracking: 'other' }, date), /this tracking number/);
  assert.throws(() => normalizeResult({ ...payload('delivered'), lastUpdate: null, events: [] }, { tracking: number }, date), /older shipment/);
  assert.throws(() => normalizeResult(payload('delivered'), { tracking: number, notBefore: '2026-11-20' }, date), /older shipment/);
  assert.throws(() => normalizeResult({ ...payload('delivered'), lastUpdate: '2026-11-12',
    events: [{ stage: 'delivered', time: '2026-10-01' }, { stage: 'in_transit', time: '2026-11-12' }] },
    { tracking: number, notBefore: '2026-11-10' }, date), /older shipment/);
  assert.throws(() => normalizeResult({ ...payload(), lastUpdate: '2027-01-01' }, { tracking: number }, date), /older shipment/);
  assert.throws(() => normalizeResult({ ...payload(), stage: 'new_unknown_status' }, { tracking: number }, date), /verified shipment status/);
  assert.equal(normalizeResult({ ...payload(), expectedDelivery: '2026-02-30' }, { tracking: number }, date).expectedDelivery, undefined);
  assert.equal(normalizeResult(payload('delivered'), { tracking: number }, date).expectedDelivery, undefined);
  assert.equal(normalizeResult(payload('delivered'), { tracking: number }, date).deliveredAt, '2026-11-12');
  assert.equal(trackingInput('USPS', '../secrets'), false); assert.equal(trackingInput('Other', number), false);
});
test('browser worker IPC carries only tracking inputs and cancel closes the worker', async () => {
  let child, sent = [];
  const fakeFork = (_, __, options) => {
    assert.equal(options.windowsHide, true); assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
    child = new EventEmitter(); child.connected = true; child.kill = () => child.emit('exit', 0);
    child.disconnect = () => { child.connected = false; child.emit('exit', 0); };
    child.send = message => { sent.push(message); if (message.type === 'prepare') queueMicrotask(() => child.emit('message', { id: message.id, result: true })); };
    return child;
  };
  const reader = createScrapedTrackingReader({ runtimePath: path.resolve('desktop/tracking-runtime'), browserDirectory: path.resolve('build/test-tracking'), forkProcess: fakeFork });
  const controller = new AbortController(); const running = reader({ carrier: 'USPS', tracking: number, signal: controller.signal, notBefore: '2026-11-10' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Object.keys(sent[1]).sort(), ['carrier', 'id', 'tracking', 'type']);
  controller.abort(); await assert.rejects(running, /canceled/); assert.equal(child.connected, false); reader.close();
});
test('delivery refresh timing persists, gates automatic checks and leaves manual refresh cooldowns intact', async () => {
  const h = fixture();
  try {
    await assert.rejects(h.api.ordersConfigureTracking({ automatic: true, refreshMinutes: 0 }), /valid delivery settings/);
    await h.api.ordersConfigureTracking({ automatic: true, refreshMinutes: 120 });
    assert.equal((await h.api.ordersList()).tracking.refreshMinutes, 120);
    await h.api.ordersRefreshTracking({ automatic: true }); assert.equal(h.calls(), 1);
    h.advance(60 * 60000); await h.api.ordersRefreshTracking({ automatic: true }); assert.equal(h.calls(), 1);
    await h.api.ordersRefreshTracking(); assert.equal(h.calls(), 2, 'Manual Scan can check sooner, once the safe carrier cooldown is over');
    const saved = h.data();
    const restored = fixture({ data: saved });
    assert.equal((await restored.api.ordersList()).tracking.refreshMinutes, 120);
    restored.advance(181 * 60000); await restored.api.ordersRefreshTracking({ automatic: true }); assert.equal(restored.calls(), 1);
    restored.api.closeOrders();
  } finally { h.api.closeOrders(); }
});

test('combined scan checks tracking discovered by that email scan, and supports tracking-only libraries', async () => {
  let data = { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: ['a'], days: 30, automatic: false }, checkpoints: {}, orders: [] };
  const calls = [];
  const read = Object.assign(async input => { calls.push(input.tracking); return { status: 'in_transit', latestEvent: 'Arrived' }; }, { prepare: async () => {} });
  const api = createOrders({ path: 'fixture', now: () => date,
    readEncrypted: async () => structuredClone(data), writeEncrypted: async (_, value) => { data = structuredClone(value); },
    listAccounts: async () => [{ id: 'a', email: 'buyer@example.test', connected: true }],
    scanPage: async () => ({ messages: [{ id: 'shipment', from: 'orders@target.com', receivedAt: '2026-11-11T12:00:00Z', subject: 'Your order shipped', body: `Order number: 123456\nUSPS\nTracking number: ${number}` }] }),
    readScrapedTracking: read,
  });
  try {
    api.ordersScan({ withTracking: true });
    for (let i = 0; i < 100 && api.ordersStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(api.ordersStatus().running, false);
    assert.deepEqual(calls, [number], 'A newly discovered parcel is included in the same Scan');
    assert.equal((await api.ordersList()).orders[0].packages[0].status, 'in_transit');
  } finally { api.closeOrders(); }
  const h = fixture();
  try {
    h.api.ordersScan({ withTracking: true });
    for (let i = 0; i < 100 && h.api.ordersStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(h.calls(), 1, 'Saved parcels refresh even without selected email or Discord sources');
  } finally { h.api.closeOrders(); }
});
test('Stop scan cancels the delivery stage of a combined scan without late writes', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const read = Object.assign(({ signal }) => new Promise((resolve, reject) => {
    entered(); signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
  }), { prepare: async () => {} });
  const h = fixture({ read });
  try {
    const scan = h.api.ordersScan({ withTracking: true });
    await started;
    assert.equal(h.api.ordersCancel({ runId: scan.runId }), true);
    for (let i = 0; i < 100 && h.api.ordersStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 2));
    assert.equal(h.api.ordersStatus().running, false);
    assert.equal(h.api.ordersStatus().canceled, true);
    assert.equal((await h.api.ordersList()).tracking.running, false);
    assert.equal(h.data().orders[0].trackingUpdates, undefined);
  } finally { h.api.closeOrders(); }
});

test('explicit single-parcel manual refresh bypasses the 30-minute bulk cooldown after a brief debounce', async () => {
  const h = fixture();
  try {
    const orderId = (await h.api.ordersList()).orders[0].id;
    await h.api.ordersRefreshTracking();
    assert.equal(h.calls(), 1);
    // Bulk refresh immediately is still skipped by the 30m cooldown:
    await h.api.ordersRefreshTracking();
    assert.equal(h.calls(), 1);
    // Single-parcel refresh within 5s debounce is skipped:
    await h.api.ordersRefreshTracking({ id: orderId, tracking: number });
    assert.equal(h.calls(), 1);
    // After 6s, explicit single-parcel manual refresh runs without waiting 30 minutes:
    h.advance(6000);
    await h.api.ordersRefreshTracking({ id: orderId, tracking: number });
    assert.equal(h.calls(), 2);
  } finally { h.api.closeOrders(); }
});
