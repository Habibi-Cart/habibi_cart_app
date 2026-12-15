import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearEmailFailure,
  emailFailureCount,
  emailFailureHistoryStorageKey,
  emptyEmailFailureHistory,
  isEmailParkedForBatches,
  maxEmailFailuresBeforeParking,
  normalizeFailureEmail,
  readEmailFailureHistory,
  recordEmailFailure,
  type FailureHistoryStorage
} from '../src/utils/emailFailureHistory';

class MemoryStorage implements FailureHistoryStorage {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

test('an address starts unparked and parks only after the cumulative threshold', () => {
  const storage = new MemoryStorage();
  assert.equal(emailFailureCount('buyer.one@example.test', storage), 0);
  assert.equal(isEmailParkedForBatches('buyer.one@example.test', storage), false);

  for (let i = 1; i < maxEmailFailuresBeforeParking; i++) {
    assert.equal(recordEmailFailure('buyer.one@example.test', 'auth_denied', storage), i);
    assert.equal(isEmailParkedForBatches('buyer.one@example.test', storage), false);
  }
  assert.equal(recordEmailFailure('buyer.one@example.test', 'auth_denied', storage), maxEmailFailuresBeforeParking);
  assert.equal(isEmailParkedForBatches('buyer.one@example.test', storage), true);
});

test('addresses are matched case- and whitespace-insensitively', () => {
  const storage = new MemoryStorage();
  recordEmailFailure('  Buyer.One@Example.Test  ', 'proxy', storage);
  recordEmailFailure('buyer.one@example.test', 'proxy', storage);
  assert.equal(emailFailureCount('BUYER.ONE@EXAMPLE.TEST', storage), 2);
  assert.equal(normalizeFailureEmail('  A@B.com '), 'a@b.com');
  assert.equal(normalizeFailureEmail(null), '');
});

test('a successful creation clears the record so the address runs again', () => {
  const storage = new MemoryStorage();
  for (let i = 0; i < maxEmailFailuresBeforeParking; i++) recordEmailFailure('dead@outlook.com', 'auth_denied', storage);
  assert.equal(isEmailParkedForBatches('dead@outlook.com', storage), true);
  clearEmailFailure('DEAD@outlook.com', storage);
  assert.equal(emailFailureCount('dead@outlook.com', storage), 0);
  assert.equal(isEmailParkedForBatches('dead@outlook.com', storage), false);
});

test('parking is per address, not global', () => {
  const storage = new MemoryStorage();
  for (let i = 0; i < maxEmailFailuresBeforeParking; i++) recordEmailFailure('dead@outlook.com', 'auth_denied', storage);
  assert.equal(isEmailParkedForBatches('dead@outlook.com', storage), true);
  assert.equal(isEmailParkedForBatches('fresh@outlook.com', storage), false);
});

test('a missing, corrupt or foreign payload degrades to an empty history', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(readEmailFailureHistory(storage), emptyEmailFailureHistory());
  storage.setItem(emailFailureHistoryStorageKey, 'not json{');
  assert.deepEqual(readEmailFailureHistory(storage), emptyEmailFailureHistory());
  storage.setItem(emailFailureHistoryStorageKey, JSON.stringify({ version: 1, entries: 'nope' }));
  assert.deepEqual(readEmailFailureHistory(storage), emptyEmailFailureHistory());
  assert.equal(emailFailureCount('x@outlook.com', storage), 0);
});

test('records older than 30 days expire instead of blacklisting forever', () => {
  const storage = new MemoryStorage();
  storage.setItem(
    emailFailureHistoryStorageKey,
    JSON.stringify({
      version: 1,
      entries: {
        'stale@outlook.com': { count: 9, lastAt: Date.now() - 31 * 24 * 60 * 60 * 1000 },
        'recent@outlook.com': { count: 9, lastAt: Date.now() - 60 * 60 * 1000 }
      }
    })
  );
  assert.equal(emailFailureCount('stale@outlook.com', storage), 0);
  assert.equal(isEmailParkedForBatches('recent@outlook.com', storage), true);
});

test('the history never grows without bound', () => {
  const storage = new MemoryStorage();
  const entries: Record<string, { count: number; lastAt: number }> = {};
  for (let i = 0; i < 700; i++) entries[`user${i}@outlook.com`] = { count: 1, lastAt: Date.now() - i };
  storage.setItem(emailFailureHistoryStorageKey, JSON.stringify({ version: 1, entries }));
  assert.equal(Object.keys(readEmailFailureHistory(storage).entries).length, 500);
});

test('per-retailer scope isolates parked addresses across providers', () => {
  const storage = new MemoryStorage();
  recordEmailFailure('shared@outlook.com', 'auth_denied', storage, 'target');
  assert.equal(isEmailParkedForBatches('shared@outlook.com', storage, 'target'), true);
  assert.equal(isEmailParkedForBatches('shared@outlook.com', storage, 'walmart'), false);
  assert.equal(isEmailParkedForBatches('shared@outlook.com', storage, 'outlook'), false);
  clearEmailFailure('shared@outlook.com', storage, 'target');
  assert.equal(isEmailParkedForBatches('shared@outlook.com', storage, 'target'), false);
});
