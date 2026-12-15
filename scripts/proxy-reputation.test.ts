import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearProxyDenial,
  isProxyDeniedToday,
  normalizeProxyKey,
  proxyReputationStorageKey,
  readProxyReputation,
  recentlyDeniedProxies,
  recordProxyDenial,
  type ReputationStorage
} from '../src/utils/proxyReputation';

class MemoryStorage implements ReputationStorage {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const line = '198.51.100.37:31035:user:pass';

test('an exit that refused an account is remembered and de-prioritised', () => {
  const storage = new MemoryStorage();
  assert.equal(isProxyDeniedToday(line, storage), false);

  assert.equal(recordProxyDenial(line, storage), 1);
  assert.equal(isProxyDeniedToday(line, storage), true);
  assert.deepEqual(recentlyDeniedProxies(storage), [line]);

  // A second denial is cumulative, and the line is still listed only once.
  assert.equal(recordProxyDenial(line, storage), 2);
  assert.deepEqual(recentlyDeniedProxies(storage), [line]);
});

test('denied exits are returned oldest first so the newest is de-prioritised hardest', () => {
  const storage = new MemoryStorage();
  const older = '203.0.113.189:8022:user:pass';
  storage.setItem(
    proxyReputationStorageKey,
    JSON.stringify({
      version: 1,
      entries: {
        [older]: { deniedAt: Date.now() - 60 * 60 * 1000, count: 1 },
        [line]: { deniedAt: Date.now() - 5 * 60 * 1000, count: 1 }
      }
    })
  );
  assert.deepEqual(recentlyDeniedProxies(storage), [older, line]);
});

test('denials expire and never grow without bound', () => {
  const storage = new MemoryStorage();
  storage.setItem(
    proxyReputationStorageKey,
    JSON.stringify({
      version: 1,
      entries: {
        'stale:1:u:p': { deniedAt: Date.now() - 13 * 60 * 60 * 1000, count: 4 },
        [line]: { deniedAt: Date.now() - 60 * 1000, count: 1 }
      }
    })
  );
  assert.deepEqual(recentlyDeniedProxies(storage), [line]);
  assert.equal(isProxyDeniedToday('stale:1:u:p', storage), false);

  const entries: Record<string, { deniedAt: number; count: number }> = {};
  for (let index = 0; index < 700; index++) {
    entries[`10.0.${Math.floor(index / 250)}.${index % 250}:8000:u:p`] = { deniedAt: Date.now() - index, count: 1 };
  }
  storage.setItem(proxyReputationStorageKey, JSON.stringify({ version: 1, entries }));
  assert.equal(Object.keys(readProxyReputation(storage).entries).length, 500);
});

test('a successful exit can be cleared and bad payloads degrade to empty', () => {
  const storage = new MemoryStorage();
  recordProxyDenial(line, storage);
  clearProxyDenial(line, storage);
  assert.equal(isProxyDeniedToday(line, storage), false);

  storage.setItem(proxyReputationStorageKey, 'not json{');
  assert.deepEqual(readProxyReputation(storage), { version: 1, entries: {} });
  storage.setItem(proxyReputationStorageKey, JSON.stringify({ version: 1, entries: 'nope' }));
  assert.deepEqual(readProxyReputation(storage), { version: 1, entries: {} });

  assert.equal(normalizeProxyKey('  ' + line + '  '), line);
  assert.equal(normalizeProxyKey(null), '');
  assert.equal(recordProxyDenial('', storage), 0);
});

test('per-retailer scope keeps denied exit proxies isolated between retailers', () => {
  const storage = new MemoryStorage();
  const second = '203.0.113.44:9001:user:pass';
  recordProxyDenial(line, storage, 'target');
  recordProxyDenial(second, storage, 'walmart');
  assert.equal(isProxyDeniedToday(line, storage, 'target'), true);
  assert.equal(isProxyDeniedToday(line, storage, 'walmart'), false);
  assert.deepEqual(recentlyDeniedProxies(storage, Date.now(), 'target'), [line]);
  assert.deepEqual(recentlyDeniedProxies(storage, Date.now(), 'walmart'), [second]);
  clearProxyDenial(line, storage, 'target');
  assert.equal(isProxyDeniedToday(line, storage, 'target'), false);
  assert.equal(isProxyDeniedToday(second, storage, 'walmart'), true);
});
