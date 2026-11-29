const { setTimeout: delay } = require('node:timers/promises');

class GraphReadError extends Error {
  constructor(code, status) {
    const messages = {
      timeout: 'Microsoft’s mailbox service took too long to respond. Your saved connection is kept. Try refreshing again shortly.',
      unavailable: 'Microsoft’s mailbox service is temporarily unavailable. Your saved connection is kept. Try refreshing again shortly.',
      throttled: 'Microsoft asked us to pause mailbox requests. Your saved connection is kept. Try again later.',
      network: 'Could not reach Microsoft’s mailbox service. Check your connection and try refreshing again.',
      access: 'Microsoft denied mailbox access. Check the permissions and reconnect Outlook.',
      request: 'Microsoft could not read this mailbox request. Refresh the inbox and try again.'
    };
    super(messages[code]);
    this.code = code;
    this.status = status;
  }
}

function retryDelay(value, now) {
  if (!value) return 1000;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(seconds) ? Math.max(1000, Math.ceil(seconds)) : 1000;
}

// Read requests only. Never automatically retry a send, delete or other mutation.
async function readGraph(fetch, url, { signal, headers } = {}, { timeoutMs = 35_000, pause = delay, now = Date.now } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetch(url, { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (error) {
      if (signal?.aborted) throw error;
      const timedOut = timeout.aborted || error?.name === 'TimeoutError';
      if (!timedOut && !(error instanceof TypeError)) throw error;
      if (attempt === 0) { await pause(1000, undefined, { signal }); continue; }
      throw new GraphReadError(timedOut ? 'timeout' : 'network');
    }
    if (response.ok) return response;
    const status = response.status;
    const transient = [408, 429, 500, 502, 503, 504].includes(status);
    const waitMs = retryDelay(response.headers?.get?.('retry-after'), now());
    await response.body?.cancel?.().catch(() => {});
    // A long server-requested wait is returned to the UI instead of holding an inbox open.
    if (transient && attempt === 0 && waitMs <= 10_000) {
      await pause(waitMs, undefined, { signal });
      continue;
    }
    throw new GraphReadError(status === 401 || status === 403 ? 'access'
      : status === 429 ? 'throttled' : status === 408 || status === 504 ? 'timeout'
      : transient ? 'unavailable' : 'request', status);
  }
}

module.exports = { readGraph, GraphReadError };
