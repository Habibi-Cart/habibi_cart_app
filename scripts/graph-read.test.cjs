const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readGraph } = require('../desktop/graph-read.cjs');
const url = new URL('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages');

test('mailbox reads retry transient service errors once and preserve read headers', async () => {
  const waits = [], calls = [];
  const response = await readGraph(async (href, options) => {
    calls.push({ href, options });
    return calls.length === 1 ? new Response('', { status: 504 }) : Response.json({ value: [] });
  }, url, { headers: { Authorization: 'Bearer fixture-only', Prefer: 'IdType="ImmutableId"' } },
  { pause: async ms => waits.push(ms) });
  assert.deepEqual(await response.json(), { value: [] });
  assert.deepEqual(waits, [1000]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.headers.Prefer, 'IdType="ImmutableId"');
  assert.equal(calls[1].options.redirect, 'error');
});

test('an ongoing outage returns an actionable error after a bounded retry', async () => {
  let calls = 0;
  await assert.rejects(readGraph(async () => { calls++; return new Response('', { status: 502 }); }, url, {},
    { pause: async () => {} }), error => error.code === 'unavailable' && /saved connection is kept/.test(error.message));
  assert.equal(calls, 2);
});

test('throttled reads respect Retry-After and do not retry early for longer waits', async () => {
  let calls = 0; const waits = [];
  await readGraph(async () => ++calls === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '3' } }) : Response.json({}),
    url, {}, { pause: async ms => waits.push(ms) });
  assert.deepEqual(waits, [3000]);
  calls = 0;
  await assert.rejects(readGraph(async () => { calls++; return new Response('', { status: 429, headers: { 'Retry-After': '60' } }); },
    url, {}, { pause: async () => assert.fail('Must not retry early') }), error => error.code === 'throttled');
  assert.equal(calls, 1);
});

test('access errors are not retried, and cancellation stops pending reads', async () => {
  let calls = 0;
  await assert.rejects(readGraph(async () => { calls++; return new Response('', { status: 401 }); }, url),
    error => error.code === 'access');
  assert.equal(calls, 1);
  const controller = new AbortController();
  const operation = readGraph(async () => new Response('', { status: 503 }), url, { signal: controller.signal },
    { pause: async (_ms, _value, { signal }) => { controller.abort(); signal.throwIfAborted(); } });
  await assert.rejects(operation, { name: 'AbortError' });
});

test('network and per-attempt timeouts are bounded and do not suggest reconnecting', async () => {
  for (const error of [new TypeError('Failed to fetch'), Object.assign(new Error('timeout'), { name: 'TimeoutError' })]) {
    let calls = 0;
    await assert.rejects(readGraph(async () => { calls++; throw error; }, url, {}, { pause: async () => {} }),
      result => ['timeout', 'network'].includes(result.code) && !/reconnect/i.test(result.message));
    assert.equal(calls, 2);
  }
});
