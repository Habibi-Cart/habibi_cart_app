const { randomUUID, createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { orderSummary, orderParcels } = require('./order-summary.cjs');
const { retailerName, orderMatchKey } = require('./order-retailers.cjs');
const { productIdentity, productPage, productName, sourcePhotoProduct, validatePhoto, findProductPhoto, catalogName, searchableProduct, findCatalogProductPhoto, cachedCatalogPhoto, approvedUrl } = require('./product-photos.cjs');
const { trackingUrl } = require('./tracking-pages.cjs');
const { createShip24Client, Ship24Error, validKey, clientId, accountId } = require('./tracking-ship24.cjs');
const { createFedExClient, FedExError, validCredentials, credentialsId } = require('./tracking-fedex.cjs');
const { createUSPSClient, USPSError, validCredentials: validUSPSCredentials, validTracking: validUSPSTracking, credentialsId: uspsCredentialsId } = require('./tracking-usps.cjs');
const { ScraperError } = require('./tracking-scraper.cjs');
const { PARSER_VERSION, parseOrderMessage, buildOrder, sameRetailerProduct } = require('./order-parser.cjs');
const { RAFFLE_PARSER_VERSION, parseRaffleMessage } = require('./raffle-parser.cjs');
const { DISCORD_EVIDENCE_VERSION, parseDiscordMessages, repairSavedDiscordEvent, createDiscordReader, DiscordOrdersError, snowflake, beforeTime } = require('./order-discord.cjs');

const ORDER_DEDUP_VERSION = 3;
const ALLOWED_SCAN_DAYS = [1, 7, 14, 30, 90];
const recipientsCompatible = (a, b) => !a || !b || a.toLowerCase() === b.toLowerCase();
const empty = () => ({ version: 1, parserVersion: PARSER_VERSION, raffleParserVersion: RAFFLE_PARSER_VERSION, discordEvidenceVersion: DISCORD_EVIDENCE_VERSION, orderDedupVersion: ORDER_DEDUP_VERSION,
  settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {}, raffleCheckpoints: {}, orders: [], raffles: [], clearedRaffleIds: [] });
class OrdersError extends Error {}

function manualAmount(raw) {
  if (!raw || !Number.isSafeInteger(raw.cents) || raw.cents < 0 || raw.cents > 100_000_000_000 ||
      !['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'JPY'].includes(raw.currency)) {
    throw new OrdersError('Enter a valid order amount and currency.');
  }
  return { cents: raw.cents, currency: raw.currency };
}

function createOrders({ path, readEncrypted, writeEncrypted, listAccounts, scanPage, openExternal,
  now = () => Date.now(), intervalMs = 300_000, discordIntervalMs = 60_000, discordFetch,
  assetFetch = globalThis.fetch, trackingFetch = globalThis.fetch, prepareProductPhoto = validatePhoto, readProductSource, readTrackingPage, readScrapedTracking }) {
  let queue = Promise.resolve(), run = null, raffleRun = null, timer = null, discordTimer = null, closed = false, configuring = null;
  let trackingRun = null, photoRun = null;
  const refreshedInboxes = new Set();
  let trackingError;
  const ship24 = createShip24Client({ fetch: trackingFetch });
  const fedex = createFedExClient({ fetch: trackingFetch, now });
  const usps = createUSPSClient({ fetch: trackingFetch, now });
  const providerOf = value => ['ship24', 'fedex', 'usps', 'scraper', 'carrier-page'].includes(value.trackingProvider) ? value.trackingProvider : readScrapedTracking ? 'scraper' : 'carrier-page';
  const trackingMonth = () => new Date(now()).toISOString().slice(0, 7);
  const discordReader = createDiscordReader({ fetch: discordFetch, now });
  let progress = { running: false, checked: 0, matched: 0, accounts: [], errors: [] };
  let raffleProgress = { running: false, checked: 0, matched: 0, accounts: [], errors: [] };
  const photosFit = photos => Buffer.byteLength(JSON.stringify(photos)) <= 12 * 1024 * 1024;
  const serialize = task => { const pending = queue.catch(() => {}).then(task); queue = pending; return pending; };
  function scanWindow(checkpoint, days) {
    if (checkpoint.window) return checkpoint.window;
    const until = now();
    const lastScan = Date.parse(checkpoint.lastScan ?? '');
    const since = Number.isFinite(lastScan) ? lastScan - 300_000 : until - days * 86400_000;
    return { since: new Date(since).toISOString(), until: new Date(until).toISOString(), cursor: null };
  }
  async function read() {
    const value = await readEncrypted(path, empty());
    if (value?.version !== 1 || !Array.isArray(value.orders) || !value.settings || !value.checkpoints) throw new OrdersError('Order storage could not be read. Your existing data was kept.');
    let repaired = false;
    const repairMail = value.parserVersion !== PARSER_VERSION && value.evidenceVersion !== PARSER_VERSION;
    const discordRepairs = new Map();
    const matchedKeys = new Set();
    if (value.discordEvidenceVersion !== DISCORD_EVIDENCE_VERSION) {
      for (const order of value.orders) {
        if (order.originalRecipient) continue;
        for (const event of order.events) {
          const updated = repairSavedDiscordEvent(event);
          if (updated === event) continue;
          discordRepairs.set(event.id, updated);
          matchedKeys.add(updated.key);
        }
      }
    }
    if (repairMail || discordRepairs.size) {
      const rebuilt = new Map();
      const replacedIds = new Map();
      const untouched = [];
      const candidates = [];
      for (const previous of value.orders) {
        if (!repairMail && !matchedKeys.has(previous.key) && !previous.events.some(event => discordRepairs.has(event.id))) {
          untouched.push(previous);
          continue;
        }
        const events = previous.events.map(event => discordRepairs.get(event.id) ?? (repairMail ? reparseSavedEvent(event) : event));
        candidates.push({ previous, updated: buildOrder(events, previous) });
      }
      // Keep the established ID and user edits when corrected evidence joins a known order.
      candidates.sort((a, b) => Number(a.previous.key !== a.updated.key) - Number(b.previous.key !== b.updated.key));
      for (const { previous, updated } of candidates) {
        const duplicate = rebuilt.get(updated.key);
        const preferences = duplicate && mergePreferences(duplicate, updated);
        const order = duplicate ? { ...buildOrder([...new Map([...duplicate.events, ...updated.events].map(e => [e.id, e])).values()], preferences), id: duplicate.id }
          : { ...updated, id: previous.id };
        if (duplicate && previous.id !== order.id) replacedIds.set(previous.id, order.id);
        for (const product of previous.products) {
          const oldPhoto = value.productPhotos?.[productIdentity(previous.retailer, product)];
          const match = order.products.find(p => sameRetailerProduct(p, product));
          if (oldPhoto && match) value.productPhotos[productIdentity(order.retailer, match)] ??= oldPhoto;
        }
        rebuilt.set(order.key, order);
      }
      value.orders = [...untouched, ...rebuilt.values()];
      if (value.sourceConflicts && replacedIds.size) {
        value.sourceConflicts = value.sourceConflicts.map(conflict => replacedIds.has(conflict.orderId)
          ? { ...conflict, orderId: replacedIds.get(conflict.orderId) } : conflict);
      }
      if (repairMail) value.evidenceVersion = PARSER_VERSION;
      value.discordEvidenceVersion = DISCORD_EVIDENCE_VERSION;
      repaired = true;
    }
    // Older alias repairs changed retailer names but left manual price keys
    // behind. Recover only exact product identities; never guess a price by rank.
    for (const order of value.orders) {
      const prices = order.manualDetails?.itemPrices;
      if (order.retailer !== 'Pokémon Center' || !prices?.length) continue;
      const products = order.products.map(product => ({ product, identity: productIdentity(order.retailer, product) }));
      const currentKeys = new Set(products.map(product => product.identity));
      if (prices.every(price => currentKeys.has(price.identity))) continue;
      let changed = false;
      const recovered = prices.map(price => {
        if (currentKeys.has(price.identity)) return price;
        const matches = products.filter(({ product }) => ['em.pokemon.com', 'pokemoncenter.narvar.com']
          .some(alias => productIdentity(alias, product) === price.identity));
        if (matches.length !== 1) return price;
        changed = true;
        return { ...price, identity: matches[0].identity };
      });
      if (!changed) continue;
      const preferred = new Map(prices.filter(price => currentKeys.has(price.identity)).map(price => [price.identity, price]));
      for (const price of recovered) if (!preferred.has(price.identity)) preferred.set(price.identity, price);
      order.manualDetails = { ...order.manualDetails, itemPrices: [...preferred.values()] };
      repaired = true;
    }
    if (Array.isArray(value.raffles) && value.raffles.length && value.raffleParserVersion !== RAFFLE_PARSER_VERSION) {
      value.raffles = value.raffles
        .map(saved => {
          const reparsed = parseRaffleMessage({
            id: saved.messageId,
            accountId: saved.accountId,
            accountEmail: saved.accountEmail,
            from: saved.from,
            to: saved.originalRecipient ? [saved.originalRecipient] : [],
            receivedAt: saved.receivedAt,
            subject: saved.subject,
            body: saved.text || saved.snippet || '',
            html: false
          });
          if (!reparsed) return null;
          return {
            ...reparsed,
            id: saved.id,
            key: saved.key || reparsed.key,
            ...(saved.claimUrl && !reparsed.claimUrl ? { claimUrl: saved.claimUrl } : {}),
            ...(saved.claimed !== undefined ? { claimed: saved.claimed } : {}),
            ...(saved.claimedAt ? { claimedAt: saved.claimedAt } : {})
          };
        })
        .filter(Boolean);
      value.raffleParserVersion = RAFFLE_PARSER_VERSION;
      repaired = true;
    }
    if (!ALLOWED_SCAN_DAYS.includes(value.settings.days)) {
      value.settings.days = value.settings.days > 90 ? 90 : 30;
      repaired = true;
    }
    if (value.discord && !ALLOWED_SCAN_DAYS.includes(value.discord.days)) {
      value.discord.days = value.discord.days > 90 ? 90 : 30;
      repaired = true;
    }
    if (reconcileSavedOrders(value)) repaired = true;
    if (value.orderDedupVersion !== ORDER_DEDUP_VERSION) {
      value.orders = value.orders.map(order => {
        if (!Array.isArray(order.events) || order.events.length < 2) return order;
        const rebuilt = { ...buildOrder(order.events, order), id: order.id };
        if (order.reviewedVersion && order.reviewedVersion === order.fingerprint &&
            rebuilt.issues.every(issue => (order.issues ?? []).includes(issue))) {
          rebuilt.reviewedVersion = rebuilt.fingerprint;
          rebuilt.needsReview = false;
        }
        for (const product of order.products ?? []) {
          const oldPhoto = value.productPhotos?.[productIdentity(order.retailer, product)];
          const match = rebuilt.products.find(p => sameRetailerProduct(p, product));
          if (oldPhoto && match) value.productPhotos[productIdentity(rebuilt.retailer, match)] ??= oldPhoto;
        }
        if (rebuilt.manualDetails?.itemPrices?.length) {
          const currentIds = new Set(rebuilt.products.map(p => productIdentity(rebuilt.retailer, p)));
          const migratedPrices = rebuilt.manualDetails.itemPrices.map(entry => {
            if (currentIds.has(entry.identity)) return entry;
            const oldProd = (order.products ?? []).find(p => productIdentity(order.retailer, p) === entry.identity);
            const newProd = oldProd && rebuilt.products.find(p => sameRetailerProduct(p, oldProd));
            return newProd ? { ...entry, identity: productIdentity(rebuilt.retailer, newProd) } : entry;
          });
          const dedupPrices = new Map();
          for (const entry of migratedPrices) if (!dedupPrices.has(entry.identity)) dedupPrices.set(entry.identity, entry);
          rebuilt.manualDetails = { ...rebuilt.manualDetails, itemPrices: [...dedupPrices.values()] };
        }
        return rebuilt;
      });
      value.orderDedupVersion = ORDER_DEDUP_VERSION;
      repaired = true;
    }
    if (repaired) await save(value);
    return value;
  }
  function reconcileSavedOrders(value) {
    const groups = new Map();
    for (const order of value.orders) {
      if (order.attempt || !order.orderNumber) continue;
      const matchKey = orderMatchKey(order.retailer, order.orderNumber);
      if (!matchKey) continue;
      const list = groups.get(matchKey) ?? [];
      list.push(order);
      groups.set(matchKey, list);
    }
    const mergedById = new Map();
    const removedIds = new Set();
    const replacedIds = new Map();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const hasMail = o => o.events.some(e => e.source.type !== 'discord');
      const ordered = [...group].sort((a, b) =>
        Number(hasMail(b)) - Number(hasMail(a)) ||
        Number(!!b.originalRecipient) - Number(!!a.originalRecipient)
      );
      const buckets = [];
      for (const order of ordered) {
        const compatible = buckets.filter(bucket =>
          bucket.every(existing =>
            existing.key !== order.key &&
            recipientsCompatible(existing.originalRecipient, order.originalRecipient) &&
            (hasMail(existing) !== hasMail(order) || !existing.originalRecipient || !order.originalRecipient)
          )
        );
        if (compatible.length === 1) compatible[0].push(order);
        else buckets.push([order]);
      }
      for (const bucket of buckets) {
        if (bucket.length < 2) continue;
        const primary = bucket[0];
        let combinedEvents = [...primary.events];
        let prefs = primary;
        for (const dup of bucket.slice(1)) {
          combinedEvents = [...new Map([...combinedEvents, ...dup.events].map(e => [e.id, e])).values()];
          prefs = mergePreferences(prefs, dup);
          removedIds.add(dup.id);
          replacedIds.set(dup.id, primary.id);
        }
        const rebuilt = { ...buildOrder(combinedEvents, prefs), id: primary.id };
        for (const src of bucket) {
          for (const product of src.products) {
            const oldPhoto = value.productPhotos?.[productIdentity(src.retailer, product)];
            const match = rebuilt.products.find(p => sameRetailerProduct(p, product));
            if (oldPhoto && match) value.productPhotos[productIdentity(rebuilt.retailer, match)] ??= oldPhoto;
          }
        }
        mergedById.set(primary.id, rebuilt);
      }
    }
    if (!removedIds.size) return false;
    value.orders = value.orders
      .filter(o => !removedIds.has(o.id))
      .map(o => mergedById.get(o.id) ?? o);
    if (value.sourceConflicts && replacedIds.size) {
      value.sourceConflicts = value.sourceConflicts.map(conflict =>
        replacedIds.has(conflict.orderId) ? { ...conflict, orderId: replacedIds.get(conflict.orderId) } : conflict
      );
    }
    return true;
  }
  function mergePreferences(preferred, other) {
    const a = preferred.manualDetails, b = other.manualDetails;
    const manualDetails = !a ? b : !b ? a : { ...b, ...a,
      amount: a.amount ?? b.amount, shippingStatus: a.shippingStatus ?? b.shippingStatus,
      notes: [...new Set([a.notes, b.notes].filter(Boolean))].join('\n') || undefined,
      packages: [...new Map([...(b.packages || []), ...(a.packages || [])].map(p => [p.tracking, p])).values()],
      itemPrices: [...new Map([...(b.itemPrices || []), ...(a.itemPrices || [])].map(p => [p.identity, p])).values()] };
    return { ...preferred, assignment: preferred.assignment ?? other.assignment, manualDetails,
      manualConfirmation: preferred.manualConfirmation ?? other.manualConfirmation,
      trackingUpdates: { ...other.trackingUpdates, ...preferred.trackingUpdates } };
  }
  function reparseSavedEvent(event) {
    if (event.source.type === 'discord') return event;
    const source = event.source;
    const missingForwardRecipient = Array.isArray(event.issues) && event.issues.includes('Forwarded message has no recoverable original recipient');
    const to = !missingForwardRecipient && source.originalRecipient ? [source.originalRecipient] : source.accountEmail ? [source.accountEmail] : [];
    const reparsed = parseOrderMessage({ ...source, id: source.messageId, body: source.text, to });
    const sameNumberedOrder = reparsed && retailerName(event.retailer) === reparsed.retailer && reparsed.orderNumber === event.orderNumber;
    const pokemonAlias = sameNumberedOrder && reparsed.retailer === 'Pokémon Center' && reparsed.originalRecipient === event.originalRecipient;
    const recoveredForwardRecipient = sameNumberedOrder && missingForwardRecipient && !!reparsed.originalRecipient;
    if (!reparsed || !(reparsed.key === event.key || pokemonAlias || recoveredForwardRecipient)) return event;
    for (const product of reparsed.products) {
      const matches = event.products.filter(p => productName(p.name) === productName(product.name) && (!product.sku || !p.sku || product.sku === p.sku));
      if (matches.length !== 1) continue;
      // Saved plain text has no HTML: retain the previously verified media hints.
      for (const key of ['url', 'imageUrl']) if (matches[0][key]) {
        try { product[key] = approvedUrl(matches[0][key], key === 'imageUrl').href; } catch { /* Ignore invalid old hints. */ }
      }
      product.sku ??= matches[0].sku;
    }
    return reparsed;
  }
  async function save(value, signal) {
    signal?.throwIfAborted();
    if (Buffer.byteLength(JSON.stringify(value)) > 64 * 1024 * 1024) throw new OrdersError('Order storage reached its 64 MB limit. Saved orders were kept; scanning has stopped.');
    await writeEncrypted(path, value, () => signal?.throwIfAborted());
  }
  const fallbackRetailerPhoto = (value, retailer, product) => {
    if (!product?.name || !value.productPhotos) return undefined;
    for (const previous of value.orders) {
      if (previous.retailer !== retailer) continue;
      for (const item of previous.products) {
        if (!sameRetailerProduct(item, product)) continue;
        const saved = value.productPhotos[productIdentity(previous.retailer, item)];
        if (saved?.data) return saved;
      }
    }
  };
  const publicView = value => ({ orders: value.orders.map(({ events, ...order }) => ({ ...order, ...orderSummary({ ...order, events }),
    products: order.products.map(product => {
      const directPhoto = value.productPhotos?.[productIdentity(order.retailer, product)];
      const photo = directPhoto?.data || directPhoto?.removed ? directPhoto : fallbackRetailerPhoto(value, order.retailer, product);
      const cached = !photo && cachedCatalogPhoto(order.retailer, product), image = photo?.data || cached?.photo;
      const manual = order.manualDetails?.itemPrices?.find(p => p.identity === productIdentity(order.retailer, product));
      return { ...product, ...(manual && { unitPrice: manual.amount, lineTotal: undefined, priceSource: 'manual' }), photoIdentity: productIdentity(order.retailer, product), photoError: image ? undefined : value.photoFailures?.[productIdentity(order.retailer, product)], ...(image && { photo: image, photoSource: photo?.source || cached?.source }) };
    }),
    packages: orderParcels({ ...order, events }),
    sources: events.map(e => ({ id: e.id, kind: e.kind, partial: e.partial, ...e.source,
      occurredAt: e.occurredAt, reportedReason: !e.partial && !e.unconfirmed ? e.cancellationReason : undefined }))
  })),
  raffles: [...(value.raffles ?? [])].sort((a, b) => (Date.parse(b.receivedAt ?? '') || 0) - (Date.parse(a.receivedAt ?? '') || 0)),
  raffleScan: {
    lastScan: value.raffleLastScan,
    running: !!raffleRun || !!run,
    failedInboxes: Object.entries({ ...(value.checkpoints ?? {}), ...(value.raffleCheckpoints ?? {}) })
      .filter(([id, cp]) => !id.startsWith('discord:') && cp?.error)
      .map(([accountId, cp]) => ({ accountId, message: cp.error }))
  },
  tracking: { provider: providerOf(value),
    connected: providerOf(value) === 'scraper' ? !!readScrapedTracking && readScrapedTracking.status?.().available !== false : value.trackingProvider === 'usps' ? validUSPSCredentials(value.usps) : value.trackingProvider === 'fedex' ? validCredentials(value.fedex) : value.trackingProvider === 'ship24' ? !!value.ship24?.apiKey : !!readTrackingPage,
    scraper: readScrapedTracking?.status?.(),
    hasKey: !!value.ship24?.apiKey, fedex: { connected: validCredentials(value.fedex), environment: value.fedex?.environment === 'production' ? 'production' : 'sandbox' },
    usps: { connected: validUSPSCredentials(value.usps) },
    automatic: value.trackingAutomatic === true, refreshMinutes: [30, 60, 120, 360].includes(value.trackingRefreshMinutes) ? value.trackingRefreshMinutes : 30, running: !!trackingRun && !trackingRun.finished,
    used: value.trackingUsage?.[trackingMonth()] ?? 0, limit: 10, error: trackingError },
  sourceConflicts: value.sourceConflicts ?? [], settings: value.settings, discord: value.discord ? { connected: !!value.discord.token,
    botName: value.discord.botName, enabled: value.discord.enabled, automatic: value.discord.automatic,
    days: value.discord.days, channels: value.discord.channels } : undefined,
  checkpoints: Object.fromEntries(Object.entries(value.checkpoints).map(([id, cp]) => [id,
    { lastScan: cp.lastScan, lastAttempt: cp.lastAttempt, more: !!cp.window, error: cp.error }])) });

  function assignmentSnapshot(input) {
    if (input === null) return undefined;
    if (!input || !['profile', 'manual'].includes(input.kind)) throw new OrdersError('Choose a profile or enter details.');
    const assignment = { kind: input.kind, assignedAt: new Date(now()).toISOString() };
    for (const field of ['profileId', 'profileName', 'profileGroupId', 'profileGroupName', 'name', 'email', 'phone', 'shippingAddress', 'billingAddress', 'cardId', 'cardNickname', 'cardLast4', 'cardholderName']) {
      const raw = input[field];
      if (raw !== undefined && (typeof raw !== 'string' || raw.length > 600 || /[\u0000-\u0008]/.test(raw))) throw new OrdersError('Assignment details are invalid.');
      if (raw) assignment[field] = raw.trim();
    }
    if (assignment.cardLast4 && !/^\d{4}$/.test(assignment.cardLast4)) throw new OrdersError('Enter exactly four card digits.');
    if (input.shippingAddressType !== undefined) {
      if (!['house', 'apartment'].includes(input.shippingAddressType)) throw new OrdersError('Shipping address type is invalid.');
      assignment.shippingAddressType = input.shippingAddressType;
    }
    if (input.cardBrand !== undefined) {
      if (!['Visa', 'Mastercard', 'Amex', 'Discover', 'Other'].includes(input.cardBrand)) throw new OrdersError('Card type is invalid.');
      assignment.cardBrand = input.cardBrand;
    }
    return assignment;
  }

  function merge(value, parsed) {
    const clearedKeys = new Set(value.clearedOrderKeys);
    const clearedEventIds = new Set(value.clearedOrderEventIds);
    for (const event of parsed) {
      if (clearedKeys.has(event.key) || clearedEventIds.has(event.id)) continue;
      // A changed recipient/order ID must not silently detach a user's assignment.
      const owner = value.orders.find(o => o.events.some(e => e.id === event.id));
      if (owner && owner.key !== event.key) {
        // Keep the original evidence/assignment, quarantine only this revision,
        // and allow unrelated notifications and the page checkpoint to advance.
        value.sourceConflicts ??= [];
        const conflict = { sourceId: event.id, orderId: owner.id, revision: createHash('sha256').update(JSON.stringify(event)).digest('hex'),
          source: event.source, proposedOrderNumber: event.orderNumber, proposedRecipient: event.originalRecipient };
        const index = value.sourceConflicts.findIndex(c => c.sourceId === event.id);
        if (index >= 0) { if (value.sourceConflicts[index].revision !== conflict.revision) value.sourceConflicts[index] = conflict; }
        else {
          const activeConflicts = value.sourceConflicts.filter(c => !c.acknowledged).length;
          if (activeConflicts >= 1000) throw new OrdersError('Source review limit reached. Review changed notifications before scanning again.');
          while (value.sourceConflicts.length >= 1000) {
            const ackIdx = value.sourceConflicts.findIndex(c => c.acknowledged);
            if (ackIdx < 0) break;
            value.sourceConflicts.splice(ackIdx, 1);
          }
          value.sourceConflicts.push(conflict);
        }
        continue;
      }
      if (value.sourceConflicts) value.sourceConflicts = value.sourceConflicts.filter(c => c.sourceId !== event.id);
      let index = value.orders.findIndex(order => order.key === event.key);
      if (index < 0 && event.orderNumber && !event.attempt) {
        const matchKey = orderMatchKey(event.retailer, event.orderNumber);
        if (matchKey) {
          const matches = value.orders
            .map((order, idx) => ({ order, idx }))
            .filter(({ order }) => !order.attempt && orderMatchKey(order.retailer, order.orderNumber) === matchKey && recipientsCompatible(order.originalRecipient, event.originalRecipient));
          if (matches.length === 1) index = matches[0].idx;
        }
      }
      const previous = value.orders[index];
      const events = previous?.events ?? [], eventIndex = events.findIndex(e => e.id === event.id);
      if (eventIndex >= 0 && events[eventIndex].parserVersion === event.parserVersion && events[eventIndex].revision === event.revision) continue;
      if ((eventIndex < 0 && events.length >= 300) || (index < 0 && value.orders.length >= 10_000)) throw new OrdersError('Order storage limit reached. Scanning stopped without discarding existing orders.');
      const updated = eventIndex < 0 ? [...events, event] : events.map((e, i) => i === eventIndex ? event : e);
      const order = buildOrder(updated, previous);
      if (!previous) value.orders.push(order); else value.orders[index] = { ...order, id: previous.id };
    }
  }

  function mergeRaffles(value, parsedRaffles) {
    if (!parsedRaffles?.length) return 0;
    value.raffles ??= [];
    const cleared = new Set(value.clearedRaffleIds ?? []);
    let added = 0;
    for (const raffle of parsedRaffles) {
      if (cleared.has(raffle.id) || (raffle.key && cleared.has(raffle.key))) continue;
      const existingIndex = value.raffles.findIndex(r => r.id === raffle.id || (raffle.key && r.key === raffle.key));
      if (existingIndex >= 0) {
        const previous = value.raffles[existingIndex];
        value.raffles[existingIndex] = {
          ...raffle,
          id: previous.id,
          ...(previous.claimed !== undefined && { claimed: previous.claimed }),
          ...(previous.claimedAt && { claimedAt: previous.claimedAt })
        };
      } else if (value.raffles.length < 5_000) {
        value.raffles.push(raffle);
        added++;
      }
    }
    return added;
  }

  async function scanDiscord(state, signal, selected) {
    const config = state.discord;
    if (!config?.enabled || !config.token || !config.channels.length) return;
    try { await discordReader.identity(config.token, signal); }
    catch (error) {
      signal.throwIfAborted();
      const message = error instanceof DiscordOrdersError ? error.message : 'Check Discord sources and retry.';
      await serialize(async () => {
        const value = await read();
        for (const channel of config.channels.filter(c => !selected || selected.has(`discord:${c.id}`))) {
          const id = `discord:${channel.id}`;
          value.checkpoints[id] = { ...value.checkpoints[id], lastAttempt: new Date(now()).toISOString(), error: message };
          progress.errors.push({ accountId: id, message });
        }
        await save(value, signal);
      });
      return;
    }
    for (const savedChannel of config.channels) {
      signal.throwIfAborted();
      const id = `discord:${savedChannel.id}`;
      if (selected && !selected.has(id)) continue;
      progress.accountEmail = `Discord #${savedChannel.name}`;
      let cp = state.checkpoints[id] ?? {};
      const window = scanWindow(cp, config.days);
      let before = window.cursor ?? beforeTime(Date.parse(window.until));
      try {
        const channel = await discordReader.channel(config.token, savedChannel.id, config.botId, signal);
        for (let page = 0; page < 20; page++) {
          const messages = await discordReader.page({ token: config.token, channel, before, signal });
          signal.throwIfAborted();
          const relevant = messages.filter(m => Date.parse(m.timestamp) >= Date.parse(window.since) && Date.parse(m.timestamp) <= Date.parse(window.until));
          const parsed = relevant.flatMap(m => parseDiscordMessages(m, channel));
          const oldest = messages.reduce((min, m) => BigInt(m.id) < BigInt(min) ? m.id : min, before);
          const more = messages.length === 100 && messages.every(m => Number.isFinite(Date.parse(m.timestamp))) && Date.parse(messages.find(m => m.id === oldest).timestamp) >= Date.parse(window.since);
          await serialize(async () => {
            const value = await read();
            if (!value.discord?.enabled || value.discord.token !== config.token || !value.discord.channels.some(c => c.id === channel.id)) throw new OrdersError('Discord settings changed.');
            merge(value, parsed);
            cp = more ? { ...cp, historySince: cp.historySince ?? window.since, window: { ...window, cursor: oldest }, error: undefined } : { lastScan: window.until, historySince: cp.historySince ?? window.since };
            cp.lastAttempt = new Date(now()).toISOString();
            value.checkpoints[id] = cp;
            await save(value, signal);
          });
          progress.checked += relevant.length; progress.matched += parsed.length;
          if (!more) break;
          before = oldest;
        }
        progress.accounts.push(id);
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof DiscordOrdersError || error instanceof OrdersError ? error.message : 'Could not scan this Discord channel. Check Discord sources and retry.';
        progress.errors.push({ accountId: id, message });
        await serialize(async () => { const value = await read(); value.checkpoints[id] = { ...value.checkpoints[id], lastAttempt: new Date(now()).toISOString(), error: message }; await save(value, signal); });
      }
    }
  }

  async function execute(current) {
    const signal = current.controller.signal;
    try {
      const { state, savedCheckpoints } = await serialize(async () => {
        const value = await read();
        const savedCheckpoints = value.checkpoints;
        if (value.parserVersion !== PARSER_VERSION) {
          // Revisit the user's chosen history after rules improve. Keep orders,
          // source evidence and assignments; idempotent event upgrades follow.
          value.parserVersion = PARSER_VERSION; value.checkpoints = {};
          value.orders = value.orders.map(order => ({ ...buildOrder(order.events.map(reparseSavedEvent), order), id: order.id }));
          reconcileSavedOrders(value);
          await save(value, signal);
        }
        return { state: value, savedCheckpoints };
      });
      const accounts = await listAccounts();
      const connected = new Set(accounts.filter(account => account.connected).map(account => account.id));
      let selected;
      if (current.accountIds) selected = new Set(current.accountIds);
      if (current.selection === 'failed') {
        selected = new Set(Object.keys(savedCheckpoints).filter(id => savedCheckpoints[id].error));
        for (const id of state.settings.accountIds) if (!connected.has(id)) selected.add(id);
      }
      if (current.selection === 'incomplete') {
        const sources = state.settings.accountIds.filter(id => connected.has(id));
        if (state.discord?.enabled && state.discord.token) {
          sources.push(...state.discord.channels.map(channel => `discord:${channel.id}`));
        }
        selected = new Set(sources.filter(id => {
          const checkpoint = savedCheckpoints[id];
          return !checkpoint?.error && (checkpoint?.window || !Number.isFinite(Date.parse(checkpoint?.lastScan ?? '')));
        }));
      }
      for (const id of current.source === 'discord' ? [] : state.settings.accountIds.filter(id => !selected || selected.has(id))) {
        signal.throwIfAborted();
        const account = accounts.find(a => a.id === id);
        if (!account?.connected) {
          const message = 'Account is not connected. Open Inboxes to reconnect.';
          progress.errors.push({ accountId: id, message });
          await serialize(async () => { const latest = await read(); latest.checkpoints[id] = { ...latest.checkpoints[id], lastAttempt: new Date(now()).toISOString(), error: message }; await save(latest, signal); });
          continue;
        }
        progress.accountEmail = account.email;
        let cp = state.checkpoints[id] ?? {};
        let bestWatermark = cp.imapWatermark;
        const window = scanWindow(cp, state.settings.days);
        let cursor = window.cursor;
        try {
          for (let page = 0; page < 20; page++) {
            signal.throwIfAborted();
            const result = await scanPage({
              id, since: window.since, until: window.until, cursor,
              ...(bestWatermark && cursor == null ? { watermark: bestWatermark } : {}),
              signal
            });
            signal.throwIfAborted();
            if (result.highestUid && (!bestWatermark || bestWatermark.validity !== result.highestUid.validity || result.highestUid.uid > bestWatermark.uid)) {
              bestWatermark = result.highestUid;
            }
            const parsed = result.messages.map(message => parseOrderMessage({ ...message, accountId: id, accountEmail: account.email })).filter(Boolean);
            const parsedRaffles = result.messages.map(message => parseRaffleMessage({ ...message, accountId: id, accountEmail: account.email })).filter(Boolean);
            await serialize(async () => {
              const latest = await read();
              if (!latest.settings.accountIds.includes(id)) throw new OrdersError('Scanning settings changed.');
              merge(latest, parsed);
              mergeRaffles(latest, parsedRaffles);
              latest.raffleLastScan = new Date(now()).toISOString();
              const next = result.nextCursor;
              const watermarkField = bestWatermark ? { imapWatermark: bestWatermark } : {};
              cp = next == null
                ? { lastScan: window.until, historySince: cp.historySince ?? window.since, ...watermarkField }
                : { ...cp, historySince: cp.historySince ?? window.since, ...watermarkField, window: { ...window, cursor: next }, error: undefined };
              cp.lastAttempt = new Date(now()).toISOString();
              latest.checkpoints[id] = cp;
              if (next == null) {
                latest.raffleCheckpoints ??= {};
                const prevRaffleCp = latest.raffleCheckpoints[id];
                const prevLast = Date.parse(prevRaffleCp?.lastScan ?? '');
                const nextLast = Date.parse(window.until);
                const mergedWatermark = bestWatermark || prevRaffleCp?.imapWatermark;
                latest.raffleCheckpoints[id] = {
                  ...prevRaffleCp,
                  lastScan: Number.isFinite(prevLast) && prevLast > nextLast ? prevRaffleCp.lastScan : window.until,
                  historySince: prevRaffleCp?.historySince ?? window.since,
                  days: Math.max(prevRaffleCp?.days ?? 0, latest.settings.days ?? 30),
                  ...(mergedWatermark ? { imapWatermark: mergedWatermark } : {}),
                  lastAttempt: cp.lastAttempt,
                  window: undefined,
                  error: undefined
                };
              }
              await save(latest, signal);
            });
            progress.checked += result.messages.length; progress.matched += parsed.length;
            cursor = result.nextCursor;
            if (cursor == null) break;
          }
          progress.accounts.push(id);
        } catch (error) {
          signal.throwIfAborted();
          const message = error instanceof OrdersError ? error.message : 'Could not scan this inbox. Check its connection in Inboxes, then scan again.';
          progress.errors.push({ accountId: id, message });
          await serialize(async () => { const latest = await read(); latest.checkpoints[id] = { ...latest.checkpoints[id],
            ...(error.code === 'SCAN_UID_CHANGED' ? { window: undefined } : {}), lastAttempt: new Date(now()).toISOString(), error: message }; await save(latest, signal); });
        }
      }
      if (current.source !== 'email' && (!selected || state.discord?.channels.some(c => selected.has(`discord:${c.id}`)))) await scanDiscord(state, signal, selected);
    } catch (error) {
      if (!signal.aborted) progress.errors.push({ message: error instanceof OrdersError ? error.message : 'Scanning stopped. Saved orders were kept.' });
    } finally {
      if (current.withTracking && !closed && !signal.aborted) {
        progress.accountEmail = 'saved deliveries';
        try {
          if (trackingRun) await trackingRun.pending.catch(() => {});
          if (!closed && !signal.aborted) await refreshTracking();
        } catch { /* Tracking keeps its own actionable error and last saved result. */ }
      }
      progress.running = false; progress.canceled = signal.aborted; progress.finishedAt = new Date(now()).toISOString();
      delete progress.accountEmail;
      if (run === current) run = null;
      drainRefreshedInboxes();
      if (!closed && !signal.aborted) void refreshPhotos().catch(() => {});
    }
  }
  function start(source = 'all', selection = 'all', withTracking = false, accountIds) {
    if (closed) throw new OrdersError('The app is closing.');
    if (configuring) throw new OrdersError('Finish saving Discord sources before scanning.');
    if (run) return { ...progress };
    const current = { id: randomUUID(), controller: new AbortController(), source, selection, withTracking, accountIds };
    run = current;
    progress = { runId: current.id, running: true, checked: 0, matched: 0, accounts: [], errors: [] };
    current.pending = execute(current);
    return { ...progress };
  }
  async function executeRaffleScan(current) {
    const signal = current.controller.signal;
    try {
      const state = await serialize(read);
      const days = current.days ?? state.settings.days ?? 30;
      const connectedAccounts = (await listAccounts()).filter(account => account.connected);
      const configuredIds = new Set(state.settings.accountIds ?? []);
      const accounts = configuredIds.size > 0
        ? connectedAccounts.filter(account => configuredIds.has(account.id))
        : connectedAccounts;
      if (!accounts.length) {
        raffleProgress.errors.push({ message: 'No connected email inboxes found. Connect an inbox in Inboxes first.' });
        return;
      }
      for (const account of accounts) {
        signal.throwIfAborted();
        raffleProgress.accountEmail = account.email;
        const savedCp = (state.raffleCheckpoints ?? {})[account.id] ?? {};
        // Only revisit older history if the user explicitly selects a wider lookback window than previously scanned.
        const expandHistory = Number.isFinite(savedCp.days) && days > savedCp.days;
        let cp = expandHistory ? {} : { ...savedCp };
        let bestWatermark = cp.imapWatermark;
        const window = scanWindow(cp, days);
        let cursor = window.cursor;
        try {
          for (let page = 0; page < 20; page++) {
            signal.throwIfAborted();
            const result = await scanPage({
              id: account.id,
              since: window.since,
              until: window.until,
              cursor,
              ...(bestWatermark && cursor == null ? { watermark: bestWatermark } : {}),
              signal
            });
            signal.throwIfAborted();
            if (result.highestUid && (!bestWatermark || bestWatermark.validity !== result.highestUid.validity || result.highestUid.uid > bestWatermark.uid)) {
              bestWatermark = result.highestUid;
            }
            const parsedRaffles = result.messages
              .map(message => parseRaffleMessage({ ...message, accountId: account.id, accountEmail: account.email }))
              .filter(Boolean);
            await serialize(async () => {
              const latest = await read();
              latest.raffleCheckpoints ??= {};
              mergeRaffles(latest, parsedRaffles);
              const next = result.nextCursor;
              const watermarkField = bestWatermark ? { imapWatermark: bestWatermark } : {};
              const coveredDays = Math.max(savedCp.days ?? 0, days);
              cp = next == null
                ? { lastScan: window.until, historySince: cp.historySince ?? window.since, days: coveredDays, ...watermarkField }
                : { ...cp, historySince: cp.historySince ?? window.since, days: coveredDays, ...watermarkField, window: { ...window, cursor: next }, error: undefined };
              cp.lastAttempt = new Date(now()).toISOString();
              latest.raffleCheckpoints[account.id] = cp;
              latest.raffleLastScan = cp.lastAttempt;
              await save(latest, signal);
            });
            raffleProgress.checked += result.messages.length;
            raffleProgress.matched += parsedRaffles.length;
            cursor = result.nextCursor;
            if (cursor == null) break;
          }
          raffleProgress.accounts.push(account.id);
        } catch (error) {
          signal.throwIfAborted();
          const message = error instanceof OrdersError ? error.message : `Could not scan ${account.email}. Check its connection in Inboxes.`;
          raffleProgress.errors.push({ accountId: account.id, message });
          await serialize(async () => {
            const latest = await read();
            latest.raffleCheckpoints ??= {};
            latest.raffleCheckpoints[account.id] = {
              ...latest.raffleCheckpoints[account.id],
              ...(error.code === 'SCAN_UID_CHANGED' ? { window: undefined } : {}),
              lastAttempt: new Date(now()).toISOString(),
              error: message
            };
            await save(latest, signal);
          });
        }
      }
      await serialize(async () => {
        const latest = await read();
        latest.raffleLastScan = new Date(now()).toISOString();
        await save(latest, signal);
      });
    } catch (error) {
      if (!signal.aborted) {
        raffleProgress.errors.push({ message: error instanceof OrdersError ? error.message : 'Raffle scan stopped. Saved raffles were kept.' });
      }
    } finally {
      raffleProgress.running = false;
      raffleProgress.canceled = signal.aborted;
      raffleProgress.finishedAt = new Date(now()).toISOString();
      delete raffleProgress.accountEmail;
      if (raffleRun === current) raffleRun = null;
    }
  }
  function startRaffleScan(days) {
    if (closed) throw new OrdersError('The app is closing.');
    if (raffleRun) return { ...raffleProgress };
    const current = { id: randomUUID(), controller: new AbortController(), days };
    raffleRun = current;
    raffleProgress = { runId: current.id, running: true, checked: 0, matched: 0, accounts: [], errors: [] };
    current.pending = executeRaffleScan(current);
    return { ...raffleProgress };
  }
  function drainRefreshedInboxes() {
    if (closed || run || configuring || !refreshedInboxes.size) return;
    const ids = [...refreshedInboxes];
    refreshedInboxes.clear();
    start('email', 'all', false, ids);
  }
  async function automatic(discordOnly = false) {
    if (closed || run || configuring) return;
    try { const value = await serialize(read);
      if (discordOnly ? value.discord?.enabled && value.discord.automatic : value.settings.automatic) start(discordOnly ? 'discord' : 'email');
    } catch { /* Explicit list reports storage errors. */ }
  }
  async function refreshTracking(input = {}) {
    if (!input || typeof input !== 'object' || (input.id !== undefined && typeof input.id !== 'string') || (input.tracking !== undefined && typeof input.tracking !== 'string') || (input.background !== undefined && typeof input.background !== 'boolean')) throw new OrdersError('Choose a saved order or tracking number.');
    if (closed) throw new OrdersError('The app is closing.');
    if (trackingRun) return input.background ? publicView(await serialize(read)) : trackingRun.pending;
    const current = { controller: new AbortController() }; trackingRun = current; trackingError = undefined;
    const operation = (async () => {
      const snapshot = await serialize(read);
      if (input.automatic && snapshot.trackingAutomatic !== true) return publicView(snapshot);
      const useShip24 = snapshot.trackingProvider === 'ship24';
      const useScraper = providerOf(snapshot) === 'scraper';
      const useFedEx = snapshot.trackingProvider === 'fedex';
      const useUSPS = snapshot.trackingProvider === 'usps', useDirect = useUSPS || useFedEx;
      const provider = useScraper ? 'scraper' : useUSPS ? 'usps' : useFedEx ? 'fedex' : useShip24 ? 'ship24' : undefined;
      if (useScraper) {
        if (!readScrapedTracking) throw new OrdersError('Background tracking is unavailable in this installation.');
      } else if (useUSPS) {
        if (!validUSPSCredentials(snapshot.usps)) throw new OrdersError('Connect USPS in Delivery settings before refreshing.');
        if (snapshot.usps.retryAt > now()) throw new OrdersError('USPS asked us to pause. Try again later; your saved details were kept.');
      } else if (useFedEx) {
        if (!validCredentials(snapshot.fedex)) throw new OrdersError('Connect FedEx in Delivery settings before refreshing.');
        if (snapshot.fedex.environment !== 'production') throw new OrdersError('FedEx test mode is connected. Add production credentials in Delivery settings to refresh real orders. Test data cannot change your orders.');
        if (snapshot.fedex.retryAt > now()) throw new OrdersError('FedEx asked us to pause. Try again later; your saved details were kept.');
      } else if (useShip24 ? !snapshot.ship24?.apiKey : !readTrackingPage) throw new OrdersError('Connect a tracking service in Delivery settings before refreshing.');
      if (useShip24 && snapshot.ship24.retryAt > now()) throw new OrdersError('Ship24 asked us to pause. Try again later; your saved tracking details were kept.');
      const pending = new Map();
      for (const order of snapshot.orders) {
        if (input.id && order.id !== input.id) continue;
        if (order.attempt || !['ordered', 'shipped'].includes(orderSummary(order).status)) continue;
        const manual = order.manualDetails?.packages ?? [];
        const parcels = [...manual, ...(order.packages ?? []).filter(p => !manual.some(m => m.tracking === p.tracking))];
        for (const parcel of parcels) {
          if (!['USPS', 'UPS', 'FedEx'].includes(parcel.carrier) || (useFedEx && parcel.carrier !== 'FedEx') || (useUSPS && parcel.carrier !== 'USPS') || parcel.status === 'delivered' || (input.tracking && parcel.tracking !== input.tracking)) continue;
          const saved = order.trackingUpdates?.[parcel.carrier + ':' + parcel.tracking];
          // Explicit single-parcel manual clicks must not silently skip for 30-60 minutes.
          const isSingleManual = Boolean(input.id && input.tracking && !input.automatic);
          const minimum = isSingleManual ? 0 : (useScraper ? (saved?.error ? 60 : 30) : 1);
          const scheduled = [30, 60, 120, 360].includes(snapshot.trackingRefreshMinutes) ? snapshot.trackingRefreshMinutes : 30;
          const interval = isSingleManual ? 5_000 : Math.max(minimum, input.automatic ? scheduled : 0) * 60_000;
          if (saved?.status === 'delivered' || (saved?.provider === provider && now() - Date.parse(saved?.lastChecked ?? '') < interval)) continue;
          const key = parcel.carrier + ':' + parcel.tracking;
          const entry = pending.get(key) ?? { parcel, owners: [] }; entry.owners.push(order.id); pending.set(key, entry);
        }
      }
      const blockedCarriers = new Map();
      let blockedService, quotaReached = false;
      const lastChecked = entry => Math.min(...entry.owners.map(id => Date.parse(snapshot.orders.find(o => o.id === id)?.trackingUpdates?.[entry.parcel.carrier + ':' + entry.parcel.tracking]?.lastChecked ?? '') || 0));
      const jobs = [...pending.values()].sort((a,b) => lastChecked(a) - lastChecked(b)).slice(0, useDirect ? 1000 : 50);
      // One-time browser setup can take longer than a parcel lookup. It remains cancelable and outside the storage queue.
      if (useScraper && jobs.length) {
        try { await readScrapedTracking.prepare?.({ signal: current.controller.signal }); }
        catch (error) { if (error instanceof ScraperError) throw new OrdersError(error.message); throw error; }
      }
      // Shared tracking numbers must also be recent enough for the newest owning order.
      const latestCheckout = owners => snapshot.orders.filter(order => owners.includes(order.id)).map(order => orderSummary(order).checkoutAt).filter(date => Number.isFinite(Date.parse(date))).sort().at(-1);
      const directResults = new Map();
      for (const [index, { parcel, owners }] of jobs.entries()) {
        if (current.controller.signal.aborted || closed) break;
        let update;
        try {
          if (blockedService) throw blockedService;
          if (blockedCarriers.has(parcel.carrier)) throw blockedCarriers.get(parcel.carrier);
          const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(useScraper ? 65000 : 25000)]);
          const notBefore = latestCheckout(owners);
          if (useDirect) {
            const validNumber = useUSPS ? validUSPSTracking : number => /^\d{12,22}$/.test(number);
            if (!validNumber(parcel.tracking)) throw useUSPS ? new USPSError('Check this USPS tracking number.', 'USPS_INPUT') : new FedExError('Check this FedEx tracking number. Enter the package’s numeric tracking number.', 'FEDEX_INPUT');
            if (!directResults.has(parcel.tracking)) {
              const batch = jobs.slice(index).filter(entry => validNumber(entry.parcel.tracking)).slice(0, useUSPS ? 35 : 30);
              // A carrier batch has one bounded network request; each result is matched separately.
              const result = await (useUSPS ? usps : fedex).track({ credentials: useUSPS ? snapshot.usps : snapshot.fedex, signal,
                shipments: batch.map(entry => ({ tracking: entry.parcel.tracking, notBefore: latestCheckout(entry.owners) })) });
              for (const [tracking, value] of result) directResults.set(tracking, value);
            }
            const result = directResults.get(parcel.tracking);
            if (result?.error) throw result.error;
            update = result?.update;
          } else update = useScraper ? await readScrapedTracking({ ...parcel, signal, notBefore }) : useShip24 ? await ship24Update(snapshot.ship24.apiKey, parcel, signal, quotaReached, notBefore) : await readTrackingPage({ ...parcel, signal });
          if (!update?.pending && !['pre_transit', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'exception'].includes(update?.status)) throw new Error('No shipment status was available.');
          const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
          const expectedDelivery = validDate(update.expectedDelivery) ? update.expectedDelivery : undefined;
          const deliveredAt = update.status === 'delivered' && validDate(update.deliveredAt) ? update.deliveredAt : undefined;
          update = update.pending ? { pending: true, notice: update.notice, lastChecked: new Date(now()).toISOString() }
            : { status: update.status, latestEvent: String(update.latestEvent || '').slice(0, 1000), expectedDelivery, deliveredAt, lastChecked: new Date(now()).toISOString() };
        } catch (error) {
          if (current.controller.signal.aborted) break;
          if (useShip24 && error.name === 'TimeoutError') error = new Ship24Error('Ship24 took too long to respond. Try again in a minute; your saved details were kept.', 'SHIP24_TIMEOUT', true, 60_000);
          if (useFedEx && error.name === 'TimeoutError') error = new FedExError('FedEx took too long to respond. Try again in a minute; your saved details were kept.', 'FEDEX_TIMEOUT', true, 60_000);
          if (useUSPS && error.name === 'TimeoutError') error = new USPSError('USPS took too long to respond. Try again in a minute; your saved details were kept.', 'USPS_TIMEOUT', true, 60_000);
          if (error.code === 'CARRIER_BROWSER_REQUIRED') blockedCarriers.set(parcel.carrier, error);
          if (error instanceof ScraperError && error.stopBatch) { blockedCarriers.set(parcel.carrier, error); trackingError = error.message; }
          if ((error instanceof Ship24Error || error instanceof FedExError || error instanceof USPSError) && error.stopBatch) blockedService = error;
          if (error.code === 'SHIP24_QUOTA') quotaReached = true;
          if (error instanceof Ship24Error && (error.stopBatch || ['SHIP24_QUOTA', 'SHIP24_LOCAL_LIMIT'].includes(error.code))) trackingError = error.message;
          if (error instanceof FedExError && error.stopBatch) trackingError = error.message;
          if (error instanceof USPSError && error.stopBatch) trackingError = error.message;
          if (error.retryAfterMs) await serialize(async () => { const value = await read();
            if (useUSPS && validUSPSCredentials(value.usps) && uspsCredentialsId(value.usps) === uspsCredentialsId(snapshot.usps)) {
              value.usps.retryAt = now() + error.retryAfterMs;
              if (error.code === 'USPS_PAID_ACCESS') value.trackingAutomatic = false;
            } else if (useFedEx && validCredentials(value.fedex) && credentialsId(value.fedex) === credentialsId(snapshot.fedex)) value.fedex.retryAt = now() + error.retryAfterMs;
            else if (useShip24 && value.ship24?.apiKey === snapshot.ship24?.apiKey) value.ship24.retryAt = now() + error.retryAfterMs;
            await save(value, current.controller.signal); });
          update = { error: error.name === 'TimeoutError' ? 'The tracking service took too long to respond. Your saved status and estimate were kept.' : error.message || 'Could not refresh this shipment.', lastChecked: new Date(now()).toISOString() };
        }
        if (provider) update.provider = provider;
        await serialize(async () => {
          if (closed || current.controller.signal.aborted) return;
          const value = await read();
          for (const order of value.orders.filter(o => owners.includes(o.id))) {
            const currentParcel = [...(order.manualDetails?.packages ?? []), ...order.packages].find(p => p.tracking === parcel.tracking && p.carrier === parcel.carrier);
            if (!currentParcel) continue;
            order.trackingUpdates ??= {};
            const key = parcel.carrier + ':' + parcel.tracking;
            const previous = order.trackingUpdates[key] ?? {};
            // A failed refresh retains the carrier's previous status and estimate.
            order.trackingUpdates[key] = update.error || update.pending ? { ...previous, ...update, ...(update.pending && { error: undefined }) }
              : { ...update, expectedDelivery: update.expectedDelivery || previous.expectedDelivery };
          }
          await save(value, current.controller.signal);
        });
      }
      current.finished = true; return publicView(await serialize(read));
    })();
    current.pending = operation.catch(error => { if (!current.controller.signal.aborted) trackingError = error instanceof OrdersError ? error.message : 'Could not refresh delivery updates. Your saved details were kept.'; throw error; })
      .finally(() => { if (trackingRun === current) trackingRun = null; });
    if (input.background) { void current.pending.catch(() => {}); return publicView(await serialize(read)); }
    return current.pending;
  }
  async function ship24Update(key, parcel, signal, quotaReached, notBefore) {
    const scope = accountId(key), identity = parcel.carrier + ':' + parcel.tracking;
    const entry = (await serialize(read)).ship24?.trackers?.[identity];
    const args = { key, carrier: parcel.carrier, tracking: parcel.tracking, signal, notBefore };
    // Recover a registration after a restart or uncertain POST before creating anything new.
    try { return await ship24.results({ ...args, trackerId: entry?.account === scope ? entry.id : undefined }); }
    catch (error) { if (error.code !== 'SHIP24_NOT_FOUND') throw error; }
    if (quotaReached) throw new Ship24Error('Ship24’s shipment quota is used up. Saved tracking details were kept.', 'SHIP24_QUOTA');
    let reservedInMonth = null;
    await serialize(async () => {
      signal.throwIfAborted(); const value = await read();
      if (value.ship24?.apiKey !== key) throw new OrdersError('Delivery settings changed. Refresh again.');
      const month = trackingMonth(), previous = value.ship24.trackers?.[identity];
      if (previous?.account !== scope || previous.reservedMonth !== month) {
        value.trackingUsage ??= {};
        if ((value.trackingUsage[month] ?? 0) >= 10) throw new Ship24Error('The app’s 10 new shipments/month safety limit has been reached. Existing tracked shipments can still refresh.', 'SHIP24_LOCAL_LIMIT');
        value.trackingUsage = Object.fromEntries(Object.entries(value.trackingUsage).filter(([date]) => date >= month));
        value.trackingUsage[month] = (value.trackingUsage[month] ?? 0) + 1;
        value.ship24.trackers ??= {};
        value.ship24.trackers[identity] = { account: scope, clientId: clientId(parcel.carrier, parcel.tracking), reservedMonth: month };
        // Reserve before sending: a timed-out registration must not silently spend another slot.
        await save(value, signal);
        reservedInMonth = month;
      }
    });
    let id;
    try {
      id = await ship24.register(args);
    } catch (error) {
      // Deterministic non-creation rejections never created a Ship24 tracker; refund the local quota slot.
      const deterministicNonCreation = new Set(['SHIP24_INPUT', 'SHIP24_KEY', 'SHIP24_QUOTA', 'SHIP24_PLAN', 'SHIP24_RATE', 'SHIP24_UNAVAILABLE']);
      if (reservedInMonth && deterministicNonCreation.has(error?.code)) {
        await serialize(async () => {
          const value = await read();
          if (value.ship24?.apiKey !== key) return;
          const savedTracker = value.ship24.trackers?.[identity];
          if (savedTracker && !savedTracker.id && savedTracker.reservedMonth === reservedInMonth) {
            delete value.ship24.trackers[identity];
            if (value.trackingUsage?.[reservedInMonth]) {
              value.trackingUsage[reservedInMonth] = Math.max(0, value.trackingUsage[reservedInMonth] - 1);
            }
            await save(value);
          }
        }).catch(() => {});
      }
      throw error;
    }
    await serialize(async () => { signal.throwIfAborted(); const value = await read();
      if (value.ship24?.apiKey !== key) throw new OrdersError('Delivery settings changed. Refresh again.');
      value.ship24.trackers[identity].id = id; await save(value, signal); });
    return ship24.results({ ...args, trackerId: id });
  }
  async function resolveProductPhoto(value, order, product, signal, url) {
    let preview;
    if (!url) { const cached = cachedCatalogPhoto(order.retailer, product); if (cached) return cached; }
    if (!url) for (const previous of value.orders) for (const item of previous.products) {
      if (productName(item.name) !== productName(product.name)) continue;
      if (previous.retailer === order.retailer && item.sku && product.sku && item.sku !== product.sku) continue;
      const saved = value.productPhotos?.[productIdentity(previous.retailer, item)];
      if (saved?.data && (previous.retailer === order.retailer || saved.catalogName === catalogName(product.name))) {
        return { photo: saved.data, source: saved.source, title: product.name, exact: true, catalogName: saved.catalogName };
      }
    }
    if (url || product.imageUrl || productPage(order.retailer, product)) {
      try { preview = await findProductPhoto({ url, retailer: order.retailer, product, fetch: assetFetch, signal: AbortSignal.any([signal, AbortSignal.timeout(url ? 18_000 : 6000)]) }); if (url || preview.exact) return preview; }
      catch (error) { if (url) throw error; signal.throwIfAborted(); }
    }
    const sameProduct = candidate => product.sku && candidate.sku ? candidate.sku === product.sku : productName(candidate.name) === productName(product.name);
    const events = order.events.filter(event => event.products.some(sameProduct)).sort((a,b) => Number(a.source.type !== 'discord') - Number(b.source.type !== 'discord'));
    for (const event of events.slice(0, 4)) {
      const recovered = sourcePhotoProduct(event.source.text, order.retailer, product, event.products.length === 1);
      if (!recovered) continue;
      try {
        const match = await findProductPhoto({ retailer: order.retailer, product: recovered, fetch: assetFetch, signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
        if (match.exact) return match; preview ??= match;
      } catch { signal.throwIfAborted(); }
    }
    try {
      const match = await findCatalogProductPhoto({ product, fetch: assetFetch, signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
      if (match) return match;
    } catch { signal.throwIfAborted(); /* A blocked catalog still leaves original receipt recovery available. */ }
    for (const event of events.slice(0, 4)) {
      signal.throwIfAborted(); const source = event.source;
      let recovered;
      try {
        if (!recovered && source.type === 'discord' && value.discord?.enabled && value.discord?.token && value.discord.channels.some(c => c.id === source.channelId)) {
          const message = await discordReader.message({ token: value.discord.token, channelId: source.channelId, messageId: source.messageId, signal });
          const refreshed = parseDiscordMessages(message, { id: source.channelId, name: source.channelName, guildId: source.guildId }).find(e => e.id === event.id);
          const matches = refreshed?.products.filter(sameProduct) ?? [];
          if (matches.length === 1 && (matches[0].url || matches[0].imageUrl)) recovered = { ...product, ...matches[0] };
        } else if (!recovered && source.type !== 'discord' && readProductSource) {
          const original = await readProductSource(source, signal);
          recovered = original && sourcePhotoProduct(original.body, order.retailer, product, event.products.length === 1);
        }
        if (recovered) {
          const match = await findProductPhoto({ retailer: order.retailer, product: recovered, fetch: assetFetch, signal });
          if (match.exact) return match; preview ??= match;
        }
      } catch { signal.throwIfAborted(); /* An unavailable source does not discard other saved evidence. */ }
    }
    if (preview) return preview;
    throw new OrdersError('No exact product photo was found in the catalog or saved sources. Try a retailer product link or upload a photo.');
  }
  async function refreshPhotos() {
    if (closed || photoRun) return;
    const controller = new AbortController(); photoRun = controller;
    try {
      const snapshot = await serialize(async () => {
        const value = await read();
        if (value.photoLookupVersion !== 6) { value.photoLookupVersion = 6; value.photoAttempts = {}; value.photoFailures = {}; await save(value, controller.signal); }
        return value;
      }), candidates = new Map();
      const prioritizedOrders = [...snapshot.orders].sort((a, b) => Number(!!a.attempt) - Number(!!b.attempt) || (b.orderedAt || b.updatedAt || '').localeCompare(a.orderedAt || a.updatedAt || ''));
      for (const order of prioritizedOrders) for (const product of order.products) {
        const key = productIdentity(order.retailer, product);
        if (!snapshot.productPhotos?.[key] && (searchableProduct(product) || product.imageUrl || productPage(order.retailer, product) || readProductSource || snapshot.discord?.enabled) &&
            !(now() - (snapshot.photoAttempts?.[key] ?? 0) < 86400_000)) {
          const previous = candidates.get(key);
          if (previous) previous.order = { ...previous.order, events: [...previous.order.events, ...order.events.filter(e => !previous.order.events.some(saved => saved.id === e.id))].slice(0,20) };
          else candidates.set(key, { order, product });
        }
      }
      for (const [key, item] of [...candidates].slice(0, 25)) {
        if (closed || controller.signal.aborted) break;
        let photo;
        try { const match = await resolveProductPhoto(snapshot, item.order, item.product, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])); if (match.exact) photo = { ...match, photo: await prepareProductPhoto(match.photo) }; } catch { /* Source failures remain separate from scan coverage. */ }
        await serialize(async () => {
          if (closed || controller.signal.aborted) return;
          const value = await read(); value.photoAttempts ??= {}; value.photoAttempts[key] = now();
          value.photoFailures ??= {};
          if (!photo) value.photoFailures[key] = 'No exact photo was found in the catalog or saved sources. Try a product link or upload a photo.';
          else delete value.photoFailures[key];
          if (photo && !value.productPhotos?.[key]) {
            const catalog = { ...value.productPhotos, [key]: { data: photo.photo, source: photo.source, ...(photo.catalogName && { catalogName: photo.catalogName }) } };
            if (photosFit(catalog)) { value.productPhotos = catalog; snapshot.productPhotos = catalog; }
          }
          await save(value, controller.signal);
        });
      }
    } finally { if (photoRun === controller) photoRun = null; }
  }
  return {
    async enrollConnectedAccount(accountId) {
      if (closed || typeof accountId !== 'string' || !accountId) return false;
      const connected = new Set((await listAccounts()).filter(account => account.connected).map(account => account.id));
      if (!connected.has(accountId)) return false;
      return serialize(async () => {
        if (closed) return false;
        const value = await read();
        if (!value.settings.accountIds.length) return false;
        if (value.settings.accountIds.includes(accountId)) return false;
        if (value.excludedAccountIds?.includes(accountId)) return false;
        value.settings = { ...value.settings, accountIds: [...value.settings.accountIds, accountId] };
        await save(value);
        return true;
      });
    },
    async ordersInboxRefreshed(id) {
      const selected = await serialize(async () => (await read()).settings.accountIds.includes(id));
      if (!selected || closed) return false;
      refreshedInboxes.add(id);
      drainRefreshedInboxes();
      return true;
    },
    resumeOrders() { if (!timer && !closed) { timer = setInterval(() => { void automatic(); void refreshTracking({ automatic: true }).catch(() => {}); }, intervalMs); timer.unref?.();
      discordTimer = setInterval(() => void automatic(true), discordIntervalMs); discordTimer.unref?.(); void automatic(); void automatic(true);
      void refreshPhotos().catch(() => {}); void refreshTracking({ automatic: true }).catch(() => {}); } },
    closeOrders() { closed = true; clearInterval(timer); clearInterval(discordTimer); run?.controller.abort(); raffleRun?.controller.abort(); configuring?.abort(); trackingRun?.controller.abort(); photoRun?.abort(); fedex.forget(); usps.forget(); readScrapedTracking?.close?.(); },
    ordersRefreshTracking: input => refreshTracking(input),
    ordersCancelTracking() { trackingRun?.controller.abort(); return true; },
    async ordersConfigureTracking(input) {
      if (closed) throw new OrdersError('The app is closing.');
      if (typeof input?.automatic !== 'boolean' || (input.provider !== undefined && !['ship24', 'carrier-page', 'fedex', 'usps', 'scraper'].includes(input.provider))
        || (input.refreshMinutes !== undefined && ![30, 60, 120, 360].includes(input.refreshMinutes))
        || (input.disconnect !== undefined && typeof input.disconnect !== 'boolean')
        || (input.apiKey !== undefined && !validKey(input.apiKey))
        || (input.fedex !== undefined && (!input.fedex || typeof input.fedex !== 'object'))
        || (input.usps !== undefined && (!input.usps || typeof input.usps !== 'object'))) throw new OrdersError('Choose valid delivery settings.');
      const previous = await serialize(read);
      const provider = input.disconnect ? 'carrier-page' : input.provider ?? providerOf(previous);
      if (provider === 'scraper' && !readScrapedTracking) throw new OrdersError('Background tracking is unavailable in this installation.');
      let credentials;
      let uspsCredentials;
      if (provider === 'usps' && !input.disconnect) {
        const supplied = input.usps;
        if (supplied && Object.keys(supplied).some(field => !['apiKey', 'secretKey'].includes(field))) throw new OrdersError('Choose valid USPS settings.');
        if (supplied && (!!supplied.apiKey !== !!supplied.secretKey)) throw new OrdersError('Enter both the USPS Consumer Key and Consumer Secret together.');
        uspsCredentials = supplied?.apiKey ? { apiKey: supplied.apiKey, secretKey: supplied.secretKey } : previous.usps;
        if (!validUSPSCredentials(uspsCredentials)) throw new OrdersError('Enter your USPS Consumer Key and Consumer Secret.');
        try { await usps.verify(uspsCredentials, AbortSignal.timeout(15_000)); }
        catch (error) { throw new OrdersError(error instanceof USPSError ? error.message : 'Could not check the USPS connection. Try again.'); }
      }
      if (provider === 'fedex' && !input.disconnect) {
        const supplied = input.fedex;
        if (supplied && Object.keys(supplied).some(field => !['environment', 'apiKey', 'secretKey'].includes(field))) throw new OrdersError('Choose valid FedEx settings.');
        if (supplied && (!!supplied.apiKey !== !!supplied.secretKey)) throw new OrdersError('Enter both the new FedEx API key and secret together.');
        const changedEnvironment = supplied?.environment && supplied.environment !== previous.fedex?.environment;
        if (changedEnvironment && previous.fedex && !supplied.apiKey) throw new OrdersError('Enter the matching API key and secret when changing between test and live mode.');
        credentials = supplied?.apiKey ? { apiKey: supplied.apiKey, secretKey: supplied.secretKey, environment: supplied.environment ?? previous.fedex?.environment ?? 'sandbox' }
          : { ...previous.fedex, ...(supplied?.environment && { environment: supplied.environment }) };
        if (!validCredentials(credentials)) throw new OrdersError('Enter the FedEx API key, secret and correct test/live environment.');
        if (credentials.environment === 'sandbox' && input.automatic) throw new OrdersError('Test mode cannot refresh real orders. Use production credentials for automatic delivery updates.');
        try { await fedex.verify(credentials, AbortSignal.timeout(15_000)); }
        catch (error) { throw new OrdersError(error instanceof FedExError ? error.message : 'Could not check the FedEx connection. Try again.'); }
      }
      if (input.apiKey && !input.disconnect) {
        try { await ship24.verify(input.apiKey, AbortSignal.timeout(15_000)); }
        catch (error) { throw new OrdersError(error instanceof Ship24Error ? error.message : 'Could not check the Ship24 connection. Try again.'); }
      }
      return serialize(async () => {
        if (closed) throw new OrdersError('The app is closing.');
        const value = await read();
        const key = input.apiKey || value.ship24?.apiKey;
        if (provider === 'ship24' && !key) throw new OrdersError('Add your Ship24 API key before enabling automatic delivery updates.');
        const changedFedEx = credentials && (!validCredentials(value.fedex) || credentialsId(credentials) !== credentialsId(value.fedex));
        const changedUSPS = uspsCredentials && (!validUSPSCredentials(value.usps) || uspsCredentialsId(uspsCredentials) !== uspsCredentialsId(value.usps));
        if (uspsCredentials && !input.usps?.apiKey && JSON.stringify(previous.usps) !== JSON.stringify(value.usps)) throw new OrdersError('Delivery settings changed. Open the settings again before saving.');
        if (credentials && !input.fedex?.apiKey && JSON.stringify(previous.fedex) !== JSON.stringify(value.fedex)) throw new OrdersError('Delivery settings changed. Open the settings again before saving.');
        if (!input.automatic || input.disconnect || provider !== value.trackingProvider || changedFedEx || changedUSPS || (input.apiKey && key !== value.ship24?.apiKey)) trackingRun?.controller.abort();
        if (input.disconnect) {
          if ((input.provider ?? value.trackingProvider) === 'usps') { delete value.usps; usps.forget(); }
          else if ((input.provider ?? value.trackingProvider) === 'fedex') { delete value.fedex; fedex.forget(); }
          else delete value.ship24;
        }
        else if (input.apiKey && input.apiKey !== value.ship24?.apiKey) value.ship24 = { apiKey: input.apiKey, trackers: {} };
        if (credentials && !input.disconnect) value.fedex = changedFedEx ? { environment: credentials.environment, apiKey: credentials.apiKey, secretKey: credentials.secretKey } : value.fedex;
        if (uspsCredentials && !input.disconnect) value.usps = changedUSPS ? { apiKey: uspsCredentials.apiKey, secretKey: uspsCredentials.secretKey } : value.usps;
        value.trackingProvider = provider; value.trackingAutomatic = input.disconnect ? false : input.automatic;
        if (input.refreshMinutes !== undefined) value.trackingRefreshMinutes = input.refreshMinutes;
        trackingError = undefined; await save(value); return publicView(value);
      });
    },
    async ordersFindProductPhoto(input) {
      const value = await serialize(read), order = value.orders.find(o => o.id === input?.id), product = order?.products[input?.index];
      if (!product || (input.url !== undefined && (typeof input.url !== 'string' || input.url.length > 2000))) throw new OrdersError('Choose an existing product and a retailer link.');
      try { const match = await resolveProductPhoto(value, order, product, AbortSignal.timeout(20_000), input.url); return { ...match, photo: await prepareProductPhoto(match.photo) }; }
      catch (error) { throw new OrdersError(error.message); }
    },
    ordersSaveProductPhoto: input => serialize(async () => {
      const value = await read(), order = value.orders.find(o => o.id === input?.id), product = order?.products[input?.index];
      if (!product || productIdentity(order.retailer, product) !== input.identity) throw new OrdersError('This product changed. Reopen its photo editor.');
      let data;
      try { if (input.photo !== null) data = await prepareProductPhoto(validatePhoto(input.photo)); } catch (error) { throw new OrdersError(error.message); }
      value.productPhotos ??= {};
      if (value.photoFailures) delete value.photoFailures[input.identity];
      value.productPhotos[input.identity] = data ? { data, source: typeof input.source === 'string' ? input.source.slice(0, 2000) : 'Uploaded photo' } : { removed: true };
      if (!photosFit(value.productPhotos)) throw new OrdersError('The product photo library is full. Remove an unused photo before adding another. Your order data was kept.');
      await save(value); return publicView(value);
    }),
    async ordersList() {
      const [value, accounts] = await Promise.all([serialize(read), listAccounts()]);
      const source = (id, label, type, connected, days) => ({ id, label, type, connected, days,
        since: value.checkpoints[id]?.historySince, lastScan: value.checkpoints[id]?.lastScan, lastAttempt: value.checkpoints[id]?.lastAttempt,
        more: !!value.checkpoints[id]?.window, error: value.checkpoints[id]?.error });
      return { ...publicView(value), scanCoverage: [
        ...value.settings.accountIds.map(id => { const account = accounts.find(a => a.id === id); return source(id, account?.email || 'Removed inbox', 'email', !!account?.connected, value.settings.days); }),
        ...(value.discord?.enabled ? value.discord.channels.map(c => source(`discord:${c.id}`, `#${c.name}`, 'discord', !!value.discord.token, value.discord.days)) : [])
      ] };
    },
    ordersStatus: () => structuredClone(progress),
    ordersScan(input) {
      if (input !== undefined) {
        const keys = input && Object.keys(input);
        if (keys?.length !== 1 || !['failedOnly', 'incompleteOnly', 'withTracking'].includes(keys[0]) || typeof input[keys[0]] !== 'boolean') {
          throw new OrdersError('Choose a valid scan action.');
        }
      }
      return start('all', input?.failedOnly ? 'failed' : input?.incompleteOnly ? 'incomplete' : 'all', input?.withTracking === true);
    },
    ordersScanRaffles(input) {
      let days;
      if (input !== undefined) {
        if (!input || typeof input !== 'object' || (input.days !== undefined && !ALLOWED_SCAN_DAYS.includes(input.days))) {
          throw new OrdersError('Choose a valid raffle scan period.');
        }
        days = input.days;
      }
      return startRaffleScan(days);
    },
    ordersRafflesStatus: () => structuredClone(raffleProgress),
    ordersCancelRaffles({ runId } = {}) {
      if (!raffleRun || (runId && raffleRun.id !== runId)) return false;
      raffleRun.controller.abort();
      return true;
    },
    ordersUpdateRaffle: input => serialize(async () => {
      if (!input || typeof input.id !== 'string' || typeof input.claimed !== 'boolean') {
        throw new OrdersError('Choose a saved raffle notification.');
      }
      const value = await read();
      const target = (value.raffles ?? []).find(r => r.id === input.id);
      if (!target) throw new OrdersError('That raffle notification was not found.');
      target.claimed = input.claimed;
      target.claimedAt = input.claimed ? new Date(now()).toISOString() : undefined;
      await save(value);
      return publicView(value);
    }),
    ordersDeleteRaffle: input => serialize(async () => {
      const ids = input?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string' || !id)) {
        throw new OrdersError('Select at least one raffle notification to dismiss.');
      }
      const value = await read();
      const idSet = new Set(ids);
      const cleared = new Set(value.clearedRaffleIds ?? []);
      for (const raffle of value.raffles ?? []) {
        if (idSet.has(raffle.id)) {
          cleared.add(raffle.id);
          if (raffle.key) cleared.add(raffle.key);
        }
      }
      value.raffles = (value.raffles ?? []).filter(r => !idSet.has(r.id));
      value.clearedRaffleIds = [...cleared];
      await save(value);
      return publicView(value);
    }),
    ordersDismissSourceConflict: input => serialize(async () => {
      const value = await read(), conflict = value.sourceConflicts?.find(c => c.sourceId === input?.sourceId);
      if (!conflict || conflict.revision !== input.revision) throw new OrdersError('This notification changed. Refresh the review first.');
      // Acknowledge the changed revision without replacing the saved order.
      conflict.acknowledged = true;
      await save(value); return publicView(value);
    }),
    ordersCancel({ runId } = {}) { if (!run || run.id !== runId) return false; run.controller.abort(); if (run.withTracking) trackingRun?.controller.abort(); return true; },
    async ordersDiscordConfigure(input) {
      if (closed || run || configuring) throw new OrdersError('Stop scanning and finish any pending settings save first.');
      if (!Array.isArray(input?.channelIds) || input.channelIds.length > 20 || input.channelIds.some(id => !snowflake(id)) ||
        typeof input.enabled !== 'boolean' || typeof input.automatic !== 'boolean' || !ALLOWED_SCAN_DAYS.includes(input.days) ||
        (input.token !== undefined && (typeof input.token !== 'string' || !/^[A-Za-z0-9._-]{20,300}$/.test(input.token)))) throw new OrdersError('Enter a bot token and up to 20 channel IDs. Choose a history period.');
      const controller = new AbortController(); configuring = controller;
      const timeout = setTimeout(() => controller.abort(), 45000);
      try {
        const current = await serialize(read), old = current.discord;
        const token = input.disconnect ? undefined : input.token || old?.token;
        if (input.enabled && (!token || !input.channelIds.length)) throw new OrdersError('Add a bot token and at least one channel before enabling Discord.');
        let bot = { id: old?.botId, name: old?.botName }, channels = [];
        if (token && input.enabled) {
          bot = await discordReader.identity(token, controller.signal);
          for (const id of [...new Set(input.channelIds)]) channels.push(await discordReader.channel(token, id, bot.id, controller.signal));
        } else channels = input.disconnect ? [] : [...new Set(input.channelIds)].map(id => (old?.channels ?? []).find(c => c.id === id) ?? { id, name: id, verified: false });
        return await serialize(async () => {
          const value = await read();
          for (const key of Object.keys(value.checkpoints)) if (key.startsWith('discord:') && (input.rescan || input.disconnect || old?.token !== token || old?.days !== input.days || !channels.some(c => `discord:${c.id}` === key))) delete value.checkpoints[key];
          value.discord = { token, botId: bot.id, botName: bot.name, channels, enabled: input.enabled && !!token, automatic: input.automatic, days: input.days };
          await save(value, controller.signal); return publicView(value);
        });
      } catch (error) {
        if (error instanceof DiscordOrdersError) throw new OrdersError(error.message);
        if (controller.signal.aborted) throw new OrdersError('Discord setup stopped or timed out. Saved settings were kept; try again.');
        throw error;
      } finally { clearTimeout(timeout); if (configuring === controller) configuring = null; }
    },
    async ordersConfigure(input) {
      if (run) throw new OrdersError('Stop the current scan before changing its settings.');
      if (!Array.isArray(input?.accountIds) || input.accountIds.length > 1000 || input.accountIds.some(id => typeof id !== 'string') ||
        !ALLOWED_SCAN_DAYS.includes(input.days) || typeof input.automatic !== 'boolean') throw new OrdersError('Choose inboxes and a scan period.');
      const connected = new Set((await listAccounts()).filter(account => account.connected).map(account => account.id));
      return serialize(async () => {
        if (run) throw new OrdersError('Stop the current scan before changing its settings.');
        const value = await read();
        const selected = new Set(value.settings.accountIds);
        if (input.accountIds.some(id => !connected.has(id) && !selected.has(id))) throw new OrdersError('Only connected inboxes can be added to scanning.');
        const nextIds = [...new Set(input.accountIds)];
        const nextSet = new Set(nextIds);
        const excluded = new Set(value.excludedAccountIds ?? []);
        for (const id of nextIds) excluded.delete(id);
        for (const id of connected) if (!nextSet.has(id)) excluded.add(id);
        if (input.days !== value.settings.days) {
          for (const id of Object.keys(value.checkpoints)) if (!id.startsWith('discord:')) delete value.checkpoints[id];
          if (value.raffleCheckpoints) {
            for (const id of Object.keys(value.raffleCheckpoints)) {
              if (input.days > (value.raffleCheckpoints[id]?.days ?? 0)) delete value.raffleCheckpoints[id];
            }
          }
        }
        if (input.rescan === true) {
          for (const id of nextIds) {
            delete value.checkpoints[id];
            if (value.raffleCheckpoints) delete value.raffleCheckpoints[id];
          }
        }
        value.settings = { accountIds: nextIds, days: input.days, automatic: input.automatic };
        value.excludedAccountIds = [...excluded];
        await save(value);
        return publicView(value);
      });
    },
    ordersAssign: input => serialize(async () => {
      const value = await read(), order = value.orders.find(o => o.id === input?.id);
      if (!order) throw new OrdersError('Select an existing order.');
      order.assignment = assignmentSnapshot(input.assignment);
      await save(value); return publicView(value);
    }),
    ordersBulkAssign: input => serialize(async () => {
      if (typeof input?.groupId !== 'string' || !Array.isArray(input.items) || !input.items.length || input.items.length > 1000 || new Set(input.items.map(i => i?.id)).size !== input.items.length) throw new OrdersError('Choose up to 1,000 orders and a profile group.');
      const value = await read(), updates = [];
      for (const item of input.items) {
        const order = value.orders.find(o => o.id === item?.id);
        if (!order || order.fingerprint !== item.fingerprint || !isDeepStrictEqual(order.assignment ?? null, item.expectedAssignment ?? null)) throw new OrdersError('An order or its assignment changed. Reopen the bulk assignment preview. No assignments were changed.');
        const assignment = assignmentSnapshot(item.assignment);
        if (!order.originalRecipient || order.issues.some(i => /email and profile email disagree/i.test(i)) || assignment?.kind !== 'profile' || !assignment.profileId || assignment.profileGroupId !== input.groupId || assignment.email?.toLowerCase() !== order.originalRecipient.trim().toLowerCase()) throw new OrdersError('Bulk assignment requires an exact email match in the chosen group.');
        updates.push({ order, assignment });
      }
      for (const { order, assignment } of updates) order.assignment = assignment;
      await save(value); return publicView(value);
    }),
    ordersEditDetails: input => serialize(async () => {
      const value = await read(), order = value.orders.find(o => o.id === input?.id);
      if (!order || input.fingerprint !== order.fingerprint || (input.expectedRevision ?? null) !== (order.manualDetails?.revision ?? null)) throw new OrdersError('This order changed. Reopen its manual details before saving.');
      let details;
      if (input.details !== null) {
        const raw = input.details;
        if (!raw || !Array.isArray(raw.packages) || raw.packages.length > 30 || (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 2000))) throw new OrdersError('Enter valid manual details with up to 30 tracking numbers.');
        const shippingStatus = raw.shippingStatus;
        if (shippingStatus !== undefined && (!['shipped', 'delivered'].includes(shippingStatus) ||
          (shippingStatus !== order.manualDetails?.shippingStatus && (order.attempt || !['ordered', 'shipped', 'delivered'].includes(orderSummary(order).status))))) {
          throw new OrdersError('Shipping status can only be changed for an active order.');
        }
        const amount = raw.amount == null ? undefined : manualAmount(raw.amount);
        const prices = raw.itemPrices ?? order.manualDetails?.itemPrices ?? [];
        if (!Array.isArray(prices) || prices.length > order.products.length || new Set(prices.map(p => p?.identity)).size !== prices.length) throw new OrdersError('Enter one unit price per item.');
        const itemPrices = prices.map(p => {
          if (!p || !order.products.some(product => p.identity === productIdentity(order.retailer, product))) throw new OrdersError('The items changed. Reopen the order before editing its prices.');
          return { identity: p.identity, amount: manualAmount(p.amount) };
        });
        const editedAt = new Date(now()).toISOString();
        const previous = order.manualDetails;
        const packages = raw.packages.map(p => {
          if (!p || typeof p.tracking !== 'string' || p.tracking.length > 80 || !['UPS', 'USPS', 'FedEx', 'Other'].includes(p.carrier) || (p.expectedDelivery !== undefined && (typeof p.expectedDelivery !== 'string' || p.expectedDelivery.length > 120))) throw new OrdersError('Enter a valid carrier and tracking number.');
          const tracking = p.tracking.replace(/[ -]/g, '').toUpperCase();
          if (!/^[A-Z0-9]{8,34}$/.test(tracking)) throw new OrdersError('Tracking numbers must contain 8–34 letters or digits.');
          if (p.status !== undefined && !['pre_transit', 'shipped', 'in_transit', 'out_for_delivery', 'delivered', 'exception'].includes(p.status)) throw new OrdersError('Choose a valid shipment status.');
          const expectedDelivery = p.expectedDelivery?.trim() || undefined;
          if (expectedDelivery && /^\d{4}-\d{2}-\d{2}$/.test(expectedDelivery)) {
            const date = new Date(expectedDelivery + 'T12:00:00Z');
            if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== expectedDelivery) throw new OrdersError('Choose a valid delivery date.');
          }
          const saved = previous?.packages.find(parcel => parcel.tracking === tracking);
          const estimateAt = expectedDelivery && (expectedDelivery === saved?.expectedDelivery ? saved.estimateAt || previous.updatedAt : editedAt);
          const deliveredAt = p.status === 'delivered' && (saved?.status === p.status ? saved.deliveredAt : editedAt);
          return { carrier: p.carrier, tracking, expectedDelivery, ...(estimateAt && { estimateAt }),
            ...(p.status && { status: p.status, statusSource: 'manual' }), ...(deliveredAt && { deliveredAt }) };
        });
        if (new Set(packages.map(p => p.tracking)).size !== packages.length) throw new OrdersError('Each tracking number should appear once.');
        const deliveredAt = shippingStatus === 'delivered' && (previous?.shippingStatus === shippingStatus ? previous.deliveredAt : editedAt);
        details = { amount, itemPrices, packages, notes: raw.notes?.trim() || undefined, ...(shippingStatus && { shippingStatus }),
          ...(deliveredAt && { deliveredAt }), updatedAt: editedAt, revision: randomUUID() };
      }
      order.manualDetails = details;
      await save(value); return publicView(value);
    }),
    ordersBulkEditAmount: input => serialize(async () => {
      const items = input?.items;
      if (!Array.isArray(items) || items.length < 2 || items.length > 1000 || new Set(items.map(item => item?.id)).size !== items.length) {
        throw new OrdersError('Select 2 to 1,000 different orders.');
      }
      const amount = manualAmount(input.amount);
      const value = await read();
      const byId = new Map(value.orders.map(order => [order.id, order]));
      const targets = items.map(item => {
        const order = byId.get(item?.id);
        if (!order || order.fingerprint !== item.fingerprint || (order.manualDetails?.revision ?? null) !== (item.expectedRevision ?? null)) {
          throw new OrdersError('A selected order changed. Reopen Bulk edit price to review the latest totals. No prices were changed.');
        }
        return order;
      });
      const updatedAt = new Date(now()).toISOString();
      for (const order of targets) {
        order.manualDetails = {
          ...order.manualDetails, amount, packages: order.manualDetails?.packages ?? [], updatedAt, revision: randomUUID(),
        };
      }
      await save(value);
      return publicView(value);
    }),
    ordersConfirm: input => serialize(async () => {
      const value = await read(), order = value.orders.find(o => o.id === input?.id);
      if (!order || input.fingerprint !== order.fingerprint) throw new OrdersError('This order changed. Review the latest details before confirming it.');
      if (order.manualConfirmation) return publicView(value);
      const summary = orderSummary(order);
      if (order.attempt || summary.status !== 'pending_review') throw new OrdersError('Choose an order on review hold to confirm.');
      const confirmedAt = new Date(now()).toISOString();
      order.manualConfirmation = { confirmedAt, checkoutAt: summary.checkoutAt ?? summary.firstSeenAt ?? confirmedAt };
      await save(value);
      return publicView(value);
    }),
    ordersDelete: input => serialize(async () => {
      const items = input?.items;
      if (!Array.isArray(items) || !items.length || items.length > 1000 ||
          items.some(item => typeof item?.id !== 'string' || typeof item.fingerprint !== 'string') ||
          new Set(items.map(item => item.id)).size !== items.length) {
        throw new OrdersError('Select 1 to 1,000 different orders to delete.');
      }
      const value = await read();
      const byId = new Map(value.orders.map(order => [order.id, order]));
      const targets = items.map(item => {
        const order = byId.get(item.id);
        if (!order || item.fingerprint !== order.fingerprint) throw new OrdersError('A selected order changed. Reopen Delete to review the latest selection.');
        return order;
      });
      const targetIds = new Set(targets.map(order => order.id));
      const remaining = value.orders.filter(order => !targetIds.has(order.id));
      // A shared source key must remain usable by any order that was kept.
      const retainedKeys = new Set(), retainedEvents = new Set();
      for (const order of remaining) {
        retainedKeys.add(order.key);
        for (const event of order.events) {
          retainedKeys.add(event.key);
          retainedEvents.add(event.id);
        }
      }
      const clearedKeys = new Set(value.clearedOrderKeys), clearedEvents = new Set(value.clearedOrderEventIds);
      for (const order of targets) {
        if (order.key && !retainedKeys.has(order.key)) clearedKeys.add(order.key);
        for (const event of order.events) {
          if (event.key && !retainedKeys.has(event.key)) clearedKeys.add(event.key);
          if (event.id && !retainedEvents.has(event.id)) clearedEvents.add(event.id);
        }
      }
      value.orders = remaining;
      value.clearedOrderKeys = [...clearedKeys];
      value.clearedOrderEventIds = [...clearedEvents];
      if (value.sourceConflicts) {
        value.sourceConflicts = value.sourceConflicts.filter(conflict =>
          !targetIds.has(conflict.orderId) && !clearedEvents.has(conflict.sourceId));
      }
      await save(value);
      return publicView(value);
    }),
    ordersReview: input => serialize(async () => {
      const value = await read(), order = value.orders.find(o => o.id === input?.id);
      if (!order || input.fingerprint !== order.fingerprint) throw new OrdersError('The order changed. Review its latest emails first.');
      order.reviewedVersion = order.fingerprint; order.needsReview = false;
      await save(value); return publicView(value);
    }),
    async ordersOpenDiscord({ id, sourceId } = {}) {
      const value = await serialize(read), source = value.orders.find(o => o.id === id)?.events.find(e => e.id === sourceId)?.source;
      if (source?.type !== 'discord' || ![source.guildId, source.channelId, source.messageId].every(snowflake)) throw new OrdersError('Choose a saved Discord source message.');
      await openExternal(`https://discord.com/channels/${source.guildId}/${source.channelId}/${source.messageId}`); return true;
    },
    async ordersOpenTracking({ id, tracking } = {}) {
      const value = await serialize(read), order = value.orders.find(o => o.id === id), parcel = [...(order?.manualDetails?.packages ?? []), ...(order?.packages ?? [])].find(p => p.tracking === tracking);
      if (!parcel || !/^[A-Z0-9]{8,34}$/i.test(tracking)) throw new OrdersError('Choose a saved tracking number.');
      let url; try { url = trackingUrl(parcel.carrier, tracking); } catch (error) { throw new OrdersError(error.message); }
      await openExternal(url); return true;
    }
  };
}
module.exports = { createOrders, OrdersError };
