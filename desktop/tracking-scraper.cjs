const { fork } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
class ScraperError extends Error {
  constructor(message, code = 'SCRAPER_RESPONSE', stopBatch = false) {
    super(message); this.code = code; this.stopBatch = stopBatch;
  }
}
const supportedCarriers = ['USPS', 'UPS', 'FedEx'];
function trackingInput(carrier, tracking) {
  return typeof tracking === 'string' && (carrier === 'USPS' ? /^(?:\d{20}|\d{22}|[A-Z]{2}\d{9}[A-Z]{2})$/ : carrier === 'UPS' ? /^1Z[A-Z0-9]{16}$/ : carrier === 'FedEx' ? /^(?:\d{12}|\d{15}|\d{20})$/ : /$a/).test(tracking);
}
const dateOnly = raw => typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(raw) &&
  Number.isFinite(Date.parse(raw.slice(0, 10))) && new Date(raw.slice(0, 10)).toISOString().slice(0, 10) === raw.slice(0, 10) ? raw.slice(0, 10) : undefined;
function normalizeResult(value, { tracking, notBefore }, now = Date.now()) {
  if (!value || value.tracking !== tracking) throw new ScraperError('The carrier did not return this tracking number. Your saved details were kept.', 'SCRAPER_IDENTITY');
  const stages = { information_received: 'pre_transit', pre_transit: 'pre_transit', accepted: 'in_transit', in_transit: 'in_transit',
    out_for_delivery: 'out_for_delivery', delivered: 'delivered', exception: 'exception', failed_attempt: 'exception', available_for_pickup: 'exception', returned: 'exception', canceled: 'exception', customs: 'in_transit' };
  const status = stages[value.stage] || stages[value.status];
  if (!status) throw new ScraperError('No verified shipment status was available. Your saved details were kept.', 'SCRAPER_STATUS');
  const events = Array.isArray(value.events) ? value.events : [];
  const deliveries = events.filter(event => event?.stage === 'delivered');
  const dated = (status === 'delivered' && deliveries.length
    ? deliveries.map(event => event?.time || event?.localTime)
    : [value.lastUpdate, ...events.map(e => e?.time || e?.localTime)])
    .map(dateOnly).filter(Boolean).sort().at(-1);
  const floor = dateOnly(notBefore);
  if ((status === 'delivered' && !dated) || (floor && dated && Date.parse(dated) < Date.parse(floor) - 2 * 86400_000) || (dated && Date.parse(dated) > now + 2 * 86400_000)) {
    throw new ScraperError('This tracking history may belong to an older shipment. Check the carrier website before changing the saved status.', 'SCRAPER_OLD_HISTORY');
  }
  return { status, latestEvent: String(value.latestEvent || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 1000),
    ...(status === 'delivered' && { deliveredAt: dated }),
    ...(status !== 'delivered' && dateOnly(value.expectedDelivery) && { expectedDelivery: dateOnly(value.expectedDelivery) }) };
}
function createScrapedTrackingReader({ runtimePath, browserDirectory, executablePath = process.execPath, forkProcess = fork, now = Date.now }) {
  const workerPath = path.join(runtimePath, 'worker.cjs');
  let worker, sequence = 0, prepared = false, state = 'not-ready', closed = false;
  const pending = new Map();
  const available = () => existsSync(workerPath) && existsSync(path.join(runtimePath, 'node_modules/camoufox-js/dist/index.js'));
  function dispose(message = 'Background tracking stopped. Your saved details were kept.') {
    const old = worker; worker = null; prepared = false;
    for (const request of pending.values()) { request.cleanup(); request.reject(new ScraperError(message, 'SCRAPER_STOPPED', true)); }
    pending.clear();
    if (old?.connected) old.disconnect();
    if (old) { const timer = setTimeout(() => old.kill(), 2000); timer.unref(); old.once('exit', () => clearTimeout(timer)); }
    if (state !== 'unavailable') state = 'not-ready';
  }
  function launch() {
    if (worker) return worker;
    if (!available()) { state = 'unavailable'; throw new ScraperError('The tracking browser components are missing. Repair the app installation and try again.', 'SCRAPER_SETUP', true); }
    const child = forkProcess(workerPath, [], { execPath: executablePath, windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    worker = child;
    child.on('message', message => {
      if (worker !== child || !message || typeof message !== 'object') return;
      if (message.type === 'state' && ['preparing', 'ready'].includes(message.state)) state = message.state;
      const request = pending.get(message.id); if (!request) return;
      pending.delete(message.id); request.cleanup();
      if (message.error) request.reject(new ScraperError(String(message.error.message || 'Could not refresh tracking.').slice(0, 500), String(message.error.code || 'SCRAPER_RESPONSE'), !!message.error.stopBatch));
      else request.resolve(message.result);
    });
    child.once('error', () => { if (worker === child) dispose('The tracking browser could not start. Try refreshing again.'); });
    child.once('exit', () => { if (worker === child) dispose(); });
    return child;
  }
  function request(message, signal, timeoutMs) {
    signal?.throwIfAborted();
    if (closed) return Promise.reject(new ScraperError('The app is closing.', 'SCRAPER_STOPPED', true));
    const child = launch(), id = ++sequence;
    return new Promise((resolve, reject) => {
      const abort = () => dispose('Tracking refresh was canceled. Your saved details were kept.');
      const timer = setTimeout(() => dispose('The tracking browser took too long. Try again later; your saved details were kept.'), timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      pending.set(id, { resolve, reject, cleanup }); signal?.addEventListener('abort', abort, { once: true });
      child.send({ ...message, id }, failure => { if (failure && worker === child) dispose(); });
      if (signal?.aborted) abort();
    });
  }
  const read = async input => {
    if (!trackingInput(input?.carrier, input?.tracking)) throw new ScraperError('Check the tracking number and carrier.', 'SCRAPER_INPUT');
    await read.prepare({ signal: input.signal });
    const result = await request({ type: 'track', carrier: input.carrier, tracking: input.tracking }, input.signal, 60000);
    input.signal?.throwIfAborted();
    return normalizeResult(result, input, now());
  };
  read.prepare = async ({ signal } = {}) => { if (!prepared) { await request({ type: 'prepare', directory: browserDirectory }, signal, 300000); prepared = true; } };
  read.status = () => ({ available: available(), state, carriers: supportedCarriers });
  read.close = () => { closed = true; dispose(); };
  return read;
}
module.exports = { createScrapedTrackingReader, ScraperError, normalizeResult, trackingInput, supportedCarriers };
