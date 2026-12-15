const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createOrders } = require('../desktop/orders.cjs');
const { parseOrderMessage, buildOrder, PARSER_VERSION } = require('../desktop/order-parser.cjs');
const { productIdentity, approvedUrl, validatePhoto, pageImage, sourceProductLink, sourcePhotoProduct, findProductPhoto, catalogImages, matchTcgplayerHit, findCatalogProductPhoto, catalogName } = require('../desktop/product-photos.cjs');
const { parseTrackingPage, trackingUrl } = require('../desktop/tracking-pages.cjs');
const { parseDiscordMessages } = require('../desktop/order-discord.cjs');

const tracking = '9234690416497601172928';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6XcAAAAASUVORK5CYII=';
const unova = 'Pokémon Trading Card Game: Unova Heavy Hitters Premium Collection';
const catalogImage = (suffix='',id='20038131') => `<img data-initial-image-base="https://media.gamestop.com/i/gamestop/${id}/Pokemon-Trading-Card-Game-Unova-Heavy-Hitters-Premium-Collection-Box${suffix}?">`;
function fixture(options = {}) {
  const event = parseOrderMessage({ id: 'receipt', accountId: 'a', from: 'orders@target.com', to: ['fixture@example.test'], receivedAt: '2026-11-11T12:00:00Z', subject: 'Order confirmation', body: 'Order number: 123456\nOrder total: USD 129.99\nProduct: Example booster box Qty: 2' });
  const first = buildOrder([event]);
  first.manualDetails = { packages: [{ carrier: 'USPS', tracking }, { carrier: 'UPS', tracking: '1Z999AA10123456784' }], revision: 'initial' };
  let data = { version: 1, parserVersion: PARSER_VERSION, settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, orders: [first] };
  let time = Date.parse('2026-11-11T14:00:00Z');
  const api = createOrders({ path: 'fixture', readEncrypted: async () => structuredClone(data), writeEncrypted: async (_path, value) => { data = structuredClone(value); }, listAccounts: async () => [], scanPage: async () => ({ messages: [] }), openExternal: async () => {}, now: () => time, ...options });
  return { api, first, data: () => data, advance: () => { time += 31 * 60_000; } };
}

test('catalog photo lookup matches complete product titles and rejects bundles, pack variants, ambiguous IDs and off-site media', async () => {
  assert.equal(catalogImages(catalogImage(),{name:unova}).length,1);
  for (const html of [catalogImage('-2-Pack'),catalogImage('-and-Plush-Bundle'),catalogImage()+catalogImage('','20038132'),catalogImage().replace('media.gamestop.com','evil.test')]) {
    assert.equal(catalogImages(html,{name:unova}).length,0);
  }
  const urls=[];
  const result=await findCatalogProductPhoto({product:{name:unova,sku:'private-retailer-sku'},fetch:async url=>{
    urls.push(url);return url.startsWith('https://www.gamestop.com/search/')?new Response(catalogImage()):new Response(Buffer.from(png.split(',')[1],'base64'));
  }});
  assert.equal(result.photo,png);assert.equal(result.exact,true);assert.equal(result.catalogName,catalogName(unova));
  assert.equal(new URL(urls[0]).searchParams.get('q'),'pokemon trading card game unova heavy hitters premium collection');
  assert.doesNotMatch(urls.join(' '),/private-retailer-sku/);
  assert.equal(await findCatalogProductPhoto({product:{name:'Booster box'},fetch:()=>assert.fail('Generic names do not trigger catalog searches')}),undefined);
  assert.equal(await findCatalogProductPhoto({product:{name:unova+' buyer@example.test'},fetch:()=>assert.fail('Personal information does not enter catalog searches')}),undefined);
});

test('missing photos retry the improved catalog automatically and verified catalog photos are reusable across retailers', async () => {
  let calls=0;
  const h=fixture({assetFetch:async url=>{calls++;return url.startsWith('https://www.gamestop.com/search/')?new Response(catalogImage()):new Response(Buffer.from(png.split(',')[1],'base64'));}});
  h.first.products[0].name=unova;
  h.first.events[0].products[0].name=unova;
  const key=productIdentity(h.first.retailer,h.first.products[0]);
  h.data().photoLookupVersion=2;h.data().photoAttempts={[key]:Date.parse('2026-11-11T13:59:00Z')};
  h.api.resumeOrders();
  for(let i=0;i<100&&!h.data().productPhotos?.[key];i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(h.data().productPhotos[key].data,png);assert.equal(calls,2);
  h.data().orders.push({...structuredClone(h.first),id:'other-retailer',retailer:'Best Buy'});
  const match=await h.api.ordersFindProductPhoto({id:'other-retailer',index:0});
  assert.equal(match.photo,png);assert.equal(calls,2,'A verified catalog photo is reused without another lookup');
  h.api.closeOrders();
});
test('carrier page parsing ignores future USPS progress labels and reads the current summary and ETA', () => {
  const text = `Tracking Number:\n${tracking}\nExpected Delivery by\nMONDAY\n16\nNovember 2026\nby 9:00pm\nYour item departed our USPS facility in SAINT PAUL on November 10, 2026. The item is currently in transit to the destination.\nGet More Out of USPS Tracking:\nDelivered\nOut for Delivery\nPreparing for Delivery\nOn the Way`;
  assert.deepEqual(parseTrackingPage(text, tracking), { status: 'in_transit', latestEvent: 'Your item departed our USPS facility in SAINT PAUL on November 10, 2026. The item is currently in transit to the destination.', expectedDelivery: '2026-11-16' });
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nDelivered\nOut for delivery\nIn transit`, tracking), undefined);
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nYour item is out for delivery on November 16.`, tracking).status, 'out_for_delivery');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nYour item was delivered to the mailbox.`, tracking).status, 'delivered');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nYour item could not be delivered because the location was inaccessible.`, tracking).status, 'exception');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nYour item has not been delivered yet.`, tracking).status, 'exception');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nDELIVERY STATUS\nIn transit`, tracking, 'FedEx').status, 'in_transit');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nCurrent Status\nOut for delivery`, tracking, 'UPS').status, 'out_for_delivery');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nCurrent Status\nOut for delivery\nScheduled delivery\nNovember 16, 2026`, tracking, 'UPS').expectedDelivery, '2026-11-16');
  assert.equal(parseTrackingPage(`Tracking ${tracking}\nDELIVERY STATUS\nIn transit\nEstimated delivery date\n2026-02-30`, tracking, 'FedEx').expectedDelivery, undefined);
  assert.equal(parseTrackingPage('Access denied', tracking), undefined);
  assert.throws(() => trackingUrl('USPS', 'https://evil.test'));
});
test('startup page checks are opt-in and blocked carriers are not repeatedly requested in one batch', async () => {
  let calls = 0;
  const h = fixture({ readTrackingPage: async parcel => {
    calls++;
    if (parcel.carrier === 'USPS') throw Object.assign(new Error('Open carrier website to check this shipment.'), { code: 'CARRIER_BROWSER_REQUIRED' });
    return { status: 'in_transit' };
  } });
  h.first.manualDetails.packages.push({ carrier: 'USPS', tracking: '9400000000000000000001' });
  assert.equal((await h.api.ordersList()).tracking.automatic, false);
  h.api.resumeOrders(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  const result = await h.api.ordersRefreshTracking();
  assert.equal(calls, 2, 'Only one blocked USPS page and one UPS page are requested');
  assert.match(result.orders[0].packages[2].error, /Open carrier/);
  h.api.closeOrders();
});
test('disabling tracking cancels pending writes and preserves earlier manual values', async () => {
  let finish;
  const h = fixture({ readTrackingPage: () => new Promise(resolve => { finish = resolve; }) });
  const pending = h.api.ordersRefreshTracking();
  await new Promise(resolve => setImmediate(resolve));
  await h.api.ordersConfigureTracking({ automatic: false });
  finish({ status: 'delivered' }); await pending;
  assert.equal(h.data().orders[0].trackingUpdates, undefined);
  h.api.closeOrders();
});
test('shipment updates retain prior results on failure and only complete orders after all packages deliver', async () => {
  let mode = 'partial', calls = 0;
  const h = fixture({ readTrackingPage: async parcel => { calls++; if (mode === 'error') throw new Error('Carrier temporarily unavailable'); return { status: mode === 'all' || parcel.carrier === 'USPS' ? 'delivered' : 'in_transit', expectedDelivery: '2026-11-16', latestEvent: 'Fixture event' }; } });
  let result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].status, 'shipped');
  assert.equal(result.orders[0].packages[0].status, 'delivered');
  assert.equal(result.orders[0].packages[1].expectedDelivery, '2026-11-16');
  assert.equal(calls, 2);
  await h.api.ordersRefreshTracking(); assert.equal(calls, 2, 'Repeated refreshes respect the cooldown');
  h.advance(); mode = 'error'; result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[1].status, 'in_transit');
  assert.equal(result.orders[0].packages[1].expectedDelivery, '2026-11-16');
  assert.match(result.orders[0].packages[1].error, /temporarily unavailable/);
  h.advance(); mode = 'all'; result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].status, 'delivered');
  assert.equal(result.orders[0].shippingStatusSource, 'carrier');
  h.api.closeOrders();
});
test('manual package choices win over carrier results, invalid dates do not overwrite saved edits, and rescan keeps tracking history', async () => {
  const h = fixture({ readTrackingPage: async () => ({ status: 'delivered', expectedDelivery: '2026-11-16' }) });
  const request = { id: h.first.id, fingerprint: h.first.fingerprint, expectedRevision: 'initial', details: { packages: [{ carrier: 'USPS', tracking, status: 'in_transit', expectedDelivery: '2026-11-17' }, h.first.manualDetails.packages[1]] } };
  let result = await h.api.ordersEditDetails(request);
  const revision = result.orders[0].manualDetails.revision;
  await assert.rejects(h.api.ordersEditDetails({ ...request, expectedRevision: revision, details: { packages: [{ carrier: 'USPS', tracking, expectedDelivery: '2026-02-30' }] } }), /valid delivery date/);
  result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].status, 'shipped');
  assert.equal(result.orders[0].packages[0].status, 'in_transit');
  assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-17');
  const raw = h.data().orders[0];
  assert.deepEqual(buildOrder(raw.events, raw).trackingUpdates, raw.trackingUpdates);
  h.api.closeOrders();
});
test('closing or disabling startup tracking prevents late carrier results from changing saved orders', async () => {
  let finish;
  const h = fixture({ readTrackingPage: () => new Promise(resolve => { finish = resolve; }) });
  const pending = h.api.ordersRefreshTracking();
  await new Promise(resolve => setImmediate(resolve));
  h.api.closeOrders(); finish({ status: 'delivered' });
  await pending;
  assert.equal(h.data().orders[0].trackingUpdates, undefined);
});
test('fresh carrier estimates replace email estimates while manual dates keep priority', async () => {
  const h = fixture({ readTrackingPage: async () => ({ status: 'in_transit', expectedDelivery: '2026-11-16' }) });
  h.first.packages.push({ carrier: 'USPS', tracking, expectedDelivery: '2026-11-14' });
  const result = await h.api.ordersRefreshTracking();
  assert.equal(result.orders[0].packages[0].expectedDelivery, '2026-11-16');
  assert.equal(result.orders[0].packages[0].expectedDeliverySource, 'carrier');
  h.api.closeOrders();
});
test('product photo identity keeps retailer and SKU variants separate and persists only validated raster images', async () => {
  const h = fixture(); const product = h.first.products[0], identity = productIdentity(h.first.retailer, product);
  assert.notEqual(identity, productIdentity('Menards', product));
  assert.notEqual(productIdentity('Target', { ...product, sku: 'one' }), productIdentity('Target', { ...product, sku: 'two' }));
  const result = await h.api.ordersSaveProductPhoto({ id: h.first.id, index: 0, identity, photo: png, source: 'Uploaded photo' });
  assert.equal(result.orders[0].products[0].photo, png);
  assert.equal((await h.api.ordersList()).orders[0].products[0].photo, png);
  await assert.rejects(h.api.ordersSaveProductPhoto({ id: h.first.id, index: 0, identity: 'changed', photo: png }), /changed/);
  assert.throws(() => validatePhoto('data:image/svg+xml;base64,PHN2Zz4='));
  for (const url of ['http://www.target.com/p/a', 'https://localhost/a', 'https://www.target.com@evil.test/p/a', 'https://127.0.0.1/a', 'https://www.target.com:8443/p/a']) assert.throws(() => approvedUrl(url));
  const page = '<script type="application/ld+json">' + JSON.stringify({ '@type': 'Product', name: product.name, image: 'https://target.scene7.com/is/image/Target/item.jpg' }) + '</script>';
  assert.equal(pageImage(page, 'https://www.target.com/p/-/A-12345678', product).exact, true);
  assert.deepEqual(sourceProductLink('https://www.target.com/p/toy/-/A-12345678?email=private@example.test', 'Target'), { url: 'https://www.target.com/p/toy/-/A-12345678', sku: '12345678' });
  assert.equal(sourceProductLink('https://www.target.com/orders/secret', 'Target'), undefined);
  const image = await findProductPhoto({ url: 'https://target.scene7.com/is/image/Target/item?wid=400', retailer: 'Target', product,
    fetch: async () => new Response(Buffer.from(png.split(',')[1], 'base64'), { headers: { 'content-type': 'image/png' } }) });
  assert.equal(image.photo, png, 'Direct image links without filename extensions are supported');
  h.api.closeOrders();
});
test('retailer Open Graph photos are matched by exact product name or canonical SKU without JSON-LD', () => {
  const html = '<meta content="Pokemon TCG: Example booster box" property="og:title"><meta content="https://target.scene7.com/is/image/Target/box" property="og:image"><link href="https://www.target.com/p/box/-/A-12345678" rel="canonical">';
  assert.equal(pageImage(html, 'https://www.target.com/p/-/A-12345678', { name: 'Different older title', sku: '12345678' }).exact, true);
  assert.equal(pageImage(html, 'https://www.target.com/p/-/A-12345678', { name: 'Pokémon TCG — Example booster box' }).exact, true);
  assert.equal(pageImage(html, 'https://www.target.com/p/-/A-12345678', { name: 'Pokemon TCG: Example booster box', sku: '87654321' }).exact, false);
  assert.equal(pageImage(html, 'https://www.target.com/p/-/A-12345678', { name: 'Different booster box' }).exact, false);
});
test('original receipt HTML identifies product media and rejects pixels, unrelated images and non-retailer URLs', () => {
  const product = { name: 'Example booster box', sku: '2753581' };
  const body = '<img width="1" height="1" alt="Example booster box" src="https://www.menards.com/pixel.png"><img src="https://hw.menardc.com/main/items/2753581.jpg"><img alt="Other box" src="https://hw.menardc.com/other.jpg">';
  assert.equal(sourcePhotoProduct(body, 'Menards', product).imageUrl, 'https://hw.menardc.com/main/items/2753581.jpg');
  assert.equal(sourcePhotoProduct('<img alt="Example booster box" src="https://evil.test/box.jpg">', 'Menards', product), undefined);
  assert.equal(sourcePhotoProduct('<img alt="Other box" src="https://hw.menardc.com/27535810.jpg">', 'Menards', product), undefined);
});
test('older saved products recover photos from the original message without changing order evidence or pasting links', async () => {
  let sourceReads = 0, imageReads = 0;
  const h = fixture({ readProductSource: async source => {
    sourceReads++; assert.equal(source.messageId, 'receipt');
    return { body: '<img alt="Example booster box" src="https://target.scene7.com/is/image/Target/example">' };
  }, assetFetch: async url => {
    imageReads++; assert.equal(url, 'https://target.scene7.com/is/image/Target/example');
    return new Response(Buffer.from(png.split(',')[1], 'base64'));
  } });
  const key = productIdentity(h.first.retailer, h.first.products[0]);
  h.data().photoAttempts = { [key]: Date.parse('2026-11-11T13:59:00Z') };
  const original = structuredClone(h.first.events);
  h.api.resumeOrders();
  for (let i = 0; i < 100 && !h.data().productPhotos?.[key]; i++) await new Promise(resolve => setTimeout(resolve, 2));
  const result = await h.api.ordersList();
  assert.equal(result.orders[0].products[0].photo, png);
  assert.equal(sourceReads, 1); assert.equal(imageReads, 1);
  assert.deepEqual(h.data().orders[0].events, original, 'Media recovery leaves original source evidence untouched');
  assert.equal(result.orders[0].products[0].photoError, undefined);
  h.api.closeOrders();
});
test('older Discord products recover the exact message media and keep proxy fields discarded', async () => {
  const channel = { id: '100000000000000001', name: 'checkouts', guildId: '100000000000000002' };
  const message = { id: '100000000000000003', channel_id: channel.id, timestamp: '2026-11-11T12:00:00Z', author: { bot: true },
    embeds: [{ title: 'Successful Checkout!', description: '[Example booster box](https://www.target.com/p/box/-/A-12345678)', image: { url: 'https://target.scene7.com/is/image/Target/example' },
      fields: [{ name: 'Site', value: 'Target' }, { name: 'Order ID', value: '123456' }, { name: 'Email', value: 'fixture@example.test' }, { name: 'Proxy', value: 'secret-proxy:secret-password' }] }] };
  const [event] = parseDiscordMessages(message, channel);
  assert.equal(event.products[0].imageUrl, 'https://target.scene7.com/is/image/Target/example');
  assert.doesNotMatch(JSON.stringify(event), /secret-proxy|secret-password/);
  let reads = 0;
  const h = fixture({ discordFetch: async url => {
    reads++; assert.equal(url, `https://discord.com/api/v10/channels/${channel.id}/messages/${message.id}`); return Response.json(message);
  }, assetFetch: async () => new Response(Buffer.from(png.split(',')[1], 'base64')) });
  h.first.events = [{ ...event, products: [{ name: 'Example booster box' }] }];
  h.data().discord = { enabled: true, token: 'synthetic.test.token', channels: [channel] };
  const match = await h.api.ordersFindProductPhoto({ id: h.first.id, index: 0 });
  assert.equal(match.photo, png); assert.equal(match.exact, true); assert.equal(reads, 1);
  h.api.closeOrders();
});
test('Costco AVIF product photos on gdx-assets.costco.com are extracted, validated, and ignore promo carousels', async () => {
  const avifBytes = Buffer.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, 0x61, 0x76, 0x69, 0x66, 0x6d, 0x69, 0x66, 0x31]);
  const avifUrl = 'https://gdx-assets.costco.com/adobe/assets/urn:aaid:aem:ed0fe44a-54b3-453c-862a-99ee696c5c76/as/4201053980-847__1.avif?width=300&height=300&fit=contain';
  const product = { name: 'Pokémon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack', sku: '2007497' };
  const html = `<img alt="${product.name}" src="${avifUrl.replace(/&/g, '&amp;')}"><div>Members Also Like</div><a href="https://www.costco.com/.product.4201061941.html">Promo</a>`;
  const media = sourcePhotoProduct(html, 'Costco', product, true);
  assert.equal(media.imageUrl, avifUrl);
  assert.equal(sourceProductLink(html, 'Costco'), undefined);
  assert.deepEqual(sourceProductLink('https://www.costco.com/example.product.2007497.html?utm=1', 'Costco'), { url: 'https://www.costco.com/example.product.2007497.html' });
  const fetched = await findProductPhoto({ retailer: 'Costco', product: media, fetch: async url => {
    assert.equal(url, avifUrl);
    return new Response(avifBytes, { headers: { 'content-type': 'image/avif' } });
  } });
  assert.match(fetched.photo, /^data:image\/avif;base64,/);
  assert.equal(fetched.exact, true);
  assert.equal(validatePhoto(fetched.photo), fetched.photo);
});

test('Pokémon TCG sealed-product catalog fallback resolves Pokémon Center exclusives, display boxes, booster bundles, and mini tins without leaking SKUs or confusing cases/regular ETBs', async () => {
  const sampleHits = [
    { productId: 735052, productName: 'Flowing Fists Elite Trainer Box Case', setName: 'ME07: Flowing Fists' },
    { productId: 735050, productName: 'Flowing Fists Elite Trainer Box', setName: 'ME07: Flowing Fists' },
    { productId: 735049, productName: 'Flowing Fists Pokemon Center Elite Trainer Box (Exclusive)', setName: 'ME07: Flowing Fists' },
    { productId: 735044, productName: 'Flowing Fists Booster Box Case', setName: 'ME07: Flowing Fists' },
    { productId: 735045, productName: 'Flowing Fists Booster Box', setName: 'ME07: Flowing Fists' },
    { productId: 735053, productName: 'Flowing Fists Half Booster Box', setName: 'ME07: Flowing Fists' },
    { productId: 735066, productName: 'Flowing Fists Booster Bundle', setName: 'ME07: Flowing Fists' },
    { productId: 735067, productName: 'Flowing Fists Booster Bundle Case', setName: 'ME07: Flowing Fists' },
    { productId: 704184, productName: '30th Celebration Mini Tin [Night Pikachu]', setName: 'ME: 30th Celebration' },
    { productId: 704177, productName: '30th Celebration Mini Tin [Day Pikachu]', setName: 'ME: 30th Celebration' },
    { productId: 704182, productName: '30th Celebration Mini Tin [Umbreon]', setName: 'ME: 30th Celebration' },
    { productId: 704186, productName: '30th Celebration Mini Tin Display', setName: 'ME: 30th Celebration' },
  ];

  assert.equal(matchTcgplayerHit(sampleHits, 'Pokémon TCG: Mega Evolution-Flowing Fists Pokémon Center Elite Trainer Box')?.id, 735049);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokémon TCG: Mega Evolution-Flowing Fists Elite Trainer Box')?.id, 735050);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Display Box (36 Packs)')?.id, 735045);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)')?.id, 735066);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokemon TCG: 30th Celebration Mini Tin – Pikachu (Night)')?.id, 704184);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokemon TCG: 30th Celebration Mini Tin – Pikachu (Day)')?.id, 704177);
  assert.equal(matchTcgplayerHit(sampleHits, 'Pokemon TCG: 30th Celebration Mini Tin – Umbreon (Night)')?.id, 704182);

  const seenUrls = [];
  const found = await findCatalogProductPhoto({
    product: { name: 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)', sku: '10-10740-108' },
    fetch: async url => {
      seenUrls.push(url);
      if (url.startsWith('https://www.gamestop.com/search/')) return new Response('<html><body>No server results</body></html>');
      if (url.startsWith('https://mp-search-api.tcgplayer.com/v1/search/request')) {
        return Response.json({ results: [{ results: sampleHits }] });
      }
      if (url === 'https://tcgplayer-cdn.tcgplayer.com/product/735066_in_400x400.jpg') {
        return new Response(Buffer.from(png.split(',')[1], 'base64'), { headers: { 'content-type': 'image/png' } });
      }
      throw new Error('Unexpected URL: ' + url);
    }
  });
  assert.equal(found.photo, png);
  assert.equal(found.exact, true);
  assert.doesNotMatch(seenUrls.join(' '), /10-10740-108/, 'Retailer SKU never leaks into catalog queries');
});

test('Discord embeds preserve allowlisted retailer thumbnails and parse plural multi-item Products fields', () => {
  const channel = { id: '100000000000000001', name: 'checkouts', guildId: '100000000000000002' };
  const [thumbEvent] = parseDiscordMessages({
    id: '100000000000000010', channel_id: channel.id, timestamp: '2026-12-14T18:00:00Z', author: { bot: true },
    embeds: [{
      title: 'Successful Checkout!',
      thumbnail: { url: 'https://target.scene7.com/is/image/Target/GUEST_example' },
      fields: [{ name: 'Site', value: 'Target' }, { name: 'Order ID', value: '999888' }, { name: 'Product', value: 'Example booster bundle' }]
    }]
  }, channel);
  assert.equal(thumbEvent.products[0].imageUrl, 'https://target.scene7.com/is/image/Target/GUEST_example');

  const [multiEvent] = parseDiscordMessages({
    id: '100000000000000011', channel_id: channel.id, timestamp: '2026-12-14T18:19:15Z', author: { bot: true },
    embeds: [{
      title: '**Successful Checkout!**',
      fields: [
        { name: 'Site', value: 'Pokemon Center US' },
        { name: 'Order ID', value: '||P0043549371||' },
        { name: 'Email', value: '||buyer@example.test||' },
        { name: 'Products', value: '2x Pokemon TCG: Mega Evolution-Flowing Fists Pokemon Center Elite Trainer Box - 59.99\n1x Pokemon TCG: Mega Evolution-Flowing Fists Booster Display Box (36 Packs) - 161.64\n3x Pokemon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs) - 26.94' }
      ]
    }]
  }, channel);
  assert.equal(multiEvent.products.length, 3);
  assert.deepEqual(multiEvent.products.map(p => p.quantity), [2, 1, 3]);
  assert.deepEqual(multiEvent.products[0].unitPrice, { cents: 5999, currency: 'USD' });
});
