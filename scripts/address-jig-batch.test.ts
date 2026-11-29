import test from 'node:test';
import assert from 'node:assert/strict';
import { addressJigErrors, planSavedAddressJigs, shareOut, shortageOutcome, type AddressJigSettings } from '../src/utils/addressJigBatch';
import { createAddressJigConfiguration, generateConfiguredProfiles, configurationErrors } from '../src/utils/profileCreation';
import { completionReasons, draftCommitErrors, draftCommitWarnings, fillWaitingProfiles, waitingNeeds } from '../src/utils/profileWorkflow';
import { shippingVariantKey } from '../src/utils/propertyAddress';
import type { CardReference, Group, Profile, SavedAddress } from '../src/types';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore } = await import('../src/store/useProfileStore');

const group: Group = { id: 'home', name: 'Home', color: '#6366f1', createdAt: '' };
const address = (n: number, extra: Partial<SavedAddress> = {}): SavedAddress => ({ id: `a${n}`, label: `${n} Main St`, firstName: '', lastName: '', phone: '', address1: `${n} Main St`, address2: 'Building B Floor A Room C Department 2 Apartment 320', city: 'Albany', state: 'NY', zip: '12207', country: 'US', ...extra });
const card = (n: number): CardReference => ({ id: `c${n}`, nickname: `Card ${n}`, cardholderName: 'Jane Payer', brand: 'Visa', last4: String(4000 + n), expirationMonth: '12', expirationYear: '2030', createdAt: '', billing: { address1: '500 Broadway', city: 'New York', state: 'NY', zip: '10012', country: 'US', phone: '(212) 555-0100' } });
const settings = (addresses: SavedAddress[], perAddress: number, extra: Partial<AddressJigSettings> = {}): AddressJigSettings => ({ addresses, perAddress, allowAdvanced: false, names: 'same', phone: 'keep', seed: 7, ...extra });

/** A wizard configuration for saved-address jigs, as the wizard would build it. */
function jigConfig(s: AddressJigSettings, existing: Profile[] = []) {
  const base = createAddressJigConfiguration('home', s.seed);
  return { ...base, addressJigs: s, quantity: planSavedAddressJigs(s, existing).total };
}

test('saved addresses are jigged address by address, handed out round-robin, and never share a jig', () => {
  const twin = address(9, { id: 'twin', label: 'Same street again' });
  const plan = planSavedAddressJigs(settings([address(1), address(2), address(9), twin, address(3, { zip: 'bad' })], 3), []);
  assert.deepEqual(plan.addresses.map(a => a.planned), [3, 3, 3, 3, 0]);
  assert.match(plan.addresses[4].problems.join(' '), /ZIP/);
  assert.equal(plan.total, 12); assert.equal(plan.requested, 15);
  assert.deepEqual(plan.rows.slice(0, 4).map(r => [r.addressIndex, r.jigIndex, r.spreadRank]), [[0, 0, 0], [0, 1, 4], [0, 2, 8], [1, 0, 1]]);
  const keys = plan.rows.map(r => shippingVariantKey({ shippingAddress1: r.jig.address1, shippingAddress2: r.jig.address2, shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US' }));
  assert.equal(new Set(keys).size, keys.length);
  assert.match(addressJigErrors(settings([address(3, { zip: 'bad' })], 3), planSavedAddressJigs(settings([address(3, { zip: 'bad' })], 3), [])).join(' '), /deselect it/);
  assert.deepEqual(addressJigErrors(settings([], 3), plan), ['Select at least one saved address.']);
});

test('sharing out: one each while they last, then repeat or leave the rest waiting', () => {
  assert.deepEqual([0, 1, 2, 3].map(r => shareOut(['x', 'y'], r, 'wait')), ['x', 'y', undefined, undefined]);
  assert.deepEqual([0, 1, 2, 3].map(r => shareOut(['x', 'y'], r, 'rotate')), ['x', 'y', 'x', 'y']);
  assert.deepEqual(shortageOutcome(150, 50, 40, { emails: 'wait', cards: 'wait' }), { complete: 40, waiting: 110 });
  assert.deepEqual(shortageOutcome(150, 50, 40, { emails: 'rotate', cards: 'wait' }), { complete: 40, waiting: 110 });
  assert.deepEqual(shortageOutcome(150, 50, 40, { emails: 'rotate', cards: 'rotate' }), { complete: 150, waiting: 0 });
  assert.deepEqual(shortageOutcome(150, null, null, { emails: 'wait', cards: 'wait' }), { complete: 150, waiting: 0 });
});

test('too few emails and cards: the first jig of each address is completed first, the rest wait as Incomplete', () => {
  const john = address(1, { firstName: 'John', lastName: 'Smith', phone: '5185550143' });
  const s = settings([john, address(2)], 3);
  const config = { ...jigConfig(s), email: { mode: 'saved' as const, listId: 'l', text: 'one@example.com\ntwo@example.com' }, payment: { mode: 'saved' as const, cardIds: ['c1'], purpose: 'real' as const, authorized: true }, billing: { ...createAddressJigConfiguration('home', 1).billing, mode: 'card' as const } };
  assert.deepEqual(configurationErrors(config, [group], [card(1)], []), []);
  const rows = generateConfiguredProfiles(config, [group], [card(1)], []);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map(p => p.sourceAddressId), ['a1', 'a1', 'a1', 'a2', 'a2', 'a2']);
  assert.deepEqual(rows.map(p => p.email), ['one@example.com', '', '', 'two@example.com', '', '']);
  assert.deepEqual(rows.map(p => !!p.cardId), [true, false, false, false, false, false]);
  assert.deepEqual(rows.map(p => p.status), ['complete', 'incomplete', 'incomplete', 'incomplete', 'incomplete', 'incomplete']);
  assert.deepEqual(rows[3].waitingFor, ['card']);
  assert.match(rows[3].incompleteReasons!.join(' '), /^Waiting for a card/);
  assert.match(completionReasons(rows[1]).join(' '), /Waiting for a card.*Waiting for an email/);
  assert.ok(!completionReasons(rows[1]).includes('Email address is missing.'));
  // Same saved name on every jig, the saved phone kept; an address without them gets one of each for all its jigs.
  assert.deepEqual(rows.slice(0, 3).map(p => p.shippingName), ['John Smith', 'John Smith', 'John Smith']);
  assert.ok(rows.slice(0, 3).every(p => p.shippingPhone === '(518) 555-0143' && !p.unverifiedFields?.includes('phone')));
  assert.equal(new Set(rows.slice(3).map(p => p.shippingName)).size, 1);
  assert.equal(new Set(rows.slice(3).map(p => p.shippingPhone)).size, 1);
  assert.ok(rows.slice(3).every(p => p.unverifiedFields?.includes('phone')));
  // Every jig is a different address; waiting rows can be saved; shared names per address are not flagged.
  assert.equal(new Set(rows.map(p => `${p.shippingAddress1}|${p.shippingAddress2}`)).size, 6);
  assert.deepEqual(draftCommitErrors(rows, [], 'home', [card(1)]), []);
  assert.ok(!Object.values(draftCommitWarnings(rows, [], 'home')).flat().some(w => /Full name repeated/.test(w)));

  // Rotating instead gives every profile an email and a card.
  const rotated = generateConfiguredProfiles({ ...config, shortage: { emails: 'rotate', cards: 'rotate' } }, [group], [card(1)], []);
  assert.ok(rotated.every(p => p.email && p.cardId && p.status === 'complete'));

  // Jigged names keep the saved name on the first jig only.
  const jigged = generateConfiguredProfiles({ ...config, addressJigs: { ...s, names: 'jig' } }, [group], [card(1)], []);
  assert.equal(jigged[0].shippingName, 'John Smith');
  assert.notEqual(jigged[1].shippingName, 'John Smith');
  // Only the first name varies, so every jig is still addressed to the household.
  assert.ok(jigged.slice(0, 3).every(p => p.shippingLastName === 'Smith'));
});

test('waiting profiles are filled later, completing as many as possible', () => {
  const s = settings([address(1, { firstName: 'Ann', lastName: 'Lee' }), address(2, { firstName: 'Bo', lastName: 'Ray' })], 2);
  const config = { ...jigConfig(s), email: { mode: 'paste' as const, text: 'a@example.com' }, payment: { mode: 'saved' as const, cardIds: ['c1'], purpose: 'real' as const, authorized: true }, billing: { ...createAddressJigConfiguration('home', 1).billing, mode: 'card' as const } };
  const saved = generateConfiguredProfiles(config, [group], [card(1)], []).map(p => ({ ...p, groupId: 'home' }));
  assert.equal(saved.filter(p => p.status === 'complete').length, 1);
  const filled = fillWaitingProfiles(saved, 'home', [{ email: 'b@example.com', password: 'pb' }, { email: 'c@example.com' }], [card(2), card(3)]);
  assert.equal(filled.emailsUsed, 2); assert.equal(filled.cardsUsed, 2);
  assert.equal(filled.completed, 2); assert.equal(filled.stillWaiting, 1);
  const done = filled.profiles.filter(p => p.status === 'complete');
  assert.ok(done.every(p => p.email && p.cardId && !p.waitingFor?.length && p.billingAddress1 === '500 Broadway' && p.coreIdentity?.email === p.email));
  assert.equal(filled.profiles.find(p => p.email === 'b@example.com')?.password, 'pb');
  const left = saved.map(p => filled.profiles.find(f => f.id === p.id) ?? p).filter(p => waitingNeeds(p).email || waitingNeeds(p).card);
  // Three waited for both; two got an email and a card each, so the third still needs both.
  assert.equal(left.length, 1);
  assert.deepEqual(left[0].waitingFor, ['email', 'card']);
});

test('batches over 50 work for saved addresses, with names drawn in chunks', () => {
  const many = Array.from({ length: 40 }, (_, i) => address(i + 1));
  const s = settings(many, 3, { names: 'generate' });
  const config = jigConfig(s);
  assert.equal(config.quantity, 120);
  const rows = generateConfiguredProfiles(config, [group], [], []);
  assert.equal(rows.length, 120);
  assert.equal(new Set(rows.map(p => p.id)).size, 120);
  assert.equal(new Set(rows.map(p => p.profileName)).size, 120);
  assert.equal(new Set(rows.map(p => p.shippingName.toLowerCase())).size, 120);
  assert.match(configurationErrors({ ...config, quantity: 251 }, [group], [], [], 0).join(' '), /up to 250/);
});

test('the review accepts large saved-address batches and removes a group made for a cancelled preview', () => {
  useProfileStore.setState({ profiles: [], groups: [group], cards: [], preview: null, history: [] });
  const fresh = useProfileStore.getState().addGroup('Fresh', '#fff');
  const rows = generateConfiguredProfiles(jigConfig(settings(Array.from({ length: 30 }, (_, i) => address(i + 1)), 2)), [group], [], []);
  useProfileStore.getState().stagePreview(rows, fresh.id, 'new', false, rows.length, fresh.id);
  assert.equal(useProfileStore.getState().preview?.profiles.length, 60);
  useProfileStore.getState().setPreview(null);
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), ['home']);
});

test('a waiting profile becomes ready however it gets its email or card, and only real waiting is excused', () => {
  const s = settings([address(1, { firstName: 'Ann', lastName: 'Lee' })], 2);
  const config = { ...jigConfig(s), email: { mode: 'paste' as const, text: 'a@example.com' }, payment: { mode: 'saved' as const, cardIds: ['c1'], purpose: 'real' as const, authorized: true }, billing: { ...createAddressJigConfiguration('home', 1).billing, mode: 'card' as const } };
  const rows = generateConfiguredProfiles(config, [group], [card(1)], []).map(p => ({ ...p, groupId: 'home' }));
  const waiting = rows.find(p => p.status === 'incomplete')!;
  assert.deepEqual(waiting.waitingFor, ['email', 'card']);
  useProfileStore.setState({ profiles: rows, groups: [group], cards: [card(1), card(2)], history: [] });
  // Assign Card fills the card; the profile still waits for its email.
  useProfileStore.getState().assignCardToProfiles('c2', [waiting.id]);
  let saved = useProfileStore.getState().profiles.find(p => p.id === waiting.id)!;
  assert.deepEqual([saved.status, saved.waitingFor], ['incomplete', ['email']]);
  assert.match(saved.incompleteReasons!.join(' '), /^Waiting for an email/);
  // Ordinary edits retain Incomplete until completion is explicitly requested.
  useProfileStore.getState().updateProfile(waiting.id, { email: 'b@example.com' });
  assert.equal(useProfileStore.getState().profiles.find(p => p.id === waiting.id)!.status, 'incomplete');
  useProfileStore.getState().updateProfile(waiting.id, { status: 'complete' });
  saved = useProfileStore.getState().profiles.find(p => p.id === waiting.id)!;
  assert.deepEqual([saved.status, saved.waitingFor, saved.incompleteReasons], ['complete', [], []]);
  // A row that is no longer waiting but has another problem is not excused when saving.
  const broken = { ...rows[0], waitingFor: ['email' as const], shippingZip: 'bad' };
  assert.match(draftCommitErrors([broken], [], 'home', [card(1)]).join(' '), /ZIP/);
});

test('a group made for a batch is removed when everything is saved to another group', () => {
  useProfileStore.setState({ profiles: [], groups: [group], cards: [], preview: null, history: [] });
  const made = useProfileStore.getState().addGroup('Made for batch', '#fff');
  const rows = generateConfiguredProfiles(jigConfig(settings([address(1)], 1)), [group], [], []);
  useProfileStore.getState().stagePreview(rows, made.id, 'new', false, rows.length, made.id);
  const staged = useProfileStore.getState().preview!.profiles.map(p => ({ ...p, groupId: 'home' }));
  assert.equal(useProfileStore.getState().commitPreview(staged, 'home'), undefined);
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), ['home']);
  assert.equal(useProfileStore.getState().profiles.length, 1);
});

test('every naming and shortage combination generates and saves, leaving only the short profiles waiting', () => {
  const addresses = [address(1, { firstName: 'Ann', lastName: 'Lee', phone: '5185550101' }), address(2), address(3, { address2: 'Apt 2B' })];
  const allCards = [card(1), card(2), card(3), card(4), card(5)];
  const emails = (n: number) => Array.from({ length: n }, (_, i) => `e${i}@example.com${i % 2 ? ':pw' : ''}`).join('\n');
  const billing = { ...createAddressJigConfiguration('home', 1).billing, mode: 'card' as const };
  for (const naming of ['group', 'email', 'fullName', 'custom'] as const)
    for (const [emailCount, cardCount] of [[2, 5], [5, 2], [9, 9]])
      for (const emailChoice of ['wait', 'rotate'] as const)
        for (const cardChoice of ['wait', 'rotate'] as const) {
          const label = `${naming} naming, ${emailCount} emails/${cardCount} cards, ${emailChoice}/${cardChoice}`;
          const config = { ...jigConfig(settings(addresses, 3)), naming: { mode: naming, text: naming === 'custom' ? 'Drop' : '' }, email: { mode: 'paste' as const, text: emails(emailCount) },
            payment: { mode: 'saved' as const, cardIds: allCards.slice(0, cardCount).map(c => c.id), purpose: 'real' as const, authorized: true }, billing, shortage: { emails: emailChoice, cards: cardChoice } };
          const rows = generateConfiguredProfiles(config, [group], allCards, []);
          assert.equal(rows.length, 9, label);
          assert.ok(rows.every(p => p.profileName.trim()), `${label}: blank profile name`);
          assert.equal(new Set(rows.map(p => p.profileName.toLowerCase())).size, 9, `${label}: repeated profile name`);
          assert.deepEqual(draftCommitErrors(rows, [], 'home', allCards), [], label);
          for (const p of rows) assert.equal(p.status === 'complete', !!p.email && !!p.cardId, `${label}: ${p.profileName}`);
          // Save the way the review does: rows with problems go in as Incomplete.
          useProfileStore.setState({ profiles: [], groups: [group], cards: allCards, preview: null, history: [] });
          useProfileStore.getState().stagePreview(rows, 'home', 'new', false, rows.length);
          const staged = useProfileStore.getState().preview!.profiles.map(p => { const reasons = completionReasons(p); return reasons.length ? { ...p, status: 'incomplete' as const, incompleteReasons: reasons } : p; });
          assert.equal(useProfileStore.getState().commitPreview(staged, 'home'), undefined, `${label}: save`);
        }
});

test('cards without saved billing can use the shipping address: the original address, under the cardholder', () => {
  const noBilling = (n: number): CardReference => ({ ...card(n), cardholderName: 'Jamie Tester', billing: undefined });
  const cards = [card(1), noBilling(2)];
  const addresses = [address(1, { firstName: 'Ann', lastName: 'Lee', phone: '5185550101' }), address(2, { firstName: 'Bo', lastName: 'Ray', phone: '5185550102' })];
  const base = { ...jigConfig(settings(addresses, 2)), email: { mode: 'paste' as const, text: 'a@x.com\nb@x.com\nc@x.com\nd@x.com' }, payment: { mode: 'saved' as const, cardIds: ['c1', 'c2'], purpose: 'real' as const, authorized: true }, shortage: { emails: 'wait' as const, cards: 'rotate' as const } };
  const cardBilling = { ...createAddressJigConfiguration('home', 1).billing, mode: 'card' as const };
  // Without the option, a card without billing still has to be fixed first.
  assert.match(configurationErrors({ ...base, billing: cardBilling }, [group], cards, [], 5).join(' '), /"Card 2" has no saved billing.*use the shipping address/);
  for (const billing of [{ ...cardBilling, shippingFallback: true }, { ...cardBilling, mode: 'shipping' as const }]) {
    const label = billing.mode === 'shipping' ? 'shipping for every card' : 'card billing, shipping fallback';
    assert.deepEqual(configurationErrors({ ...base, billing }, [group], cards, [], 5), [], label);
    const rows = generateConfiguredProfiles({ ...base, billing }, [group], cards, []);
    assert.ok(rows.every(p => p.status === 'complete'), label);
    assert.deepEqual(draftCommitErrors(rows, [], 'home', cards), [], label);
    for (const p of rows) {
      const fromShipping = billing.mode === 'shipping' || p.cardId === 'c2';
      const saved = addresses.find(a => a.id === p.sourceAddressId)!;
      // The billing is the saved address, never the jigged one, and the payer is the cardholder.
      assert.equal(p.billingAddress1, fromShipping ? saved.address1 : '500 Broadway', label);
      assert.equal(p.billingName, p.nameOnCard, label);
      if (fromShipping) assert.notEqual(`${p.shippingAddress1}|${p.shippingAddress2}`, `${saved.address1}|`, `${label}: shipping should be jigged`);
    }
  }
  // Fill waiting profiles: a card without billing uses the shipping address only when asked.
  const waiting = generateConfiguredProfiles({ ...base, billing: cardBilling, payment: { ...base.payment, cardIds: ['c1'] }, shortage: { emails: 'wait', cards: 'wait' } }, [group], cards, []).map(p => ({ ...p, groupId: 'home' }));
  const plain = fillWaitingProfiles(waiting, 'home', [], [noBilling(2)]);
  assert.equal(plain.completed, 0);
  const viaShipping = fillWaitingProfiles(waiting, 'home', [], [noBilling(2)], { shippingBilling: true });
  assert.equal(viaShipping.completed, 1);
  assert.equal(viaShipping.profiles[0].billingName, 'Jamie Tester');
});
