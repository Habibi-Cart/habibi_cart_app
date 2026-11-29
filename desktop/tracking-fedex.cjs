const { createHash } = require('node:crypto');

// FedEx Basic Integrated Visibility and OAuth documentation:
// https://developer.fedex.com/api/en-us/catalog/track/v1/docs.html
// https://developer.fedex.com/api/en-us/catalog/authorization/docs.html
const origins = { sandbox: 'https://apis-sandbox.fedex.com', production: 'https://apis.fedex.com' };
const stages = { OC: 'pre_transit', DL: 'delivered', OD: 'out_for_delivery', AD: 'out_for_delivery',
  IT: 'in_transit', PU: 'in_transit', AF: 'in_transit', AR: 'in_transit', DP: 'in_transit', IX: 'in_transit',
  DE: 'exception', SE: 'exception', DD: 'exception', CD: 'exception', CA: 'exception', HL: 'exception', RS: 'exception' };
class FedExError extends Error {
  constructor(message, code, stopBatch = false, retryAfterMs = 0) {
    super(message); this.code = code; this.stopBatch = stopBatch; this.retryAfterMs = retryAfterMs;
  }
}
const validCredential = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,512}$/.test(value);
const validCredentials = value => !!value && Object.hasOwn(origins, value.environment) && validCredential(value.apiKey) && validCredential(value.secretKey);
const credentialsId = value => createHash('sha256').update(JSON.stringify([value.environment, value.apiKey, value.secretKey])).digest('hex');
function dateOnly(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) return;
  const date = raw.slice(0, 10);
  if (Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date) return date;
}
function parseShipment(body, { tracking, notBefore }) {
  const complete = body?.output?.completeTrackResults;
  const groups = Array.isArray(complete) ? complete.filter(group => group?.trackingNumber === tracking) : [];
  const matches = groups.flatMap(group => Array.isArray(group.trackResults) ? group.trackResults : []);
  if (groups.length !== 1 || matches.length !== 1 || matches[0]?.trackingNumberInfo?.trackingNumber !== tracking) {
    throw new FedExError('FedEx did not return one matching shipment. Your saved tracking details were kept.', 'FEDEX_IDENTITY');
  }
  const item = matches[0];
  if (item.error || groups[0].error || body.errors?.length) {
    const codes = [item.error?.code, groups[0].error?.code, ...(body.errors ?? []).map(e => e?.code)];
    if (codes.includes('TRACKING.AUTHENTICATEDDELIVERY.ERROR')) throw new FedExError('FedEx requires a secure sign-in for this shipment. Open the carrier website to check it.', 'FEDEX_SECURED');
    throw new FedExError('FedEx has no tracking update for this number yet. Check the number or try again later.', 'FEDEX_NOT_FOUND');
  }
  const detail = item.latestStatusDetail, code = detail?.derivedCode || detail?.code;
  const status = Object.hasOwn(stages, code) ? stages[code] : undefined;
  if (!status) throw new FedExError('FedEx returned an unrecognized shipment status. Your saved status was kept.', 'FEDEX_STATUS');
  const dates = Array.isArray(item.dateAndTimes) ? item.dateAndTimes : [];
  const events = (Array.isArray(item.scanEvents) ? item.scanEvents : []).filter(event => dateOnly(event?.date)).sort((a,b) => Date.parse(b.date) - Date.parse(a.date));
  const deliveredAt = dateOnly(dates.find(date => date?.type === 'ACTUAL_DELIVERY')?.dateTime)
    || dateOnly(events.find(event => event.derivedStatusCode === 'DL' || event.eventType === 'DL')?.date);
  const occurred = status === 'delivered' ? deliveredAt : dateOnly(events[0]?.date);
  if (notBefore && ((!occurred && status === 'delivered') || (occurred && Date.parse(occurred) < Date.parse(notBefore.slice(0, 10)) - 2 * 86400_000))) {
    throw new FedExError('This tracking history may belong to an older shipment. Check the carrier website before changing the saved status.', 'FEDEX_OLD_HISTORY');
  }
  const expectedDelivery = dateOnly(dates.find(date => date?.type === 'ESTIMATED_DELIVERY')?.dateTime)
    || dateOnly(item.estimatedDeliveryTimeWindow?.window?.ends) || dateOnly(item.estimatedDeliveryTimeWindow?.window?.begins);
  return { status, latestEvent: String(detail.description || detail.statusByLocale || code).replace(/[\u0000-\u001f]/g, ' ').slice(0, 300),
    ...(status === 'delivered' && deliveredAt && { deliveredAt }),
    ...(status !== 'delivered' && expectedDelivery && { expectedDelivery }) };
}
function createFedExClient({ fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  const tokens = new Map();
  async function request(credentials, route, { body, token, signal: parentSignal, form = false }) {
    if (!validCredentials(credentials)) throw new FedExError('Add a valid FedEx API key and secret in Delivery settings.', 'FEDEX_KEY', true);
    const signal = parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
    let response;
    try {
      response = await fetch(origins[credentials.environment] + route, { method: 'POST', redirect: 'error', signal,
        headers: { Accept: 'application/json', 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          ...(token && { Authorization: 'Bearer ' + token }), 'X-locale': 'en_US' },
        body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) });
    } catch { parentSignal?.throwIfAborted(); throw new FedExError('Could not reach FedEx. Try again in a minute; your saved details were kept.', 'FEDEX_NETWORK', true, 60_000); }
    // Never expose upstream response text: it can contain credentials or recipient details.
    let payload;
    try {
      if (Number(response.headers.get('content-length')) > 2_000_000) throw new Error('Large response');
      const reader = response.body?.getReader(), chunks = []; let length = 0;
      if (!reader) throw new Error('Empty response');
      try { while (true) { const { value, done } = await reader.read(); if (done) break;
        length += value.length; if (length > 2_000_000) throw new Error('Large response'); chunks.push(value); }
      } finally { await reader.cancel().catch(() => {}); }
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { parentSignal?.throwIfAborted(); throw new FedExError('FedEx returned an unreadable response. Try again later; your saved details were kept.', 'FEDEX_RESPONSE', true, 60_000); }
    if (response.ok) return payload;
    if (response.status === 401) throw new FedExError('FedEx rejected the credentials. Check the API key, secret and test/live environment in Delivery settings.', 'FEDEX_AUTH', true);
    if (response.status === 403) throw new FedExError('FedEx has not enabled tracking access for this project. Check Basic Integrated Visibility in the FedEx portal.', 'FEDEX_ACCESS', true);
    if (response.status === 429) {
      const raw = response.headers.get('retry-after'), seconds = Number(raw), date = Date.parse(raw);
      const delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Number.isFinite(date) ? date - now() : 60_000;
      throw new FedExError('FedEx asked us to pause. Try again later; your saved details were kept.', 'FEDEX_RATE', true, Math.max(60_000, Math.min(delay, 3600_000)));
    }
    throw new FedExError('FedEx could not complete this check. Your saved tracking details were kept.', 'FEDEX_UNAVAILABLE', response.status >= 500, response.status >= 500 ? 60_000 : 0);
  }
  async function authorize(credentials, signal, force = false) {
    if (!validCredentials(credentials)) throw new FedExError('Add a valid FedEx API key and secret in Delivery settings.', 'FEDEX_KEY', true);
    const id = credentialsId(credentials), saved = tokens.get(id);
    if (!force && saved?.until > now()) return saved.token;
    tokens.delete(id);
    const result = await request(credentials, '/oauth/token', { signal, form: true,
      body: { grant_type: 'client_credentials', client_id: credentials.apiKey, client_secret: credentials.secretKey } });
    if (typeof result.access_token !== 'string' || !/^[A-Za-z0-9._~-]{16,8192}$/.test(result.access_token) || result.token_type?.toLowerCase() !== 'bearer'
      || !Number.isFinite(Number(result.expires_in)) || Number(result.expires_in) < 60) throw new FedExError('FedEx did not return a valid authorization. Try connecting again.', 'FEDEX_RESPONSE', true);
    if (tokens.size >= 4) tokens.clear();
    tokens.set(id, { token: result.access_token, until: now() + (Math.min(Number(result.expires_in), 3600) - 60) * 1000 });
    return result.access_token;
  }
  return {
    forget() { tokens.clear(); },
    async verify(credentials, signal) { await authorize(credentials, signal); },
    async track({ credentials, shipments, signal }) {
      if (!Array.isArray(shipments) || !shipments.length || shipments.length > 30 || shipments.some(p => !/^\d{12,22}$/.test(p?.tracking ?? ''))
        || new Set(shipments.map(p => p.tracking)).size !== shipments.length) throw new FedExError('Choose up to 30 different saved FedEx tracking numbers.', 'FEDEX_INPUT');
      let token = await authorize(credentials, signal), result;
      const body = { includeDetailedScans: true, trackingInfo: shipments.map(p => ({ trackingNumberInfo: { trackingNumber: p.tracking } })) };
      try { result = await request(credentials, '/track/v1/trackingnumbers', { body, token, signal }); }
      catch (error) {
        if (error.code !== 'FEDEX_AUTH') throw error;
        token = await authorize(credentials, signal, true);
        result = await request(credentials, '/track/v1/trackingnumbers', { body, token, signal });
      }
      if (credentials.environment === 'production' && JSON.stringify(result.output?.alerts ?? []).includes('VIRTUAL')) throw new FedExError('FedEx returned test data to the live connection. Your orders were not changed.', 'FEDEX_TEST_DATA', true);
      return new Map(shipments.map(shipment => {
        try { return [shipment.tracking, { update: parseShipment(result, shipment) }]; }
        catch (error) { return [shipment.tracking, { error: error instanceof FedExError ? error : new FedExError('FedEx did not return a usable shipment update. Your saved details were kept.', 'FEDEX_RESPONSE') }]; }
      }));
    }
  };
}
module.exports = { createFedExClient, FedExError, validCredential, validCredentials, credentialsId, parseShipment };
