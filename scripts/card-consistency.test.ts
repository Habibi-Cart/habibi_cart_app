import { confirmManualAddressCorrection } from '../src/utils/manualAddressCorrection';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference, Profile } from '../src/types';
import { bindPaymentCard } from '../src/utils/profileIdentity';
import { exportProfilesWithCards } from '../src/utils/cardCsv';
import { reviewExport } from '../src/utils/transferReview';
import { prepareProfileSave } from '../src/utils/profileWorkflow';
import { DEFAULT_TEMPLATE } from '../src/data/templates';
import { cardFingerprint, captureCardReview, linkedCardIssues } from '../src/utils/cardConsistency';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
import { buildCardFromForm, cardExpiryWarning, emptyCardForm, expiryYearOptions, findDuplicateVaultCard, isCardExpired, isValidCardNumber } from '../src/utils/cardForm';
import { validateProfile } from '../src/utils/validator';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const card: CardReference = { id: 'card-a', nickname: 'Synthetic reference', brand: 'Visa', cardholderName: 'Jane Payer', last4: '4242', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: 'opaque-number-token-a', encryptedCardCvv: 'opaque-code-token-a', createdAt: 'original', billing: { phone: '8459999999', address1: '500 Billing Road', address2: 'Suite 007', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } };
function profile(origin: 'unified' | 'legacy' | 'imported', id = 'profile'): Profile {
  const p: Profile = { id, profileName: id, groupId: 'home', onlyOneCheckout: true, email: `${id}@example.invalid`, shippingName: 'John Smith', shippingFirstName: 'John', shippingLastName: 'Smith', shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US', billingSameAsShipping: false, billingName: 'Jane Payer', billingFirstName: 'Jane', billingLastName: 'Payer', billingPhone: '8459999999', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US', status: 'complete', uniqueFields: [], ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {}), createdAt: 'original', updatedAt: 'original' };
  return origin === 'imported' ? { ...p, ...bindPaymentCard(p, card, false).coreIdentity!.payment } : bindPaymentCard(p, card, false);
}
const setup = (profiles: Profile[] = [], cards: CardReference[] = [structuredClone(card)]) => store.setState({ profiles, cards, preview: null, history: [], groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: 'original' }] });
const snapshot = () => JSON.stringify({ profiles: store.getState().profiles, cards: store.getState().cards, history: store.getState().history });
const noUnlock = { encryptCardNumber: async () => ({ value: '' }), encryptCardCvv: async () => ({ value: '' }), decryptCardNumber: async () => { throw new Error('Unexpected unlock'); }, decryptCardCvv: async () => { throw new Error('Unexpected unlock'); } };
const paymentTemplate = { ...DEFAULT_TEMPLATE, columns: ['Card Type', 'Expiration Month'], mappings: { 'Card Type': 'cardType', 'Expiration Month': 'expirationMonth' } };

for (const origin of ['unified', 'legacy', 'imported'] as const) test(`Preview detects card edits made after review and commits only after refresh (${origin})`, () => {
  for (const change of [{ expirationMonth: '08' }, { encryptedCardNumber: 'opaque-number-token-b' }, { encryptedCardCvv: 'opaque-code-token-b' }, { nickname: 'Changed reference' }]) {
    setup();
    store.getState().stagePreview([profile(origin)], 'home', 'new', false);
    const original = store.getState().preview!.profiles[0];
    store.getState().updateCard(card.id, change);
    const before = snapshot();
    const failure = store.getState().commitPreview([original], 'home');
    assert.match(failure || '', /card.*changed|card.*review/i);
    assert.equal(snapshot(), before);
    const refreshed = bindPaymentCard(original, store.getState().cards[0]);
    assert.equal(store.getState().commitPreview([refreshed], 'home'), undefined);
    assert.equal(store.getState().profiles[0].cardId, card.id);
  }
});

test('Card Vault edits keep their existing profile synchronization but cannot silently approve export', async () => {
  setup([profile('unified')]);
  store.getState().updateCard(card.id, { expirationMonth: '08' });
  const p = store.getState().profiles[0];
  assert.equal(p.expirationMonth, '08', 'Existing Card Vault synchronization remains intact');
  assert.equal(p.status, 'incomplete', 'Changed, unreviewed payment data cannot remain Complete');
  assert.equal(reviewExport([p], true, store.getState().cards).profiles.length, 0);
  const before = snapshot();
  await assert.rejects(exportProfilesWithCards([p], paymentTemplate, store.getState().cards, noUnlock), /card.*changed|card.*review/i);
  assert.equal(snapshot(), before);
  const incomplete = prepareProfileSave({ ...p, status: 'incomplete' }, store.getState().cards);
  assert.deepEqual(incomplete.errors, []);
  assert.ok(incomplete.profile.incompleteReasons!.some(reason => /card.*changed|card.*review/i.test(reason)));
  assert.ok(prepareProfileSave({ ...incomplete.profile, status: 'complete' }, store.getState().cards).errors.length);
});

test('deleted and dangling card links block export, including an automatically unbound saved profile', async () => {
  setup([profile('unified')]);
  store.getState().deleteCard(card.id);
  const unbound = store.getState().profiles[0];
  assert.equal(unbound.cardId, undefined);
  assert.equal(reviewExport([unbound], true, []).profiles.length, 0);
  await assert.rejects(exportProfilesWithCards([unbound], paymentTemplate, [], noUnlock), /card|payment.*review/i);
  const missing = profile('legacy');
  await assert.rejects(exportProfilesWithCards([missing], paymentTemplate, [], noUnlock), /card.*removed|card.*missing|card.*review/i);
  assert.deepEqual(prepareProfileSave({ ...missing, status: 'incomplete' }, []).errors, []);
});

test('legacy ambiguity is reported while complete matching legacy snapshots remain usable', async () => {
  const complete = { ...profile('imported'), coreIdentity: undefined };
  await assert.doesNotReject(exportProfilesWithCards([complete], paymentTemplate, [card], noUnlock));
  const partial = { ...complete, expirationYear: undefined, encryptedCardNumber: undefined };
  await assert.rejects(exportProfilesWithCards([partial], paymentTemplate, [card], noUnlock), /review|incomplete|ambiguous/i);
  assert.equal(reviewExport([partial], true, [card]).profiles.length, 0);
  assert.deepEqual(prepareProfileSave({ ...partial, status: 'incomplete' }, [card]).errors, []);
});

test('refreshing an edited profile after a Card Vault edit does not discard unrelated concurrent source edits', () => {
  setup([profile('unified')]);
  store.getState().stagePreview(store.getState().profiles, 'home', 'edit', false);
  const draft = store.getState().preview!.profiles[0];
  store.getState().updateCard(card.id, { expirationMonth: '08' });
  const refreshed = confirmManualAddressCorrection(draft, bindPaymentCard({ ...draft, shippingCity: 'Boston' }, store.getState().cards[0]));
  assert.equal(store.getState().commitPreview([refreshed], 'home'), undefined);
  assert.equal(store.getState().profiles[0].shippingCity, 'Boston');
  setup([profile('unified')]);
  store.getState().stagePreview(store.getState().profiles, 'home', 'edit', false);
  const stale = store.getState().preview!.profiles[0];
  store.setState({ profiles: [{ ...store.getState().profiles[0], password: 'unrelated-source-edit' }] });
  store.getState().updateCard(card.id, { expirationMonth: '08' });
  const failure = store.getState().commitPreview([bindPaymentCard(stale, store.getState().cards[0])], 'home');
  assert.match(failure || '', /source profile changed/i);
});

test('fingerprints cover relevant changes, exclude incidental notes, and persist no additional credentials', () => {
  const original = cardFingerprint(card);
  assert.match(original, /^[a-f0-9]{64}$/);
  assert.equal(cardFingerprint({ ...structuredClone(card), notes: 'A note', createdAt: 'another timestamp' }), original);
  for (const change of [{ id: 'another' }, { nickname: 'Another label' }, { brand: 'Mastercard' as const }, { cardholderName: 'Different Payer' }, { last4: '0042' }, { expirationMonth: '08' }, { expirationYear: '2031' }, { encryptedCardNumber: 'different-opaque-token' }, { encryptedCardCvv: 'different-opaque-code-token' }, { billingAddressRef: 'another-address' }, { isTest: true }, { billing: { ...card.billing!, city: 'Another City' } }]) assert.notEqual(cardFingerprint({ ...card, ...change }), original);
  const serialized = JSON.stringify(captureCardReview(card.id, card));
  for (const value of [card.encryptedCardNumber!, card.encryptedCardCvv!, card.cardholderName, card.billing!.address1]) assert.equal(serialized.includes(value), false);
  setup([profile('unified')]);
  const backup = JSON.parse(store.getState().exportAllDataJson());
  assert.deepEqual(parseLibraryBackup(JSON.stringify(backup)).profiles[0].cardReview, store.getState().profiles[0].cardReview);
  backup.profiles[0].cardReview.fingerprint = 'not-a-fingerprint';
  assert.throws(() => parseLibraryBackup(JSON.stringify(backup)), /invalid card review metadata/);
});

test('stale Preview can be explicitly kept Incomplete without substituting payment values or bypassing export', async () => {
  setup();
  store.getState().stagePreview([profile('unified')], 'home', 'new', false);
  const draft = store.getState().preview!.profiles[0];
  store.getState().updateCard(card.id, { expirationMonth: '08' });
  assert.equal(store.getState().commitPreview([{ ...draft, status: 'incomplete' }], 'home'), undefined);
  const saved = store.getState().profiles[0];
  assert.equal(saved.expirationMonth, '12'); assert.equal(saved.status, 'incomplete');
  assert.deepEqual(saved.cardReview, draft.cardReview);
  assert.ok(saved.incompleteReasons!.some(reason => /card.*changed/i.test(reason)));
  assert.equal(typeof store.getState().updateProfile(saved.id, { status: 'complete' }), 'string');
  await assert.rejects(exportProfilesWithCards([saved], paymentTemplate, store.getState().cards, noUnlock), /card.*changed/i);
  assert.equal(store.getState().updateProfile(saved.id, { ...bindPaymentCard(saved, store.getState().cards[0]), status: 'complete' }), undefined);
  await assert.doesNotReject(exportProfilesWithCards(store.getState().profiles, paymentTemplate, store.getState().cards, noUnlock));
});

test('changing the selected card, edits to other cards, and explicit No card keep their existing meaning', () => {
  const other = { ...card, id: 'card-b', nickname: 'Other reference' };
  setup([], [card, other]);
  store.getState().stagePreview([profile('unified')], 'home', 'new', false);
  const first = store.getState().preview!.profiles[0];
  const selected = bindPaymentCard(first, other);
  store.getState().updateCard(other.id, { expirationMonth: '08' });
  assert.match(store.getState().commitPreview([selected], 'home') || '', /card.*changed/i);
  assert.equal(store.getState().commitPreview([bindPaymentCard(selected)], 'home'), undefined);
  assert.equal(store.getState().profiles[0].cardId, undefined); assert.equal(store.getState().profiles[0].cardReview, undefined);
  setup([], [card, other]);
  store.getState().stagePreview([profile('unified')], 'home', 'new', false);
  const unaffected = store.getState().preview!.profiles[0];
  store.getState().updateCard(other.id, { expirationMonth: '08' });
  store.getState().updateCard(card.id, { notes: 'Only a note changed' });
  assert.equal(store.getState().commitPreview([unaffected], 'home'), undefined);
});

test('existing manual assignment and rotation still select the same cards without modifying vault data', () => {
  const other = { ...card, id: 'card-b', nickname: 'Other reference' };
  const profiles = ['first', 'second', 'third'].map(id => profile('unified', id));
  setup(profiles, [card, other]);
  const before = JSON.stringify(store.getState().cards);
  store.getState().assignCardsSequentially([card.id, other.id], profiles.map(p => p.id));
  assert.deepEqual(store.getState().profiles.map(p => p.cardId), [card.id, other.id, card.id]);
  assert.ok(store.getState().profiles.every(p => !linkedCardIssues(p, store.getState().cards).length));
  store.getState().assignCardToProfiles(other.id, profiles.map(p => p.id));
  assert.ok(store.getState().profiles.every(p => p.cardId === other.id && !linkedCardIssues(p, store.getState().cards).length));
  assert.equal(JSON.stringify(store.getState().cards), before);
});

test('batch export reports all affected profiles before attempting any unlock', async () => {
  const first = profile('unified', 'first'), second = { ...profile('legacy', 'second'), cardId: 'missing', cardReview: undefined };
  const changed = { ...card, expirationMonth: '08' };
  let unlocks = 0;
  const bridge = { ...noUnlock, decryptCardNumber: async () => { unlocks++; return { value: '' }; } };
  await assert.rejects(exportProfilesWithCards([first, second], DEFAULT_TEMPLATE, [changed], bridge), error => /first/.test((error as Error).message) && /second/.test((error as Error).message));
  assert.equal(unlocks, 0);
});

test('card changes during asynchronous export cancel the output before it can be returned', async () => {
  let vault = [card];
  const p = profile('unified');
  const bridge = { ...noUnlock, decryptCardNumber: async () => { vault = [{ ...card, expirationMonth: '08' }]; return { value: '4111111111111111' }; } };
  const template = { ...DEFAULT_TEMPLATE, columns: ['Card Number'], mappings: { 'Card Number': 'cardNumber' } };
  await assert.rejects(exportProfilesWithCards([p], template, vault, bridge, [], { readVault: () => vault }), /card changed during export/);
});

test('group quick export reports affected profiles instead of silently exporting a partial batch', async () => {
  const { exportGroupProfiles } = await import('../src/components/groups/groupActions');
  const other = { ...card, id: 'card-b' };
  setup([profile('unified'), bindPaymentCard(profile('unified', 'unaffected'), other)], [card, other]);
  store.getState().updateCard(card.id, { expirationMonth: '08' });
  await exportGroupProfiles('home');
  assert.match(store.getState().toastMessage || '', /profile.*card.*changed.*No profiles exported/is);
});

test('legacy commit callers cannot omit the staged fingerprint to bypass a changed card', () => {
  setup();
  store.getState().stagePreview([profile('imported')], 'home', 'new', false);
  const legacy = { ...store.getState().preview!.profiles[0] }; delete legacy.cardReview;
  store.getState().updateCard(card.id, { billing: { ...card.billing!, city: 'Changed City' } });
  const before = snapshot();
  assert.match(store.getState().commitPreview([legacy], 'home') || '', /card.*changed/i);
  assert.equal(snapshot(), before);
});

test('deleteCard records snapshot history so undo restores both card and linked profiles', () => {
  setup([profile('unified')]);
  const beforeCards = structuredClone(store.getState().cards);
  const beforeProfiles = structuredClone(store.getState().profiles);
  store.getState().deleteCard(card.id);
  assert.equal(store.getState().cards.length, 0);
  assert.equal(store.getState().profiles[0].cardId, undefined);
  assert.equal(store.getState().profiles[0].status, 'incomplete');
  store.getState().undo();
  assert.deepEqual(store.getState().cards, beforeCards);
  assert.deepEqual(store.getState().profiles, beforeProfiles);
});

test('cardForm validates Luhn, preserves untouched encrypted tokens on edit, detects duplicates, and tracks expiry', async () => {
  assert.equal(isValidCardNumber('4111 1111 1111 1111'), true);
  assert.equal(isValidCardNumber('4111 1111 1111 1112'), false);
  assert.equal(isValidCardNumber('0000000000000000'), false);
  await assert.rejects(
    buildCardFromForm({ ...emptyCardForm(), nickname: 'Bad Luhn', cardNumber: '4111 1111 1111 1112' }),
    /valid full card number/i
  );

  // Keeping cardNumber/cvv blank on edit preserves original ciphertext tokens and fingerprint.
  const baseCard: CardReference = {
    ...card,
    billing: { ...card.billing!, address1: '500 Billing Rd', address2: 'Ste 007', phone: '(845) 999-9999' }
  };
  const preserved = await buildCardFromForm(
    {
      ...emptyCardForm(),
      nickname: baseCard.nickname,
      cardholderName: baseCard.cardholderName,
      brand: baseCard.brand,
      cardNumber: '',
      cvv: '',
      expirationMonth: baseCard.expirationMonth,
      expirationYear: baseCard.expirationYear,
      notes: 'Updated note only',
      addBilling: true,
      billing: { ...baseCard.billing!, address2: baseCard.billing!.address2 || '', phone: baseCard.billing!.phone || '', addressType: 'auto' }
    },
    baseCard
  );
  assert.equal(preserved.encryptedCardNumber, baseCard.encryptedCardNumber);
  assert.equal(preserved.encryptedCardCvv, baseCard.encryptedCardCvv);
  assert.equal(cardFingerprint({ ...baseCard, ...preserved }), cardFingerprint(baseCard));

  // Dynamic expiry years include current year and preserve older/expired years when editing.
  const fixedNow = new Date(2026, 5, 15);
  const years = expiryYearOptions('2023', fixedNow, 15);
  assert.equal(years[0], '2023');
  assert.ok(years.includes('2026'));
  assert.ok(years.includes('2040'));
  assert.equal(isCardExpired('05', '2026', fixedNow), true);
  assert.equal(isCardExpired('06', '2026', fixedNow), false);
  assert.equal(isCardExpired('01', '24', fixedNow), true);
  assert.match(cardExpiryWarning('05', '2026', fixedNow) || '', /Card expired \(05\/2026\)/);

  // Duplicate detection uses encrypted PAN comparison when available and falls back to metadata otherwise.
  const exactDup = await findDuplicateVaultCard(
    { last4: '4242', brand: 'Visa', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: 'enc-new' },
    [card],
    undefined,
    async () => ({ value: ['same'] })
  );
  assert.equal(exactDup?.exact, true);
  assert.equal(exactDup?.card.id, card.id);
  const distinctPan = await findDuplicateVaultCard(
    { last4: '4242', brand: 'Visa', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: 'enc-other' },
    [card],
    undefined,
    async () => ({ value: ['different'] })
  );
  assert.equal(distinctPan, null);
  const refDup = await findDuplicateVaultCard(
    { last4: '4242', brand: 'Visa', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: undefined },
    [card],
    undefined,
    undefined
  );
  assert.equal(refDup?.exact, false);
  assert.equal(refDup?.card.id, card.id);

  // Validation and export review warn about expired cards without blocking completion or export.
  const expiredCard: CardReference = { ...card, id: 'card-exp', expirationMonth: '01', expirationYear: '2020' };
  const expiredProfile = bindPaymentCard(profile('unified', 'p-exp'), expiredCard, false);
  const validation = validateProfile(expiredProfile, [], [expiredCard]);
  assert.equal(validation.status, 'warning');
  assert.ok(validation.issues.some(i => i.field === 'expirationYear' && i.severity === 'warning' && /Card expired/.test(i.message)));
  const reviewed = reviewExport([expiredProfile], false, [expiredCard]);
  assert.equal(reviewed.profiles.length, 1);
  assert.equal(reviewed.warnings.length, 1);
  assert.match(reviewed.warnings[0].reasons[0], /Card expired \(01\/2020\)/);
});
