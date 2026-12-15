const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PARSER_VERSION, parseOrderMessage, buildOrder } = require('../desktop/order-parser.cjs');
const { createOrders } = require('../desktop/orders.cjs');
const { scanGraphOrders } = require('../desktop/order-mail.cjs');
const { scanImapOrders } = require('../desktop/email-imap.cjs');

const base = { id: 'confirmation', accountId: 'a', accountEmail: 'catchall@example.test', from: 'orders@target.com',
  to: ['buyer@example.test'], receivedAt: '2026-11-01T10:00:00Z', subject: 'Order confirmation',
  body: 'Order number: 123-456\nOrder total: USD 129.99\nProduct: Pokemon cards\nCustomer name: Jane Doe\nShipping address: 1 Test Street, Sample, NY 10001' };
const parse = (changes = {}) => parseOrderMessage({ ...base, ...changes });
test('Target label-created and arrives-today wording recover the shipment without inventing delivery or changing the purchase', () => {
  const { orderParcels, orderSummary } = require('../desktop/order-summary.cjs');
  const purchase = parse();
  const label = parse({ id: 'label', receivedAt: '2026-11-03T10:00:00Z',
    subject: 'Get ready for something special! An item from order #123-456 is about to ship.',
    body: 'Order #123-456\nYour shipping label has been created and we processed a payment of $129.99.\nUnited Parcel Service Tracking # 1Z999AA10123456784\nPokemon cards\nQty: 1' });
  assert.equal(label.kind, 'shipped'); assert.equal(label.fulfillmentStatus, 'pre_transit');
  assert.equal(label.partial, true);
  assert.equal(label.packages[0].carrier, 'UPS'); assert.equal(label.packages[0].tracking, '1Z999AA10123456784');
  const ready = buildOrder([purchase, label]);
  assert.equal(orderParcels(ready)[0].status, 'pre_transit');
  assert.equal(orderParcels(ready)[0].statusSource, 'email');
  const arrival = parse({ id: 'arrival', receivedAt: '2026-11-04T10:00:00Z',
    subject: 'Your order arrives today! Order #123-456',
    body: "We'll let you know when your package has been delivered.\nOrder #123-456\nGood news — your order is out for delivery and will arrive today!" });
  assert.equal(arrival.kind, 'shipped'); assert.equal(arrival.fulfillmentStatus, 'out_for_delivery');
  const order = buildOrder([purchase, label, arrival], { assignment: { name: 'Keep this profile' }, manualDetails: { notes: 'Keep my note' } });
  assert.equal(orderSummary(order).status, 'shipped');
  assert.equal(orderSummary(order).shippingStatusSource, 'email');
  assert.equal(orderParcels(order)[0].status, 'out_for_delivery');
  assert.equal(orderParcels(order)[0].expectedDelivery, 'today');
  assert.equal(orderParcels(order)[0].estimateAt, '2026-11-04T10:00:00.000Z');
  assert.equal(order.amount.cents, 12999); assert.equal(order.assignment.name, 'Keep this profile'); assert.equal(order.manualDetails.notes, 'Keep my note');
  order.trackingUpdates = { 'UPS:1Z999AA10123456784': { status: 'delivered' } };
  assert.equal(orderParcels(order)[0].status, 'delivered'); assert.equal(orderParcels(order)[0].statusSource, 'carrier');
  order.manualDetails.packages = [{ carrier: 'UPS', tracking: '1Z999AA10123456784', status: 'in_transit' }];
  assert.equal(orderParcels(order)[0].status, 'in_transit'); assert.equal(orderParcels(order)[0].statusSource, 'manual');
});

test('a delivery notice gives the matched parcel a date even when a carrier result is still in transit', () => {
  const { orderParcels } = require('../desktop/order-summary.cjs');
  const tracking = '1Z999AA10123456784';
  const transit = parse({ id: 'in-transit', subject: 'Your order shipped', receivedAt: '2026-11-03T10:00:00Z',
    body: 'Order #123-456\nTracking number: ' + tracking + '\nExpected delivery: November 8, 2026' });
  const delivered = parse({ id: 'delivered', subject: 'Your order was delivered', receivedAt: '2026-11-05T10:00:00Z',
    body: 'Order #123-456\nUPS Tracking number: ' + tracking + '\nDelivers to: Avery Brooks, 2 Sample Drive, Wayne, NJ 07470' });
  const order = buildOrder([parse(), transit, delivered], { trackingUpdates: {
    ['UPS:' + tracking]: { status: 'in_transit', expectedDelivery: '2026-11-08', lastChecked: '2026-11-04T09:00:00.000Z' },
  } });
  const [parcel] = orderParcels(order);
  assert.equal(parcel.status, 'delivered');
  assert.equal(parcel.statusSource, 'email');
  assert.equal(parcel.deliveredAt, '2026-11-05T10:00:00.000Z');
  assert.equal(parcel.deliveredDateSource, 'email');
  assert.equal(parcel.recipientName, 'Avery Brooks');
  assert.match(parcel.shippingAddress, /2 Sample Drive/);
});

test('shipping keywords work in subjects and factual body sentences while future notices and newsletters stay unconfirmed', () => {
  for (const subject of ['Your items are on their way', 'Your order has been dispatched', 'Order in transit', 'Order out for delivery']) {
    assert.equal(parse({ subject }).kind, 'shipped', subject);
  }
  for (const body of ["Your order has shipped.", "We've dispatched your package.", 'Your package is out for delivery.']) {
    assert.equal(parse({ subject: 'Order update', body: 'Order #123-456\n' + body }).kind, 'shipped', body);
  }
  assert.equal(parse({ subject: 'Order update', body: 'Order #123-456\nYour package was delivered.' }).kind, 'delivered');
  for (const body of ["We'll let you know when your package has been delivered.", 'Your package will be delivered tomorrow.', 'Your order has not shipped yet.']) {
    assert.equal(parse({ subject: 'Order update', body: 'Order #123-456\n' + body }), null, body);
  }
  assert.equal(parse({ subject: 'Your order is about to ship', body: 'Order #123-456\nYour shipping label has been created.' }), null, 'No tracking number means label creation is not confirmed');
  assert.equal(parse({ subject: 'Shop our new arrivals today', body: 'Great deals on shipping!' }), null);
  const receipt = parse({ body: base.body + "\nWe'll let you know when your package has been delivered." });
  assert.equal(receipt.kind, 'ordered'); assert.equal(receipt.fulfillmentStatus, undefined);
});
function harness({ scanPage = async () => ({ messages: [base], nextCursor: null }), accounts = [
  { id: 'a', email: 'alpha@outlook.com', connected: true }, { id: 'b', email: 'beta@icloud.com', connected: true }
], write } = {}) {
  let stored, scans = 0;
  const urls = [];
  const options = { path: 'orders', now: () => Date.parse('2026-11-07T12:00:00Z'), intervalMs: 10,
    readEncrypted: async (_path, fallback) => structuredClone(stored ?? fallback),
    writeEncrypted: async (_path, value, beforeCommit) => { await write?.(value); beforeCommit?.(); stored = structuredClone(value); },
    listAccounts: async () => accounts, scanPage: async input => { scans++; return scanPage(input); }, openExternal: async url => urls.push(url) };
  const api = createOrders(options);
  return { api, options, urls, get stored() { return stored; }, get scans() { return scans; } };
}
async function finish(api) {
  for (let n = 0; n < 300; n++) { const p = api.ordersStatus(); if (!p.running) return p; await new Promise(resolve => setTimeout(resolve, 1)); }
  throw new Error('Scan did not finish');
}
const configure = (api, ids = ['a']) => api.ordersConfigure({ accountIds: ids, days: 30, automatic: false });
test('inbox refresh scans only that selected account even when automatic scanning is off', async () => {
  const visited = [];
  const h = harness({ scanPage: async input => { visited.push(input.id); return { messages: [base], nextCursor: null }; } });
  await configure(h.api, ['a', 'b']);
  assert.equal(await h.api.ordersInboxRefreshed('not-selected'), false);
  assert.equal(h.scans, 0);
  assert.equal(await h.api.ordersInboxRefreshed('b'), true); await finish(h.api);
  assert.deepEqual(visited, ['b']); assert.equal((await h.api.ordersList()).orders.length, 1);
  h.api.closeOrders();
});
test('the public Orders workspace retains email-derived parcel stages and source labels', async () => {
  const h = harness({ scanPage: async () => ({ messages: [base,
    { ...base, id: 'label', receivedAt: '2026-11-03T10:00:00Z', subject: 'An item from order #123-456 is about to ship.',
      body: 'Order #123-456\nYour shipping label has been created.\nUPS Tracking # 1Z999AA10123456784' },
    { ...base, id: 'arrival', receivedAt: '2026-11-04T10:00:00Z', subject: 'Your order arrives today! Order #123-456',
      body: "We'll let you know when your package has been delivered.\nOrder #123-456\nYour order is out for delivery." },
  ], nextCursor: null }) });
  await configure(h.api);
  await h.api.ordersInboxRefreshed('a'); await finish(h.api);
  const workspace = await h.api.ordersList();
  assert.equal(workspace.orders[0].status, 'shipped');
  assert.equal(workspace.orders[0].packages[0].status, 'out_for_delivery');
  assert.equal(workspace.orders[0].packages[0].statusSource, 'email');
  assert.equal(workspace.orders[0].shippingStatusSource, 'email');
  h.api.closeOrders();
});

test('inbox refresh during an active scan is queued and duplicate refresh requests coalesce', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const visited = [];
  const h = harness({ scanPage: async input => {
    visited.push(input.id);
    if (visited.length === 1) await blocked;
    return { messages: [], nextCursor: null };
  } });
  await configure(h.api, ['a', 'b']);
  h.api.ordersScan();
  while (!visited.length) await new Promise(resolve => setImmediate(resolve));
  await h.api.ordersInboxRefreshed('b'); await h.api.ordersInboxRefreshed('b');
  release(); await finish(h.api);
  assert.deepEqual(visited, ['a', 'b', 'b']);
  assert.equal(h.api.ordersStatus().running, false);
  h.api.closeOrders();
});

const pokemonReceipt = { ...base, from:'orders@em.pokemon.com', subject:'Your Pokémon Center order is on its way!', body:`Tracking Number: 879821022581
Order Details Order Subtotal: $308.56
Order Number: P0041584941
Date Ordered: September 30, 2026
Order Summary
Pokémon TCG: Mega Evolution-Delta Reign Booster Bundle (6 Packs) SKU # : 10-10439-109
Qty : 1
Pokémon TCG: Mega Evolution-Delta Reign Pokémon Center Elite Trainer Box SKU # : 10-10438-112
Qty : 2
Pokémon TCG: Mega Evolution-Delta Reign Booster Display Box (36 Packs) SKU # : 10-10446-120
Qty : 1
New Releases
Unrelated promotional item
` };
test('Pokémon Center fulfillment summaries retain their product quantities, SKUs and unlabeled FedEx tracking', () => {
  const event=parseOrderMessage(pokemonReceipt),order=buildOrder([event]);
  assert.equal(order.retailer,'Pokémon Center');assert.equal(order.orderNumber,'P0041584941');
  assert.equal(order.products.length,3);assert.deepEqual(order.products.map(p=>p.quantity),[1,2,1]);
  assert.equal(order.products[1].sku,'10-10438-112');assert.equal(order.status,'shipped');assert.equal(order.orderedAt,'2026-09-30');
  assert.deepEqual(order.packages,[{carrier:'FedEx',tracking:'879821022581',expectedDelivery:undefined}]);
  assert.equal(order.amount,undefined,'A subtotal in a shipping email is not substituted for the order total');
  assert.equal(parseOrderMessage({...pokemonReceipt,subject:'Pokémon Center new releases',body:'Order summary\nShop our new products'}),null);
});
test('saved Pokémon domain aliases are repaired without another mailbox fetch or losing IDs, assignments and manual edits', async () => {
  const event=parseOrderMessage(pokemonReceipt);event.retailer='em.pokemon.com';event.key=event.key.replace('pokémon center','em.pokemon.com');event.products=[];delete event.orderSummary;
  const old=buildOrder([event],{assignment:{kind:'manual',name:'Fixture'},manualDetails:{revision:'keep',notes:'Keep this note'}}),id=old.id;
  let stored={version:1,parserVersion:5,settings:{accountIds:[],days:30,automatic:false},checkpoints:{},orders:[old]};
  const api=createOrders({path:'fixture',readEncrypted:async()=>structuredClone(stored),writeEncrypted:async(_p,value)=>{stored=structuredClone(value);},listAccounts:async()=>[],scanPage:()=>assert.fail('Saved source text is sufficient'),openExternal:async()=>{}});
  const result=(await api.ordersList()).orders[0];
  assert.equal(result.id,id);assert.equal(result.retailer,'Pokémon Center');assert.equal(result.products.length,3);
  assert.equal(result.assignment.name,'Fixture');assert.equal(result.manualDetails.notes,'Keep this note');
  assert.equal(result.packages[0].carrier,'FedEx');assert.equal(stored.orders.length,1);api.closeOrders();
});

test('retailer alias migration carries manual item prices to the canonical product identity', async () => {
  const { productIdentity } = require('../desktop/product-photos.cjs');
  const event = parseOrderMessage(pokemonReceipt);
  event.retailer = 'pokemoncenter.narvar.com';
  event.key = event.key.replace('pokémon center', event.retailer);
  const amount = { cents: 4499, currency: 'USD' };
  const old = buildOrder([event], { manualDetails: { revision: 'keep', packages: [],
    itemPrices: [{ identity: productIdentity(event.retailer, event.products[0]), amount }] } });
  let stored = { version: 1, parserVersion: 5, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [old] };
  let writes = 0;
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(stored),
    writeEncrypted: async (_path, value) => { stored = structuredClone(value); writes++; }, listAccounts: async () => [],
    scanPage: () => assert.fail('Saved source text is sufficient'), openExternal: async () => {} });
  try {
    const order = (await api.ordersList()).orders[0];
    assert.equal(order.retailer, 'Pokémon Center');
    assert.deepEqual(order.products[0].unitPrice, amount);
    assert.equal(order.products[0].priceSource, 'manual');
    assert.equal(order.manualDetails.itemPrices[0].identity, productIdentity(order.retailer, order.products[0]));
    // A previous installation may already have canonicalized the order while
    // leaving its old price keys intact. That repair needs no parser rescan.
    stored.parserVersion = PARSER_VERSION;
    stored.orders[0].manualDetails.itemPrices = old.manualDetails.itemPrices;
    assert.deepEqual((await api.ordersList()).orders[0].products[0].unitPrice, amount);
    const canonical = { identity: productIdentity(order.retailer, order.products[0]), amount: { cents: 5599, currency: 'USD' } };
    stored.orders[0].manualDetails.itemPrices.push(canonical, ...old.manualDetails.itemPrices);
    const preferred = (await api.ordersList()).orders[0];
    assert.deepEqual(preferred.products[0].unitPrice, canonical.amount, 'A current canonical manual price takes precedence over an older alias price');
    assert.equal(preferred.manualDetails.itemPrices.length, 1);
    const savedWrites = writes;
    await api.ordersList();
    assert.equal(writes, savedWrites, 'Healthy prices do not cause a repeated repair write');
  } finally { api.closeOrders(); }
});
test('Menards receipt layout extracts MCOM tracker order, SKU, quantity, unit/line prices and final total', () => {
  const receipt = require('./menards-receipt-fixture.cjs'), event = parseOrderMessage(receipt);
  assert.equal(event.orderNumber, 'MCOM39000001'); assert.equal(event.retailer, 'Menards');
  assert.deepEqual(event.amount, { cents: 94844, currency: 'USD' });
  assert.equal(event.products[0].name, 'Pokemon TCG: Mega Evolution-Delta Reign Booster Bundle');
  assert.equal(event.products[0].quantity, 25); assert.equal(event.products[0].unitPrice.cents, 3499);
  assert.equal(event.products[0].lineTotal.cents, 87475); assert.equal(event.products[0].sku, '2753581');
  assert.equal(parseOrderMessage({ ...receipt, subject: 'Your Rebate Receipt - 78185433' }), null);
  assert.equal(parseOrderMessage({ ...receipt, from: 'order@menards.com.evil.test' }), null);
  assert.equal(parseOrderMessage({ ...receipt, body: receipt.body.replace('MCOM39000001 - Track Your Order', 'No tracker') }), null);
});
test('public scan coverage identifies selected sources, exact completed history and a disconnected inbox without launching sign-in', async () => {
  const h = harness({ accounts: [{ id: 'a', email: 'a@example.test', connected: true }, { id: 'off', email: 'off@example.test', connected: false }] });
  await configure(h.api); h.stored.settings.accountIds.push('off');
  h.api.ordersScan(); await finish(h.api);
  const coverage = (await h.api.ordersList()).scanCoverage;
  assert.equal(coverage.length, 2); assert.equal(coverage[0].label, 'a@example.test');
  assert.equal(coverage[0].since, '2026-10-08T12:00:00.000Z'); assert.equal(coverage[0].lastScan, '2026-11-07T12:00:00.000Z');
  assert.equal(coverage[1].connected, false); assert.equal(coverage[1].label, 'off@example.test'); assert.equal(h.scans, 1);
});

test('scan settings can retain or remove a previously selected inbox after it disconnects', async () => {
  const accounts = [
    { id: 'a', connected: true }, { id: 'b', connected: true }, { id: 'off', connected: false }
  ];
  const h = harness({ accounts });
  await configure(h.api, ['a', 'b']);
  accounts[1].connected = false;
  const saved = await h.api.ordersConfigure({ accountIds: ['a', 'b'], days: 90, automatic: false });
  assert.deepEqual(saved.settings, { accountIds: ['a', 'b'], days: 90, automatic: false });
  await assert.rejects(configure(h.api, ['a', 'b', 'off']), /connected/);
  assert.deepEqual((await configure(h.api)).settings.accountIds, ['a']);
  await assert.rejects(configure(h.api, ['a', 'b']), /connected/);
});

test('transactional extraction preserves evidence, original recipient, explicit money and unknowns', () => {
  const e = parse(); assert.equal(e.orderNumber, '123-456'); assert.equal(e.retailer, 'Target');
  assert.deepEqual(e.amount, { cents: 12999, currency: 'USD' }); assert.equal(e.originalRecipient, 'buyer@example.test');
  assert.equal(e.purchaser, 'Jane Doe'); assert.equal(e.products[0].name, 'Pokemon cards'); assert.deepEqual(e.issues, []);
  assert.equal(e.source.text, base.body); assert.equal(e.cancellationReason, undefined);
  assert.equal(parse({ subject: 'Weekly newsletter' }), null); assert.equal(parse({ body: 'No order number here' }), null);
  assert.equal(parse({ body: base.body + '\nOur refund policy applies.' }).kind, 'ordered');
});

test('Target shopping confirmation and had-to-cancel subjects merge with totals and products from the receipt layout', () => {
  const order = parse({ from: 'orders@oe1.target.com', subject: "Thanks for shopping with us! Here's your order #:902000000000001.",
    to: ['BUYER@EXAMPLE.TEST'], body: 'Order #902000000000001<https://click.oe1.target.com/example>\nThanks for your order, Jane!\nOrder total\n$63.96\nShipping\nDelivers to:\nJane Fixture, 1 Test St, Sample, NY 10001\n[Pokemon trainer box]\nPokemon trainer box<https://click.oe1.target.com/product>\n\nQty: 1\n\n$59.99 / ea\nOrder Summary\nSubtotal (1 item)\n$59.99\nTotal\n$63.96' });
  assert.equal(order.kind, 'ordered'); assert.equal(order.retailer, 'Target');
  assert.deepEqual(order.amount, { cents: 6396, currency: 'USD' });
  assert.deepEqual(order.products, [{ name: 'Pokemon trainer box', quantity: 1, unitPrice: { cents: 5999, currency: 'USD' }, lineTotal: { cents: 5999, currency: 'USD' }, priceSource: 'email' }]);
  assert.equal(order.recipientName, 'Jane Fixture'); assert.equal(order.originalRecipient, 'buyer@example.test');
  assert.match(order.shippingAddress, /1 Test St/); assert.equal(order.purchaser, undefined);
  const cancel = parse({ id: 'target-cancel', from: 'orders@oe.target.com', subject: 'Sorry, we had to cancel order #902000000000001.',
    receivedAt: '2026-11-02T10:00:00Z', body: "Your order has\nbeen canceled\nOrder #902000000000001\nIt’s possible our system automatically canceled for one of the following reasons:\n\nPurchase limit exceeded\nWe applied purchase limits.\nOur system flagged disallowed activity.\nVisit order details" });
  const merged = buildOrder([order, cancel]); assert.equal(merged.status, 'canceled'); assert.equal(merged.events.length, 2);
  assert.equal(merged.amount.cents, 6396); assert.equal(merged.products.length, 1); assert.equal(merged.refund, undefined);
  assert.equal(merged.cancellationReason, undefined); assert.match(merged.cancellationDetails, /Purchase limit exceeded/);
  assert.doesNotMatch(merged.cancellationDetails, /Visit order details/);
});

test('Target-only shopping wording does not turn newsletters or lookalike domains into orders', () => {
  assert.equal(parse({ subject: 'Thanks for shopping with us! Here’s your order #:902000000000001.', from: 'orders@oe1.target.com' }).kind, 'ordered');
  assert.equal(parse({ subject: "Thanks for shopping with us! Here's your order #:902000000000001.", from: 'offers@target.com.evil.test' }), null);
  assert.equal(parse({ subject: 'Thanks for shopping with us! Here are more deals.', from: 'news@em.target.com' }), null);
});

test('Pokémon Center, Menards and other retailer receipts use shared transaction rules without a Target-only restriction', () => {
  for (const [sender, retailer, subject] of [['orders@pokemoncenter.com', 'Pokémon Center', 'Your Pokémon Center order'],
    ['orders@menards.com', 'Menards', 'Thank you for shopping'], ['orders@walmart.com', 'Walmart', 'Order confirmation'],
    ['orders@shop.example.test', 'shop.example.test', 'Order confirmation']]) {
    const event = parse({ from: sender, subject }); assert.equal(event.retailer, retailer); assert.equal(event.orderNumber, '123-456');
  }
  assert.equal(parse({ from: 'news@menards.com', subject: 'Weekly deals' }), null);
  assert.equal(parse({ from: 'news@pokemoncenter.com', subject: 'Your Pokémon Center newsletter' }), null);
});

test('bulk profile assignment matches email case-insensitively, snapshots group details and rejects identity mismatches', async () => {
  const h = harness(); await configure(h.api); h.api.ordersScan(); await finish(h.api);
  const order = (await h.api.ordersList()).orders[0];
  const assignment = { kind: 'profile', profileId: 'bob', profileGroupId: 'g', profileGroupName: 'Group G', email: 'BUYER@example.test', name: 'Bob', shippingAddressType: 'house', cardLast4: '1111', password: 'not saved' };
  const request = { groupId: 'g', items: [{ id: order.id, fingerprint: order.fingerprint, expectedAssignment: null, assignment }] };
  await assert.rejects(h.api.ordersBulkAssign({ ...request, groupId: 'wrong' }), /exact email/);
  await assert.rejects(h.api.ordersBulkAssign({ ...request, items: [{ ...request.items[0], assignment: { ...assignment, email: 'other@example.test' } }] }), /exact email/);
  await h.api.ordersBulkAssign(request);
  const saved = (await h.api.ordersList()).orders[0].assignment;
  assert.equal(saved.profileGroupName, 'Group G'); assert.equal(saved.profileId, 'bob'); assert.equal(saved.shippingAddressType, 'house'); assert.equal(saved.password, undefined);
  await assert.rejects(h.api.ordersBulkAssign(request), /assignment changed/);
});

test('bulk assignments commit atomically and stale source evidence leaves every selected assignment intact', async () => {
  const h = harness({ scanPage: async () => ({ messages: [base, { ...base, id: 'second', body: base.body.replace('123-456', '999-888') }], nextCursor: null }) });
  await configure(h.api); h.api.ordersScan(); await finish(h.api);
  const orders = (await h.api.ordersList()).orders;
  const items = orders.map(o => ({ id: o.id, fingerprint: o.fingerprint, expectedAssignment: null, assignment: { kind: 'profile', profileId: 'bob', profileGroupId: 'g', profileGroupName: 'G', email: 'buyer@example.test' } }));
  await assert.rejects(h.api.ordersBulkAssign({ groupId: 'g', items: [items[0], { ...items[1], fingerprint: 'stale' }] }), /changed/);
  assert.ok((await h.api.ordersList()).orders.every(o => !o.assignment));
  await h.api.ordersBulkAssign({ groupId: 'g', items }); assert.ok((await h.api.ordersList()).orders.every(o => o.assignment.profileId === 'bob'));
});

test('manual price, notes and tracking survive rescans and reopening without rewriting source evidence', async () => {
  const h = harness(); await configure(h.api); h.api.ordersScan(); await finish(h.api);
  const order = (await h.api.ordersList()).orders[0];
  const details = { amount: { cents: 2997, currency: 'USD' }, packages: [{ carrier: 'UPS', tracking: '1z999aa10123456784', expectedDelivery: 'Next week' }], notes: 'Owner correction', token: 'do not store' };
  await h.api.ordersEditDetails({ id: order.id, fingerprint: order.fingerprint, expectedRevision: null, details });
  await configure(h.api); h.api.ordersScan(); await finish(h.api);
  const saved = (await h.api.ordersList()).orders[0];
  assert.equal(saved.status, 'shipped'); assert.equal(saved.shippingStatusSource, 'tracking');
  assert.equal(h.stored.orders[0].status, 'ordered');
  assert.equal(saved.manualDetails.amount.cents, 2997); assert.equal(saved.amount.cents, 12999); assert.equal(saved.manualDetails.token, undefined);
  assert.equal(saved.sources[0].text, base.body); assert.equal(saved.manualDetails.notes, 'Owner correction');
  await h.api.ordersOpenTracking({ id: order.id, tracking: '1Z999AA10123456784' }); assert.equal(h.urls.length, 1);
  const reopened = createOrders(h.options); assert.deepEqual((await reopened.ordersList()).orders[0].manualDetails, saved.manualDetails);
  await assert.rejects(h.api.ordersEditDetails({ id: order.id, fingerprint: order.fingerprint, expectedRevision: null, details }), /changed/);
  await h.api.ordersEditDetails({ id: order.id, fingerprint: saved.fingerprint, expectedRevision: saved.manualDetails.revision, details: null });
  assert.equal((await h.api.ordersList()).orders[0].manualDetails, undefined); assert.equal((await h.api.ordersList()).orders[0].amount.cents, 12999);
  assert.equal((await h.api.ordersList()).orders[0].status, 'ordered');
});

test('manual shipping works without tracking, survives scans and defers to a later cancellation', async () => {
  const messages = [base];
  const h = harness({ scanPage: async () => ({ messages, nextCursor: null }) });
  await configure(h.api); h.api.ordersScan(); await finish(h.api);
  let order = (await h.api.ordersList()).orders[0];
  const edit = async shippingStatus => {
    const { orders } = await h.api.ordersEditDetails({ id: order.id, fingerprint: order.fingerprint,
      expectedRevision: order.manualDetails?.revision ?? null,
      details: { packages: [], notes: 'Manual note', shippingStatus } });
    order = orders[0];
  };
  await edit('shipped');
  assert.equal(order.status, 'shipped'); assert.equal(order.shippingStatusSource, 'manual');
  await edit(undefined);
  assert.equal(order.status, 'ordered'); assert.equal(order.manualDetails.notes, 'Manual note');
  await edit('delivered');
  assert.equal(order.status, 'delivered'); assert.equal(order.checkoutOutcome, 'succeeded');
  assert.equal(order.manualDetails.deliveredAt, '2026-11-07T12:00:00.000Z');
  assert.equal((await createOrders(h.options).ordersList()).orders[0].status, 'delivered');

  messages.push({ ...base, id: 'cancel-after-delivery', subject: 'Order canceled', receivedAt: '2026-11-04T00:00:00Z',
    body: 'Order #: 123-456\nReason: Item demand' });
  h.api.ordersScan(); await finish(h.api);
  order = (await h.api.ordersList()).orders[0];
  assert.equal(order.status, 'canceled'); assert.equal(order.shippingStatusSource, undefined);
  assert.equal(order.manualDetails.shippingStatus, 'delivered');
  assert.equal(order.sources.length, 2); assert.equal(order.checkoutOutcome, 'succeeded');
  await assert.rejects(edit('shipped'), /active order/);
  await edit(undefined);
  assert.equal(order.status, 'canceled'); assert.equal(order.manualDetails.notes, 'Manual note');
});

test('manual edits reject invalid amounts, tracking links and duplicate parcels without changing the saved order', async () => {
  const h = harness(); await configure(h.api); h.api.ordersScan(); await finish(h.api); const order = (await h.api.ordersList()).orders[0];
  for (const details of [{ amount: { cents: -1, currency: 'USD' }, packages: [] }, { amount: { cents: 1.2, currency: 'USD' }, packages: [] },
    { packages: [{ carrier: 'UPS', tracking: 'https://evil.test/123456789' }] }, { packages: [{ carrier: 'UPS', tracking: '123456789' }, { carrier: 'UPS', tracking: '123456789' }] }]) {
    await assert.rejects(h.api.ordersEditDetails({ id: order.id, fingerprint: order.fingerprint, expectedRevision: null, details }));
    assert.equal((await h.api.ordersList()).orders[0].manualDetails, undefined);
  }
});
test('bulk price edits save selected totals together and preserve other manual details', async () => {
  let writes = 0;
  const h = harness({
    scanPage: async () => ({ messages: [base, ...['999-888', '999-777'].map(id => ({
      ...base, id, body: base.body.replace('123-456', id),
    }))], nextCursor: null }),
    write: () => { writes++; },
  });
  await configure(h.api); h.api.ordersScan(); await finish(h.api);
  const first = (await h.api.ordersList()).orders.find(o => o.orderNumber === '123-456');
  await h.api.ordersEditDetails({
    id: first.id, fingerprint: first.fingerprint, expectedRevision: null,
    details: {
      amount: { cents: 5555, currency: 'USD' },
      packages: [{ carrier: 'UPS', tracking: '1Z999AA10123456784' }],
      notes: 'Keep this note',
    },
  });
  const before = (await h.api.ordersList()).orders;
  const selected = before.filter(order => order.orderNumber !== '999-777');
  const items = selected.map(order => ({
    id: order.id, fingerprint: order.fingerprint, expectedRevision: order.manualDetails?.revision ?? null,
  }));
  const request = { amount: { cents: 2997, currency: 'USD' }, items };
  const baselineWrites = writes;
  await assert.rejects(h.api.ordersBulkEditAmount({ ...request, items: [items[0], { ...items[1], fingerprint: 'stale' }] }), /No prices were changed/);
  await assert.rejects(h.api.ordersBulkEditAmount({ ...request, items: [items[0], { ...items[1], expectedRevision: 'stale' }] }), /No prices were changed/);
  await assert.rejects(h.api.ordersBulkEditAmount({ ...request, amount: { cents: -1, currency: 'USD' } }), /valid order amount/);
  assert.equal(writes, baselineWrites);
  assert.deepEqual((await h.api.ordersList()).orders, before);
  await h.api.ordersBulkEditAmount(request);
  assert.equal(writes, baselineWrites + 1);
  const after = (await h.api.ordersList()).orders;
  for (const original of before) {
    const saved = after.find(order => order.id === original.id);
    if (original.orderNumber === '999-777') {
      assert.deepEqual(saved, original);
    } else {
      assert.deepEqual(saved.manualDetails.amount, request.amount);
      assert.deepEqual(saved.manualDetails.packages, original.manualDetails?.packages ?? []);
      assert.equal(saved.manualDetails.notes, original.manualDetails?.notes);
      assert.notEqual(saved.manualDetails.revision, original.manualDetails?.revision);
      assert.deepEqual(saved.amount, original.amount);
      assert.deepEqual(saved.sources, original.sources);
    }
  }
});
test('HTML, forwarded mail and catch-all headers keep receiving inbox separate', () => {
  const e = parse({ from: 'friend@example.test', subject: 'Fwd: Order confirmation', body: `---------- Forwarded message ----------\nFrom: Target <orders@target.com>\nTo: Jane <original@example.test>\n${base.body}` });
  assert.equal(e.originalRecipient, 'original@example.test'); assert.equal(e.retailer, 'Target');
  assert.equal(e.source.accountEmail, 'catchall@example.test');
  assert.equal(parse({ to: ['catchall@example.test'], headers: [{ name: 'X-Original-To', value: 'alias@example.test' }] }).originalRecipient, 'alias@example.test');
  assert.equal(parse({ html: true, body: '<p>Order number: 123-456</p><p>Total: USD 12.50</p><script>bad()</script>' }).amount.cents, 1250);
});
test('unknown sender, multiple recipients and ambiguous currency require review', () => {
  const e = parse({ from: 'orders@target.com.evil.test', to: ['a@example.test', 'b@example.test'], body: 'Order #: 123-456\nTotal: $ 129.99' });
  const order = buildOrder([e]); assert.equal(order.needsReview, true); assert.equal(order.amount.currency, undefined);
  assert.ok(order.issues.includes('Retailer needs confirmation')); assert.equal(order.originalRecipient, undefined);
});
test('shipping and cancellation update the same order; partial updates do not cancel everything', () => {
  const initial = parse(); const partial = parse({ id: 'cancel', subject: 'Some items canceled', receivedAt: '2026-11-02T00:00:00Z', body: 'Order #: 123-456\nSome items canceled\nCancellation reason: Out of stock\nCanceled amount: USD 20.00' });
  let order = buildOrder([partial, initial]); assert.equal(order.status, 'ordered'); assert.equal(order.partial, true); assert.equal(order.needsReview, true);
  const shipped = parse({ id: 'ship', subject: 'Your order shipped', receivedAt: '2026-11-03T00:00:00Z', body: 'Order #: 123-456\nUPS\nTracking number: 1Z999AA10123456784\nExpected delivery: November 8' });
  order = buildOrder([shipped, initial]); assert.equal(order.status, 'shipped'); assert.equal(order.amount.cents, 12999); assert.equal(order.packages[0].carrier, 'UPS');
  const canceled = parse({ id: 'fullcancel', subject: 'Order canceled', receivedAt: '2026-11-04T00:00:00Z', body: 'Order #: 123-456\nReason: Payment declined' });
  order = buildOrder([initial, canceled]); assert.equal(order.status, 'canceled'); assert.equal(order.cancellationReason, 'Payment declined'); assert.equal(order.refund, undefined);
});
test('cross-retailer and different original recipients cannot merge; refund notices are not spending', () => {
  assert.notEqual(parse().key, parse({ from: 'orders@walmart.com' }).key);
  assert.notEqual(parse().key, parse({ to: ['other@example.test'] }).key);
  const refund = parse({ id: 'refund', subject: 'Refund issued', body: 'Order #: 123-456\nRefund amount: USD 20.00', receivedAt: '2026-11-02T00:00:00Z' });
  const copy = { ...refund, id: 'forward-copy', source: { ...refund.source, accountId: 'b' } };
  const order = buildOrder([parse(), refund, copy]); assert.equal(order.amount.cents, 12999); assert.equal(order.refund.cents, 2000);
});
test('conflicting totals and status stay reviewable; later events invalidate review without losing assignment', () => {
  const a = parse(); const b = parse({ id: 'different', body: base.body.replace('129.99', '139.99'), receivedAt: '2026-11-02T00:00:00Z' });
  let order = buildOrder([a, b]); assert.ok(order.issues.includes('Conflicting order totals'));
  order = buildOrder([a, b], { reviewedVersion: order.fingerprint, assignment: { name: 'Original snapshot' } });
  assert.equal(order.needsReview, false); const c = parse({ id: 'new', subject: 'Partially canceled', receivedAt: '2026-11-03T00:00:00Z' });
  order = buildOrder([a, b, c], order); assert.equal(order.needsReview, true); assert.equal(order.assignment.name, 'Original snapshot');
});
test('first run does not scan until configured; repeated scans are idempotent and reopen saved records', async () => {
  const h = harness(); h.api.resumeOrders(); await new Promise(r => setTimeout(r, 20)); assert.equal(h.scans, 0); h.api.closeOrders();
  const api = createOrders(h.options); await configure(api); api.ordersScan(); await finish(api); api.ordersScan(); await finish(api);
  const view = await api.ordersList(); assert.equal(view.orders.length, 1); assert.equal(view.orders[0].sources.length, 1);
  assert.ok(view.checkpoints.a.lastScan); const reopened = createOrders(h.options); assert.deepEqual(await reopened.ordersList(), view);
  assert.equal(JSON.stringify(view).includes('refreshToken'), false); api.closeOrders(); reopened.closeOrders();
});

test('updated parser revisits scanned history and upgrades existing evidence without duplicates or losing assignments', async () => {
  const calls = [];
  const h = harness({ scanPage: async input => { calls.push(input); return { messages: [base], nextCursor: null }; } });
  await configure(h.api); h.api.ordersScan(); await finish(h.api);
  h.stored.parserVersion = PARSER_VERSION - 1;
  h.stored.checkpoints.a.lastScan = '2026-11-07T11:59:00.000Z';
  h.stored.orders[0].events[0].parserVersion = PARSER_VERSION - 1;
  h.stored.orders[0].events[0].amount = undefined;
  h.stored.orders[0].amount = undefined;
  h.stored.orders[0].assignment = { kind: 'manual', name: 'Keep snapshot' };
  h.api.ordersScan(); await finish(h.api);
  assert.equal(calls.at(-1).since, '2026-10-08T12:00:00.000Z');
  assert.equal(h.stored.parserVersion, PARSER_VERSION);
  const result = (await h.api.ordersList()).orders;
  assert.equal(result.length, 1); assert.equal(result[0].sources.length, 1); assert.equal(result[0].amount.cents, 12999);
  assert.equal(result[0].assignment.name, 'Keep snapshot');
  h.api.ordersScan(); await finish(h.api);
  assert.equal(calls.at(-1).since, '2026-11-07T11:55:00.000Z');
  h.api.closeOrders();
});
test('selected inboxes only, independent failures, no auth or mailbox mutation methods', async () => {
  const visited = []; const h = harness({ scanPage: async input => { visited.push(input.id); if (input.id === 'a') throw new Error('secret password'); return { messages: [base], nextCursor: null }; } });
  await configure(h.api, ['a', 'b']); h.api.ordersScan(); const status = await finish(h.api);
  assert.deepEqual(visited, ['a', 'b']); assert.equal(status.errors.length, 1); assert.ok(!status.errors[0].message.includes('secret'));
  const view = await h.api.ordersList(); assert.equal(view.orders.length, 1); assert.equal(view.checkpoints.a.lastScan, undefined); h.api.closeOrders();
});
test('large-history scan persists exact continuation and completes on a later scan', async () => {
  const cursors = []; const h = harness({ scanPage: async input => { cursors.push(input.cursor); const n = input.cursor ?? 0; return { messages: [], nextCursor: n < 20 ? n + 1 : null }; } });
  await configure(h.api); h.api.ordersScan(); await finish(h.api); assert.equal(cursors.length, 20); assert.equal((await h.api.ordersList()).checkpoints.a.more, true);
  h.api.ordersScan(); await finish(h.api); assert.equal(cursors.at(-1), 20); assert.equal((await h.api.ordersList()).checkpoints.a.more, false); h.api.closeOrders();
});
test('continue incomplete resumes saved windows and starts untouched inboxes, leaving completed and failed sources alone', async () => {
  const accounts = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, email: id + '@example.test', connected: true }));
  let initial = true;
  const visited = [];
  const h = harness({ accounts, scanPage: async ({ id, cursor, since, until }) => {
    visited.push({ id, cursor, since, until });
    if (initial && id === 'a') return { messages: [], nextCursor: (cursor ?? 0) + 1 };
    if (initial && id === 'c') {
      if (cursor == null) return { messages: [], nextCursor: 1 };
      throw new Error('Unavailable');
    }
    return { messages: [], nextCursor: null };
  } });
  await configure(h.api, ['a', 'b', 'c']);
  h.api.ordersScan();
  await finish(h.api);
  const { window, ...checkpoint } = h.stored.checkpoints.a;
  assert.equal(window.cursor, 20);
  assert.equal(checkpoint.lastScan, undefined);
  const completed = h.stored.checkpoints.b;
  const failed = h.stored.checkpoints.c;
  assert.ok(failed.error && failed.window);
  await configure(h.api, ['a', 'b', 'c', 'd', 'e']);
  accounts[3].connected = false;
  initial = false;
  visited.length = 0;
  assert.throws(() => h.api.ordersScan({ incompleteOnly: 'yes' }), /valid scan/);
  assert.throws(() => h.api.ordersScan({ incompleteOnly: true, failedOnly: true }), /valid scan/);
  h.api.ordersScan({ incompleteOnly: true });
  assert.deepEqual((await finish(h.api)).errors, []);
  assert.deepEqual(visited, [{ id: 'a', ...window }, { id: 'e', cursor: null, since: window.since, until: window.until }]);
  assert.equal(h.stored.checkpoints.a.window, undefined);
  assert.deepEqual(h.stored.checkpoints.b, completed);
  assert.deepEqual(h.stored.checkpoints.c, failed);
  assert.equal(h.stored.checkpoints.d, undefined);
  h.api.ordersScan({ incompleteOnly: true });
  assert.deepEqual((await finish(h.api)).accounts, []);
  assert.equal(visited.length, 2);
  h.api.closeOrders();
});
test('cancellation is run scoped and blocks a late page commit; settings cannot change mid scan', async () => {
  const gate = Promise.withResolvers(); const h = harness({ scanPage: async () => { await gate.promise; return { messages: [base], nextCursor: null }; } });
  await configure(h.api); const run = h.api.ordersScan(); await new Promise(r => setTimeout(r, 2));
  await assert.rejects(configure(h.api), /Stop the current scan/); assert.equal(h.api.ordersCancel({ runId: 'old' }), false);
  assert.equal(h.api.ordersCancel({ runId: run.runId }), true); gate.resolve(); const status = await finish(h.api);
  assert.equal(status.canceled, true); assert.equal((await h.api.ordersList()).orders.length, 0); h.api.closeOrders();
});
test('assignment allowlist strips secrets and remains a snapshot; review guards changed evidence', async () => {
  const h = harness(); await configure(h.api); h.api.ordersScan(); await finish(h.api); const order = (await h.api.ordersList()).orders[0];
  await h.api.ordersAssign({ id: order.id, assignment: { kind: 'profile', profileId: 'profile1', profileGroupId: 'target-test', profileGroupName: 'Target group', name: 'Jane', cardId: 'card1', cardLast4: '1234', password: 'do not store', encryptedCardNumber: 'secret' } });
  const assignment = (await h.api.ordersList()).orders[0].assignment; assert.equal(assignment.password, undefined); assert.equal(assignment.encryptedCardNumber, undefined); assert.equal(assignment.cardId, 'card1');
  assert.equal(assignment.profileGroupId, 'target-test'); assert.equal(assignment.profileGroupName, 'Target group');
  await assert.rejects(h.api.ordersReview({ id: order.id, fingerprint: 'stale' }), /changed/);
  await assert.rejects(h.api.ordersAssign({ id: order.id, assignment: { kind: 'manual', cardLast4: 'full-number' } }), /four/); h.api.closeOrders();
});
test('tracking opens only a stored carrier number on an allowlisted website', async () => {
  const h = harness({ scanPage: async () => ({ messages: [{ ...base, subject: 'Order shipped', body: 'Order #: 123-456\nUPS\nTracking number: 1Z999AA10123456784' }], nextCursor: null }) });
  await configure(h.api); h.api.ordersScan(); await finish(h.api); const order = (await h.api.ordersList()).orders[0];
  await h.api.ordersOpenTracking({ id: order.id, tracking: order.packages[0].tracking }); assert.match(h.urls[0], /^https:\/\/www\.ups\.com\/track\?tracknum=/);
  await assert.rejects(h.api.ordersOpenTracking({ id: order.id, tracking: 'https://evil.test' })); assert.equal(h.urls.length, 1); h.api.closeOrders();
});
test('Graph pages preserve full text and headers, use immutable IDs, and reject off-site continuations', async () => {
  const since = '2026-11-01T00:00:00.000Z', until = '2026-11-07T00:00:00.000Z'; let calls = 0;
  const request = async (path, params, _signal, headers) => {
    calls++; assert.equal(path, '/me/mailFolders/inbox/messages'); assert.match(headers.Prefer, /ImmutableId/); assert.match(headers.Prefer, /body-content-type="html"/);
    const next = new URL('https://graph.microsoft.com/v1.0' + path); next.search = new URLSearchParams({ ...params, $skip: '31' });
    return { value: [{ id: 'immutable1', subject: base.subject, body: { content: base.body, contentType: 'text' }, internetMessageHeaders: [{ name: 'Delivered-To', value: 'buyer@example.test' }] }], '@odata.nextLink': next.href };
  };
  const first = await scanGraphOrders({ since, until, request }); assert.equal(first.messages[0].body, base.body);
  await scanGraphOrders({ since, until, request, cursor: first.nextCursor }); assert.equal(calls, 2);
  await assert.rejects(scanGraphOrders({ since, until, request, cursor: first.nextCursor.replace('graph.microsoft.com', 'evil.test') })); assert.equal(calls, 2);
});

test('Graph canonical Inbox links resume saved scans, including an empty page after mail deletion', async () => {
  const since = '2026-11-01T00:00:00.000Z', until = '2026-11-07T00:00:00.000Z';
  let continuation;
  await scanGraphOrders({ since, until, request: async (_path, params) => {
    const next = new URL("https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages");
    next.search = new URLSearchParams({ ...params, $skip: '25' }); continuation = next.href;
    return { value: [], '@odata.nextLink': continuation };
  } });
  let calls = 0;
  const request = async (path, params) => {
    calls++; assert.equal(path, '/me/mailFolders/inbox/messages'); assert.equal(params.$skip, '25');
    return { value: [] };
  };
  for (const cursor of [continuation, continuation.replace("('inbox')", '(%27Inbox%27)')]) {
    const result = await scanGraphOrders({ since, until, cursor, request });
    assert.deepEqual(result, { messages: [], nextCursor: null });
  }
  assert.equal(calls, 2);
  for (const cursor of [continuation.replace("('inbox')", "('deleteditems')"),
    continuation.replace('graph.microsoft.com', 'other.example.test'), continuation + '&$filter=receivedDateTime%20ge%202000-01-01T00:00:00Z']) {
    await assert.rejects(scanGraphOrders({ since, until, cursor, request }));
  }
  assert.equal(calls, 2);
  const h = harness({ scanPage: async input => scanGraphOrders({ ...input, request }) });
  await configure(h.api);
  h.stored.checkpoints.a = { window: { since, until, cursor: continuation }, error: 'Previous connection warning' };
  h.api.ordersScan(); const status = await finish(h.api);
  assert.deepEqual(status.errors, []); assert.equal(status.checked, 0);
  const checkpoint = (await h.api.ordersList()).checkpoints.a;
  assert.equal(checkpoint.more, false); assert.equal(checkpoint.error, undefined); assert.equal(checkpoint.lastScan, until);
  h.api.closeOrders();
});
test('IMAP scan uses read-only Inbox, UIDVALIDITY, date boundaries and bounded body downloads', async () => {
  const events = [];
  class Client {
    mailbox = { uidValidity: 99 }; on() {} close() {} async connect() {}
    async mailboxOpen(folder, options) { assert.equal(folder, 'INBOX'); assert.equal(options.readOnly, true); }
    async search(query, options) { assert.ok(query.since instanceof Date); assert.equal(options.uid, true); return [1, 2]; }
    async fetchAll(ids, query, options) { assert.equal(options.uid, true); assert.ok(query.headers.includes('Delivered-To')); return ids.map(uid => ({ uid, internalDate: new Date(uid === 1 ? '2026-11-01T10:00:00Z' : '2026-11-09T00:00:00Z'), envelope: { subject: base.subject, from: [{ address: base.from }], to: [{ address: 'buyer@example.test' }] }, headers: Buffer.from('Delivered-To: buyer@example.test\r\n'), bodyStructure: { type: 'text/plain', part: '1' } })); }
    async download(uid, part, options) { events.push(uid); assert.equal(part, '1'); assert.equal(options.maxBytes, 65536); return { content: [Buffer.from(base.body)] }; }
  }
  const account = { email: 'fixture@example.test', password: 'synthetic', server: { host: 'imap.example.test', port: 993, security: 'tls' } };
  const input = { since: '2026-11-01T00:00:00.000Z', until: '2026-11-07T00:00:00.000Z', signal: new AbortController().signal };
  const page = await scanImapOrders(account, input, Client); assert.equal(page.messages.length, 1); assert.equal(page.messages[0].id, '99:1'); assert.deepEqual(events, [1]);
  await assert.rejects(scanImapOrders(account, { ...input, cursor: { validity: 'old', uid: 0 } }, Client), error => error.code === 'SCAN_UID_CHANGED');
});

test('automatic scans resume only opted-in accounts and stop on app exit', async () => {
  const visited = []; const h = harness({ scanPage: async input => { visited.push(input.id); return { messages: [], nextCursor: null }; } });
  await h.api.ordersConfigure({ accountIds: ['b'], days: 7, automatic: true });
  h.api.resumeOrders(); await new Promise(r => setTimeout(r, 35)); h.api.closeOrders();
  assert.ok(visited.length > 0); assert.ok(visited.every(id => id === 'b'));
  const count = visited.length; await new Promise(r => setTimeout(r, 20)); assert.equal(visited.length, count);
});
test('cancellation at the atomic save boundary keeps both orders and checkpoint unchanged', async () => {
  let cancelAtCommit = false, api;
  const h = harness({ write: async () => { if (cancelAtCommit) api.ordersCancel({ runId: api.ordersStatus().runId }); } });
  api = h.api; await configure(api); const before = structuredClone(h.stored); cancelAtCommit = true;
  api.ordersScan(); await finish(api); assert.deepEqual(h.stored, before); api.closeOrders();
});
test('invalid settings cannot start a provider scan; rescan preserves existing orders and snapshots', async () => {
  const h = harness(); await assert.rejects(h.api.ordersConfigure({ accountIds: ['missing'], days: 30, automatic: false }), /connected/);
  assert.equal(h.scans, 0); await configure(h.api); h.api.ordersScan(); await finish(h.api);
  await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false, rescan: true });
  const value = await h.api.ordersList(); assert.equal(value.checkpoints.a, undefined); assert.equal(value.orders.length, 1); h.api.closeOrders();
});
test('a cancellation request never confirms cancellation and multiline address/items preserve explicit details', () => {
  const request = parse({ id: 'cancelrequest', subject: 'Cancellation request received', receivedAt: '2026-11-02T10:00:00Z' });
  const order = buildOrder([parse(), request]); assert.equal(order.status, 'ordered'); assert.equal(order.needsReview, true);
  const details = parse({ body: 'Order #: 123-456\nTotal: USD 10.00\nProduct: Pokemon cards Qty: 2\nShip to:\nJane Doe\n1 Test St\nTest, NY 10001\n\nTracking number: 1Z999AA10123456784' });
  assert.deepEqual(details.products[0], { name: 'Pokemon cards', quantity: 2 }); assert.equal(details.shippingAddress, 'Jane Doe\n1 Test St\nTest, NY 10001');
});

test('partial and full item updates keep purchased quantities; same-name SKUs and repeated lines remain distinct', () => {
  const purchase = parse({ body: base.body.replace('Product: Pokemon cards', 'Product: Pokemon cards Qty: 4') });
  const cancel = parse({ id: 'part', subject: 'Order partially canceled', receivedAt: '2026-11-02T10:00:00Z', body: 'Order #: 123-456\nProduct: Pokemon cards Qty: 1' });
  const shipment = { ...cancel, id: 'ship', kind: 'shipped' };
  const order = buildOrder([purchase, cancel, shipment]);
  assert.equal(order.products[0].quantity, 4); assert.equal(order.products[0].updates.length, 2);
  assert.equal(order.products[0].updates[0].quantity, 1); assert.equal(order.status, 'ordered');
  const twoSkus = { ...purchase, products: [{ name: 'Cards', sku: 'SKU-1', quantity: 4 }, { name: 'Cards', sku: 'SKU-2', quantity: 2 }] };
  assert.deepEqual(buildOrder([twoSkus]).products.map(p => [p.sku, p.quantity]), [['SKU-1', 4], ['SKU-2', 2]]);
  const ambiguous = { ...cancel, products: [{ name: 'Cards', quantity: 1 }] };
  const updated = buildOrder([twoSkus, ambiguous]);
  assert.deepEqual(updated.products.map(p => p.quantity), [4, 2]); assert.match(updated.issues.join(' '), /Ambiguous product update/);
  const repeated = { ...purchase, products: [{ name: 'Cards', quantity: 4 }, { name: 'Cards', quantity: 2 }] };
  assert.equal(buildOrder([repeated]).products.length, 2);
});

test('forwarded dates and retailer purchase dates stay distinct from actual inbox arrival; invalid dates are ignored', () => {
  const { orderSummary } = require('../desktop/order-summary.cjs');
  const receipt = parse({ receivedAt: '2026-11-08T10:00:00Z', subject: 'Fwd: Order confirmation', body: '--- Forwarded message ---\nFrom: orders@target.com\nDate: Sun, 1 Nov 2026 10:00:00 +0000\nTo: buyer@example.test\n' + base.body });
  assert.equal(receipt.occurredAt, '2026-11-01T10:00:00.000Z'); assert.equal(receipt.source.receivedAt, '2026-11-08T10:00:00.000Z');
  const summary = orderSummary(buildOrder([receipt]));
  assert.equal(summary.checkoutAt, '2026-11-01T10:00:00.000Z'); assert.equal(summary.firstSeenAt, '2026-11-08T10:00:00.000Z');
  assert.equal(summary.checkoutDateBasis, 'original-message');
  const late = parse({ receivedAt: '2026-11-08T10:00:00Z', body: base.body + '\nOrder Date: 11/01/2026' });
  assert.equal(orderSummary(buildOrder([late])).checkoutAt, '2026-11-01');
  for (const invalid of ['02/30/2026', '2026-99-99', 'yesterday']) assert.equal(parse({ body: base.body + `\nOrder Date: ${invalid}` }).purchaseAt, undefined);
  assert.equal(parseOrderMessage(require('./menards-receipt-fixture.cjs')).purchaseAt, '2026-11-06');
});

test('retry failed sources skips healthy inboxes and clears a recovered error without rescanning history', async () => {
  let fail = true; const visited = [];
  const h = harness({ scanPage: async input => { visited.push(input.id); if (input.id === 'b' && fail) throw new Error('Unavailable'); return { messages: [], nextCursor: null }; } });
  await configure(h.api, ['a', 'b']); h.api.ordersScan(); await finish(h.api);
  assert.deepEqual(visited, ['a', 'b']); const firstSuccess = h.stored.checkpoints.a.lastScan;
  assert.ok(h.stored.checkpoints.b.lastAttempt); fail = false; visited.length = 0;
  h.api.ordersScan({ failedOnly: true }); assert.deepEqual((await finish(h.api)).errors, []);
  assert.deepEqual(visited, ['b']); assert.equal(h.stored.checkpoints.a.lastScan, firstSuccess); assert.equal(h.stored.checkpoints.b.error, undefined);
  await assert.rejects(async () => h.api.ordersScan({ failedOnly: 'yes' }), /valid scan/); h.api.closeOrders();
});

test('Costco double-forwarded confirmations, logistics updates, deliveries, and cancellations parse cleanly without promo leaks', () => {
  const productTitle = 'Pokémon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack';
  const productImg = 'https://gdx-assets.costco.com/adobe/assets/urn:aaid:aem:ed0fe44a-54b3-453c-862a-99ee696c5c76/as/4201053980-847__1.avif?width=300&height=300&fit=contain';
  const confirmedHtml = `
    <p>---------- Forwarded message ---------<br>
    From: forwarder &lt;forwarder@example.test&gt;<br>
    Date: Wed, Dec 2, 2026 at 5:10\u202fPM<br>
    Subject: FW: Your Costco.com order 1338729285 is confirmed!<br>
    To: &lt;collector@example.test&gt;</p>
    <p>-------- Original message --------<br>
    From: Costco Orders &lt;Costco@orders.costco.com&gt;<br>
    Date: 12/2/26 4:56 PM (GMT-05:00)<br>
    To: buyer@example.test<br>
    Subject: Your Costco.com order 1338729285 is confirmed!</p>
    <p>THANK YOU FOR ORDERING!</p>
    <p>Order Placed</p><p>12/2/2026</p>
    <p>Your Order</p>
    <img alt="${productTitle}" src="${productImg.replace(/&/g, '&amp;')}">
    <p>${productTitle}</p>
    <p>Item \u00ad2007497\u00ad</p>
    <p>Price \u00ad$125.99\u00ad</p>
    <p>Quantity 1</p>
    <p>Subtotal</p><p>$125.99</p>
    <p>Shipping &amp; Handling</p><p>$0.00</p>
    <p>Estimated Tax</p><p>$8.35</p>
    <p>Total</p><p>$134.34</p>
    <p>MEMBERS ALSO LIKE</p>
    <a href="https://www.costco.com/.product.4201061941.html">Other Promo Item</a>
    <img alt="Other Promo Item" src="https://gdx-assets.costco.com/adobe/assets/urn:aaid:aem:other/as/other.avif">
  `;
  const confirmed = parseOrderMessage({
    id: 'costco-confirm', accountId: 'a', accountEmail: 'inbox@example.test',
    from: 'collector@example.test', to: ['inbox@example.test'], receivedAt: '2026-12-04T17:21:53Z',
    subject: 'Fwd: FW: Your Costco.com order 1338729285 is confirmed!', body: confirmedHtml, html: true
  });
  assert.equal(confirmed.retailer, 'Costco');
  assert.equal(confirmed.orderNumber, '1338729285');
  assert.equal(confirmed.kind, 'ordered');
  assert.equal(confirmed.originalRecipient, 'buyer@example.test');
  assert.equal(confirmed.occurredAt, '2026-12-02');
  assert.equal(confirmed.purchaseAt, '2026-12-02');
  assert.deepEqual(confirmed.amount, { cents: 13434, currency: 'USD' });
  assert.equal(confirmed.products.length, 1);
  assert.equal(confirmed.products[0].sku, '2007497');
  assert.equal(confirmed.products[0].quantity, 1);
  assert.deepEqual(confirmed.products[0].unitPrice, { cents: 12599, currency: 'USD' });
  assert.equal(confirmed.products[0].imageUrl, productImg);
  assert.equal(confirmed.products[0].url, undefined, 'Members Also Like product URLs must not attach to the purchased item');
  assert.deepEqual(confirmed.issues, []);

  const logistics = parseOrderMessage({
    id: 'costco-way', accountId: 'a', accountEmail: 'inbox@example.test',
    from: 'collector@example.test', to: ['inbox@example.test'], receivedAt: '2026-12-04T17:29:12Z',
    subject: 'Fwd: FW: Your Costco shipment is on its way',
    body: `-------- Original message --------\nFrom: Costco <deliverystatus@logistics.costco.com>\nDate: 11/16/26 6:17 AM (GMT-05:00)\nTo: buyer@example.test\nSubject: Your Costco shipment is on its way\nOrder Number\n1338729285\nOrder Placed\nDecember 2, 2026\nTracking Number\n1ZR0Y0650377262444\nItems Ordered\n${productTitle}\nItem #2007497\nQuantity 1\nShipping Address\nJane Doe\n1 Sample Way\nWayne, NJ 07470\nOrder Contact Information\n5551234567`
  });
  assert.equal(logistics.retailer, 'Costco');
  assert.equal(logistics.kind, 'shipped');
  assert.deepEqual(logistics.packages, [{ carrier: 'UPS', tracking: '1ZR0Y0650377262444', expectedDelivery: undefined }]);
  assert.match(logistics.shippingAddress, /1 Sample Way/);

  const delivered = parseOrderMessage({
    id: 'costco-deliv', accountId: 'a', accountEmail: 'inbox@example.test',
    from: 'Costco@orders.costco.com', to: ['buyer@example.test'], receivedAt: '2026-12-06T18:00:00Z',
    subject: 'Your Costco.com order 1338729285 was delivered!',
    body: `Your order was delivered!\nUnited Parcel Service: 1ZR0Y0650377262444\nYour Order\n${productTitle}\nItem 2007497\nPrice $125.99\nQuantity 1`
  });
  const merged = buildOrder([confirmed, logistics, delivered]);
  assert.equal(merged.retailer, 'Costco');
  assert.equal(merged.status, 'delivered');
  assert.equal(merged.amount.cents, 13434);
  assert.equal(merged.packages[0].tracking, '1ZR0Y0650377262444');
  assert.deepEqual(merged.issues, []);

  const canceled = parseOrderMessage({
    id: 'costco-cancel', accountId: 'a', accountEmail: 'inbox@example.test',
    from: 'Costco@orders.costco.com', to: ['buyer@example.test'], receivedAt: '2026-11-13T21:00:00Z',
    subject: 'Your Costco.com order 1330396996 was cancelled.',
    body: 'Your order was cancelled.\nPlease review your Costco.com details\n• Quantity limits on item exceeded\nYour Order\nCARD #2 Item 2007495 Price $86.99 Quantity 1\nTotal\n$92.75'
  });
  assert.equal(canceled.retailer, 'Costco');
  assert.equal(canceled.kind, 'canceled');
  assert.equal(canceled.cancellationReason, 'Quantity limits on item exceeded');
  assert.equal(canceled.products[0].sku, '2007495');
  assert.equal(canceled.products[0].unitPrice.cents, 8699);
});

test('newly connected inboxes auto-enroll once Orders scanning is configured, while unchecked inboxes stay excluded', async () => {
  const accounts = [
    { id: 'a', email: 'alpha@outlook.com', connected: true },
    { id: 'b', email: 'beta@outlook.com', connected: true },
    { id: 'c', email: 'gamma@outlook.com', connected: true }
  ];
  const h = harness({ accounts });
  // Before scanning is configured, auto-enroll does not opt the user in.
  assert.equal(await h.api.enrollConnectedAccount('c'), false);
  assert.deepEqual((await h.api.ordersList()).settings.accountIds, []);

  // Configure with 'a' only (explicitly leaving 'b' unchecked while 'b' is already connected).
  await configure(h.api, ['a']);
  assert.equal(await h.api.enrollConnectedAccount('b'), false, 'Explicitly unchecked inbox stays excluded');

  // A newly connected account 'd' joins automatically.
  accounts.push({ id: 'd', email: 'delta@outlook.com', connected: true });
  assert.equal(await h.api.enrollConnectedAccount('d'), true);
  assert.deepEqual((await h.api.ordersList()).settings.accountIds, ['a', 'd']);
  h.api.closeOrders();
});

test('IMAP scanning skips already-scanned UIDs via watermark and truncates oversized emails instead of failing the inbox', async () => {
  const fetchedUids = [];
  const hugeHtml = '<html><body>' + 'x'.repeat(160_000) + '</body></html>';
  const pkcBody = `-------- Original message --------\nFrom: Pokémon Center <info@em.pokemon.com>\nDate: 12/4/26 4:32 PM (GMT-05:00)\nTo: buyer@example.test\nSubject: Your Pokémon Center order is on its way!\nTracking Number: 777700001111\nOrder Number: P0099990001\nDate Ordered: December 2, 2026\nShipping Details Shipping Address:\nJane Doe\n1 Sample Way\nWayne, NJ 07470\nOrder Summary\nPokémon TCG: Sample Collection Bundle SKU # : BUNDLE999\nQty : 1`;
  const rowsByUid = {
    10: { uid: 10, internalDate: new Date('2026-12-04T17:00:00Z'), envelope: { subject: 'Huge newsletter', from: [{ address: 'news@example.test' }], to: [{ address: 'inbox@example.test' }] }, bodyStructure: { type: 'text/html', part: '1' }, payload: hugeHtml },
    11: { uid: 11, internalDate: new Date('2026-12-04T21:39:00Z'), envelope: { subject: 'FW: Your Pokémon Center order is on its way!', from: [{ address: 'forwarder@example.test' }], to: [{ address: 'inbox@example.test' }] }, bodyStructure: { type: 'text/plain', part: '1' }, payload: pkcBody }
  };
  let availableUids = [10];
  class FakeImap {
    mailbox = { uidValidity: 77 };
    on() {} close() {} async connect() {} async mailboxOpen() {}
    async search() { return [...availableUids]; }
    async fetchAll(uids) { fetchedUids.push(...uids); return uids.map(u => rowsByUid[u]); }
    async download(uid) { return { content: [Buffer.from(rowsByUid[uid].payload)] }; }
  }
  const account = { email: 'inbox@example.test', password: 'synthetic', server: { host: 'imap.example.test', port: 993, security: 'tls' } };
  const signal = new AbortController().signal;

  // 1pm scan: UID 10 is >150KB, must truncate cleanly without throwing and return highestUid=10.
  const pass1 = await scanImapOrders(account, { since: '2026-12-04T00:00:00Z', until: '2026-12-04T18:00:00Z', cursor: null, signal }, FakeImap);
  assert.equal(pass1.messages.length, 1);
  assert.equal(Buffer.byteLength(pass1.messages[0].body), 150_000);
  assert.deepEqual(pass1.highestUid, { validity: '77', uid: 10 });

  // 5pm scan: IMAP day-only search still returns [10, 11], but watermark skips UID 10 and only fetches UID 11!
  availableUids = [10, 11];
  fetchedUids.length = 0;
  const pass2 = await scanImapOrders(account, { since: '2026-12-04T17:55:00Z', until: '2026-12-04T22:00:00Z', cursor: null, watermark: pass1.highestUid, signal }, FakeImap);
  assert.deepEqual(fetchedUids, [11]);
  assert.equal(pass2.messages.length, 1);
  const parsed = parseOrderMessage({ ...pass2.messages[0], accountId: 'a', accountEmail: account.email });
  assert.equal(parsed.retailer, 'Pokémon Center');
  assert.equal(parsed.orderNumber, 'P0099990001');
  assert.equal(parsed.products[0].sku, 'BUNDLE999');
  assert.match(parsed.shippingAddress, /1 Sample Way/);
});

test('inline mobile forwards and split-line Pokémon Center shipping summaries confirm checkout', () => {
  const { orderSummary } = require('../desktop/order-summary.cjs');
  const body = `Sent from my phone

-------- Original message --------From: Pokémon Center <info@em.pokemon.com> Date: 12/4/26 4:32 PM (GMT-05:00) To: buyer@example.test Subject: Your Pokémon Center order is on its way!

Tracking Number:
777700001112

Order Details
Order Subtotal:
$199.98
Order Number:
P0099990002
Date Ordered:
December 2, 2026

Shipping Details
Shipping Address:
Jane Doe
1 Sample Way
Wayne, NJ 07470
US

Order Summary
Pokémon TCG: Sample Collector Bundle
SKU #
: BUNDLE777
Qty
: 2

New Releases`;
  const event = parseOrderMessage({
    id: 'pkc-inline-fwd', accountId: 'acc', accountEmail: 'inbox@example.test',
    subject: 'FW: Your Pokémon Center order is on its way!',
    from: 'forwarder@example.test', to: ['inbox@example.test'],
    receivedAt: '2026-12-04T21:39:00Z', body
  });
  assert.equal(event.retailer, 'Pokémon Center');
  assert.equal(event.orderNumber, 'P0099990002');
  assert.equal(event.originalRecipient, 'buyer@example.test');
  assert.equal(event.occurredAt, '2026-12-04');
  assert.equal(event.purchaseAt, '2026-12-02');
  assert.deepEqual(event.issues, []);
  assert.deepEqual(event.products, [{ name: 'Pokémon TCG: Sample Collector Bundle', sku: 'BUNDLE777', quantity: 2 }]);
  assert.deepEqual(event.packages, [{ carrier: 'FedEx', tracking: '777700001112', expectedDelivery: undefined }]);

  const summary = orderSummary(buildOrder([event]));
  assert.equal(summary.checkoutOutcome, 'succeeded');
  assert.equal(summary.checkoutEvidence, 'email');
  assert.equal(summary.checkoutAt, '2026-12-02');
  assert.equal(summary.checkoutDateBasis, 'purchase');
  assert.equal(summary.status, 'shipped');

  // Cancellation-only and partial-shipment-only orders remain unconfirmed.
  const canceledOnly = parse({ id: 'cancel-only', subject: 'Order #123-456 canceled', body: 'Order #123-456 was canceled.' });
  assert.equal(orderSummary(buildOrder([canceledOnly])).checkoutOutcome, 'unknown');
  const partialShip = parse({ id: 'part-ship', subject: 'An item from order #123-456 shipped', body: 'Order #123-456\nYour package shipped.' });
  assert.equal(partialShip.partial, true);
  assert.equal(orderSummary(buildOrder([partialShip])).checkoutOutcome, 'unknown');
});

test('quoted iPhone-forwarded Costco confirmations recover original recipient, product SKU, and multi-line USD total, and reconcile with recipient-less Discord rows even after orderDedupVersion is already set', async () => {
  const { parseDiscordMessages } = require('../desktop/order-discord.cjs');
  const channel = { id: '1560325496758075392', name: 'costco-checkouts', guildId: '1560325496758075390' };
  const quotedBody = `Sent from my iPhone

Begin forwarded message:

> From: Costco Orders <Costco@orders.costco.com>
> Date: December 14, 2026 at 7:38:51 PM EST
> To: Jaiihatab@yahoo.com
> Subject: Your Costco.com order 1343591919 is confirmed!
>
> Your Order
>
> View order details for detailed shipping info.
>
> Pokémon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack
>
> Item 2007497
>
> Price $125.99
>
> Quantity 1
>
> ORDER PLACED
>
> 12/14/2026
>
> Subtotal
>
> $125.99
>
> Estimated Tax
>
> $8.35
>
> Total
>
> $134.34`;

  const freshMail = parseOrderMessage({
    id: 'icloud-fwd-1', accountId: 'icloud', accountEmail: 'habibirips30@icloud.com',
    from: 'habibirips30@icloud.com', to: ['habibirips30@icloud.com'],
    receivedAt: '2026-12-15T00:41:45.000Z',
    subject: 'Fwd: Your Costco.com order 1343591919 is confirmed!',
    body: quotedBody
  });
  assert.equal(freshMail.retailer, 'Costco');
  assert.equal(freshMail.orderNumber, '1343591919');
  assert.equal(freshMail.originalRecipient, 'jaiihatab@yahoo.com');
  assert.deepEqual(freshMail.amount, { cents: 13434, currency: 'USD' });
  assert.equal(freshMail.products.length, 1);
  assert.equal(freshMail.products[0].sku, '2007497');
  assert.equal(freshMail.products[0].quantity, 1);
  assert.deepEqual(freshMail.issues, []);

  // Simulate pre-existing v10 saved state where the quoted forward had failed to recover recipient/products
  // AND an older build had added an unmerged Discord row while orderDedupVersion was already set.
  const staleMailEvent = {
    ...freshMail,
    parserVersion: 10,
    key: 'costco|1343591919|habibirips30@icloud.com',
    originalRecipient: 'habibirips30@icloud.com',
    amount: undefined,
    products: [],
    issues: ['Forwarded message has no recoverable original recipient', 'Order total was not found'],
    source: { ...freshMail.source, originalRecipient: 'habibirips30@icloud.com' }
  };
  const [discordEvent] = parseDiscordMessages({
    id: '1582196083528835094', channel_id: channel.id, timestamp: '2026-12-15T00:42:22.095Z',
    author: { bot: true, username: 'CheckoutBot' }, webhook_id: '100000000000000004',
    embeds: [{
      title: 'Successful Checkout',
      fields: [
        { name: 'Site', value: 'Costco' },
        { name: 'Order ID', value: '1343591919' },
        { name: 'Product', value: 'Pokemon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack' }
      ]
    }]
  }, channel);

  let stored = {
    version: 1,
    parserVersion: 10,
    evidenceVersion: 10,
    orderDedupVersion: 2, // Already current! Must still reconcile unmerged pairs.
    settings: { accountIds: [], days: 30, automatic: false },
    checkpoints: {},
    orders: [buildOrder([staleMailEvent]), buildOrder([discordEvent])]
  };
  const api = createOrders({
    path: 'fixture',
    readEncrypted: async () => structuredClone(stored),
    writeEncrypted: async (_p, value) => { stored = structuredClone(value); },
    listAccounts: async () => [],
    scanPage: async () => ({ messages: [], nextCursor: null }),
    openExternal: async () => {}
  });
  const view = await api.ordersList();
  assert.equal(view.orders.length, 1, 'Duplicate Email + Discord Costco rows reconcile into 1 order');
  assert.equal(view.orders[0].coverage, 'matched');
  assert.equal(view.orders[0].originalRecipient, 'jaiihatab@yahoo.com');
  assert.deepEqual(view.orders[0].amount, { cents: 13434, currency: 'USD' });
  assert.equal(view.orders[0].products.length, 1, 'Pokémon (email) and Pokemon (Discord) merge into 1 product');
  assert.equal(view.orders[0].products[0].sku, '2007497');
  assert.equal(view.orders[0].products[0].quantity, 1);
  api.closeOrders();
});

test('Pokémon Center confirmations default US totals to USD and merge accented email items with unaccented Discord items', () => {
  const { parseDiscordMessages } = require('../desktop/order-discord.cjs');
  const channel = { id: '1560326569447268513', name: 'pkc', guildId: '1560326569447268510' };
  const pkcMail = parseOrderMessage({
    id: 'pkc-confirm', accountId: 'a', accountEmail: 'jessica.taylor765548@outlook.com',
    from: 'info@em.pokemon.com', to: ['jessica.taylor765548@outlook.com'],
    receivedAt: '2026-12-14T20:42:29.000Z',
    subject: 'Thank you for shopping at PokemonCenter.com!',
    body: `Order Details Order Number: P0043827664\nDate Ordered: December 14, 2026\nShipping Address:\nDaniel Zellers\n1455 Valley Road # 320\nWayne, Nj 07470\nUS\nOrder Summary\nPokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs) SKU #: 10-10740-108\nQty: 3\nPrice: $26.94\nOrder Total $86.17`
  });
  assert.deepEqual(pkcMail.amount, { cents: 8617, currency: 'USD' });
  assert.deepEqual(pkcMail.issues, []);

  const [pkcDiscord] = parseDiscordMessages({
    id: '1582135657323831500', channel_id: channel.id, timestamp: '2026-12-14T20:42:15.365Z',
    author: { bot: true, username: 'Stellar' }, webhook_id: '100000000000000004',
    embeds: [{
      title: '**Successful Checkout!**',
      fields: [
        { name: 'Site', value: 'Pokemon Center US' },
        { name: 'Product', value: 'Pokemon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)' },
        { name: 'Price', value: '26.94' },
        { name: 'Quantity', value: '3' },
        { name: 'Email', value: '||jessica.taylor765548@outlook.com||' },
        { name: 'Order ID', value: '||P0043827664||' }
      ]
    }]
  }, channel);

  const merged = buildOrder([pkcMail, pkcDiscord]);
  assert.equal(merged.products.length, 1, 'Accented email item and unaccented Discord item must not double-count');
  assert.equal(merged.products[0].name, 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)');
  assert.equal(merged.products[0].sku, '10-10740-108');
  assert.equal(merged.products[0].quantity, 3);
  assert.deepEqual(merged.issues, []);

  // Canadian address with bare '$' remains unconfirmed rather than mislabeled USD
  const pkcCa = parseOrderMessage({
    id: 'pkc-ca', accountId: 'a', accountEmail: 'buyer@example.test',
    from: 'info@em.pokemon.com', to: ['buyer@example.test'],
    receivedAt: '2026-12-14T20:42:29.000Z',
    subject: 'Thank you for shopping at PokemonCenter.com!',
    body: `Order Number: P0043827999\nShipping Address:\n100 King St W\nToronto, ON M5X 1A9\nOrder Total $119.99`
  });
  assert.equal(pkcCa.amount.currency, undefined);
});
