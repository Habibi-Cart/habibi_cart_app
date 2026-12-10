const STATS_ENDPOINT = 'https://habibi-cart-stats.danhatab.workers.dev/api/stats/increment';
const VALID_TYPES = new Set(['outlook', 'target', 'topps', 'riot', 'pbandai', 'pokemoncenter', 'walmart', 'icloud']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function embeddedToken() {
  const bundled = typeof __HABIBI_STATS_INGEST_TOKEN__ === 'string'
    ? __HABIBI_STATS_INGEST_TOKEN__
    : '';
  return bundled || process.env.HABIBI_STATS_INGEST_TOKEN || '';
}

function createCreationStatsReporter({
  fetch = globalThis.fetch,
  token = embeddedToken(),
  endpoint = STATS_ENDPOINT,
  timeoutMs = 2500,
  maxAttempts = 3,
  retryDelayMs = 750
} = {}) {
  const submitted = new Set();

  return async function reportCreationStat({ eventId, type } = {}) {
    const cleanEventId = typeof eventId === 'string' ? eventId.trim().toLowerCase() : '';
    const cleanType = typeof type === 'string' ? type.trim().toLowerCase() : '';
    if (!UUID_RE.test(cleanEventId) || !VALID_TYPES.has(cleanType)) return { skipped: 'invalid-event' };
    if (!token || typeof fetch !== 'function') return { skipped: 'not-configured' };
    const key = `${cleanType}:${cleanEventId}`;
    if (submitted.has(key)) return { skipped: 'already-submitted' };
    submitted.add(key);
    let lastError = 'Stats endpoint unavailable';
    for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ eventId: cleanEventId, type: cleanType })
        });
        if (response.ok) return { sent: true };
        lastError = `Stats endpoint returned HTTP ${response.status}`;
        if (response.status < 500 && response.status !== 429) break;
      } catch (error) {
        lastError = error?.message || 'Stats endpoint unavailable';
      }
      if (attempt < maxAttempts && retryDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      }
    }
    submitted.delete(key);
    return { error: lastError };
  };
}

module.exports = { createCreationStatsReporter, STATS_ENDPOINT, VALID_TYPES };
