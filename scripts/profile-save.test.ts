import { confirmManualAddressCorrection } from '../src/utils/manualAddressCorrection';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference, Profile } from '../src/types';
import { captureCoreIdentity, paymentFields, preserveCoreIdentity } from '../src/utils/profileIdentity';
import { reviewExport } from '../src/utils/transferReview';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const card: CardReference = { id: 'card', nickname: 'Reference', cardholderName: 'Jane Payer', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: 'original' };
function profile(origin: 'unified' | 'legacy' | 'imported', id = 'profile'): Profile {
  const p: Profile = {
    id, profileName: id, groupId: 'home', onlyOneCheckout: true, email: `${id}@example.invalid`,
    shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '8452341111',
    shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US',
    billingSameAsShipping: false, billingFirstName: 'Jane', billingLastName: 'Payer', billingName: 'Jane Payer', billingPhone: '8459999999',
    billingAddress1: '500 Billing Road', billingAddress2: '', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
    cardId: card.id, cardNickname: card.nickname, cardType: card.brand, nameOnCard: card.cardholderName, cardNumberLast4: card.last4, expirationMonth: card.expirationMonth, expirationYear: card.expirationYear,
    createdAt: 'original', updatedAt: 'original', status: 'complete', uniqueFields: [],
    ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {})
  };
  return origin === 'imported' ? p : preserveCoreIdentity(p);
}
const setup = (profiles: Profile[]) => store.setState({ profiles, cards: [card], groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }], preview: null, history: [], selectedProfileIds: [] });
const librarySnapshot = () => JSON.stringify({ profiles: store.getState().profiles, cards: store.getState().cards, groups: store.getState().groups, history: store.getState().history });

for (const origin of ['unified', 'legacy', 'imported'] as const) {
  test(`Complete edits reject shipping, billing and payment errors atomically (${origin})`, () => {
    const original = profile(origin);
    for (const changes of [{ shippingCity: '' }, { billingName: 'Invalid 123' }, { cardNickname: 'Mismatched reference' }]) {
      setup([original]);
      const before = librarySnapshot();
      assert.equal(typeof store.getState().updateProfile(original.id, changes), 'string');
      assert.equal(librarySnapshot(), before);
    }
  });

  test(`explicit Incomplete saves retain values and promote only by validated request (${origin})`, () => {
    const original = profile(origin);
    setup([original]);
    assert.equal(store.getState().updateProfile(original.id, { shippingCity: '', billingName: 'Invalid 123', status: 'incomplete' }), undefined);
    let saved = store.getState().profiles[0];
    assert.equal(saved.id, original.id); assert.equal(saved.groupId, original.groupId);
    assert.equal(saved.shippingCity, ''); assert.equal(saved.billingName, 'Invalid 123');
    assert.equal(saved.status, 'incomplete');
    assert.ok(saved.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
    assert.ok(saved.incompleteReasons!.some(reason => /billing/i.test(reason)));
    for (const key of paymentFields) assert.equal(saved[key], original[key]);
    assert.equal(reviewExport([saved]).profiles.length, 0);
    assert.equal(store.getState().updateProfile(saved.id, { shippingCity: 'Albany', billingName: 'Jane Payer' }), undefined);
    saved = store.getState().profiles[0];
    assert.equal(saved.status, 'incomplete', 'Correcting fields must not silently promote unfinished work');
    assert.match(store.getState().updateProfile(saved.id, { status: 'complete' })!, /review/i);
    const reviewed = confirmManualAddressCorrection(saved, saved);
    assert.equal(store.getState().updateProfile(saved.id, { ...reviewed, status: 'complete' }), undefined);
    assert.equal(store.getState().profiles[0].status, 'complete');
    assert.deepEqual(store.getState().profiles[0].incompleteReasons, []);
  });

  test(`Preview validates legacy metadata and saves unfinished values without repairs (${origin})`, () => {
    const original = profile(origin);
    setup([original]);
    const invalid = { ...original, shippingCity: '', addressJigMode: 'standard' as const, addressJigPropertyType: 'apartment' as const, addressJigUnitId: '200' };
    store.getState().stagePreview([invalid], 'home', 'edit', false);
    const before = librarySnapshot();
    assert.equal(typeof store.getState().commitPreview([invalid], 'home'), 'string');
    assert.equal(librarySnapshot(), before);
    assert.equal(store.getState().commitPreview([{ ...invalid, status: 'incomplete' }], 'home'), undefined);
    const saved = store.getState().profiles[0];
    assert.equal(saved.shippingCity, ''); assert.equal(saved.shippingAddress2, 'Apt 100');
    assert.equal(saved.addressJigUnitId, '200'); assert.equal(saved.status, 'incomplete');
    assert.ok(saved.incompleteReasons!.some(reason => /identifier 200/.test(reason)));
    assert.ok(saved.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
  });

  test(`waiting profiles retain unrelated errors and never pass Complete validation (${origin})`, () => {
    for (const resource of ['email', 'card'] as const) {
      const original = profile(origin);
      original.status = 'incomplete'; original.waitingFor = [resource];
      if (resource === 'email') {
        original.email = '';
        if (original.coreIdentity) original.coreIdentity.email = '';
      } else {
        for (const key of paymentFields) original[key] = undefined;
        if (original.coreIdentity) original.coreIdentity.payment = {};
      }
      setup([original]);
      assert.equal(store.getState().updateProfile(original.id, { shippingCity: '', billingAddress1: '', status: 'incomplete' }), undefined);
      const saved = store.getState().profiles[0];
      assert.ok(saved.incompleteReasons!.some(reason => /Waiting/.test(reason)));
      assert.ok(saved.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
      assert.ok(saved.incompleteReasons!.some(reason => /Billing street address/.test(reason)));
      const before = librarySnapshot();
      assert.equal(typeof store.getState().updateProfile(saved.id, { status: 'complete' }), 'string');
      assert.equal(librarySnapshot(), before);
    }
  });

  test(`bulk edits validate every target before any write (${origin})`, () => {
    const first = profile(origin, 'first'), second = profile(origin, 'second');
    setup([first, second]);
    const before = librarySnapshot();
    assert.equal(typeof store.getState().bulkUpdateProfiles([first.id, second.id], (_p, i) => ({ shippingCity: i ? '' : 'Boston' })), 'string');
    assert.equal(librarySnapshot(), before);
    assert.equal(store.getState().bulkUpdateProfiles([first.id, second.id], (_p, i) => ({ shippingCity: i ? '' : 'Boston', status: 'incomplete' })), undefined);
    assert.deepEqual(store.getState().profiles.map(p => p.shippingCity), ['Boston', '']);
    assert.ok(store.getState().profiles.every(p => p.status === 'incomplete'));
    assert.ok(store.getState().profiles[1].incompleteReasons!.some(reason => /Shipping city/.test(reason)));
  });
}

test('save validation preserves valid Complete records and detects a supplied snapshot mismatch', () => {
  const original = profile('unified'); setup([original]);
  assert.equal(store.getState().updateProfile(original.id, confirmManualAddressCorrection(original, { ...original, shippingCity: 'Boston' })), undefined);
  assert.equal(store.getState().profiles[0].status, 'complete');
  const before = librarySnapshot();
  const changed = { ...store.getState().profiles[0], coreIdentity: { ...captureCoreIdentity(original), payment: { ...captureCoreIdentity(original).payment, cardNickname: 'Different snapshot' } } };
  assert.equal(typeof store.getState().updateProfile(original.id, changed), 'string');
  assert.equal(librarySnapshot(), before);
});

test('failed bulk preparation and deleted selections cannot make partial writes', () => {
  const original = profile('unified'); setup([original]);
  const before = librarySnapshot();
  assert.equal(typeof store.getState().bulkUpdateProfiles([original.id, 'deleted'], { shippingCity: 'Boston' }), 'string');
  assert.equal(librarySnapshot(), before);
  assert.equal(typeof store.getState().bulkUpdateProfiles([original.id], p => { p.shippingCity = 'Mutated'; throw new Error('Preparation failed'); }), 'string');
  assert.equal(librarySnapshot(), before);
});

test('shipping-only edits never repair an existing payment snapshot mismatch', () => {
  const original = profile('legacy');
  original.coreIdentity!.payment.cardNickname = 'Different snapshot';
  setup([original]);
  const before = librarySnapshot();
  assert.equal(typeof store.getState().updateProfile(original.id, { shippingCity: 'Boston' }), 'string');
  assert.equal(librarySnapshot(), before);
  assert.equal(store.getState().updateProfile(original.id, { shippingCity: 'Boston', status: 'incomplete' }), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.cardNickname, original.cardNickname);
  assert.deepEqual(saved.coreIdentity!.payment, original.coreIdentity!.payment);
  assert.ok(saved.incompleteReasons!.some(reason => /Payment tokens/.test(reason)));
});

test('add/import paths retain unfinished records and reject explicitly invalid completion atomically', () => {
  setup([]);
  const partial = { ...profile('imported'), status: 'incomplete' as const, shippingCity: '', billingAddress1: '' };
  const added = store.getState().addProfile(partial);
  assert.equal(added.status, 'incomplete');
  assert.ok(added.incompleteReasons!.some(reason => /Shipping city/.test(reason)));
  const before = librarySnapshot();
  assert.throws(() => store.getState().addProfile({ ...partial, status: 'complete' }));
  assert.equal(librarySnapshot(), before);
  assert.equal(typeof store.getState().bulkAddProfiles([profile('imported', 'valid'), { ...partial, status: 'complete' }]), 'string');
  assert.equal(librarySnapshot(), before);
  assert.equal(store.getState().bulkAddProfiles([{ ...partial, status: undefined }]), undefined);
  assert.equal(store.getState().profiles[0].status, 'incomplete');
  assert.equal(store.getState().profiles[0].shippingCity, '');
});
