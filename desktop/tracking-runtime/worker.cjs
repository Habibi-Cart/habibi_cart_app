// Dedicated Node worker. No inbox credentials or application data enter this process.
const path = require('node:path');
const send = value => { if (process.connected) process.send(value); };
let browser, pageContext, parsers, starting, idle, closing = false, current;
const urls = {
  USPS: number => `https://tools.usps.com/tracking/${number}`,
  UPS: number => `https://www.ups.com/track?loc=en_US&tracknum=${number}&requester=ST/trackdetails`,
  FedEx: number => `https://www.fedex.com/fedextrack/?trknbr=${number}`,
};
const hosts = { USPS: ['tools.usps.com', 'www.usps.com', 'usps.com'], UPS: ['www.ups.com', 'ups.com'], FedEx: ['www.fedex.com', 'fedex.com'] };
const valid = (carrier, number) => typeof number === 'string' && (carrier === 'USPS' ? /^(?:\d{20}|\d{22}|[A-Z]{2}\d{9}[A-Z]{2})$/ : carrier === 'UPS' ? /^1Z[A-Z0-9]{16}$/ : carrier === 'FedEx' ? /^(?:\d{12}|\d{15}|\d{20})$/ : /$a/).test(number);
const error = (message, code, stopBatch = false) => Object.assign(new Error(message), { code, stopBatch });
async function stop() {
  if (closing) return;
  closing = true; clearTimeout(idle);
  await pageContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
  process.exit(0);
}
async function prepare(directory) {
  clearTimeout(idle);
  if (browser?.isConnected()) return;
  if (starting) return starting;
  starting = (async () => {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw error('Tracking setup needs a local storage folder.', 'SCRAPER_SETUP', true);
    process.env.CAMOUFOX_INSTALL_DIR = directory;
    send({ type: 'state', state: 'preparing' });
    parsers = await import('./vendor/usps.mjs');
    const { Camoufox } = await import('camoufox-js');
    browser = await Camoufox({ headless: true, os: [process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'],
      window: [1600, 1000], geoip: false, humanize: true, disable_coop: true, block_webrtc: true,
      i_know_what_im_doing: true, main_world_eval: true, config: { forceScopeAccess: true },
      locale: 'en-US', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    send({ type: 'state', state: 'ready' });
  })().catch(() => { throw error('Could not prepare the tracking browser. Check your connection and try again.', 'SCRAPER_SETUP', true); })
    .finally(() => { starting = null; });
  return starting;
}
async function track({ carrier, tracking }) {
  if (!valid(carrier, tracking)) throw error('Check the tracking number and carrier.', 'SCRAPER_INPUT');
  if (!browser?.isConnected()) throw error('Set up background tracking before checking shipments.', 'SCRAPER_SETUP', true);
  const context = pageContext = await browser.newContext({ viewport: null, acceptDownloads: false, serviceWorkers: 'block' });
  await context.clearPermissions();
  const page = await context.newPage();
  page.on('popup', popup => void popup.close());
  await context.route('**/*', route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      try { const u = new URL(request.url()); if (u.protocol !== 'https:' || !hosts[carrier].includes(u.hostname)) return route.abort(); }
      catch { return route.abort(); }
    }
    return route.continue();
  });
  let latest, apiRefused = false, release;
  const ready = new Promise(resolve => { release = resolve; });
  const reads = new Set();
  const apiMatches = raw => {
    const u = new URL(raw);
    return carrier === 'FedEx' ? u.origin === 'https://api.fedex.com' && u.pathname === '/track/v2/shipments'
      : carrier === 'UPS' && u.origin === 'https://webapis.ups.com' && u.pathname === '/track/api/Track/GetStatus';
  };
  const onResponse = response => {
    if (carrier === 'USPS' || !apiMatches(response.url())) return;
    const request = response.request();
    if (request.method() !== 'POST') return;
    let outgoing;
    try { outgoing = request.postDataJSON(); } catch { return; }
    const bound = carrier === 'UPS' ? Array.isArray(outgoing?.TrackingNumber) && outgoing.TrackingNumber.length === 1
      && String(outgoing.TrackingNumber[0]).toUpperCase() === tracking
      : JSON.stringify(outgoing).toUpperCase().includes(tracking);
    if (!bound) return;
    if ([401, 403, 429].includes(response.status())) { apiRefused = true; return; }
    if (response.status() !== 200 || Number(response.headers()['content-length']) > 2_000_000) return;
    const pending = (async () => {
      try {
        const text = await response.text(); if (Buffer.byteLength(text) > 2_000_000) return;
        const payload = JSON.parse(text);
        const value = carrier === 'UPS' ? parsers.parseUPSTrackingResponse(payload, tracking) : parsers.parseFedExTrackingResponse(payload, tracking);
        if (value?.current_stage || value?.events?.length) { latest = value; release(); }
      } catch { /* An unreadable response must not become a shipment update. */ }
    })();
    reads.add(pending); void pending.finally(() => reads.delete(pending));
  };
  page.on('response', onResponse);
  const deadline = setTimeout(() => void context.close().catch(() => {}), 45000);
  try {
    let navigation;
    try { navigation = await page.goto(urls[carrier](tracking), { waitUntil: 'domcontentloaded', timeout: 20000 }); }
    catch { /* A passive verification reload may interrupt navigation. */ }
    if (navigation?.status() === 403) throw error('The carrier blocked this background check. Your saved status was kept; try again later or open the carrier website.', 'SCRAPER_BLOCKED', true);
    if (carrier === 'USPS') {
      try { await page.waitForSelector('#trackingNum', { state: 'visible', timeout: 20000 }); }
      catch { throw error('USPS did not return a readable tracking page. Your saved status was kept.', 'SCRAPER_BLOCKED', true); }
      const html = await page.content();
      if (Buffer.byteLength(html) > 2_000_000) throw error('The carrier response was too large to read.', 'SCRAPER_RESPONSE');
      return project(parsers.parseUSPSTrackingHtml(html, tracking), tracking);
    }
    let wait;
    try { await Promise.race([ready, new Promise(resolve => { wait = setTimeout(resolve, 25000); })]); }
    finally { clearTimeout(wait); }
    if (!latest && carrier === 'UPS') {
      try { latest = parsers.parseUPSTrackingHtml(await page.content(), tracking); } catch { /* Keep original failure. */ }
    }
    if (!latest) throw error(apiRefused ? 'The carrier blocked this background check. Your saved status was kept.' : 'No readable tracking update was available. Your saved status was kept.', apiRefused ? 'SCRAPER_BLOCKED' : 'SCRAPER_RESPONSE', apiRefused);
    return project(latest, tracking);
  } finally {
    clearTimeout(deadline); page.off('response', onResponse);
    await context.close().catch(() => {}); pageContext = null;
    await Promise.allSettled(reads);
  }
}
function project(value, tracking) {
  return { tracking, status: value.status, stage: value.current_stage, latestEvent: String(value.last_status_text || '').slice(0, 1000),
    expectedDelivery: value.expected_delivery, lastUpdate: value.last_update,
    events: (value.events || []).slice(0, 100).map(e => ({ time: e.time, localTime: e.local_time, stage: e.stage })) };
}
process.on('message', async message => {
  if (!message || typeof message.id !== 'number') return;
  if (message.type === 'cancel') { await stop(); return; }
  if (current || closing) { send({ id: message.id, error: { message: 'Tracking is already checking another shipment.', code: 'SCRAPER_BUSY' } }); return; }
  current = message.id; clearTimeout(idle);
  try {
    if (message.type === 'prepare') { await prepare(message.directory); send({ id: message.id, result: true }); }
    else if (message.type === 'track') send({ id: message.id, result: await track(message) });
    else throw error('Choose a valid tracking action.', 'SCRAPER_INPUT');
  } catch (failure) {
    send({ id: message.id, error: { message: failure.code?.startsWith('SCRAPER_') ? failure.message : 'The carrier did not return a verified update. Your saved details were kept.', code: failure.code?.startsWith('SCRAPER_') ? failure.code : 'SCRAPER_RESPONSE', stopBatch: !!failure.stopBatch } });
  } finally { current = null; idle = setTimeout(() => void stop(), 120000); idle.unref(); }
});
process.on('disconnect', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
process.on('uncaughtException', () => void stop());
process.on('unhandledRejection', () => void stop());
