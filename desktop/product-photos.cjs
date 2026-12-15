const { createHash } = require('node:crypto');
const { hosts } = require('./order-retailers.cjs');

const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const productName = value => normalize(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/trading card game/g, 'tcg').replace(/[^a-z0-9]+/g, ' ').trim();
const productIdentity = (retailer, product) => createHash('sha256').update(JSON.stringify([normalize(retailer), product.sku ? 'sku:' + normalize(product.sku) : 'name:' + normalize(product.name)])).digest('hex');
const imageHosts = ['scene7.com', 'targetimg1.com', 'walmartimages.com', 'pokemoncenter.com', 'pokemon.com', 'menards.com', 'menardc.com', 'bbystatic.com', 'costco.com', 'costco-static.com', 'samsclub.com', 'lowes.com', 'gamestop.com', 'nike.com', 'nordstrommedia.com', 'tcgplayer.com'];
const matchesHost = (hostname, list) => list.some(host => hostname === host || hostname.endsWith('.' + host));
const catalogName = value => productName(value).replace(/\bcollection box$/, 'collection');
const searchableProduct = product => typeof product.name === 'string' && product.name.length <= 250 &&
  !/[@\r\n]|https?:\/\/|\[credentials omitted\]|\b[^\s:]+:\d{2,5}:[^\s:]+:[^\s]+/i.test(product.name) &&
  catalogName(product.name).length >= 28 && catalogName(product.name).split(' ').length >= 5;
function approvedUrl(raw, image = false) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Enter a complete retailer product or image link.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
      !matchesHost(url.hostname, [...hosts.map(([host]) => host), 'gamestop.com', ...(image ? imageHosts : [])])) {
    throw new Error('Use an HTTPS product link from a supported retailer, or upload a photo.');
  }
  url.hash = '';
  return url;
}
function productPage(retailer, product) {
  if (product.url) { try { return approvedUrl(product.url).href; } catch { return undefined; } }
  if (retailer === 'Target' && /^\d{7,10}$/.test(product.sku ?? '')) return 'https://www.target.com/p/-/A-' + product.sku;
}
function stripPromoHtml(raw, retailer) {
  const html = String(raw ?? '');
  if (retailer === 'Costco') {
    const promo = html.search(/Members Also Like|You May Also Like/i);
    if (promo > 0) return html.slice(0, promo);
  }
  return html;
}
function sourceProductLink(raw, retailer) {
  const candidates = [...stripPromoHtml(raw, retailer).slice(0, 150000).matchAll(/https:\/\/[^\s<>"')]+/gi)].map(match => match[0]);
  for (const rawUrl of candidates) {
    try {
      const url = approvedUrl(decode(rawUrl));
      const brand = hosts.find(([host]) => matchesHost(url.hostname, [host]))?.[1];
      if (brand !== retailer || !/\/(?:p|product|products|ip)\/|\/p-[^/]+\.htm|\.product\.\d+\.html?/i.test(url.pathname)) continue;
      url.search = '';
      return { url: url.href, ...(retailer === 'Target' && url.pathname.match(/\/A-(\d{7,10})/) && { sku: url.pathname.match(/\/A-(\d{7,10})/)[1] }) };
    } catch { /* Only supported public product pages become photo lookup candidates. */ }
  }
}
function isAvifBytes(bytes) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') return false;
  const brand = bytes.toString('ascii', 8, 12);
  if (brand === 'avif' || brand === 'avis') return true;
  if (brand === 'mif1') {
    const end = Math.min(bytes.length, 64);
    return /(?:avif|avis)/.test(bytes.subarray(16, end).toString('ascii'));
  }
  return false;
}
function photoData(bytes) {
  if (bytes.length > 1_500_000) throw new Error('Choose a product photo smaller than 1.5 MB.');
  const mime = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
        : isAvifBytes(bytes) ? 'image/avif' : undefined;
  if (!mime) throw new Error('Choose a PNG, JPG or WebP product photo.');
  return 'data:' + mime + ';base64,' + bytes.toString('base64');
}
function validatePhoto(data) {
  if (typeof data !== 'string' || data.length > 2_100_000 || !/^data:image\/(?:png|jpeg|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Choose a PNG, JPG or WebP product photo.');
  return photoData(Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
}
async function readBounded(response, limit) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) throw new Error('The retailer could not provide this image. Upload a photo or try another product link.');
  const chunks = []; let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('The retailer response is too large. Upload a photo instead.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function retrieve(raw, image, fetch, signal) {
  let url = approvedUrl(raw, image);
  for (let redirect = 0; redirect < 4; redirect++) {
    const response = await fetch(url.href, { signal, redirect: 'manual', headers: { Accept: image ? 'image/avif,image/webp,image/png,image/jpeg' : 'text/html', 'User-Agent': 'HabibiCart/1.0' } });
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location')?.trim();
      if (!location) throw new Error('The retailer returned an incomplete redirect. Upload a photo instead.');
      url = approvedUrl(new URL(location, url).href, image);
      continue;
    }
    return { bytes: await readBounded(response, image ? 1_500_000 : 2_000_000), url: url.href };
  }
  throw new Error('The retailer redirected too many times. Upload a photo instead.');
}
const decode = text => String(text).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&(?:nbsp|ndash|mdash);/g, ' ').replace(/&#(\d+);/g, (_m,n) => Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : '');
const attributes = tag => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)].map(m => [m[1].toLowerCase(), decode(m[3])]));
function sourcePhotoProduct(raw, retailer, product, singleProduct = false) {
  const html = stripPromoHtml(raw, retailer).slice(0, 1_500_000);
  for (const image of html.matchAll(/<img\b[^>]*>/gi)) {
    const attrs = attributes(image[0]), src = attrs.src || attrs['data-src'];
    if (!src || Number(attrs.width) <= 8 && Number(attrs.width) > 0 || Number(attrs.height) <= 8 && Number(attrs.height) > 0) continue;
    const sku = product.sku && String(product.sku).length >= 5 && new RegExp('(?:^|[^a-z0-9])' + String(product.sku).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^a-z0-9]|$)', 'i').test(src);
    if (!sku && (!attrs.alt || productName(attrs.alt) !== productName(product.name))) continue;
    try { return { ...product, imageUrl: approvedUrl(src.startsWith('//') ? 'https:' + src : src, true).href }; } catch { /* Non-retailer images are never fetched from email HTML. */ }
  }
  for (const anchor of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = attributes('<a ' + anchor[1] + '>');
    const text = decode(anchor[2].replace(/<[^>]*>/g, ' '));
    if (productName(text) !== productName(product.name)) continue;
    const link = sourceProductLink(attrs.href, retailer);
    if (link && (!product.sku || !link.sku || product.sku === link.sku)) return { ...product, ...link, sku: product.sku || link.sku };
  }
  const link = sourceProductLink(html, retailer);
  return link && (singleProduct || product.sku && product.sku === link.sku) ? { ...product, ...link, sku: product.sku || link.sku } : undefined;
}
function cachedCatalogPhoto(retailer, product) {
  // Verified public product media only. Purchase prices never come from this catalog.
  const entry = require('./product-catalog.json').find(item => item.retailer === retailer &&
    catalogName(item.name) === catalogName(product.name) && (!product.sku || product.sku === item.sku));
  return entry && { photo: validatePhoto(entry.photo), source: entry.source, title: entry.name, exact: true, catalogName: catalogName(entry.name) };
}
function pageImage(html, pageUrl, product) {
  const products = [];
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.slice(0, 100).forEach(visit); return; }
    const types = Array.isArray(value['@type']) ? value['@type'] : [value['@type']];
    if (types.includes('Product')) products.push(value);
    if (value['@graph']) visit(value['@graph']);
    if (value.mainEntity) visit(value.mainEntity);
  }
  for (const script of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(script[1])); } catch { /* Other page metadata is optional. */ }
  }
  const matched = products.find(p => product.sku && [p.sku, p.productID].some(id => String(id) === product.sku))
    ?? products.find(p => normalize(p.name) === normalize(product.name)) ?? (products.length === 1 ? products[0] : undefined);
  let image = Array.isArray(matched?.image) ? matched.image[0] : matched?.image;
  if (image && typeof image === 'object') image = image.url || image.contentUrl;
  const metadata = {};
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag[0]); metadata[attrs.property || attrs.name] = attrs.content;
  }
  image ||= metadata['og:image'];
  if (!image || typeof image !== 'string') throw new Error('No product photo was found on this page. Upload a photo instead.');
  const canonical = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => attributes(m[0])).find(a => a.rel?.toLowerCase() === 'canonical')?.href || metadata['og:url'];
  const skuFor = url => String(url ?? '').match(/\/A-(\d{7,10})(?:[/?#]|$)/)?.[1];
  const targetSku = product.sku && skuFor(pageUrl) === product.sku && skuFor(canonical) === product.sku;
  const title = matched?.name || metadata['og:title'] || product.name;
  const conflictingSku = product.sku && [skuFor(pageUrl), skuFor(canonical), matched?.sku].filter(Boolean).some(value => String(value) !== product.sku);
  return { image: new URL(decode(image), pageUrl).href, title: String(title).slice(0, 300),
    exact: !conflictingSku && (!!targetSku || productName(title) === productName(product.name) && !!(matched?.name || metadata['og:title']) || !!matched && !!product.sku && String(matched.sku) === product.sku) };
}
async function findProductPhoto({ url, retailer, product, fetch = globalThis.fetch, signal }) {
  const link = url || product.imageUrl || productPage(retailer, product);
  if (!link) throw new Error('Paste this item’s retailer product link to find its photo.');
  const imageLink = approvedUrl(link, true);
  const onImageHost = matchesHost(imageLink.hostname, imageHosts) && !matchesHost(imageLink.hostname, hosts.map(([host]) => host));
  if (onImageHost || /\.(?:png|jpe?g|webp|avif)$/i.test(imageLink.pathname) || /\/(?:is\/image|imagedelivery\/imageservice)\//i.test(imageLink.pathname)) {
    const image = await retrieve(link, true, fetch, signal);
    return { photo: photoData(image.bytes), source: image.url, title: product.name, exact: !url && !!product.imageUrl };
  }
  const page = await retrieve(link, false, fetch, signal);
  const match = pageImage(page.bytes.toString('utf8'), page.url, product);
  const image = await retrieve(match.image, true, fetch, signal);
  return { photo: photoData(image.bytes), source: page.url, title: match.title, exact: match.exact };
}
/** Match a complete catalog title, keeping pack sizes, editions, colors and bundles significant. */
function catalogImages(html, product) {
  if (!searchableProduct(product)) return [];
  const candidates = new Map();
  for (const tag of String(html).matchAll(/<img\b[^>]*>/gi)) {
    const attrs = attributes(tag[0]);
    try {
      const url = approvedUrl(attrs['data-initial-image-base'] || attrs.src, true);
      const parts = url.hostname === 'media.gamestop.com' && url.pathname.match(/^\/i\/gamestop\/(\d{6,10})\/([^/]+)$/);
      if (!parts) continue;
      const title = decodeURIComponent(parts[2]).replace(/-/g, ' ');
      if (catalogName(title) !== catalogName(product.name)) continue;
      url.search = new URLSearchParams({ h: '640', w: '640', sm: 'clamp' }).toString();
      candidates.set(parts[1], { image: url.href, title });
    } catch { /* Only the catalog's own product media is eligible. */ }
  }
  // Several different catalog IDs with the same title need a manual choice.
  return candidates.size === 1 ? [...candidates.values()] : [];
}
const TCG_SERIES_PREFIXES = ['mega evolution', 'scarlet and violet', 'sword and shield', 'sun and moon'];
const TCG_GUARD_TERMS = [
  'case', 'half', 'pokemon center', 'target exclusive', 'walmart exclusive', 'sams club', 'costco', 'international version',
  'elite trainer box', 'booster box', 'booster bundle', 'sleeved', 'booster pack',
  'mini tin', 'display', 'ultra premium collection', 'binder collection', 'tech sticker', 'knock out', 'blister', 'build and battle',
  '2 pack', '3 pack', '4 pack', 'set of 2'
];
function cleanTcgCatalogText(value) {
  let s = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\(\s*exclusive\s*\)/g, ' ')
    .replace(/\bbooster\s+display\s+box(?:\s*\(\s*36\s*packs?\s*\))?/g, 'booster box')
    .replace(/\bbooster\s+bundle(?:\s*\(\s*6\s*packs?\s*\))?/g, 'booster bundle')
    .replace(/\bultra[\s-]+premium\s+collection\s+(?:day\s+and\s+night\s+bundle|set\s*\[\s*day\s+and\s+night\s*\])/g, 'ultra premium collection day and night')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  s = s.replace(/^pokemon\s+(?:trading\s+card\s+game|tcg)\s+/, '').replace(/^pokemon\s+/, '');
  for (const prefix of TCG_SERIES_PREFIXES) {
    if (s.startsWith(prefix + ' ') && s.length > prefix.length + 6) {
      s = s.slice(prefix.length + 1).trim();
      break;
    }
  }
  return s;
}
function hasTcgTerm(text, term) {
  return new RegExp(`(?:^| )${term}(?: |$)`).test(text);
}
function matchTcgplayerHit(results, rawProductName) {
  if (!Array.isArray(results)) return undefined;
  const target = cleanTcgCatalogText(rawProductName);
  if (!target) return undefined;
  const targetTokens = target.split(' ').filter(Boolean);
  const exactMatches = [];
  const relaxedTinMatches = [];
  for (const hit of results) {
    const id = Math.round(Number(hit?.productId));
    if (!Number.isSafeInteger(id) || id <= 0 || typeof hit?.productName !== 'string') continue;
    const rawCand = cleanTcgCatalogText(hit.productName);
    const rawSet = cleanTcgCatalogText(String(hit.setName ?? '').replace(/^[a-z]{2,5}\d{0,3}\s*:\s*/i, ''));
    const cand = rawSet && !rawCand.includes(rawSet) ? `${rawSet} ${rawCand}` : rawCand;
    let guardFailed = false;
    for (const term of TCG_GUARD_TERMS) {
      if (hasTcgTerm(target, term) !== hasTcgTerm(cand, term)) { guardFailed = true; break; }
    }
    if (guardFailed) continue;
    const candTokens = cand.split(' ').filter(Boolean);
    const targetSet = new Set(targetTokens);
    const candSet = new Set(candTokens);
    if (targetSet.size === candSet.size && [...targetSet].every(t => candSet.has(t))) {
      exactMatches.push({ id, title: hit.productName });
      continue;
    }
    if (hasTcgTerm(target, 'mini tin') && !candSet.has('day') && !candSet.has('night')) {
      const targetNoEdition = new Set([...targetSet].filter(t => t !== 'day' && t !== 'night'));
      if (targetNoEdition.size === candSet.size && [...targetNoEdition].every(t => candSet.has(t))) {
        relaxedTinMatches.push({ id, title: hit.productName });
      }
    }
  }
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length === 0 && relaxedTinMatches.length === 1) return relaxedTinMatches[0];
  return undefined;
}
async function findTcgplayerCatalogPhoto({ product, fetch = globalThis.fetch, signal }) {
  if (!searchableProduct(product) || !/\bpok[eé]mon\b/i.test(product.name)) return undefined;
  const query = cleanTcgCatalogText(product.name).replace(/\b(?:day|night)\b/g, '').replace(/\s+/g, ' ').trim();
  if (!query) return undefined;
  const endpoint = 'https://mp-search-api.tcgplayer.com/v1/search/request?' + new URLSearchParams({ q: query, isList: 'false' });
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'HabibiCart/1.0' },
    body: JSON.stringify({ algorithm: 'sales_dismax', from: 0, size: 20, filters: { term: { productLineName: ['pokemon'], productTypeName: ['Sealed Products'] } } })
  });
  const bytes = await readBounded(response, 500_000);
  const parsed = JSON.parse(bytes.toString('utf8'));
  const results = parsed?.results?.[0]?.results;
  const match = matchTcgplayerHit(results, product.name);
  if (!match) return undefined;
  const imageUrl = `https://tcgplayer-cdn.tcgplayer.com/product/${match.id}_in_400x400.jpg`;
  const image = await retrieve(imageUrl, true, fetch, signal);
  return { photo: photoData(image.bytes), source: image.url, title: match.title, exact: true, catalogName: catalogName(product.name) };
}
async function findCatalogProductPhoto({ product, fetch = globalThis.fetch, signal }) {
  if (!searchableProduct(product)) return undefined;
  const query = catalogName(product.name).replace(/\btcg\b/g, 'trading card game');
  const source = 'https://www.gamestop.com/search/?' + new URLSearchParams({ q: query });
  try {
    const page = await retrieve(source, false, fetch, signal);
    const [match] = catalogImages(page.bytes.toString('utf8'), product);
    if (match) {
      const image = await retrieve(match.image, true, fetch, signal);
      return { photo: photoData(image.bytes), source, title: match.title, exact: true, catalogName: catalogName(product.name) };
    }
  } catch { signal?.throwIfAborted(); }
  try {
    return await findTcgplayerCatalogPhoto({ product, fetch, signal });
  } catch { signal?.throwIfAborted(); return undefined; }
}
module.exports = { productIdentity, productPage, sourceProductLink, sourcePhotoProduct, productName, validatePhoto, approvedUrl, pageImage, findProductPhoto, catalogName, searchableProduct, catalogImages, matchTcgplayerHit, findTcgplayerCatalogPhoto, findCatalogProductPhoto, cachedCatalogPhoto };
