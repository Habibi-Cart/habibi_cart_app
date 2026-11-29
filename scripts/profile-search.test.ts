import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { benchmarkProfiles } from './performance-fixture.mjs';
import { profileMatchesSearch } from '../src/utils/profileSearch';
import { isIncompleteProfile, profileNeedsAddressReview } from '../src/utils/profileReadiness';
import { preserveAddressReview, confirmManualAddressCorrection, cancelAddressCorrection } from '../src/utils/manualAddressCorrection';
import { reviewExport } from '../src/utils/transferReview';

const fixture = (): Profile => ({ ...benchmarkProfiles(1)[0], shippingAddress1: '61 Example Street', shippingAddress2: 'Level A', shippingAddressType: 'house', addressJigUnitId: undefined, baseAddress: { address1: '61 Example Street', address2: 'Level A' } } as Profile);

test('street searches find every matching address, independently of profile names and emails', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ ...fixture(), id: `p-${i}`, profileName: `Person ${i}`, email: `person${i}@example.invalid`, shippingAddress1: i < 10 ? '61 Example Street' : '900 Fixture Road' }));
  assert.equal(rows.filter(p => profileMatchesSearch(p, '61', 'shipping')).length, 10);
  assert.equal(rows.filter(p => profileMatchesSearch(p, '61 example st', 'shipping')).length, 10);
  assert.equal(rows.filter(p => profileMatchesSearch(p, 'person61', 'email')).length, 1);
  assert.equal(profileMatchesSearch(rows[61], '61', 'shipping'), false);
});

test('field selection, combined terms, accents and card references use only readable profile fields', () => {
  const p = { ...fixture(), shippingFirstName: 'José', shippingName: 'José Example', cardNickname: 'VCC Twenty', cardNumberLast4: '4242', encryptedCardNumber: 'fictional-encrypted-token' };
  const original = structuredClone(p);
  assert.equal(profileMatchesSearch(p, ' JOSE example ', 'name'), true);
  assert.equal(profileMatchesSearch(p, '61 example', 'all'), true);
  assert.equal(profileMatchesSearch(p, '61', 'email'), false);
  assert.equal(profileMatchesSearch(p, '500 billing', 'billing'), true);
  assert.equal(profileMatchesSearch(p, 'twenty 4242', 'card'), true);
  assert.equal(profileMatchesSearch(p, 'fictional-encrypted-token'), false);
  assert.equal(profileMatchesSearch(p, ''), true); assert.deepEqual(p, original);
});

test('pending address review never appears Active even if an older record says Complete', () => {
  const before = fixture(), pending = { ...preserveAddressReview(before, { ...before, shippingAddress2: '' }), status: 'complete' as const };
  const original = structuredClone(pending);
  assert.equal(profileNeedsAddressReview(pending), true); assert.equal(isIncompleteProfile(pending), true);
  assert.equal(reviewExport([pending], true).profiles.length, 0);
  for (const resolved of [confirmManualAddressCorrection(pending, pending), cancelAddressCorrection(pending, pending)]) {
    assert.equal(profileNeedsAddressReview(resolved), false); assert.equal(isIncompleteProfile(resolved), false);
  }
  assert.deepEqual(pending, original, 'View readiness must not approve or edit a saved address.');
});
