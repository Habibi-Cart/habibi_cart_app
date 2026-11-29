const { createHash } = require('node:crypto');

const couriers = { USPS: 'us-post', UPS: 'ups', FedEx: 'fedex' };
const stages = { info_received: 'pre_transit', in_transit: 'in_transit', out_for_delivery: 'out_for_delivery',
  delivered: 'delivered', failed_attempt: 'exception', available_for_pickup: 'exception', exception: 'exception' };
class Ship24Error extends Error {
  constructor(message, code, stopBatch = false, retryAfterMs = 0) {
    super(message); this.code = code; this.stopBatch = stopBatch; this.retryAfterMs = retryAfterMs;
  }
}
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9._-]{16,512}$/.test(key);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
const clientId = (carrier, tracking) => 'habibi-' + createHash('sha256').update(carrier + ':' + tracking).digest('hex').slice(0, 48);
const accountId = key => createHash('sha256').update(key).digest('hex');
function deliveryDate(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) return;
  // The courier's calendar date must not shift when viewed in another time zone.
  const date = raw.slice(0, 10), value = Date.parse(date);
  if (Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date) return date;
}
function checkTracker(tracker, { tracking, expectedId, byClientId }) {
  if (!tracker || typeof tracker.trackingNumber !== 'string' || tracker.trackingNumber.toUpperCase() !== tracking.toUpperCase() || !validId(tracker.trackerId)
    || (byClientId ? tracker.clientTrackerId : tracker.trackerId) !== expectedId) {
    throw new Ship24Error('Ship24 returned a different shipment. Your saved details were kept.', 'SHIP24_IDENTITY');
  }
  return tracker;
}
function parseResults(body, input) {
  const trackings = body?.data?.trackings;
  if (!Array.isArray(trackings) || trackings.length !== 1 || !trackings[0] || typeof trackings[0] !== 'object') throw new Ship24Error('Ship24 did not return one verified shipment. Try refreshing later.', 'SHIP24_RESPONSE');
  const { tracker, shipment, events } = trackings[0];
  checkTracker(tracker, input);
  const stage = Object.hasOwn(stages, shipment?.statusMilestone) ? stages[shipment.statusMilestone] : undefined;
  if (!stage) {
    if (shipment?.statusMilestone === 'pending' || !shipment) return { pending: true, notice: 'Ship24 is collecting the first tracking update. Your saved status and date were kept.' };
    throw new Ship24Error('Ship24 returned a status this app does not recognize. Your saved status was kept.', 'SHIP24_RESPONSE');
  }
  const latest = (Array.isArray(events) ? events : []).filter(event => typeof event?.trackingNumber === 'string' && event.trackingNumber.toUpperCase() === input.tracking.toUpperCase()
    && event.statusMilestone === shipment.statusMilestone).sort((a, b) => (Number(b.order) || 0) - (Number(a.order) || 0))[0];
  const occurred = deliveryDate(latest?.occurrenceDatetime || latest?.datetime);
  if (input.notBefore && (stage === 'delivered' && !occurred || occurred && Date.parse(occurred) < Date.parse(input.notBefore.slice(0, 10)) - 2 * 86400_000)) {
    throw new Ship24Error('This tracking history may belong to an older shipment. Check the carrier website before changing the saved status.', 'SHIP24_OLD_HISTORY');
  }
  const expectedDelivery = deliveryDate(shipment.delivery?.courierEstimatedDeliveryDate?.to)
    || deliveryDate(shipment.delivery?.courierEstimatedDeliveryDate?.from) || deliveryDate(shipment.delivery?.estimatedDeliveryDate);
  return { status: stage, latestEvent: String(latest?.status || shipment.statusMilestone.replaceAll('_', ' ')).slice(0, 1000),
    ...(stage === 'delivered' && occurred && { deliveredAt: occurred }),
    ...(stage !== 'delivered' && expectedDelivery && { expectedDelivery }) };
}
function createShip24Client({ fetch = globalThis.fetch } = {}) {
  async function request(key, route, { body, signal } = {}) {
    if (!validKey(key)) throw new Ship24Error('Add a valid Ship24 API key in Delivery settings.', 'SHIP24_KEY', true);
    const parentSignal = signal;
    signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
    let response;
    try { response = await fetch('https://api.ship24.com/public/v1/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) })
    }); } catch { parentSignal?.throwIfAborted(); throw new Ship24Error('Could not reach Ship24. Your saved tracking details were kept. Try again in a minute.', 'SHIP24_NETWORK', true, 60_000); }
    let payload;
    try {
      if (Number(response.headers.get('content-length')) > 2_000_000) throw new Error('Large response');
      const reader = response.body?.getReader(); let length = 0; const chunks = [];
      if (!reader) throw new Error('Empty response');
      try {
        while (true) { const { value, done } = await reader.read(); if (done) break;
          length += value.length; if (length > 2_000_000) throw new Error('Large response'); chunks.push(value); }
      } finally { await reader.cancel().catch(() => {}); }
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { parentSignal?.throwIfAborted(); throw new Ship24Error('Ship24 returned an unreadable response. Your saved details were kept. Try again in a minute.', 'SHIP24_RESPONSE', true, 60_000); }
    if (response.ok) return payload;
    const codes = new Set(Array.isArray(payload?.errors) ? payload.errors.map(error => error?.code) : []);
    if (response.status === 401) throw new Ship24Error('Ship24 rejected the API key. Update it in Delivery settings.', 'SHIP24_KEY', true);
    if (codes.has('quota_limit_reached')) throw new Ship24Error('Ship24’s shipment quota is used up. Existing saved details were kept. Check your free plan’s reset date.', 'SHIP24_QUOTA');
    if (response.status === 403 || codes.has('no_active_subscription')) throw new Ship24Error('Enable the Free Tracking API and Webhook plan in your Ship24 account.', 'SHIP24_PLAN', true);
    if (response.status === 404 && codes.has('tracker_not_found')) throw new Ship24Error('This shipment is not registered with Ship24.', 'SHIP24_NOT_FOUND');
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      throw new Ship24Error('Ship24 asked us to pause. Try again later; your saved details were kept.', 'SHIP24_RATE', true,
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 3600_000) : 60_000);
    }
    throw new Ship24Error('Ship24 could not complete this check. Your saved details were kept.', 'SHIP24_UNAVAILABLE', response.status >= 500, response.status >= 500 ? 60_000 : 0);
  }
  return {
    async verify(key, signal) { await request(key, 'trackers?limit=1', { signal }); },
    async register({ key, carrier, tracking, signal }) {
      if (!couriers[carrier] || !/^[A-Z0-9]{8,34}$/i.test(tracking ?? '')) throw new Ship24Error('Choose a saved USPS, UPS or FedEx shipment.', 'SHIP24_INPUT');
      const expectedId = clientId(carrier, tracking);
      const body = { trackingNumber: tracking, clientTrackerId: expectedId, courierCode: [couriers[carrier]], settings: { restrictTrackingToCourierCode: true } };
      const result = await request(key, 'trackers', { body, signal });
      return checkTracker(result?.data?.tracker, { tracking, expectedId, byClientId: true }).trackerId;
    },
    async results({ key, carrier, tracking, trackerId, signal, notBefore }) {
      const id = trackerId || clientId(carrier, tracking);
      if (!validId(id) || !couriers[carrier]) throw new Ship24Error('Choose a saved shipment.', 'SHIP24_INPUT');
      const result = await request(key, 'trackers/' + encodeURIComponent(id) + '/results' + (trackerId ? '' : '?searchBy=clientTrackerId'), { signal });
      return parseResults(result, { tracking, expectedId: id, byClientId: !trackerId, notBefore });
    }
  };
}
module.exports = { createShip24Client, Ship24Error, validKey, clientId, accountId, parseResults };
