import assert from 'node:assert/strict';
import test from 'node:test';
import type { Profile } from '../src/types';
import { generateQuickJig, generateQuickRandom, parseQuickEmails } from '../src/utils/quickGeneration';
import { captureCoreIdentity } from '../src/utils/profileIdentity';
import { generationAddressKey } from '../src/utils/jigEngine';
import { AddressCapacityError } from '../src/utils/propertyAddress';
import { completionReasons } from '../src/utils/profileWorkflow';

const base: Profile = {
  id: 'primary', profileName: 'Primary', groupId: 'home', onlyOneCheckout: true, email: 'owner@example.com',
  shippingFirstName: 'Daniel', shippingLastName: 'Hatab', shippingName: 'Daniel Hatab', shippingPhone: '2125550123',
  shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 2B', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US',
  shippingAddressType: 'apartment', billingSameAsShipping: true, cardId: 'saved-card', encryptedCardNumber: 'encrypted',
  createdAt: 'original', updatedAt: 'original'
};

test('quick random previews the exact count with independent identities, unique addresses, and no saved payment', () => {
  const existing = structuredClone(base);
  const rows = generateQuickRandom(50, 'home', [existing]);
  assert.equal(rows.length, 50);
  assert.equal(new Set(rows.map(p => p.id)).size, 50);
  assert.equal(new Set(rows.map(generationAddressKey)).size, 50);
  for (const p of rows) {
    assert.equal(p.groupId, 'home');
    assert.equal(p.generationTier, 'fallback_overflow');
    assert.equal(p.fallbackPermitted, true);
    assert.deepEqual(p.unverifiedFields, ['email', 'phone', 'address']);
    assert.equal(p.coreIdentity?.billingName, p.shippingName);
    assert.equal(p.coreIdentity?.email, p.email);
    assert.equal(p.cardId, undefined);
    assert.equal(p.encryptedCardNumber, undefined);
    assert.deepEqual(completionReasons(p), []);
  }
  assert.deepEqual(existing, base);
});

test('quick jig pairs supplied mailboxes to smart address variations and preserves the payer and actual unit', () => {
  const source = { ...base, coreIdentity: captureCoreIdentity(base) };
  const copy = structuredClone(source);
  const emails = Array.from({length: 5}, (_, i) => `person${i}@example.com`);
  const rows = generateQuickJig(source, emails, 5);
  assert.deepEqual(rows.map(p => p.email), emails);
  assert.equal(new Set(rows.map(generationAddressKey)).size, rows.length);
  for (const p of rows) {
    assert.equal(p.generationTier, 'base_jig');
    assert.equal(p.coreIdentity?.billingName, 'Daniel Hatab');
    assert.equal(p.coreIdentity?.phone, base.shippingPhone);
    assert.equal(p.coreIdentity?.email, p.email);
    assert.equal(p.shippingZip, '01234');
    assert.match(p.shippingAddress1 + p.shippingAddress2, /2B/i);
    assert.equal(p.encryptedCardNumber, undefined);
    assert.equal(p.cardId, undefined);
    assert.deepEqual(completionReasons(p), []);
  }
  assert.deepEqual(source, copy);
});

test('quick jig shares finite component formatting, and Advanced cannot fabricate extra capacity', () => {
 const house={...base,shippingAddress2:'',shippingAddressType:'house' as const};
 const emails=(n:number)=>Array.from({length:n},(_,i)=>'person'+i+'@example.com');
 assert.throws(()=>generateQuickJig(house,emails(20),20),(e:unknown)=>e instanceof AddressCapacityError && e.available===2);
 const rows=generateQuickJig(house,emails(2),2);assert.equal(rows.length,2);
 assert.ok(rows.every(p=>p.status==='complete' && p.shippingAddress2==='' && !p.syntheticAddressDescriptor));
 assert.throws(()=>generateQuickJig(house,emails(20),20,[],{allowAdvanced:true}),/exhausted/);
 assert.throws(()=>generateQuickJig({...house,groupId:'elsewhere'},emails(1),1,rows),(e:unknown)=>e instanceof AddressCapacityError && e.available===0);
});

test('quick generation rejects bad counts, missing destinations, invalid or duplicate mailboxes, and incomplete base details', () => {
  for (const count of [0, -1, 1.5, 51, 1001, NaN]) assert.throws(() => generateQuickRandom(count, 'home'), /count/);
  assert.throws(() => generateQuickRandom(1, ''), /group/);
  assert.throws(() => generateQuickJig(base, [], 1), /one per profile/);
  assert.throws(() => generateQuickJig(base, ['bad'], 1), /invalid email/);
  assert.throws(() => generateQuickJig(base, ['same@example.com', 'SAME@example.com'], 2), /different email/);
  assert.throws(() => generateQuickJig({...base, shippingPhone: ''}, ['one@example.com'], 1), /phone/);
  assert.throws(() => generateQuickJig({...base, shippingAddress2: ''}, ['one@example.com'], 1), /apartment identifier/);
  assert.deepEqual(parseQuickEmails('one@example.com\r\ntwo@example.com, three@example.com;\n'), ['one@example.com', 'two@example.com', 'three@example.com']);
});
