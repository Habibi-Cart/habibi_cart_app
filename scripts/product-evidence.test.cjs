const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseOrderMessage, buildOrder, PARSER_VERSION } = require('../desktop/order-parser.cjs');
const { productIdentity, sourcePhotoProduct, cachedCatalogPhoto } = require('../desktop/product-photos.cjs');
const { createOrders } = require('../desktop/orders.cjs');
const { scanGraphOrders } = require('../desktop/order-mail.cjs');
const { scanImapOrders, readImapProductSource } = require('../desktop/email-imap.cjs');
const name = 'Pokémon Trading Card Game: Mega Evolution Ascended Heroes Collection Larry';
const imageUrl = 'https://target.scene7.com/is/image/Target/receipt-example';
const receipt = { id: 'receipt', accountId: 'fixture', from: 'orders@oe1.target.com', to: ['fixture@example.test'], subject: "Thanks for shopping with us! Here's your order #:102000000000001.",
  receivedAt: '2026-11-11T12:00:00Z', body: `Order total\n$27.69\n${name}\nQty: 2\n$9.99 / ea\nOrder Summary\nShipping\n$5.99\nTax\n$1.72` };
function store(events, previous = {}) {
  let data = { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [buildOrder(events, previous)] };
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(data), writeEncrypted: async (_p, value) => { data = structuredClone(value); },
    listAccounts: async () => [], scanPage: () => assert.fail('No rescan needed'), openExternal: async () => {}, assetFetch: () => assert.fail('Cached media needs no network') });
  return { api, data: () => data };
}

test('Narvar delivery aliases join the canonical Pokémon order by number AND recipient, preserving edits and source events', async () => {
  const message = { ...receipt, from: 'orders@em.pokemon.com', subject: 'Your Pokémon Center order is on its way!', body: 'Order number: P0041511548\nTracking Number: 879823997966\nDate Ordered: September 30, 2026\nOrder Summary\nExample booster box SKU #: 10-10446-120\nQty: 2' };
  const canonical = buildOrder([parseOrderMessage(message)], { manualDetails: { amount: { cents: 32900, currency: 'USD' }, packages: [], shippingStatus: 'delivered', notes: 'Keep this', revision: 'keep' }, assignment: { kind: 'manual', name: 'Fixture' } });
  const delivery = parseOrderMessage({ ...message, id: 'delivery', from: 'delivery@pokemoncenter.narvar.com', subject: 'Your order was delivered', receivedAt: '2026-11-12T12:00:00Z', body: 'Order number: P0041511548\nTracking Number: 879823997966' });
  assert.equal(delivery.retailer, 'Pokémon Center');
  const legacy = { ...delivery, retailer: 'pokemoncenter.narvar.com', key: delivery.key.replace('pokémon center', 'pokemoncenter.narvar.com'), parserVersion: 7 };
  const h = store([legacy]); h.data().orders.push(canonical); h.data().parserVersion = 7;
  const result = await h.api.ordersList();
  assert.equal(result.orders.length, 1); const order = result.orders[0];
  assert.equal(order.id, canonical.id); assert.equal(order.products.length, 1); assert.equal(order.status, 'delivered');
  assert.equal(order.manualDetails.amount.cents, 32900); assert.equal(order.manualDetails.notes, 'Keep this'); assert.equal(order.assignment.name, 'Fixture');
  assert.equal(order.sources.length, 2); assert.equal(order.packages[0].tracking, '879823997966');
  assert.equal((await h.api.ordersList()).orders.length, 1, 'Migration is idempotent'); h.api.closeOrders();
  const other = parseOrderMessage({ ...message, id: 'different-buyer', to: ['different@example.test'] });
  assert.notEqual(other.key, delivery.key, 'Order number alone never merges different buyers');
  assert.equal(parseOrderMessage({ ...message, from: 'delivery@pokemoncenter.narvar.com.evil.test' }).retailer, 'pokemoncenter.narvar.com.evil.test');
});

test('Target item price is separate from tax/shipping and cannot leak between item blocks', () => {
  const event = parseOrderMessage(receipt);
  assert.deepEqual(event.amount, { cents: 2769, currency: 'USD' });
  assert.deepEqual(event.products[0].unitPrice, { cents: 999, currency: 'USD' });
  assert.equal(event.products[0].lineTotal.cents, 1998);
  const multiple = parseOrderMessage({ ...receipt, body: 'Order total\n$31.99\nUnknown price item\nQty: 2\nArrives tomorrow\nSecond item\nQty: 3\n$5.00 / each\nSubtotal\n$31.99' });
  assert.equal(multiple.products[0].unitPrice, undefined);
  assert.equal(multiple.products[1].unitPrice.cents, 500);
  assert.equal(multiple.products[1].lineTotal.cents, 1500);
  assert.equal(parseOrderMessage({ ...receipt, body: receipt.body.replace('$9.99 / ea', 'Total\n$27.69') }).products[0].unitPrice, undefined);
});

test('parser upgrade repairs saved receipts, keeps IDs, assignments, manual edits and media, and supplies the verified Larry photo offline', async () => {
  const event = parseOrderMessage(receipt); delete event.products[0].unitPrice; delete event.products[0].lineTotal; delete event.products[0].priceSource;
  event.products[0].imageUrl = imageUrl; event.parserVersion = 6;
  const h = store([event], { assignment: { kind: 'manual', name: 'Fixture' }, manualDetails: { notes: 'Keep', packages: [], revision: 'keep' } });
  const id = h.data().orders[0].id; h.data().parserVersion = 6; h.data().evidenceVersion = 6;
  const order = (await h.api.ordersList()).orders[0];
  assert.equal(order.id, id); assert.equal(order.assignment.name, 'Fixture'); assert.equal(order.manualDetails.notes, 'Keep');
  assert.equal(order.products[0].unitPrice.cents, 999); assert.equal(order.products[0].priceSource, 'email');
  assert.equal(h.data().orders[0].events[0].products[0].imageUrl, imageUrl);
  assert.match(order.products[0].photo, /^data:image\/jpeg;base64,/); assert.equal(order.products[0].photoError, undefined);
  assert.equal(h.data().evidenceVersion, PARSER_VERSION); assert.equal((await h.api.ordersList()).orders.length, 1);
  assert.equal(cachedCatalogPhoto('Target', { name, sku: '11111111' }), undefined);
  assert.equal(cachedCatalogPhoto('Target', { name: name.replace('Larry', 'Erika') }), undefined);
  const key = productIdentity('Target', order.products[0]); h.data().productPhotos = { [key]: { removed: true } };
  assert.equal((await h.api.ordersList()).orders[0].products[0].photo, undefined, 'Explicit removal is respected');
  h.api.closeOrders();
});

test('manual item price survives scans separately from purchase evidence and cannot target another product', async () => {
  const event = parseOrderMessage(receipt), h = store([event]);
  const original = structuredClone(h.data().orders[0].events);
  let order = (await h.api.ordersList()).orders[0];
  const input = { id: order.id, fingerprint: order.fingerprint, expectedRevision: null, details: { packages: [], itemPrices: [{ identity: order.products[0].photoIdentity, amount: { cents: 899, currency: 'USD' } }] } };
  order = (await h.api.ordersEditDetails(input)).orders[0];
  assert.equal(order.products[0].unitPrice.cents, 899); assert.equal(order.products[0].priceSource, 'manual'); assert.equal(order.products[0].lineTotal, undefined);
  assert.equal(order.amount.cents, 2769); assert.deepEqual(h.data().orders[0].events, original);
  await assert.rejects(h.api.ordersEditDetails({ ...input, expectedRevision: order.manualDetails.revision, details: { packages: [], itemPrices: [{ identity: 'wrong', amount: { cents: 1, currency: 'USD' } }] } }), /items changed/);
  await assert.rejects(h.api.ordersEditDetails({ ...input, expectedRevision: order.manualDetails.revision, details: { packages: [], itemPrices: [{ identity: order.products[0].photoIdentity, amount: { cents: -1, currency: 'USD' } }] } }), /valid order amount/);
  order = (await h.api.ordersEditDetails({ ...input, expectedRevision: order.manualDetails.revision, details: { packages: [], itemPrices: [] } })).orders[0];
  assert.equal(order.products[0].unitPrice.cents, 999); assert.equal(order.products[0].priceSource, 'email'); h.api.closeOrders();
});

test('HTML receipt images are retained at scan time without fetching trackers or mixing products', async () => {
  const html = `<p>Order total</p><p>$27.69</p><p>${name}</p><p>Qty: 2</p><p>$9.99 / ea</p><img width="1" alt="${name}" src="https://evil.test/beacon"><img alt="${name}" src="${imageUrl}">`;
  const [message] = (await scanGraphOrders({ since: '2026-11-01T00:00:00Z', until: '2026-11-13T00:00:00Z', request: async () => ({ value: [{ id: receipt.id, subject: receipt.subject, from: { emailAddress: { address: receipt.from } }, toRecipients: [{ emailAddress: { address: receipt.to[0] } }], receivedDateTime: receipt.receivedAt, body: { contentType: 'html', content: html } }] }) })).messages;
  const product = parseOrderMessage({ ...message, accountId: receipt.accountId }).products[0];
  assert.equal(product.imageUrl, imageUrl); assert.equal(product.unitPrice.cents, 999);
  assert.equal(sourcePhotoProduct('<a href="https://www.target.com/p/other/-/A-12345678">Other item</a>', 'Target', { name }), undefined);
  assert.equal(sourcePhotoProduct(`<a href="https://www.target.com/p/larry/-/A-95173525">${name}</a><a href="https://www.target.com/p/other/-/A-12345678">Other item</a>`, 'Target', { name }).sku, '95173525');
  const parts = [{ type: 'text/plain', part: '1' }, { type: 'text/html', part: '2' }];
  class Client {
    mailbox = { uidValidity: 99 }; on() {} close() {} async connect() {} async mailboxOpen(_name, options) { assert.equal(options.readOnly, true); }
    async search() { return [1]; }
    async fetchAll() { return [{ uid: 1, internalDate: new Date(receipt.receivedAt), envelope: { subject: receipt.subject, from: [{ address: receipt.from }], to: [{ address: receipt.to[0] }] }, bodyStructure: { childNodes: parts } }]; }
    async fetchOne() { return { bodyStructure: { childNodes: parts } }; }
    async download(_uid, part, options) { assert.equal(part, '2'); assert.equal(options.maxBytes, 150_000); return { content: [Buffer.from(html)] }; }
  }
  const account = { email: 'fixture@example.test', password: 'synthetic', server: { host: 'imap.example.test', port: 993, security: 'tls' } }, signal = new AbortController().signal;
  const imap = await scanImapOrders(account, { since: '2026-11-01T00:00:00Z', until: '2026-11-13T00:00:00Z', signal }, Client);
  assert.equal(imap.messages[0].html, true); assert.equal(parseOrderMessage({ ...imap.messages[0], accountId: 'fixture' }).products[0].imageUrl, imageUrl);
  assert.equal((await readImapProductSource(account, '99:1', signal, Client)).body, html);
  assert.equal(await readImapProductSource(account, '98:1', signal, Client), undefined);
});
