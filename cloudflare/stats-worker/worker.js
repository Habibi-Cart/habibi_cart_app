const TYPES = {
  outlook: { channelId: '1577117295476477973', label: 'Outlook Emails' },
  target: { channelId: '1577117296319660062', label: 'Target Accounts' },
  topps: { channelId: '1577117297477292214', label: 'Topps Accounts' },
  riot: { channelId: '1577117299284905994', label: 'Riot Accounts' },
  pbandai: { channelId: '1577117300207652946', label: 'Bandai Accounts' },
  pokemoncenter: { channelId: '1577787981635518585', label: 'PKC Newsletter' },
  walmart: { channelId: '1579621367245181058', label: 'Walmart Accounts' },
  icloud: { channelId: '1580251397075636255', label: 'Hide My Emails' }
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function secretMatches(request, expected) {
  if (!expected) return false;
  const header = request.headers.get('authorization') || '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!supplied) return false;
  const [a, b] = await Promise.all([sha256(supplied), sha256(expected)]);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS stats_counters (
      kind TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      synced_count INTEGER NOT NULL DEFAULT 0,
      last_synced_at INTEGER
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS stats_events (
      event_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`)
  ]);
  await db.batch(Object.keys(TYPES).map(kind =>
    db.prepare('INSERT OR IGNORE INTO stats_counters (kind, count, synced_count) VALUES (?, 0, 0)').bind(kind)
  ));
}

async function recordIncrement(env, payload) {
  const eventId = typeof payload?.eventId === 'string' ? payload.eventId.trim().toLowerCase() : '';
  const kind = typeof payload?.type === 'string' ? payload.type.trim().toLowerCase() : '';
  if (!UUID_RE.test(eventId) || !TYPES[kind]) {
    return { status: 400, body: { error: 'Invalid event' } };
  }

  await ensureSchema(env.DB);
  const inserted = await env.DB.prepare(
    'INSERT OR IGNORE INTO stats_events (event_id, kind, created_at) VALUES (?, ?, ?)'
  ).bind(eventId, kind, Date.now()).run();
  if ((inserted?.meta?.changes || 0) === 0) {
    return { status: 200, body: { ok: true, duplicate: true } };
  }

  await env.DB.prepare('UPDATE stats_counters SET count = count + 1 WHERE kind = ?').bind(kind).run();
  return { status: 202, body: { ok: true, counted: true } };
}

async function runSync(env) {
  if (!env.DISCORD_STATS_BOT_TOKEN) throw new Error('Discord bot token is not configured');
  await ensureSchema(env.DB);

  const now = Date.now();
  const minimumAge = now - 5 * 60 * 1000;
  const rows = await env.DB.prepare(`
    SELECT kind, count
    FROM stats_counters
    WHERE count <> synced_count
      AND (last_synced_at IS NULL OR last_synced_at <= ?)
    ORDER BY kind
  `).bind(minimumAge).all();

  const results = [];
  for (const row of rows.results || []) {
    const config = TYPES[row.kind];
    if (!config) continue;
    const response = await fetch(`https://discord.com/api/v10/channels/${config.channelId}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bot ${env.DISCORD_STATS_BOT_TOKEN}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ name: `${config.label}: ${row.count}` })
    });

    if (response.ok) {
      await env.DB.prepare(
        'UPDATE stats_counters SET synced_count = ?, last_synced_at = ? WHERE kind = ?'
      ).bind(row.count, now, row.kind).run();
      results.push({ type: row.kind, synced: true });
    } else {
      const detail = (await response.text()).slice(0, 300);
      results.push({ type: row.kind, synced: false, status: response.status, detail });
    }
  }

  await env.DB.prepare('DELETE FROM stats_events WHERE created_at < ?')
    .bind(now - 90 * 24 * 60 * 60 * 1000).run();
  return results;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return json({ ok: true, service: 'habibi-cart-stats' });
    }

    if (request.method === 'POST' && url.pathname === '/api/stats/increment') {
      if (!(await secretMatches(request, env.STATS_INGEST_TOKEN))) return json({ error: 'Unauthorized' }, 401);
      let payload;
      try {
        payload = await request.json();
      } catch {
        return json({ error: 'Invalid JSON' }, 400);
      }
      const result = await recordIncrement(env, payload);
      return json(result.body, result.status);
    }

    if (request.method === 'POST' && url.pathname === '/api/stats/sync') {
      // Fail closed unless a dedicated server-side STATS_SYNC_TOKEN secret is configured;
      // never accept the client-embedded STATS_INGEST_TOKEN for Discord sync mutations.
      const syncSecret = env.STATS_SYNC_TOKEN;
      if (!syncSecret || !(await secretMatches(request, syncSecret))) return json({ error: 'Unauthorized' }, 401);
      try {
        return json({ ok: true, results: await runSync(env) });
      } catch (error) {
        return json({ error: error?.message || 'Sync failed' }, 500);
      }
    }

    return json({ error: 'Not found' }, 404);
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runSync(env)
        .then(results => {
          console.log('discord-stats-sync', JSON.stringify(results));
        })
        .catch(error => {
          console.error('discord-stats-sync failed', error?.message || error);
          throw error;
        })
    );
  }
};
