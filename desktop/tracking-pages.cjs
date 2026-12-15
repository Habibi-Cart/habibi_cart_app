const { randomUUID } = require('node:crypto');
const { isSafeTrackingSubresourceUrl } = require('./network-safety.cjs');

const trackingUrl = (carrier, tracking) => {
  if (!/^[A-Z0-9]{8,34}$/i.test(tracking ?? '')) throw new Error('Choose a valid saved tracking number.');
  const base = { USPS: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=', UPS: 'https://www.ups.com/track?tracknum=', FedEx: 'https://www.fedex.com/fedextrack/?trknbr=' }[carrier];
  if (!base) throw new Error('Choose USPS, UPS or FedEx as the carrier.');
  return base + encodeURIComponent(tracking);
};
function parseTrackingPage(text, tracking, carrier = 'USPS') {
  const normalized = String(text).replace(/\r/g, '').replace(/\u00a0/g, ' ');
  const start = normalized.indexOf(tracking);
  if (start < 0) return;
  const section = normalized.slice(start, start + 16000);
  // USPS prints future progress labels as well. Only the actual shipment summary is authoritative.
  const summary = section.match(/Your (?:item|package|shipment)[^\n]{10,1600}/i)?.[0]
    || section.match(/(?:USPS Awaiting Item|Shipping Label Created|Pre-Shipment Info Sent to USPS)[^\n]*/i)?.[0]
    || (carrier !== 'USPS' ? section.match(/(?:delivery status|current status|shipment status)\s*\n\s*([^\n]{3,180})/i)?.[1] : undefined);
  if (!summary) return;
  const status = /out for delivery/i.test(summary) ? 'out_for_delivery'
      : /(?:awaiting item|pre.shipment|label created)/i.test(summary) ? 'pre_transit'
        : /(?:could not|unable to|exception|returned to sender|delivery attempt|held at|ready for pickup|not (?:yet |been )?delivered)/i.test(summary) ? 'exception'
          : /\b(?:was delivered|has been delivered|is delivered|delivered to|delivered on)|^delivered\b/i.test(summary) ? 'delivered'
            : /(?:in transit|departed|arrived|moving through|on the way|accepted|picked up|we have your package)/i.test(summary) ? 'in_transit' : undefined;
  if (!status) return;
  const dateText = status === 'delivered'
    ? summary.match(/\bdelivered\b.*?\bon\s+(.+)$/i)?.[1]
    : section.match(/(?:Expected Delivery (?:by|on)|Scheduled delivery|Estimated delivery(?: date)?|Delivery date)[:\s]*([\s\S]{0,140})/i)?.[1];
  const estimate = dateText?.replace(/[\s\uE000-\uF8FF]+/g, ' ').trim();
  const monthNames = 'january february march april may june july august september october november december'.split(' ');
  const date = estimate?.match(/\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/i);
  const monthFirst = estimate?.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  const iso = estimate?.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const candidate = date ? `${date[3]}-${String(monthNames.indexOf(date[2].toLowerCase()) + 1).padStart(2,'0')}-${date[1].padStart(2,'0')}`
    : monthFirst ? `${monthFirst[3]}-${String(monthNames.indexOf(monthFirst[1].toLowerCase()) + 1).padStart(2,'0')}-${monthFirst[2].padStart(2,'0')}` : iso?.[1];
  const expectedDelivery = candidate && Number.isFinite(Date.parse(candidate)) && new Date(candidate).toISOString().slice(0,10) === candidate ? candidate : undefined;
  return { status, latestEvent: summary.trim().slice(0, 1000),
    ...(expectedDelivery && (status === 'delivered' ? { deliveredAt: expectedDelivery } : { expectedDelivery })) };
}
function createTrackingPageReader({ BrowserWindow }) {
  return async function readTrackingPage({ carrier, tracking, signal }) {
    const window = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, partition: `tracking-pages-${randomUUID()}` } });
    const domains = { USPS: ['tools.usps.com', 'www.usps.com', 'usps.com'], UPS: ['www.ups.com', 'ups.com'], FedEx: ['www.fedex.com', 'fedex.com'] }[carrier] ?? [];
    const allowed = raw => { try { const url = new URL(raw); return url.protocol === 'https:' && !url.username && !url.password && domains.includes(url.hostname); } catch { return false; } };
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (!allowed(event.url ?? url)) event.preventDefault(); });
    window.webContents.on('will-redirect', (event, url) => { if (!allowed(event.url ?? url)) event.preventDefault(); });
    const session = window.webContents.session;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler?.(() => false);
    session.webRequest?.onBeforeRequest((details, callback) => {
      const ok = details.resourceType === 'mainFrame'
        ? allowed(details.url)
        : isSafeTrackingSubresourceUrl(details.url, details.resourceType);
      callback({ cancel: !ok });
    });
    const close = () => { if (!window.isDestroyed()) window.destroy(); };
    signal?.addEventListener('abort', close, { once: true });
    try {
      signal?.throwIfAborted();
      try { await window.loadURL(trackingUrl(carrier, tracking)); }
      catch (error) { if (error.code !== 'ERR_ABORTED') throw new Error('The carrier page could not be loaded. Open carrier or try again later.'); }
      for (let attempt = 0; attempt < 25; attempt++) {
        signal?.throwIfAborted();
        const { text, blocked } = await window.webContents.executeJavaScript('({ text: document.body?.innerText || "", blocked: /bm-verify=|captcha|verify you are human|access denied/i.test(document.documentElement?.outerHTML || "") })');
        if (blocked) {
          const error = new Error('The carrier requires a browser visit. Open the carrier website to check this shipment; your saved status and estimate were kept.');
          error.code = 'CARRIER_BROWSER_REQUIRED'; throw error;
        }
        const result = parseTrackingPage(text, tracking, carrier);
        if (result) return result;
        if (/verify you are human|access denied|captcha/i.test(text)) break;
        await new Promise(resolve => setTimeout(resolve, 600));
      }
      throw new Error('The carrier page could not be read. Open carrier or try again later.');
    } finally { signal?.removeEventListener('abort', close); close(); }
  };
}
module.exports = { trackingUrl, parseTrackingPage, createTrackingPageReader };
