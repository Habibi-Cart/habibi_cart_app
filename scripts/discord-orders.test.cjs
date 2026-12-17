const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOrders } = require('../desktop/orders.cjs');
const { PARSER_VERSION, parseOrderMessage, buildOrder } = require('../desktop/order-parser.cjs');
const { parseDiscordMessages, createDiscordReader, beforeTime } = require('../desktop/order-discord.cjs');
const channel = { id: '100000000000000001', name: 'checkouts', guildId: '100000000000000002' };
const botId = '100000000000000003', token = 'synthetic.bot.token.only-123456';
const now = Date.parse('2026-11-07T12:00:00Z');
const field = (name, value) => ({ name, value });
function notification(changes = {}) {
  return { id: beforeTime(now - 60000), channel_id: channel.id, timestamp: new Date(now - 60000).toISOString(),
    author: { bot: true, username: 'Shikari' }, webhook_id: '100000000000000004',
    embeds: [{ title: 'Successful Checkout!', description: '[Pokemon cards](https://www.target.com/product)', fields: [field('Site', 'Target'), field('Profile', 'buyer@example.test'), field('Order ID', '123-456'), field('Quantity', '2'), field('Proxy', 'server:1234:secret-user:secret-password')] }], ...changes };
}
const email = { id: 'mail1', accountId: 'a', accountEmail: 'catchall@example.test', from: 'orders@target.com', to: ['buyer@example.test'],
  receivedAt: new Date(now - 30000).toISOString(), subject: 'Order confirmation', body: 'Order number: 123-456\nOrder total: USD 25.00\nProduct: Pokemon cards Qty: 2' };
const config = { token, channelIds: [channel.id], days: 30, enabled: true, automatic: false };
async function finish(api) {
  for (let i = 0; i < 1000; i++) { const p = api.ordersStatus(); if (!p.running) return p; await new Promise(r => setTimeout(r, 1)); }
  throw new Error('Scan did not finish');
}
function mockDiscord({ messages = [notification()], fail, failStatus = 403, permissions = '66560', flags = 1 << 19, bot = true, hold } = {}) {
  const calls = [];
  return { calls, async fetch(href, options) {
    const url = new URL(href); calls.push(url.pathname + url.search);
    assert.equal(url.origin, 'https://discord.com'); assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bot ${token}`);
    const path = url.pathname.replace('/api/v10', '');
    if (fail?.(path)) return Response.json({ message: `secret ${token}` }, { status: failStatus });
    if (path === '/users/@me') return Response.json({ id: botId, bot, username: 'Order reader' });
    if (path === '/applications/@me') return Response.json({ flags });
    if (path.endsWith('/roles')) return Response.json([{ id: channel.guildId, permissions }]);
    if (path.includes('/members/')) return Response.json({ roles: [] });
    if (path.endsWith('/messages')) {
      if (hold) return hold(options.signal);
      const before = url.searchParams.get('before'); assert.ok(before);
      const values = typeof messages === 'function' ? messages() : messages;
      return Response.json(values.filter(m => m.channel_id === path.split('/')[2] && BigInt(m.id) < BigInt(before)).sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).slice(0, 100));
    }
    if (path.startsWith('/channels/')) return Response.json({ id: path.split('/')[2], name: channel.name, guild_id: channel.guildId, type: 0, permission_overwrites: [] });
    throw new Error('Unexpected route');
  } };
}
function harness(mock = mockDiscord(), extras = {}) {
  let stored;
  const api = createOrders({ path: 'orders', now: () => now, listAccounts: async () => [{ id: 'a', email: 'catchall@example.test', connected: true }],
    scanPage: async () => ({ messages: [email], nextCursor: null }), discordFetch: mock.fetch.bind(mock),
    readEncrypted: async (_path, fallback) => structuredClone(stored ?? fallback),
    writeEncrypted: async (_path, value, beforeCommit) => { beforeCommit?.(); stored = structuredClone(value); }, ...extras });
  return { api, get stored() { return stored; } };
}

test('Stellar spoiler quantities pair with indexed unit prices; item subtotal is not an order total; secrets are discarded', () => {
  const m = notification({ embeds: [{ title: 'Successful Checkout!', fields: [field('Site', 'Pokemon Center US'), field('Email', 'BUYER@EXAMPLE.TEST'), field('Profile', 'buyer@example.test'), field('Order ID', 'P0042279328'),
    ...['Pikachu', 'Umbreon', 'Greninja'].flatMap((name, i) => [field(`Product (${i + 1})`, name), field(`Price (${i + 1})`, '||9.99||'), field(`Quantity (${i + 1})`, '||1||')]), field('Proxy', 'server:1234:secret-user:secret-password')] }] });
  const [event] = parseDiscordMessages(m, channel), order = buildOrder([event]);
  assert.equal(order.retailer, 'Pokémon Center'); assert.equal(order.products.length, 3);
  assert.deepEqual(order.itemSubtotal, { cents: 2997, currency: 'USD' }); assert.equal(order.amount, undefined);
  assert.equal(order.coverage, 'discord_only'); assert.equal(order.needsReview, true);
  assert.doesNotMatch(JSON.stringify(event), /secret-user|secret-password|server:1234|postalCode|https:/);
  assert.equal(event.source.type, 'discord'); assert.equal(event.originalRecipient, 'buyer@example.test');
});

test('Review Hold, cancellation reason and decline remain distinct; ordinary chat and unknown order IDs are ignored', () => {
  for (const [title, status] of [['Successful Checkout (Review Hold)', 'pending_review'], ['Order Canceled: Item Demand', 'canceled'], ['Payment Declined', 'declined']]) {
    const m = notification(); m.embeds[0].title = title;
    const [event] = parseDiscordMessages(m, channel); assert.equal(buildOrder([event]).status, status);
    if (status === 'canceled') assert.equal(event.cancellationReason, 'Item Demand');
  }
  assert.deepEqual(parseDiscordMessages(notification({ webhook_id: undefined, author: { bot: false } }), channel), []);
  const m = notification(); m.embeds[0].fields = [field('Site', 'Target')]; assert.deepEqual(parseDiscordMessages(m, channel), []);
  const plain = notification({ embeds: [], content: '**Successful Checkout!**\n**Site**\nTarget\n**Order ID**\n123-456\n**Profile**\nbuyer@example.test\n**Proxy**\nserver:1234:secret:secret' });
  assert.equal(parseDiscordMessages(plain, channel).length, 1); assert.doesNotMatch(JSON.stringify(parseDiscordMessages(plain, channel)), /server:1234/);
});

test('real-world decline layouts without order IDs remain separate attempts across Target, Menards and Pokémon Center', () => {
  for (const site of ['Target', 'menards', 'PokemonCenter', 'Pokemon Center US']) {
    const m = notification(); m.embeds[0].title = '**Your card was declined**';
    m.embeds[0].fields = [field('Site', site), field('Profile', 'buyer@example.test'), field('Product', 'Pokemon cards'), field('Price', '9.99'), field('Quantity', '||2||')];
    const [event] = parseDiscordMessages(m, channel), order = buildOrder([event]);
    assert.equal(order.status, 'declined'); assert.equal(order.attempt, true); assert.equal(order.orderNumber, '');
    assert.equal(order.orderedAt, undefined); assert.equal(order.amount, undefined);
    assert.equal(order.retailer, site === 'menards' ? 'Menards' : site.startsWith('Pokemon') ? 'Pokémon Center' : 'Target');
    const copy = structuredClone(m); copy.id = (BigInt(m.id) + 1n).toString();
    assert.notEqual(parseDiscordMessages(copy, channel)[0].key, event.key);
    assert.notEqual(event.key, parseOrderMessage(email).key);
  }
  const m = notification(); m.embeds[0].fields.find(f => f.name === 'Site').value = 'PokemonCenter';
  assert.equal(parseDiscordMessages(m, channel)[0].retailer, 'Pokémon Center');
});

test('email and Discord reconcile in either arrival order without duplicate spending or an inferred profile', async () => {
  const decorated = notification();
  decorated.embeds[0].fields.find(f => f.name === 'Profile').value = 'BUYER@example.test (Fixture buyer)';
  for (const mailFirst of [true, false]) {
    const h = harness(mockDiscord({ messages: [decorated] })); await h.api.ordersDiscordConfigure(config);
    if (mailFirst) await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
    h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
    await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
    h.api.ordersScan(); await finish(h.api);
    const view = await h.api.ordersList(); assert.equal(view.orders.length, 1);
    assert.equal(view.orders[0].coverage, 'matched'); assert.equal(view.orders[0].amount.cents, 2500);
    assert.equal(view.orders[0].sources.length, 2); assert.equal(view.orders[0].assignment, undefined);
    assert.doesNotMatch(JSON.stringify(view), new RegExp(token)); assert.equal(h.stored.discord.token, token);
    h.api.ordersScan(); await finish(h.api); assert.equal((await h.api.ordersList()).orders[0].sources.length, 2);
  }
});

test('rescans skip cleared order keys and evidence IDs while importing other orders for the same product', async () => {
  const original = parseOrderMessage(email);
  const duplicate = parseDiscordMessages(notification(), channel)[0];
  assert.equal(duplicate.key, original.key);
  const changedRecipient = { ...email, to: ['forwarded@example.test'] };
  const nextOrder = { ...email, id: 'another-order', body: email.body.replace('123-456', '123-457') };
  const saved = {
    version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: ['a'], days: 30, automatic: false },
    checkpoints: {}, orders: [], clearedOrderKeys: [original.key], clearedOrderEventIds: [original.id]
  };
  const h = harness(mockDiscord(), {
    readEncrypted: async () => structuredClone(h.stored ?? saved),
    scanPage: async () => ({ messages: [changedRecipient, nextOrder], nextCursor: null })
  });
  try {
    await h.api.ordersDiscordConfigure(config);
    h.api.ordersScan();
    assert.deepEqual((await finish(h.api)).errors, []);
    const { orders } = await h.api.ordersList();
    assert.deepEqual(orders.map(order => order.orderNumber), ['123-457']);
    assert.deepEqual(h.stored.clearedOrderKeys, saved.clearedOrderKeys);
    assert.deepEqual(h.stored.clearedOrderEventIds, saved.clearedOrderEventIds);
  } finally { h.api.closeOrders(); }
});

test('a manually confirmed review hold keeps the checkout date through rescans and accepts later cancellation', async () => {
  const hold = notification();
  hold.embeds[0].title = 'Successful Checkout (Review Hold)';
  const updates = [hold];
  const h = harness(mockDiscord({ messages: () => updates }));
  try {
    await h.api.ordersDiscordConfigure(config);
    h.api.ordersScan(); await finish(h.api);
    const [saved] = (await h.api.ordersList()).orders;
    assert.equal(saved.status, 'pending_review');
    await assert.rejects(h.api.ordersConfirm({ id: saved.id, fingerprint: 'stale' }), /order changed/i);
    const [confirmed] = (await h.api.ordersConfirm({ id: saved.id, fingerprint: saved.fingerprint })).orders;
    assert.equal(confirmed.status, 'ordered');
    assert.equal(confirmed.checkoutOutcome, 'succeeded');
    assert.equal(confirmed.checkoutEvidence, 'manual');
    assert.equal(confirmed.checkoutAt, hold.timestamp);
    assert.equal(confirmed.sources[0].kind, 'pending_review');
    const [markedShipped] = (await h.api.ordersEditDetails({
      id: confirmed.id, fingerprint: confirmed.fingerprint, expectedRevision: null,
      details: { shippingStatus: 'shipped', packages: [] },
    })).orders;
    assert.equal(markedShipped.status, 'shipped');
    const repeatTime = now - 40000, cancelTime = now - 20000;
    const holdAgain = notification({ id: beforeTime(repeatTime), timestamp: new Date(repeatTime).toISOString() });
    holdAgain.embeds[0].title = hold.embeds[0].title;
    updates.push(holdAgain);
    h.api.ordersScan(); await finish(h.api);
    let [current] = (await h.api.ordersList()).orders;
    assert.equal(current.status, 'shipped');
    assert.deepEqual(current.manualConfirmation, confirmed.manualConfirmation);
    const cancel = notification({ id: beforeTime(cancelTime), timestamp: new Date(cancelTime).toISOString() });
    cancel.embeds[0].title = 'Order canceled';
    updates.push(cancel);
    h.api.ordersScan(); await finish(h.api);
    [current] = (await h.api.ordersList()).orders;
    assert.equal(current.status, 'canceled');
    assert.equal(current.checkoutAt, hold.timestamp);
    assert.equal(current.checkoutOutcome, 'succeeded');
  } finally { h.api.closeOrders(); }
});

test('Delete validates the entire selection and keeps matching email and Discord evidence out of later scans', async () => {
  const paid = notification(), declined = notification({ id: (BigInt(paid.id) + 1n).toString() });
  declined.embeds[0].title = 'Payment declined';
  declined.embeds[0].fields = declined.embeds[0].fields.filter(field => field.name !== 'Order ID');
  const other = { ...email, id: 'keep-this-order', body: email.body.replace('123-456', '123-457') };
  const laterShipment = { ...email, id: 'another-source-for-deleted-order', subject: 'Your order shipped',
    body: email.body + '\nTracking number: 1Z999AA10123456784' };
  let inbox = [email, other];
  const h = harness(mockDiscord({ messages: [paid, declined] }), {
    scanPage: async () => ({ messages: inbox, nextCursor: null }),
  });
  try {
    await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
    await h.api.ordersDiscordConfigure(config);
    h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
    const saved = (await h.api.ordersList()).orders;
    const items = saved.filter(order => order.orderNumber !== '123-457').map(({ id, fingerprint }) => ({ id, fingerprint }));
    assert.equal(items.length, 2);
    await assert.rejects(h.api.ordersDelete({ items: [items[0], { ...items[1], fingerprint: 'stale' }] }), /changed/);
    assert.equal((await h.api.ordersList()).orders.length, 3);
    assert.equal(h.stored.clearedOrderKeys, undefined);
    const after = await h.api.ordersDelete({ items });
    assert.deepEqual(after.orders.map(order => order.orderNumber), ['123-457']);
    assert.equal(h.stored.clearedOrderKeys.length, 2);
    assert.equal(h.stored.clearedOrderEventIds.length, 3);
    inbox = [{ ...email, to: ['forwarded@example.test'] }, other, laterShipment];
    h.api.ordersScan();
    assert.deepEqual((await finish(h.api)).errors, []);
    assert.deepEqual((await h.api.ordersList()).orders.map(order => order.orderNumber), ['123-457']);
  } finally { h.api.closeOrders(); }
});

test('different recipients and unknown recipients do not merge; status and quantity conflicts are visible', () => {
  const mail = parseOrderMessage(email), m = notification(); m.embeds[0].fields.find(f => f.name === 'Profile').value = 'someone-else@example.test (Fixture buyer)';
  assert.notEqual(parseDiscordMessages(m, channel)[0].key, mail.key);
  m.embeds[0].fields.find(f => f.name === 'Profile').value = 'buyer@example.test (someone-else@example.test)';
  assert.equal(parseDiscordMessages(m, channel)[0].originalRecipient, undefined);
  m.embeds[0].fields = m.embeds[0].fields.filter(f => f.name !== 'Profile');
  const unknown = parseDiscordMessages(m, channel)[0]; assert.notEqual(unknown.key, mail.key); assert.ok(unknown.issues.length);
  const canceled = notification({ timestamp: new Date(now - 10000).toISOString() }); canceled.embeds[0].title = 'Order Canceled: Item Demand';
  canceled.embeds[0].fields.find(f => f.name === 'Quantity').value = '3';
  const merged = buildOrder([mail, parseDiscordMessages(canceled, channel)[0]]);
  assert.equal(merged.coverage, 'conflict'); assert.equal(merged.status, 'canceled');
  assert.ok(merged.issues.some(i => /different order statuses/.test(i))); assert.ok(merged.issues.some(i => /quantities/.test(i)));
  assert.equal(merged.discordStatus, 'canceled');
});

test('saved labeled Discord notices repair three split orders without resetting scan history or losing edits', async () => {
  const numbers = ['TEST-0677', 'TEST-4590', 'TEST-4409'];
  const recipients = numbers.map((_, index) => `fixture-${index}@example.test`);
  const receivedAt = new Date(now - 120_000).toISOString();
  const receipts = numbers.map((orderNumber, index) => ({
    ...email, id: 'receipt-' + index, to: [recipients[index]], receivedAt,
    body: `Order number: ${orderNumber}\nOrder total: USD 25.00\nProduct: Pokemon cards Qty: 2`
  }));
  const cancelEmail = { ...receipts[2], id: 'cancel-receipt', subject: 'Order canceled',
    receivedAt: new Date(now - 10_000).toISOString(), body: 'Order number: ' + numbers[2] };
  const messages = numbers.map((number, index) => {
    const timestamp = now - 60_000 + index * 1000;
    const message = notification({ id: beforeTime(timestamp), timestamp: new Date(timestamp).toISOString() });
    const embed = message.embeds[0];
    embed.title = index === 0 ? 'Successful Checkout (Review Hold)' : 'Order Canceled: Item Demand';
    embed.fields.find(f => f.name === 'Order ID').value = number;
    embed.fields.find(f => f.name === 'Profile').value = recipients[index] + ' (Fixture buyer)';
    return message;
  });
  const discordRows = messages.map((message, index) => {
    const event = parseDiscordMessages(message, channel)[0];
    const oldEvidence = {
      ...event, parserVersion: PARSER_VERSION, originalRecipient: undefined,
      key: ['target', numbers[index], `discord:${channel.id}:${message.id}:0`].join('|'),
      source: { ...event.source, originalRecipient: undefined, accountEmail: '' },
      issues: ['Discord recipient is uncertain; link requires review']
    };
    return buildOrder([oldEvidence], index === 1 ? { assignment: { kind: 'manual', name: 'Saved buyer' } } : {});
  });
  const emailRows = receipts.map((receipt, index) => buildOrder(
    (index === 2 ? [receipt, cancelEmail] : [receipt]).map(parseOrderMessage),
    index === 1 ? { manualDetails: { revision: 'fixture', notes: 'Keep these notes' } } : {}
  ));
  const checkpoints = { a: { lastScan: receivedAt }, [`discord:${channel.id}`]: { lastScan: receivedAt } };
  const saved = {
    version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: ['a'], days: 30, automatic: false },
    checkpoints, orders: [...discordRows, ...emailRows],
    discord: { token, botId, channels: [channel], enabled: true, automatic: false, days: 30 }
  };
  const mock = mockDiscord({ messages });
  const h = harness(mock, {
    readEncrypted: async () => structuredClone(h.stored ?? saved),
    scanPage: async () => ({ messages: [...receipts, cancelEmail], nextCursor: null })
  });
  try {
    const validate = async () => {
      const { orders } = await h.api.ordersList();
      assert.equal(orders.length, 3);
      const [held, canceled, bothCanceled] = numbers.map(number => orders.find(order => order.orderNumber === number));
      assert.deepEqual([held.status, canceled.status, bothCanceled.status], ['ordered', 'canceled', 'canceled']);
      assert.equal(held.coverage, 'matched');
      assert.equal(held.discordStatus, 'pending_review');
      assert.equal(canceled.assignment.name, 'Saved buyer');
      assert.equal(canceled.manualDetails.notes, 'Keep these notes');
      assert.deepEqual([held.sources.length, canceled.sources.length, bothCanceled.sources.length], [2, 2, 3]);
      assert.ok(orders.every(order => order.checkoutOutcome === 'succeeded'));
      assert.deepEqual(numbers.map(number => orders.find(order => order.orderNumber === number).id), emailRows.map(order => order.id));
    };
    await validate();
    assert.deepEqual(h.stored.checkpoints, checkpoints);
    assert.equal(mock.calls.length, 0);
    h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
    await validate();
    assert.deepEqual((await h.api.ordersList()).sourceConflicts, []);
  } finally { h.api.closeOrders(); }
});

test('a Shikari cancellation is retained when the confirmation email arrives seconds later; fulfillment remains authoritative', () => {
  const mail = parseOrderMessage(email), canceled = notification({ timestamp: new Date(Date.parse(email.receivedAt)-17000).toISOString() });
  canceled.embeds[0].title = 'Order Canceled: Item Demand';
  const event = parseDiscordMessages(canceled,channel)[0];
  for (const events of [[mail,event],[event,mail]]) {
    const order=buildOrder(events);
    assert.equal(order.status,'canceled');assert.equal(order.amount.cents,2500);assert.equal(order.discordCancellationReason,'Item Demand');
    assert.equal(order.products[0].quantity,2);assert.equal(order.events.length,2);
  }
  const shipped=parseOrderMessage({...email,id:'shipped',receivedAt:new Date(now).toISOString(),subject:'Your order shipped'});
  assert.equal(buildOrder([event,mail,shipped]).status,'shipped');
});

test('edited notifications replace evidence, invalidate review, preserve assignment and persist after reopening', async () => {
  let m = notification(); const h = harness(mockDiscord({ messages: () => [m] }));
  await h.api.ordersDiscordConfigure(config); h.api.ordersScan(); await finish(h.api);
  let view = await h.api.ordersList(), order = view.orders[0];
  await h.api.ordersAssign({ id: order.id, assignment: { kind: 'manual', name: 'Owner choice', cardLast4: '1234' } });
  await h.api.ordersReview({ id: order.id, fingerprint: order.fingerprint });
  m.embeds[0].title = 'Order Canceled: Item Demand'; h.api.ordersScan(); await finish(h.api);
  view = await h.api.ordersList(); order = view.orders[0];
  assert.equal(order.sources.length, 1); assert.equal(order.status, 'canceled'); assert.equal(order.needsReview, true); assert.equal(order.assignment.name, 'Owner choice');
  const stored = h.stored;
  const reopened = createOrders({ path: 'orders', readEncrypted: async () => structuredClone(stored), writeEncrypted: async () => {}, listAccounts: async () => [], scanPage: async () => assert.fail() });
  assert.equal((await reopened.ordersList()).orders[0].assignment.cardLast4, '1234'); assert.doesNotMatch(JSON.stringify(await reopened.ordersList()), new RegExp(token));
});

test('bot and content-intent validation and missing read-history permission leave settings untouched', async () => {
  for (const options of [{ bot: false }, { flags: 0 }, { permissions: '1024' }]) {
    const h = harness(mockDiscord(options)); await assert.rejects(h.api.ordersDiscordConfigure(config), /bot token|Message Content|Read Message History/);
    assert.equal(h.stored, undefined);
  }
});

test('unreadable content never advances history, and removal stops polling but retains orders', async () => {
  let broken = false; const m = mockDiscord({ messages: () => broken ? [notification({ embeds: [], content: '' })] : [notification()] });
  const h = harness(m); await h.api.ordersDiscordConfigure(config); h.api.ordersScan(); await finish(h.api);
  const lastScan = h.stored.checkpoints[`discord:${channel.id}`].lastScan;
  broken = true; h.api.ordersScan(); const p = await finish(h.api);
  assert.match(p.errors[0].message, /without readable content/); assert.equal(h.stored.checkpoints[`discord:${channel.id}`].lastScan, lastScan);
  await h.api.ordersDiscordConfigure({ ...config, enabled: false, token: undefined });
  const calls = m.calls.length; h.api.ordersScan(); await finish(h.api); assert.equal(m.calls.length, calls);
  await h.api.ordersDiscordConfigure({ ...config, enabled: false, automatic: false, channelIds: [], disconnect: true, token: undefined });
  assert.equal(h.stored.discord.token, undefined); assert.equal((await h.api.ordersList()).orders.length, 1);
});

test('one inaccessible channel does not prevent another channel or selected emails from scanning', async () => {
  const other = '100000000000000005'; let failChannel = false;
  const m = mockDiscord({ fail: path => failChannel && path === `/channels/${channel.id}` });
  const h = harness(m); await h.api.ordersDiscordConfigure({ ...config, channelIds: [channel.id, other] });
  await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
  failChannel = true; h.api.ordersScan(); const p = await finish(h.api);
  assert.equal(p.errors.length, 1); assert.equal(p.errors[0].accountId, `discord:${channel.id}`);
  assert.ok(p.accounts.includes(`discord:${other}`)); assert.ok(p.accounts.includes('a'));
  assert.equal((await h.api.ordersList()).orders[0].amount.cents, 2500);
});

test('source links are constructed from saved Discord IDs only, and email settings keep Discord continuation', async () => {
  const urls = [], h = harness(mockDiscord(), { openExternal: async url => urls.push(url) });
  await h.api.ordersDiscordConfigure(config); h.api.ordersScan(); await finish(h.api);
  const view = await h.api.ordersList(), order = view.orders[0];
  await h.api.ordersOpenDiscord({ id: order.id, sourceId: order.sources[0].id });
  assert.equal(urls[0], `https://discord.com/channels/${channel.guildId}/${channel.id}/${notification().id}`);
  await assert.rejects(h.api.ordersOpenDiscord({ id: order.id, sourceId: 'https://evil.test' }), /saved Discord source/);
  const cp = h.stored.checkpoints[`discord:${channel.id}`];
  await h.api.ordersConfigure({ accountIds: ['a'], days: 90, automatic: false });
  assert.deepEqual(h.stored.checkpoints[`discord:${channel.id}`], cp);
});

test('continue incomplete resumes bounded Discord backfill without touching completed channels', async () => {
  const completeChannel = '100000000000000005';
  const base = BigInt(beforeTime(now - 60000));
  const messages = Array.from({ length: 2001 }, (_, i) => notification({ id: (base + BigInt(i)).toString(), embeds: [], content: 'Not an order' }));
  const m = mockDiscord({ messages }), h = harness(m);
  await h.api.ordersDiscordConfigure({ ...config, channelIds: [channel.id, completeChannel] });
  h.api.ordersScan(); let p = await finish(h.api); assert.deepEqual(p.errors, []); assert.equal(p.checked, 2000);
  assert.equal((await h.api.ordersList()).checkpoints[`discord:${channel.id}`].more, true);
  const cursor = h.stored.checkpoints[`discord:${channel.id}`].window.cursor;
  const requestStart = m.calls.length;
  h.api.ordersScan({ incompleteOnly: true }); p = await finish(h.api);
  assert.equal(p.checked, 1); assert.deepEqual(p.errors, []);
  assert.deepEqual(p.accounts, [`discord:${channel.id}`]);
  assert.deepEqual(m.calls.slice(requestStart).filter(call => call.includes('/messages')), [
    `/api/v10/channels/${channel.id}/messages?limit=100&before=${cursor}`,
  ]);
  assert.equal((await h.api.ordersList()).checkpoints[`discord:${channel.id}`].more, false);
});

test('canceling a Discord scan prevents a late response commit and settings cannot race it', async () => {
  let release; const m = mockDiscord({ hold: () => new Promise(r => { release = r; }) }), h = harness(m);
  await h.api.ordersDiscordConfigure(config); const p = h.api.ordersScan();
  while (!release) await new Promise(r => setTimeout(r, 1));
  await assert.rejects(h.api.ordersDiscordConfigure(config), /Stop scanning/);
  assert.equal(h.api.ordersCancel({ runId: p.runId }), true); release(Response.json([notification()]));
  assert.equal((await finish(h.api)).canceled, true); assert.equal(h.stored.orders.length, 0); assert.equal(h.stored.checkpoints[`discord:${channel.id}`], undefined);
});

test('read-only Discord requests honor 429 and route cooldowns and never expose provider error bodies', async () => {
  let time = now, calls = 0; const waits = [];
  const reader = createDiscordReader({ now: () => time, wait: async ms => { waits.push(ms); time += ms; },
    fetch: async () => ++calls === 1 ? Response.json({ retry_after: 2, message: token }, { status: 429 })
      : calls === 2 ? Response.json({ id: botId, bot: true, username: 'Bot' }, { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '1' } })
      : Response.json({ flags: 1 << 19 }) });
  await reader.identity(token); assert.deepEqual(waits, [2000, 1000]); assert.equal(calls, 3);
  const denied = createDiscordReader({ fetch: async () => Response.json({ message: token }, { status: 401 }) });
  await assert.rejects(denied.identity(token), e => !e.message.includes(token) && /token was rejected/.test(e.message));
});

test('optional Discord checks automatically without scanning email and stops after app exit', async () => {
  const m = mockDiscord(), h = harness(m, { intervalMs: 100000, discordIntervalMs: 15,
    scanPage: async () => assert.fail('Email auto scanning is off') });
  h.api.resumeOrders(); await new Promise(r => setTimeout(r, 20)); assert.equal(m.calls.length, 0);
  await h.api.ordersDiscordConfigure({ ...config, automatic: true });
  await new Promise(r => setTimeout(r, 60)); assert.ok(m.calls.some(c => c.includes('/messages')));
  await finish(h.api); h.api.closeOrders(); const calls = m.calls.length; await new Promise(r => setTimeout(r, 30)); assert.equal(m.calls.length, calls);
});

test('automatic email scans do not scan manual Discord sources; explicit Scan now still does', async () => {
  const mock = mockDiscord(), h = harness(mock, { intervalMs: 15, discordIntervalMs: 100_000 });
  await h.api.ordersDiscordConfigure(config);
  await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: true });
  const setupCalls = mock.calls.length; h.api.resumeOrders();
  await new Promise(r => setTimeout(r, 60)); await finish(h.api);
  assert.equal(mock.calls.length, setupCalls);
  h.api.ordersScan(); await finish(h.api); assert.ok(mock.calls.some(c => c.includes('/messages'))); h.api.closeOrders();
});

test('a failed Discord identity check persists channel failures, preserves last success and supports retry only failed sources', async () => {
  let denied = false; const mock = mockDiscord({ failStatus: 401, fail: path => denied && path === '/users/@me' });
  const h = harness(mock); await h.api.ordersDiscordConfigure(config); h.api.ordersScan(); await finish(h.api);
  const prior = h.stored.checkpoints[`discord:${channel.id}`].lastScan;
  denied = true; h.api.ordersScan(); await finish(h.api);
  const failed = (await h.api.ordersList()).scanCoverage[0];
  assert.match(failed.error, /token was rejected/); assert.equal(failed.lastScan, prior); assert.ok(failed.lastAttempt);
  denied = false; h.api.ordersScan({ failedOnly: true }); assert.deepEqual((await finish(h.api)).errors, []);
  assert.equal((await h.api.ordersList()).scanCoverage[0].error, undefined);
});

test('saving new channel IDs while paused preserves them without a network request and validates them on enable', async () => {
  const mock = mockDiscord(), h = harness(mock), other = '100000000000000005';
  await h.api.ordersDiscordConfigure(config); const count = mock.calls.length;
  await h.api.ordersDiscordConfigure({ ...config, enabled: false, channelIds: [channel.id, other] });
  assert.equal(mock.calls.length, count); assert.deepEqual(h.stored.discord.channels.map(c => c.id), [channel.id, other]);
  assert.equal(h.stored.discord.channels[1].verified, false);
  await h.api.ordersDiscordConfigure({ ...config, channelIds: [channel.id, other] });
  assert.ok(mock.calls.some(c => c.endsWith(`/channels/${other}`)));
});

test('an edited identity is quarantined without blocking later orders; acknowledgement survives repeat scans and relaunch', async () => {
  const messages = [notification()], mock = mockDiscord({ messages }), h = harness(mock);
  await h.api.ordersDiscordConfigure(config); h.api.ordersScan(); await finish(h.api);
  const original = (await h.api.ordersList()).orders[0];
  await h.api.ordersAssign({ id: original.id, assignment: { kind: 'manual', name: 'Saved owner' } });
  messages[0].embeds[0].fields.find(f => f.name === 'Order ID').value = '999-999';
  const second = notification({ id: (BigInt(messages[0].id) + 1n).toString() });
  second.embeds[0].fields.find(f => f.name === 'Order ID').value = '777-777'; messages.push(second);
  h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
  let view = await h.api.ordersList(); assert.equal(view.orders.length, 2); assert.ok(view.orders.some(o => o.orderNumber === '777-777'));
  assert.equal(view.orders.find(o => o.id === original.id).assignment.name, 'Saved owner');
  assert.equal(view.sourceConflicts.length, 1); assert.equal(view.sourceConflicts[0].proposedOrderNumber, '999-999');
  assert.equal(view.checkpoints[`discord:${channel.id}`].more, false);
  const conflict = view.sourceConflicts[0];
  await h.api.ordersDismissSourceConflict(conflict);
  h.api.ordersScan(); await finish(h.api); view = await h.api.ordersList();
  assert.equal(view.sourceConflicts[0].acknowledged, true);
  const reopened = harness(mock, { readEncrypted: async () => structuredClone(h.stored) });
  assert.equal((await reopened.api.ordersList()).sourceConflicts[0].acknowledged, true);
  await assert.rejects(h.api.ordersDismissSourceConflict({ sourceId: conflict.sourceId, revision: 'stale' }), /changed/);
});

test('a same-name Discord product without a SKU cannot collapse or add a third line to two different receipt SKUs', () => {
  const purchase = parseOrderMessage(email);
  purchase.products = [{ name: 'Pokemon cards', sku: 'ONE', quantity: 4 }, { name: 'Pokemon cards', sku: 'TWO', quantity: 2 }];
  const discord = parseDiscordMessages(notification(), channel)[0], order = buildOrder([purchase, discord]);
  assert.deepEqual(order.products.map(p => [p.sku, p.quantity]), [['ONE', 4], ['TWO', 2]]);
  assert.match(order.issues.join(' '), /Ambiguous purchased product identity/);
});

test('Discord review hold without recipient merges with confirmed email order by retailer and normalized order number, without merging conflicting recipients', async () => {
  const holdNoRecipient = notification();
  holdNoRecipient.embeds[0].title = 'Successful Checkout (Review Hold)';
  holdNoRecipient.embeds[0].fields = [
    field('Site', 'Target Online'),
    field('Profile', 'Target-Profile-01'),
    field('Order ID', '#912-000-057'),
    field('Product', 'PlayStation 5 Digital'),
    field('Quantity', '1')
  ];
  const ps5Email = {
    ...email,
    id: 'ps5-mail-1',
    to: ['buyer@example.test'],
    subject: 'Order confirmation',
    body: 'Order number: 912000057\nOrder total: USD 449.99\nProduct: PlayStation 5 Digital Qty: 1'
  };
  const conflictingDiscord = notification({ id: (BigInt(holdNoRecipient.id) + 1n).toString() });
  conflictingDiscord.embeds[0].title = 'Successful Checkout (Review Hold)';
  conflictingDiscord.embeds[0].fields = [
    field('Site', 'Target'),
    field('Account Email', 'different-person@example.test'),
    field('Order ID', '912000057'),
    field('Product', 'PlayStation 5 Digital'),
    field('Quantity', '1')
  ];

  for (const mailFirst of [true, false]) {
    const h = harness(mockDiscord({ messages: [holdNoRecipient] }), {
      scanPage: async () => ({ messages: [ps5Email], nextCursor: null })
    });
    try {
      await h.api.ordersDiscordConfigure(config);
      if (mailFirst) await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
      h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
      if (!mailFirst) {
        await h.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
        h.api.ordersScan(); assert.deepEqual((await finish(h.api)).errors, []);
      }
      const view = await h.api.ordersList();
      assert.equal(view.orders.length, 1);
      assert.equal(view.orders[0].status, 'ordered');
      assert.equal(view.orders[0].coverage, 'matched');
      assert.equal(view.orders[0].sources.length, 2);
      assert.equal(view.orders[0].amount.cents, 44999);
      assert.equal(view.orders[0].originalRecipient, 'buyer@example.test');
    } finally { h.api.closeOrders(); }
  }

  // Conflicting real recipients must stay separate orders
  const h2 = harness(mockDiscord({ messages: [conflictingDiscord] }), {
    scanPage: async () => ({ messages: [ps5Email], nextCursor: null })
  });
  try {
    await h2.api.ordersDiscordConfigure(config);
    await h2.api.ordersConfigure({ accountIds: ['a'], days: 30, automatic: false });
    h2.api.ordersScan(); assert.deepEqual((await finish(h2.api)).errors, []);
    const view = await h2.api.ordersList();
    assert.equal(view.orders.length, 2);
  } finally { h2.api.closeOrders(); }
});

test('already-saved split Discord review hold and confirmed email order repair automatically on load while preserving edits', async () => {
  const holdMsg = notification();
  holdMsg.embeds[0].title = 'Successful Checkout (Review Hold)';
  holdMsg.embeds[0].fields = [
    field('Site', 'Target'),
    field('Profile', 'Personal1'),
    field('Order ID', '912000057'),
    field('Product', 'PlayStation 5'),
    field('Quantity', '1')
  ];
  const discordEvent = parseDiscordMessages(holdMsg, channel)[0];
  const emailEvent = parseOrderMessage({
    ...email,
    id: 'ps5-email-saved',
    to: ['buyer@example.test'],
    body: 'Order number: 912-000-057\nOrder total: USD 449.99\nProduct: PlayStation 5 Qty: 1'
  });
  const discordOrder = buildOrder([discordEvent], { assignment: { kind: 'manual', name: 'Saved buyer' } });
  const emailOrder = buildOrder([emailEvent], { manualDetails: { revision: 'r1', notes: 'Keep note' } });
  const saved = {
    version: 1, parserVersion: PARSER_VERSION,
    settings: { accountIds: ['a'], days: 30, automatic: false },
    checkpoints: {}, orders: [discordOrder, emailOrder]
  };
  const h = harness(mockDiscord({ messages: [] }), {
    readEncrypted: async () => structuredClone(h.stored ?? saved)
  });
  try {
    const view = await h.api.ordersList();
    assert.equal(view.orders.length, 1);
    assert.equal(view.orders[0].id, emailOrder.id);
    assert.equal(view.orders[0].status, 'ordered');
    assert.equal(view.orders[0].coverage, 'matched');
    assert.equal(view.orders[0].sources.length, 2);
    assert.equal(view.orders[0].assignment.name, 'Saved buyer');
    assert.equal(view.orders[0].manualDetails.notes, 'Keep note');
  } finally { h.api.closeOrders(); }
});

test('Costco Discord embeds using Qty and Account fields parse product quantity, USD unit price, and recipient email', () => {
  const m = notification({
    embeds: [{
      title: '**Successful Checkout**',
      fields: [
        field('Site', 'Costco US'),
        field('Product', 'Pokemon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack'),
        field('Qty', '1'),
        field('Price', '$125.99'),
        field('Profile', '||COSTCO- Mike B||'),
        field('Account', '||mikebah613@gmail.com||'),
        field('Order ID', '||1343596589||')
      ]
    }]
  });
  const [event] = parseDiscordMessages(m, channel);
  assert.equal(event.retailer, 'Costco');
  assert.equal(event.orderNumber, '1343596589');
  assert.equal(event.originalRecipient, 'mikebah613@gmail.com');
  assert.equal(event.products.length, 1);
  assert.equal(event.products[0].quantity, 1);
  assert.deepEqual(event.products[0].unitPrice, { cents: 12599, currency: 'USD' });
});

test('Costco email receipts and backup Discord checkouts with reordered parenthetical titles reconcile into one product per order and auto-repair saved duplicates on load', async () => {
  const emailReceiptFor = (idx, orderNumber, recipient) => parseOrderMessage({
    id: `costco-fig-mail-${idx}`,
    accountId: 'a',
    accountEmail: 'forward@example.test',
    from: 'orderstatus@costco.com',
    to: [recipient],
    receivedAt: '2026-12-16T23:45:00Z',
    subject: `Your Costco.com order ${orderNumber} is confirmed!`,
    body: [
      `Order Number: ${orderNumber}`,
      'ORDER PLACED: 12/16/2026',
      'Your Order',
      'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration',
      'Item #2007498',
      'Price $79.99',
      'Quantity 1',
      'Order Total: $85.29'
    ].join('\n')
  });
  const discordWebhookFor = (idx, orderNumber, recipient, qty = '1') => parseDiscordMessages(notification({
    id: (BigInt(beforeTime(now - 30_000)) + BigInt(idx)).toString(),
    timestamp: '2026-12-16T23:52:33.695Z',
    embeds: [{
      title: '**Successful Checkout**',
      fields: [
        field('Site', 'Costco US'),
        field('Product', 'Pokemon TCG: 30th Celebration Figure Collection, 2-pack (Mew & Mewtwo Bundle)'),
        field('Qty', qty),
        field('Price', '$79.99'),
        field('Profile', `||COSTCO- Buyer ${idx}||`),
        field('Account', `||${recipient}||`),
        field('Order ID', `||${orderNumber}||`)
      ]
    }]
  }), channel)[0];

  // 8 confirmed email orders + 7 backup Discord checkouts (including Discord-first event ordering on #7)
  const orders = Array.from({ length: 8 }, (_, idx) => {
    const orderNumber = String(1344480100 + idx);
    const recipient = `buyer-${idx}@example.test`;
    const mailEvent = emailReceiptFor(idx, orderNumber, recipient);
    if (idx === 7) return buildOrder([mailEvent]);
    const discordEvent = discordWebhookFor(idx, orderNumber, recipient);
    return buildOrder(idx === 6 ? [discordEvent, mailEvent] : [mailEvent, discordEvent]);
  });

  assert.equal(orders.length, 8);
  for (let idx = 0; idx < 8; idx++) {
    assert.equal(orders[idx].products.length, 1, `Order ${idx} must have 1 unified product, not +1 more`);
    assert.equal(orders[idx].products[0].sku, '2007498');
    assert.equal(orders[idx].products[0].quantity, 1);
    assert.equal(orders[idx].products[0].name, 'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration');
    assert.equal(orders[idx].coverage, idx === 7 ? 'email_only' : 'matched');
    assert.deepEqual(orders[idx].issues, []);
  }

  // Quantity conflict between Email and reordered-title Discord must still flag conflict
  const qtyConflict = buildOrder([
    emailReceiptFor(99, '1344499999', 'conflict@example.test'),
    discordWebhookFor(99, '1344499999', 'conflict@example.test', '2')
  ]);
  assert.equal(qtyConflict.products.length, 1);
  assert.equal(qtyConflict.coverage, 'conflict');
  assert.ok(qtyConflict.issues.some(i => /different product quantities|Conflicting purchased product quantities/.test(i)));

  // Already-saved orderDedupVersion 2 record with 2 duplicate products repairs automatically on load
  const legacyMail = emailReceiptFor(1, '1344484550', 'saved-buyer@example.test');
  const legacyDiscord = discordWebhookFor(1, '1344484550', 'saved-buyer@example.test');
  const legacySavedOrder = {
    ...buildOrder([legacyMail, legacyDiscord], {
      assignment: { kind: 'manual', name: 'Saved Buyer' },
      manualDetails: { revision: 'rev-1', notes: 'Keep note', packages: [] }
    }),
    products: [legacyMail.products[0], legacyDiscord.products[0]]
  };
  assert.equal(legacySavedOrder.products.length, 2);
  const savedStore = {
    version: 1,
    parserVersion: PARSER_VERSION,
    orderDedupVersion: 2,
    settings: { accountIds: ['a'], days: 30, automatic: false },
    checkpoints: { a: { lastScan: '2026-12-17T00:00:00Z' } },
    orders: [legacySavedOrder]
  };
  const h = harness(mockDiscord({ messages: [] }), {
    readEncrypted: async () => structuredClone(h.stored ?? savedStore),
    scanPage: async () => assert.fail('On-load dedup repair must not trigger an inbox rescan')
  });
  try {
    const view = await h.api.ordersList();
    assert.equal(view.orders.length, 1);
    assert.equal(view.orders[0].id, legacySavedOrder.id);
    assert.equal(view.orders[0].products.length, 1);
    assert.equal(view.orders[0].products[0].sku, '2007498');
    assert.equal(view.orders[0].products[0].quantity, 1);
    assert.equal(view.orders[0].sources.length, 2);
    assert.equal(view.orders[0].assignment.name, 'Saved Buyer');
    assert.equal(view.orders[0].manualDetails.notes, 'Keep note');
    assert.equal(h.stored.orderDedupVersion, 3);
  } finally {
    h.api.closeOrders();
  }
});
