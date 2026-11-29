const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isValidCardNumber, encryptCardNumber, decryptCardNumber, matchCardNumbers } = require('../desktop/card-vault.cjs');
const crypto = require('node:crypto');
const key = crypto.randomBytes(32);
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: value => { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key, iv); const encrypted = Buffer.concat([cipher.update(value), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), encrypted]); },
  decryptString: value => { const cipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0,12)); cipher.setAuthTag(value.subarray(12,28)); return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString(); }
};
test('accepts valid standard lengths and rejects incomplete or invalid card numbers', () => {
  assert.equal(isValidCardNumber('4111111111111111'), true);
  assert.equal(isValidCardNumber('378282246310005'), true);
  for (const input of ['1234', '4111111111111112', '0'.repeat(16), '4111 1111 1111 1111', null]) assert.equal(isValidCardNumber(input), false);
});
test('round trips encrypted numbers without storing plaintext and fails closed without encryption', () => {
  const number = '4111111111111111'; const encrypted = encryptCardNumber(storage, number);
  assert.ok(!encrypted.includes(number)); assert.equal(decryptCardNumber(storage, encrypted), number);
  assert.throws(() => encryptCardNumber({ isEncryptionAvailable: () => false }, number), /unavailable/);
  assert.throws(() => decryptCardNumber(storage, 'invalid-data'), /invalid/);
  assert.throws(() => encryptCardNumber(storage, '4111111111111112'), /valid/);
});

test('round trips encrypted CVVs, keeps leading zeros, and rejects malformed codes', () => {
  const { encryptCardCvv, decryptCardCvv } = require('../desktop/card-vault.cjs');
  for (const cvv of ['007', '0123', '999']) {
    const encrypted = encryptCardCvv(storage, cvv);
    assert.ok(!encrypted.includes(cvv)); assert.equal(decryptCardCvv(storage, encrypted), cvv);
  }
  for (const cvv of ['12', '12345', '', 'abc', null]) assert.throws(() => encryptCardCvv(storage, cvv), /3 or 4 digits/);
  assert.throws(() => encryptCardCvv({ isEncryptionAvailable: () => false }, '123'), /unavailable/);
  assert.throws(() => decryptCardCvv(storage, 'invalid-data'), /invalid/);
  assert.throws(() => decryptCardCvv(storage, encryptCardNumber(storage, '4111111111111111')), /invalid/);
});

test('compares encrypted numbers by full identity and returns only comparison statuses', () => {
  const first = '4111111111111111';
  const second = Array.from({ length: 10 }, (_, digit) => `4000000000${digit}81111`).find(isValidCardNumber);
  assert.ok(second && first !== second && first.slice(-4) === second.slice(-4));
  const number = encryptCardNumber(storage, first);
  const candidates = [encryptCardNumber(storage, first), encryptCardNumber(storage, second), 'invalid-data'];
  assert.notEqual(candidates[0], number);
  assert.deepEqual(matchCardNumbers(storage, { number, candidates }), ['same', 'different', 'unavailable']);
  assert.deepEqual(matchCardNumbers(storage, { number: 'invalid-data', candidates }), Array(3).fill('unavailable'));
  assert.throws(() => matchCardNumbers(storage, { number, candidates: Array(129).fill(candidates[0]) }), /Invalid card comparison/);
});
