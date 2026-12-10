const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createCreationStatsReporter, STATS_ENDPOINT } = require('../desktop/creation-stats.cjs');

const token = 'local-stats-test-token';
const eventId = '4fa15438-7fe7-4f43-b3f8-3c9376fc49e1';

test('creation stats sends only the task UUID and account type', async t => {
  const fetch = t.mock.fn(async (url, options) => {
    assert.equal(url, STATS_ENDPOINT);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(JSON.parse(options.body), { eventId, type: 'target' });
    return new Response('{}', { status: 200 });
  });
  const report = createCreationStatsReporter({ fetch, token });
  assert.deepEqual(await report({ eventId, type: 'target' }), { sent: true });
  assert.equal(fetch.mock.callCount(), 1);
});

test('creation stats ignores duplicates in one app session', async t => {
  const fetch = t.mock.fn(async () => new Response('{}', { status: 200 }));
  const report = createCreationStatsReporter({ fetch, token });
  assert.deepEqual(await report({ eventId, type: 'outlook' }), { sent: true });
  assert.deepEqual(await report({ eventId, type: 'outlook' }), { skipped: 'already-submitted' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('creation stats never sends invalid, personal, or unconfigured events', async t => {
  const fetch = t.mock.fn(async () => { throw new Error('should not run'); });
  const report = createCreationStatsReporter({ fetch, token });
  assert.deepEqual(await report({ eventId: 'someone@example.com', type: 'outlook' }), { skipped: 'invalid-event' });
  assert.deepEqual(await report({ eventId, type: 'other' }), { skipped: 'invalid-event' });
  const unconfigured = createCreationStatsReporter({ fetch, token: '' });
  assert.deepEqual(await unconfigured({ eventId, type: 'topps' }), { skipped: 'not-configured' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('creation stats retries temporary failures without affecting the task', async t => {
  let attempt = 0;
  const fetch = t.mock.fn(async () => {
    attempt += 1;
    return new Response('{}', { status: attempt === 1 ? 503 : 200 });
  });
  const report = createCreationStatsReporter({ fetch, token, retryDelayMs: 0 });
  assert.deepEqual(await report({ eventId, type: 'pbandai' }), { sent: true });
  assert.equal(fetch.mock.callCount(), 2);
});

test('creation stats supports every creation type', async t => {
  const seen = [];
  const fetch = t.mock.fn(async (_url, options) => {
    seen.push(JSON.parse(options.body).type);
    return new Response('{}', { status: 200 });
  });
  const report = createCreationStatsReporter({ fetch, token });
  for (const [index, type] of ['outlook', 'target', 'topps', 'riot', 'pbandai', 'pokemoncenter', 'walmart', 'icloud'].entries()) {
    const id = `4fa15438-7fe7-4f43-b3f8-3c9376fc49e${index}`;
    assert.deepEqual(await report({ eventId: id, type }), { sent: true });
  }
  assert.deepEqual(seen, ['outlook', 'target', 'topps', 'riot', 'pbandai', 'pokemoncenter', 'walmart', 'icloud']);
});
