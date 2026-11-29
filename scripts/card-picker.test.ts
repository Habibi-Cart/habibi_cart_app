import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference } from '../src/types';
import { cardMatchesSearch, filterPickerCards } from '../src/utils/cardPicker';

const cards: CardReference[] = [
  { id: 'one', nickname: 'VCC 10', brand: 'Visa', cardholderName: 'Jane Payer', last4: '1234', expirationMonth: '12', expirationYear: '2030', createdAt: '' },
  { id: 'two', nickname: 'Travel', brand: 'Mastercard', cardholderName: 'Sam Example', last4: '5678', expirationMonth: '12', expirationYear: '2030', createdAt: '' },
];

test('card search matches names, cardholders, brands, last four and multiple words', () => {
  for (const query of ['vcc 10', ' JANE ', 'visa', '1234', 'payer 1234']) assert.equal(cardMatchesSearch(cards[0], query), true);
  assert.equal(cardMatchesSearch(cards[0], 'Jane 5678'), false);
  assert.equal(cardMatchesSearch(cards[0], ''), true);
});

test('usage filtering keeps vault order and never changes cards', () => {
  const snapshot = structuredClone(cards), used = new Set(['one']);
  assert.deepEqual(filterPickerCards(cards, { query: '', usage: 'unused' }, used).map(c => c.id), ['two']);
  assert.deepEqual(filterPickerCards(cards, { query: 'Jane', usage: 'used' }, used).map(c => c.id), ['one']);
  assert.deepEqual(filterPickerCards(cards, { query: 'missing', usage: 'all' }, used), []);
  assert.deepEqual(filterPickerCards(cards, { query: '', usage: 'all' }, used).map(c => c.id), ['one', 'two']);
  assert.deepEqual(cards, snapshot);
});
