const { createHash } = require('node:crypto');
const { compile } = require('html-to-text');

const textFromHtml = compile({ wordwrap: false, selectors: [
  { selector: 'a', options: { ignoreHref: true } }, { selector: 'img', format: 'skip' }
] });
const digest = value => createHash('sha256').update(value).digest('hex');
const PARSER_VERSION = 11;
const email = value => String(value ?? '').match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase();
const { hosts: retailers } = require('./order-retailers.cjs');
const { sourceProductLink, sourcePhotoProduct } = require('./product-photos.cjs');
const NAMED_HTML_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
  eacute: '\u00e9', Eacute: '\u00c9', egrave: '\u00e8', aacute: '\u00e1',
  ntilde: '\u00f1', uuml: '\u00fc', trade: '\u2122', reg: '\u00ae', copy: '\u00a9'
};
function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED_HTML_ENTITIES, entity) ? NAMED_HTML_ENTITIES[entity] : match;
  });
}
function cleanBody(body, html = false) {
  const source = String(body ?? '').slice(0, 150_000);
  return (html ? textFromHtml(source) : decodeHtmlEntities(source))
    .replace(/\r/g, '')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[\u00ad\u034f\u200b-\u200d\ufeff]/g, '')
    .slice(0, 24_000);
}
function money(text, label, defaultDollarCurrency) {
  const match = text.match(new RegExp(`(?:^|\\n)\\s*(?:${label})\\s*[:\\-]?\\s*(USD|CAD|GBP|EUR|AUD|US\\$|CA\\$|\\$|£|€)?\\s*((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]{2})?)\\s*(USD|CAD|GBP|EUR|AUD)?(?:\\s|$)`, 'im'));
  if (!match) return undefined;
  const marker = match[3] || match[1];
  const currency = ({ 'US$': 'USD', 'CA$': 'CAD', '£': 'GBP', '€': 'EUR' })[marker] || (/^[A-Z]{3}$/.test(marker ?? '') ? marker : marker === '$' ? defaultDollarCurrency : undefined);
  const cents = Math.round(Number(match[2].replaceAll(',', '')) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 ? { cents, currency } : undefined;
}
// Date-only receipts keep their calendar day; never invent a time zone/time.
function receiptDate(value) {
  const raw = String(value ?? '').trim();
  let date;
  if (/^\d{4}-\d{2}-\d{2}(?:$|[ T])/.test(raw)) date = raw.slice(0, 10);
  else {
    const numeric = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:\s|$)/);
    const named = raw.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(\d{4})\b/i);
    if (numeric) {
      const year = numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3];
      date = `${year}-${numeric[1].padStart(2, '0')}-${numeric[2].padStart(2, '0')}`;
    }
    if (named) date = `${named[3]}-${String(['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0')}-${named[2].padStart(2, '0')}`;
  }
  if (date && (!Number.isFinite(Date.parse(`${date}T12:00:00Z`)) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date)) return undefined;
  if (!date && !/^(?:\w{3},?\s+)?\d{1,2}\s+\w{3}\s+\d{4}/.test(raw)) return undefined;
  if (/(?:Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC))\s*(?:\([^)]*\))?$/i.test(raw) && Number.isFinite(Date.parse(raw))) return new Date(raw).toISOString();
  return date;
}
const PRODUCT_STOPWORDS = new Set(['a', 'an', 'and', 'for', 'of', 'the', 'with']);
function comparableProductName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/trading card game/g, 'tcg')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function productTokens(value) {
  return new Set(
    comparableProductName(value)
      .split(' ')
      .filter(token => token && !PRODUCT_STOPWORDS.has(token))
  );
}
function sameTokenSet(a, b) {
  if (a.size !== b.size) return false;
  for (const token of a) if (!b.has(token)) return false;
  return true;
}
function sameRetailerProduct(a, b) {
  const skuA = String(a?.sku ?? '').trim().toLowerCase();
  const skuB = String(b?.sku ?? '').trim().toLowerCase();
  if (skuA && skuB) return skuA === skuB;
  const compA = comparableProductName(a?.name);
  const compB = comparableProductName(b?.name);
  if (!compA || !compB) return false;
  if (compA === compB) return true;
  const fullA = productTokens(a?.name);
  const fullB = productTokens(b?.name);
  if (fullA.size >= 3 && sameTokenSet(fullA, fullB)) return true;
  const baseA = productTokens(String(a?.name ?? '').replace(/\([^)]*\)/g, ' '));
  const baseB = productTokens(String(b?.name ?? '').replace(/\([^)]*\)/g, ' '));
  if (fullA.size >= 4 && sameTokenSet(fullA, baseB)) return true;
  if (fullB.size >= 4 && sameTokenSet(fullB, baseA)) return true;
  return false;
}
function productKey(product) { return product.sku ? `sku:${product.sku.toLowerCase()}` : `name:${comparableProductName(product.name)}`; }
function fulfillmentStatus(subject, text, known) {
  const title = subject.replace(/[’‘]/g, "'");
  const body = text.replace(/[\p{Cf}\u034f\u00ad]/gu, '').replace(/[ \t\u2000-\u200a]+/g, ' ');
  // Require a current fact, not "we'll let you know when ... delivered".
  const asserted = stage => new RegExp("(?:^|[\\n.!?])\\s*(?:good news\\s*[-—–!,:]?\\s*)?your (?:order|shipment|package|items?)\\s+(?:(?:is|are|was|were|has|have)(?:\\s+been)?\\s+)(?:" + stage + ")\\b", 'i').test(body);
  const negative = /\b(?:not (?:yet )?(?:shipped|delivered|dispatched)|hasn't|haven't|has not|have not|failed delivery|delivery (?:attempt|failed))\b/i.test(title);
  if (!negative && (/\bdelivered\b/i.test(title) || (known && asserted('delivered')))) return 'delivered';
  if (!negative && (/\bout for delivery\b/i.test(title) || (known && (/\b(?:arrives|arriving) today\b/i.test(title) || asserted('out for delivery'))))) return 'out_for_delivery';
  if (!negative && (/\b(?:shipped|dispatched|on (?:its|their|the) way|in transit)\b/i.test(title) ||
      (known && (asserted("shipped|dispatched|on (?:its|their|the) way|in transit") || /(?:^|[\n.!?])\s*we(?:'ve| have) (?:shipped|dispatched|sent) your (?:order|package|items?)\b/i.test(body))))) return 'shipped';
  if (known && /\b(?:about to ship|getting ready to ship|shipping label)\b/i.test(title + '\n' + body) &&
      /(?:^|\n)\s*(?:your )?shipping label (?:has been|was|is) created\b/i.test(body) &&
      /\btracking\s*(?:number|no\.?|#|:)\s*[:#]?\s*(?:1Z[A-Z0-9]{16}|\d{12,34})\b/i.test(body)) return 'pre_transit';
}
function productEvidence(events, issues) {
  const prioritized = [
    ...events.filter(e => e.source?.type !== 'discord'),
    ...events.filter(e => e.source?.type === 'discord')
  ];
  const purchases = prioritized.filter(e => e.kind === 'ordered' && !e.partial && !e.unconfirmed);
  const summaries = prioritized.filter(e => e.orderSummary && !e.partial && !e.unconfirmed);
  const baseline = purchases.length ? purchases : summaries.length ? summaries : prioritized.filter(e => ['declined', 'pending_review'].includes(e.kind));
  const mailBaselineHasProducts = baseline.some(e => e.source?.type !== 'discord' && e.products?.length > 0);
  const products = new Map();
  for (const event of baseline) {
    const isDiscordBackup = mailBaselineHasProducts && event.source?.type === 'discord';
    const occurrences = new Map();
    for (const p of event.products) {
      const base = productKey(p), occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      let key = `${base}:${occurrence}`;
      let named = [...products].filter(([, existing]) => sameRetailerProduct(existing, p));
      if (isDiscordBackup && !named.length && products.size === 1 && event.products.length === 1 && occurrence === 0) {
        const [[soleKey, soleExisting]] = [...products.entries()];
        if (!p.sku || !soleExisting.sku || p.sku.toLowerCase() === soleExisting.sku.toLowerCase()) {
          named = [[soleKey, soleExisting]];
        }
      }
      if (!p.sku && named.length > 1 && (named.some(([, existing]) => existing.sku) || event.products.filter(item => sameRetailerProduct(item, p)).length < named.length)) { issues.add('Ambiguous purchased product identity — check source items'); continue; }
      if (!products.has(key) && occurrence === 0 && named.length === 1 && (!p.sku || !named[0][1].sku || p.sku.toLowerCase() === named[0][1].sku.toLowerCase())) key = named[0][0];
      if (isDiscordBackup && !products.has(key)) continue;
      const previous = products.get(key);
      if (previous?.quantity !== undefined && p.quantity !== undefined && previous.quantity !== p.quantity) issues.add('Conflicting purchased product quantities');
      const samePlainTitle = previous && comparableProductName(p.name) === comparableProductName(previous.name);
      const preferredName = previous
        ? (samePlainTitle && /[^\x00-\x7f]/.test(p.name) && !/[^\x00-\x7f]/.test(previous.name) ? p.name : previous.name)
        : p.name;
      products.set(key, previous ? { ...p, ...previous, name: preferredName, sku: previous.sku ?? p.sku, quantity: previous.quantity ?? p.quantity,
        unitPrice: previous.unitPrice ?? p.unitPrice, lineTotal: previous.lineTotal ?? p.lineTotal } : { ...p });
    }
  }
  for (const event of prioritized.filter(e => !baseline.includes(e))) for (const p of event.products) {
    let matches = [...products].filter(([, existing]) => p.sku ? existing.sku?.toLowerCase() === p.sku.toLowerCase() : sameRetailerProduct(existing, p));
    if (!matches.length && p.sku) matches = [...products].filter(([, existing]) => !existing.sku && sameRetailerProduct(existing, p));
    if (!matches.length && mailBaselineHasProducts && event.source?.type === 'discord' && products.size === 1 && event.products.length === 1) {
      const [[soleKey, soleExisting]] = [...products.entries()];
      if (!p.sku || !soleExisting.sku || p.sku.toLowerCase() === soleExisting.sku.toLowerCase()) {
        matches = [[soleKey, soleExisting]];
      }
    }
    if (!matches.length) {
      if (mailBaselineHasProducts && event.source?.type === 'discord') continue;
      const key = productKey(p);
      products.set(key, { name: p.name, sku: p.sku });
      matches = [[key, products.get(key)]];
    }
    if (matches.length !== 1) { issues.add('Ambiguous product update — check affected items'); continue; }
    const product = matches[0][1];
    product.sku ??= p.sku;
    product.updates ??= [];
    product.updates.push({ kind: event.kind, quantity: p.quantity, partial: event.partial, sourceId: event.id });
  }
  return [...products.values()];
}
function extractForwardedHeaders(text) {
  const head = text.slice(0, 6000);
  const markers = [...head.matchAll(/(?:^|\n)[ \t]*(?:-{2,}[ \t]*(?:forwarded|original) message[ \t]*-{0,}|begin forwarded message:?)/gi)];
  const sections = markers.length
    ? markers.map((match, idx) => head.slice(match.index + match[0].length, markers[idx + 1]?.index ?? head.length))
    : [head];
  let from, to, date;
  for (const section of [...sections].reverse()) {
    const rawWindow = section.slice(0, 1200);
    // Mobile plain-text forwards (e.g. Samsung Mail) often collapse From/Date/To/Subject onto one line.
    const window = markers.length
      ? rawWindow.replace(/^(\s*[^\n]{0,800})/, line => line.replace(/[ \t]+(?=(?:From|Date|Sent|To|Cc|Subject):[ \t]*)/gi, '\n'))
      : rawWindow;
    from ??= email(window.match(/(?:^|\n)[ \t]*From:[ \t]*([^\n]+)/i)?.[1]);
    to ??= email(window.match(/(?:^|\n)[ \t]*To:[ \t]*([^\n]+)/i)?.[1]);
    date ??= window.match(/(?:^|\n)[ \t]*(?:Date|Sent):[ \t]*([^\n]+)/i)?.[1]?.trim();
  }
  return { from, to, date };
}
function stripQuotedForwardLines(text) {
  return String(text ?? '').replace(/^[ \t]*(?:>+[ \t]?)+/gm, '');
}
function parseOrderMessage(message) {
  const rawText = cleanBody(message.body, message.html);
  const quotedForward = /(?:^|\n)[ \t>]*(?:-{2,}[ \t]*(?:forwarded|original) message|begin forwarded message:?)|(?:^|\n)[ \t]*>+[ \t]*from:/i.test(rawText);
  const unquotedRaw = quotedForward ? stripQuotedForwardLines(rawText) : rawText;
  const text = unquotedRaw.replace(/<?https?:\/\/[^\s>]+>?/gi, '');
  const subject = decodeHtmlEntities(String(message.subject ?? '')).slice(0, 500);
  const forwarded = /(?:^|\n)\s*(?:-{2,}\s*(?:forwarded|original) message|begin forwarded message|from:)/i.test(text);
  const forwardedHeaders = forwarded ? extractForwardedHeaders(text) : {};
  const forwardedFrom = forwardedHeaders.from;
  const sender = forwardedFrom || email(message.from);
  const domain = sender?.split('@')[1] ?? '';
  const known = [['em.pokemon.com', 'Pokémon Center'], ...retailers].find(([host]) => domain === host || domain.endsWith(`.${host}`));
  const retailer = known?.[1] ?? (domain || 'Unknown retailer');
  const target = retailer === 'Target', menards = retailer === 'Menards', pokemon = retailer === 'Pokémon Center', costco = retailer === 'Costco';
  // A retailer newsletter or sign-in code alone must never become an order.
  const signal = `${subject}\n${text.slice(0, 3000)}`;
  const fulfillment = fulfillmentStatus(subject, text, !!known);
  const kind = /\brefund(?:ed| confirmation| issued| processed)\b/i.test(subject) ? 'refunded'
    : /\b(?:cancelled|canceled|cancellation)\b/i.test(subject) || (target && /\b(?:we had to cancel|we(?:'|’)ve cancel(?:ed|led))\b/i.test(subject)) ? 'canceled'
    : /\b(?:declined|payment failed|payment unsuccessful)\b/i.test(subject) ? 'declined'
    : fulfillment === 'delivered' ? 'delivered'
    : fulfillment || /\bshipping confirmation\b/i.test(subject) || (costco && /\byour costco(?:\.com)? shipment is delayed\b/i.test(subject)) ? 'shipped'
    : /\b(?:order (?:confirmation|confirmed|received)|(?:we(?:'ve| have) )?received your order|thanks? (?:you )?for (?:your )?(?:order|purchase)|purchase confirmation)\b/i.test(subject)
      || (known && /\b(?:your (?:pok[eé]mon center|menards) order|thank you for shopping|order\s*#\s*[A-Z0-9-]{4,}\s+(?:confirmed|confirmation))\b/i.test(subject))
      || (costco && /\byour costco(?:\.com)? order\s*#?\s*\d{6,16}\s+(?:is\s+)?confirmed\b/i.test(subject))
      || (target && /\bthanks for shopping with us[!.\s]+here(?:'|’)s your order\s*#/i.test(subject)) ? 'ordered' : null;
  if (!kind) return null;
  let orderNumber = `${subject}\n${text}`.match(/\border\s*(?:number|no\.?|id|#|:)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,59})\b/i)?.[1];
  if (!orderNumber && costco) {
    orderNumber = `${subject}\n${text}`.match(/\bcostco(?:\.com)?\s+order\s*#?\s*(\d{6,16})\b/i)?.[1];
  }
  if (!orderNumber && menards) {
    const numbers = [...new Set([...text.matchAll(/\b(MCOM\d{5,20})\s*[-–—]\s*Track Your Order\b/gi)].map(m => m[1].toUpperCase()))];
    if (numbers.length === 1) orderNumber = numbers[0];
  }
  if (!orderNumber || !/\d/.test(orderNumber)) return null;
  const headers = message.headers ?? [];
  const headerRecipient = ['x-original-to', 'delivered-to', 'envelope-to'].map(name => email(headers.find(h => String(h.name).toLowerCase() === name)?.value)).find(Boolean);
  const forwardedRecipient = forwardedHeaders.to;
  const recipients = [...new Set((message.to ?? []).map(email).filter(Boolean))];
  const originalRecipient = forwardedRecipient || headerRecipient || (recipients.length === 1 ? recipients[0] : undefined);
  const issues = [];
  if (!known) issues.push('Retailer needs confirmation');
  if (!originalRecipient) issues.push('Original recipient is uncertain');
  if (forwarded && !forwardedRecipient) issues.push('Forwarded message has no recoverable original recipient');
  const pokemonUs = pokemon && !/\b(?:CA\$|CAD)\b/i.test(text) && !/\b[A-Z]\d[A-Z][ -]?\d[A-Z]\d\b/.test(text);
  const amount = money(text, 'order total|grand total|total', target || menards || costco || pokemonUs ? 'USD' : undefined);
  if (amount && !amount.currency) issues.push('Currency is not explicit');
  if (kind === 'ordered' && !amount) issues.push('Order total was not found');
  const partial = /\b(?:part(?:ial(?:ly)?)? of your order|some (?:of your )?items|partially (?:shipped|cancelled|canceled|refunded)|remaining items)\b/i.test(signal) ||
    (target && /\b(?:an?|one) item from (?:your )?order\b/i.test(subject));
  const unconfirmed = kind === 'canceled' && /\bcancellation request\b/i.test(subject);
  if (unconfirmed) issues.push('Cancellation request is not a confirmed cancellation');
  const products = [...text.matchAll(/(?:^|\n)\s*(?:product|item)\s*:\s*([^\n]{2,180})/gi)].slice(0, 30).map(m => {
    const quantity = m[1].match(/\s+(?:qty|quantity)\s*:?\s*(\d{1,4})\s*$/i);
    return { name: (quantity ? m[1].slice(0, quantity.index) : m[1]).trim(), quantity: quantity ? Number(quantity[1]) : undefined };
  });
  if (target && ['ordered', 'shipped', 'delivered'].includes(kind)) {
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    lines.forEach((line, index) => {
      const qty = line.match(/^Qty\s*:\s*(\d{1,4})$/i);
      const name = lines[index - 1];
      if (qty && Number(qty[1]) > 0 && name && name.length <= 250 && /[a-z]/i.test(name) && !/^(?:order|subtotal|total|delivers to|shipping|qty)\b/i.test(name)) {
        // Target puts the purchase price directly after this item's quantity.
        // Never take a later item's price, subtotal, tax or order total.
        const each = lines[index + 1]?.match(/^(?:US\$|\$)\s*([\d,]+\.\d{2})\s*(?:\/\s*(?:ea\.?|each)|per\s+(?:item|each))$/i);
        const unitPrice = each && money(`Amount: $${each[1]}`, 'amount', 'USD');
        const quantity = Number(qty[1]);
        products.push({ name: name.replace(/^\[([^\]]+)\]$/, '$1'), quantity,
          ...(unitPrice && { unitPrice, lineTotal: { ...unitPrice, cents: unitPrice.cents * quantity }, priceSource: 'email' }) });
      }
    });
  }
  if (menards && kind === 'ordered') {
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    const start = lines.findIndex(line => /^Item Description\s+QTY\s+Item Price\s+Item Total$/i.test(line));
    if (start >= 0) {
      let name, sku;
      for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^(?:Merchandise Subtotal|Order Total|Billing Address|Shipping Address)\b/i.test(line)) break;
        const stock = line.match(/^SKU:\s*([A-Z0-9-]{3,40})$/i);
        if (stock) { sku = stock[1]; const before = lines[i - 1]; name = before && !/^\[Item\]|Return Policy|SKU:/i.test(before) ? before : undefined; }
        const row = line.match(/^(\d{1,5})\s+\$([\d,]+\.\d{2})\s+\$([\d,]+\.\d{2})$/);
        if (row && name && sku && Number(row[1]) > 0) {
          const unitPrice = money(`Amount: $${row[2]}`, 'amount', 'USD'), lineTotal = money(`Amount: $${row[3]}`, 'amount', 'USD');
          if (unitPrice && lineTotal) {
            products.push({ name: name.slice(0, 250), sku, quantity: Number(row[1]), unitPrice, lineTotal, priceSource: 'email' });
            if (unitPrice.cents * Number(row[1]) !== lineTotal.cents) issues.push('Item quantity and prices do not reconcile');
          }
          name = undefined; sku = undefined;
        }
      }
    }
  }
  let orderSummary = false;
  if (pokemon) {
    const summary = text.match(/(?:^|\n)\s*Order Summary\s*\n([\s\S]*?)(?:\n\s*(?:New Releases|Recommended|You may also|Customer service|Payment details|Billing address|Shipping address)\b|$)/i)?.[1];
    const lines = [];
    for (const line of (summary ?? '').split('\n').map(item => item.trim()).filter(Boolean)) {
      if (line.startsWith(':') && lines.length) lines[lines.length - 1] = `${lines[lines.length - 1]} ${line}`;
      else lines.push(line);
    }
    lines.forEach((line, index) => {
      const item = line.match(/^(.*?)\s*SKU\s*#?\s*:\s*([A-Z0-9-]{3,40})$/i);
      const quantity = lines[index + 1]?.match(/^Qty\s*:\s*([1-9]\d{0,4})$/i);
      const name = item && (item[1].trim() || lines[index - 1]);
      if (name && name.length <= 250 && quantity) {
        products.push({ name, sku: item[2], quantity: Number(quantity[1]) }); orderSummary = true;
      }
    });
  }
  if (costco) {
    const section = text.match(/(?:^|\n)[ \t]*(?:Your Order|Items Ordered)[ \t]*\n([\s\S]*?)(?:\n[ \t]*(?:ORDER PLACED|MEMBERSHIP NUMBER|Subtotal|MEMBERS ALSO LIKE|YOU MAY ALSO LIKE|Shipping Address|SHOP CONFIDENTLY|Please do not reply|-{10,})\b|$)/i)?.[1] ?? '';
    const lines = section.split('\n').map(line => line.trim()).filter(Boolean);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const inline = line.match(/^(.+?)\s+Item\s+#?(\d{4,12})(?:\s+Price\s+(?:US\$|\$)\s*([\d,]+\.\d{2}))?\s+Quantity\s+([1-9]\d{0,4})$/i);
      if (inline) {
        const name = inline[1].trim();
        const sku = inline[2];
        const quantity = Number(inline[4]);
        const unitPrice = inline[3] ? money(`Amount: $${inline[3]}`, 'amount', 'USD') : undefined;
        if (name && name.length <= 250) {
          products.push({ name, sku, quantity,
            ...(unitPrice && { unitPrice, lineTotal: { ...unitPrice, cents: unitPrice.cents * quantity }, priceSource: 'email' }) });
          orderSummary = true;
        }
        continue;
      }
      const itemMatch = line.match(/^Item\s+#?(\d{4,12})$/i);
      if (!itemMatch) continue;
      const name = lines[index - 1];
      if (!name || name.length > 250 || /^(?:view order details|your order|items ordered|item\s+#?\d|price\b|quantity\b)/i.test(name)) continue;
      let cursor = index + 1;
      let unitPrice;
      const priceMatch = lines[cursor]?.match(/^Price\s+(?:US\$|\$)\s*([\d,]+\.\d{2})$/i);
      if (priceMatch) {
        unitPrice = money(`Amount: $${priceMatch[1]}`, 'amount', 'USD');
        cursor++;
      }
      const qtyMatch = lines[cursor]?.match(/^Quantity\s+([1-9]\d{0,4})$/i);
      const quantity = qtyMatch ? Number(qtyMatch[1]) : undefined;
      if (quantity) {
        products.push({ name, sku: itemMatch[1], quantity,
          ...(unitPrice && { unitPrice, lineTotal: { ...unitPrice, cents: unitPrice.cents * quantity }, priceSource: 'email' }) });
        orderSummary = true;
      }
    }
  }
  if (products.length === 1) { const link = sourceProductLink(message.body, retailer); if (link) Object.assign(products[0], { ...link, sku: products[0].sku || link.sku }); }
  for (const product of products) {
    const media = sourcePhotoProduct(message.mediaHtml || (message.html ? message.body : ''), retailer, product, products.length === 1);
    if (media) Object.assign(product, media);
  }
  const tracking = [
    ...[...text.matchAll(/\btracking\s*(?:number|no\.?|#|:)\s*[:#]?\s*(1Z[A-Z0-9]{16}|\d[ \d-]{10,45}\d)(?=\s|$)/gi)].map(m => m[1]),
    ...(costco ? [...text.matchAll(/(?:^|\n)[ \t]*(?:United Parcel Service|UPS|FedEx|USPS)\s*:\s*(1Z[A-Z0-9]{16}|\d[ \d-]{10,45}\d)(?=\s|$)/gi)].map(m => m[1]) : [])
  ].map(value => value.replace(/[ -]/g, '')).filter(value => /^(?:1Z[A-Z0-9]{16}|\d{12,34})$/i.test(value));
  const carriers = ['UPS', 'USPS', 'FedEx'].filter(name => new RegExp(`\\b${name}\\b`, 'i').test(rawText));
  const carrierFor = number => /^1Z/i.test(number) ? 'UPS' : carriers.length === 1 ? carriers[0]
    : /^(?:\d{12}|\d{15})$/.test(number) ? 'FedEx' : /^9[2345]\d{18}(?:\d{2})?$/.test(number) ? 'USPS' : undefined;
  const field = label => text.match(new RegExp(`(?:^|\\n)\\s*(?:${label})\\s*:\\s*([^\\n]{1,250})`, 'im'))?.[1]?.trim();
  const addressMatch = text.match(/(?:^|\n)[ \t]*(?:shipping details[ \t]+)?(?:shipping address|ship to)[ \t]*:[ \t]*([^\n]*(?:\n[^\n]*){0,5})/i);
  const costcoAddress = costco && !addressMatch
    ? text.match(/(?:^|\n)[ \t]*Shipping Address[ \t]*\n([\s\S]*?)(?:\n[ \t]*(?:Order Contact Information|SHOP CONFIDENTLY|Costco Technical|-{5,})|$)/i)?.[1]
        ?.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 5).join('\n').slice(0, 500)
    : undefined;
  const shippingAddress = addressMatch?.[1].trimStart().split('\n').map(line => line.trim()).filter((line, index, lines) =>
    line && !lines.slice(0, index).some(previous => !previous || /^[\w ]{2,30}:/.test(previous)) && !/^[\w ]{2,30}:/.test(line)).join('\n').slice(0, 500) || costcoAddress || undefined;
  const targetDelivery = target ? field('delivers to') : undefined;
  const recipientName = targetDelivery?.split(',')[0]?.trim();
  const cancellationDetails = target && kind === 'canceled' ? text.match(/It(?:'|’)s possible[^\n]{0,180}following reasons:\s*([\s\S]*?)(?:Visit order details|$)/i)?.[1]?.trim().slice(0, 1500) : undefined;
  const costcoCancelReason = costco && kind === 'canceled'
    ? text.match(/Please review your Costco\.com details\s*\n\s*[•*-]\s*([^\n]{2,200})/i)?.[1]?.trim()
    : undefined;
  const receivedAt = Number.isFinite(Date.parse(message.receivedAt)) ? new Date(message.receivedAt).toISOString() : undefined;
  const originalDate = forwarded ? receiptDate(forwardedHeaders.date) : undefined;
  const purchaseAt = kind === 'ordered' || orderSummary ? receiptDate(text.match(/(?:^|\n)[ \t]*(?:[•*-][ \t]*)?(?:order date|date ordered|order placed|purchased on)[ \t]*:?[ \t]*(?:\n+[ \t]*)?([^\n]+)/i)?.[1]) : undefined;
  const occurredAt = originalDate || receivedAt;
  if (!occurredAt) issues.push('Email date is unavailable');
  const key = [retailer.toLowerCase(), orderNumber.toUpperCase(), originalRecipient || `inbox:${message.accountId}`].join('|');
  return {
    id: digest(`${message.accountId}|${message.id}`), parserVersion: PARSER_VERSION, key, retailer, orderNumber,
    kind, partial, unconfirmed, ...(fulfillment && { fulfillmentStatus: fulfillment }), ...(orderSummary && { orderSummary: true }), amount: kind === 'ordered' ? amount : undefined,
    refund: kind === 'refunded' ? money(text, 'refund amount|amount refunded|refund total') : undefined,
    cancellationAmount: kind === 'canceled' ? money(text, 'canceled amount|cancelled amount') : undefined,
    originalRecipient, purchaser: field('customer name|purchaser|ordered by'),
    shippingAddress: shippingAddress || targetDelivery, recipientName, cancellationDetails,
    cancellationReason: ['canceled', 'declined'].includes(kind) ? (field('cancellation reason|cancel reason|reason') || costcoCancelReason) : undefined,
    products, packages: [...new Set(tracking)].map(number => ({ carrier: carrierFor(number),
      tracking: number, expectedDelivery: field('expected delivery|estimated delivery|arriving') })),
    issues, occurredAt, purchaseAt, dateBasis: purchaseAt ? 'purchase' : originalDate ? 'original-message' : 'first-observed', source: {
      accountId: message.accountId, accountEmail: message.accountEmail, messageId: message.id,
      internetMessageId: message.internetMessageId, subject, from: message.from,
      receivedAt, originalRecipient, text: rawText
    }
  };
}

function buildEmailOrder(events, previous = {}) {
  const sorted = [...events].sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '') || a.id.localeCompare(b.id));
  const first = sorted[0];
  // Forwarded copies from another receiving inbox retain their evidence but not another financial event.
  const unique = [...new Map(sorted.map(event => [event.source.type === 'discord' ? event.id : event.source.internetMessageId || digest(JSON.stringify([
    event.kind, event.partial, event.source.subject.replace(/^(?:(?:fw|fwd):\s*)+/i, ''), event.source.text.replace(/^[\s\S]*(?:-{2,}\s*(?:Forwarded|Original) message\s*-{2,}|Begin forwarded message:)\s*/i, '')
  ])), event])).values()];
  const issues = new Set(unique.flatMap(event => event.issues));
  const totals = unique.filter(e => e.kind === 'ordered' && e.amount);
  if (new Set(totals.map(e => JSON.stringify(e.amount))).size > 1) issues.add('Conflicting order totals');
  let status = 'ordered';
  for (const event of unique) {
    if (event.unconfirmed) continue;
    if (event.partial) { issues.add('Partial order update — check affected items'); continue; }
    if (event.kind === 'refunded') continue;
    if (['canceled', 'declined'].includes(status) && ['shipped', 'delivered', 'ordered'].includes(event.kind)) issues.add('Conflicting order status updates');
    if (event.kind === 'ordered' && status !== 'ordered') continue;
    if (event.kind === 'shipped' && status === 'delivered') continue;
    status = event.kind;
  }
  const refundEvents = unique.filter(e => e.refund);
  if (refundEvents.length > 1) issues.add('Multiple refund notices — amounts need review');
  const amount = totals[0]?.amount;
  if (unique.some(e => [e.amount, e.refund, e.cancellationAmount].some(m => m && !m.currency))) issues.add('Currency is not explicit');
  if (!amount) issues.add('Order confirmation with a total has not been found');
  const fingerprint = digest(JSON.stringify(sorted.map(({ source, ...facts }) => facts)));
  const last = field => [...unique].reverse().find(e => e[field])?.[field];
  const packages = [...new Map(unique.flatMap(e => e.packages).map(p => [p.tracking, p])).values()];
  const products = productEvidence(unique, issues);
  return {
    id: digest(first.key), key: first.key, retailer: first.retailer, orderNumber: first.orderNumber,
    status, partial: unique.some(e => e.partial), amount, refund: refundEvents.length === 1 ? refundEvents[0].refund : undefined,
    cancellationAmount: last('cancellationAmount'), originalRecipient: first.originalRecipient,
    purchaser: last('purchaser'), shippingAddress: last('shippingAddress'), recipientName: last('recipientName'),
    cancellationReason: last('cancellationReason'), cancellationDetails: last('cancellationDetails'),
    products, packages,
    orderedAt: unique.find(e => e.kind === 'ordered')?.purchaseAt ?? unique.find(e => e.kind === 'ordered')?.occurredAt ?? unique.find(e => e.orderSummary)?.purchaseAt,
    updatedAt: sorted.at(-1).occurredAt, issues: [...issues], needsReview: issues.size > 0 && previous.reviewedVersion !== fingerprint,
    fingerprint, reviewedVersion: previous.reviewedVersion, assignment: previous.assignment,
    events: sorted, attempt: !!first.attempt, manualDetails: previous.manualDetails,
    manualConfirmation: previous.manualConfirmation, trackingUpdates: previous.trackingUpdates
  };
}
function buildOrder(events, previous = {}) {
  const discord = events.filter(e => e.source.type === 'discord');
  if (!discord.length) return { ...buildEmailOrder(events, previous), coverage: 'email_only' };
  const mail = events.filter(e => e.source.type !== 'discord');
  const base = buildEmailOrder(mail.length ? mail : discord, previous);
  const latest = [...discord].sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '') || a.id.localeCompare(b.id)).at(-1);
  const issues = new Set([...base.issues, ...discord.flatMap(e => e.issues)]);
  if (mail.length && base.originalRecipient) {
    issues.delete('Discord recipient is uncertain; link requires review');
  }
  const lastDiscord = field => [...discord].sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '')).reverse().find(e => e[field])?.[field];
  let conflict = false;
  const addConflict = text => { issues.add(text); conflict = true; };
  if (!mail.length) issues.add('Discord notification only — retailer email has not been found');
  const lastMail = [...mail].filter(e => !e.partial && !e.unconfirmed && e.kind !== 'refunded').sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '')).at(-1);
  const discordCancellation = latest.kind === 'canceled' && !latest.partial && !latest.unconfirmed;
  // Receipt arrival time is not a new purchase: it cannot undo a bot-reported cancellation.
  // Later retailer fulfillment is stronger evidence and remains visible as a conflict.
  const canceledFromDiscord = discordCancellation && ['ordered', 'pending_review'].includes(base.status);
  const holdResolvedByMail = latest.kind === 'pending_review' && mail.some(event =>
    !event.partial && !event.unconfirmed && ['ordered', 'shipped', 'delivered'].includes(event.kind));
  const discordAtOrAfterMail = (() => {
    const d = latest.occurredAt ?? '', m = lastMail?.occurredAt ?? '';
    if (!d || !m) return d >= m;
    if (d.length === 10 || m.length === 10) return d.slice(0, 10) > m.slice(0, 10);
    return d >= m;
  })();
  if (lastMail && !holdResolvedByMail && latest.kind !== base.status &&
      (discordAtOrAfterMail || canceledFromDiscord)) {
    addConflict('Discord and email report different order statuses');
  }
  for (const e of discord) {
    if (e.reportedTotal && base.amount && (e.reportedTotal.cents !== base.amount.cents || e.reportedTotal.currency !== base.amount.currency)) addConflict('Discord and email report different order totals');
    if (e.issues.includes('Discord email and profile email disagree')) conflict = true;
    for (const product of e.products) {
      let match = base.products.find(p => sameRetailerProduct(p, product));
      if (!match && base.products.length === 1 && e.products.length === 1) {
        const sole = base.products[0];
        if (!product.sku || !sole.sku || product.sku.toLowerCase() === sole.sku.toLowerCase()) match = sole;
      }
      if (mail.length && match?.quantity && product.quantity && match.quantity !== product.quantity) addConflict('Discord and email report different product quantities');
    }
  }
  const products = productEvidence([...mail, ...discord], issues);
  if (issues.has('Conflicting purchased product quantities') || issues.has('Ambiguous purchased product identity — check source items')) conflict = true;
  const fingerprint = digest(JSON.stringify(events.map(({ source, ...facts }) => facts).sort((a, b) => a.id.localeCompare(b.id))));
  return { ...base, products, ...(canceledFromDiscord && { status: 'canceled' }),
    coverage: conflict ? 'conflict' : mail.length ? 'matched' : 'discord_only',
    profileHint: lastDiscord('profileHint'), itemSubtotal: lastDiscord('itemSubtotal'), reportedTotal: lastDiscord('reportedTotal'),
    discordStatus: latest.kind, discordCancellationReason: latest.cancellationReason,
    // An assigned profile remains an explicit user choice, never a bot inference.
    fingerprint, issues: [...issues], needsReview: issues.size > 0 && previous.reviewedVersion !== fingerprint,
    reviewedVersion: previous.reviewedVersion, assignment: previous.assignment,
    updatedAt: [...events].map(e => e.occurredAt).filter(Boolean).sort().at(-1), events
  };
}
module.exports = { PARSER_VERSION, decodeHtmlEntities, cleanBody, comparableProductName, sameRetailerProduct, parseOrderMessage, buildOrder };
