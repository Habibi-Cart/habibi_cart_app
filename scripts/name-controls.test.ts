import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyBulkEditForm, planBulkEdit } from '../src/utils/bulkEdit';
import { emptyNameControls, applyNameControls, nameControlErrors } from '../src/utils/nameControls';
import { generateNames, firstNameCandidates, surnameCandidates } from '../src/data/nameVariations';
import { mergeProfileUpdates } from '../src/utils/profileUpdates';
import { validateProfile } from '../src/utils/validator';
import type { CardReference, Profile } from '../src/types';
import { createProfileConfiguration, generateConfiguredProfiles, createAddressJigConfiguration, withWizardNameControls, configurationErrors, creationNameSummary } from '../src/utils/profileCreation';
import { planSavedAddressJigs } from '../src/utils/addressJigBatch';
import { seededRandom } from '../src/utils/generationInputs';
import { bindPaymentCard, paymentFields } from '../src/utils/profileIdentity';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore');
const group = { id: 'home', name: 'Home', color: '#fff', createdAt: '' };
const card: CardReference = { id: 'card', nickname: 'Reference', cardholderName: 'Jane Doe', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: '' };
const profile = (origin: string): Profile => ({ id: origin, profileName: origin, groupId: origin, onlyOneCheckout: true, email: 'john@example.invalid', shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '8451111111', shippingAddress1: '123 Main Street', shippingAddress2: '', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', billingSameAsShipping: true, billingName: 'Jane Doe', billingFirstName: 'Jane', billingLastName: 'Doe', billingPhone: '8459999999', billingAddress1: 'Stored billing address', nameOnCard: 'Jane Doe', cardId: 'saved', cardNumberLast4: '4242', createdAt: 'original', updatedAt: 'original', ...(origin === 'unified' ? { creationFlow: 'unified' } : {}) });
for (const origin of ['unified', 'legacy', 'imported']) for (const component of ['firstName', 'lastName', 'both'] as const) test(`independent ${component} edit preserves every unrelated field (${origin})`, () => {
  const p = profile(origin), form = emptyBulkEditForm();
  form.names = emptyNameControls();
  if (component !== 'lastName') form.names.firstName = { mode: 'set', value: 'Michael', list: '' };
  if (component !== 'firstName') form.names.lastName = { mode: 'set', value: 'Johnson', list: '' };
  const result = planBulkEdit(form, [], [p], [p]).updates.get(p.id)!;
  assert.equal(result.shippingFirstName, component === 'lastName' ? 'John' : 'Michael');
  assert.equal(result.shippingLastName, component === 'firstName' ? 'Smith' : 'Johnson');
  const expected = { ...p, shippingFirstName: result.shippingFirstName, shippingLastName: result.shippingLastName, shippingName: `${result.shippingFirstName} ${result.shippingLastName}` };
  assert.deepEqual(result, expected);
  assert.deepEqual(mergeProfileUpdates(p, result), expected, 'shared full-profile save preserves raw billing and payment');
});
test('Keep/Keep is a literal no-op; lists follow supplied target order across groups', () => {
  const rows = [profile('legacy'), profile('unified')];
  assert.deepEqual([...planBulkEdit(emptyBulkEditForm(), [], rows, rows).updates.values()], rows);
  const form = emptyBulkEditForm(); form.names = emptyNameControls();
  form.names.firstName = { mode: 'list', value: '', list: 'Michael\nAlex\nUnused' };
  const output = [...planBulkEdit(form, [], rows, rows).updates.values()];
  assert.deepEqual(output.map(p => [p.id, p.groupId, p.shippingName]), [['legacy', 'legacy', 'Michael Smith'], ['unified', 'unified', 'Alex Smith']]);
});
test('list shortage never wraps; empty and invalid entries retain their positions and report errors', () => {
  const c = emptyNameControls(); c.firstName = { mode: 'list', value: '', list: 'Michael' };
  assert.throws(() => applyNameControls([{ firstName: 'A', lastName: 'B' }, { firstName: 'C', lastName: 'D' }], c), /never repeated/);
  c.firstName.list = 'Michael\n\n123';
  assert.equal(nameControlErrors(c, 3).length, 2);
  assert.deepEqual(applyNameControls(Array.from({ length: 3 }, () => ({ firstName: 'Old', lastName: 'Kept' })), c).map(p => p.firstName), ['Michael', '', '123']);
});
test('creation controls override components while Keep retains the existing generator', () => {
  const base = { mode: 'random' as const, gender: 'mixed' as const, firstName: '', lastName: '', sameInitial: false };
  const names = generateNames(base, 2, () => .5), components = emptyNameControls();
  components.firstName = { mode: 'list', value: '', list: 'Michael\nAlex' };
  const result = generateNames({ ...base, components }, 2, () => .5);
  assert.deepEqual(result.map(p => p.firstName), ['Michael', 'Alex']);
  assert.deepEqual(result.map(p => p.lastName), names.map(p => p.lastName));
  components.lastName = { mode: 'set', value: 'Johnson', list: '' };
  assert.deepEqual(generateNames({ ...base, components }, 2, () => .5), [{ firstName: 'Michael', lastName: 'Johnson' }, { firstName: 'Alex', lastName: 'Johnson' }]);
});
test('Smart controls need a reference only for generated components; supplied names do not need references', () => {
  const components = emptyNameControls();
  components.firstName = { mode: 'set', value: 'Michael', list: '' };
  components.lastName = { mode: 'list', value: '', list: 'Smith\nJohnson' };
  assert.deepEqual(generateNames({ mode: 'smart', gender: 'mixed', firstName: '', lastName: '', sameInitial: false, components }, 2), [{ firstName: 'Michael', lastName: 'Smith' }, { firstName: 'Michael', lastName: 'Johnson' }]);
});
test('independent controls reject combined name tools rather than modifying a kept component', () => {
  const form = emptyBulkEditForm(); form.names.firstName = { mode: 'set', value: 'Michael', list: '' };
  for (const tool of ['name', 'normalize'] as const) assert.throws(() => planBulkEdit(form, [tool], [profile('legacy')], []), /Keep remains unchanged/);
});
test('required shipping components use name validation regardless of a combined display name', () => {
  for (const value of ['', '123', '<bad>']) assert.ok(validateProfile({ ...profile('legacy'), shippingFirstName: value }).issues.some(i => i.field === 'shippingFirstName' && i.severity === 'error'));
  for (const value of ['Élodie', "O’Neil", 'Anne-Marie']) assert.ok(!validateProfile({ ...profile('legacy'), shippingFirstName: value }).issues.some(i => i.field === 'shippingFirstName'));
});

test('creation applies names before payment binding and never regenerates explicit components', () => {
  const config = { ...createProfileConfiguration('home'), quantity: 2 };
  config.names.components = emptyNameControls();
  config.names.components.firstName = { mode: 'list', value: '', list: 'Michael\nAlex' };
  config.names.components.lastName = { mode: 'set', value: 'Johnson', list: '' };
  config.payment = { ...config.payment, mode: 'saved', cardIds: [card.id] };
  const rows = generateConfiguredProfiles(config, [group], [card], [], seededRandom(14));
  assert.deepEqual(rows.map(p => p.shippingName), ['Michael Johnson', 'Alex Johnson']);
  for (const p of rows) {
    assert.equal(p.billingName, 'Jane Doe'); assert.equal(p.nameOnCard, 'Jane Doe'); assert.equal(p.cardId, card.id);
    assert.ok(p.lockedFields?.includes('name')); assert.ok(!p.syntheticFields?.includes('name'));
  }
});
test('saved-address names retain the kept component and lists span final rows without restarting', () => {
  const config = createAddressJigConfiguration('home', 7);
  config.addressJigs!.addresses = ['Smith', 'Jones'].map((lastName, i) => ({ id: `a${i}`, label: lastName, firstName: 'John', lastName, phone: '8452341111', address1: `${123 + i} Main Street`, address2: '', city: 'Albany', state: 'NY', zip: '12207', country: 'US' }));
  config.addressJigs!.perAddress = 2;
  config.quantity = planSavedAddressJigs(config.addressJigs!, []).total;
  config.names.components = emptyNameControls(); config.names.components.firstName = { mode: 'list', value: '', list: 'Michael\nAlex\nAnne\nSam' };
  const rows = generateConfiguredProfiles(config, [group], [], [], seededRandom(8));
  assert.deepEqual(rows.map(p => p.shippingName), ['Michael Smith', 'Alex Smith', 'Anne Jones', 'Sam Jones']);
});
test('unfinished creation names stay unfinished as Incomplete, with authoritative payer data retained', () => {
  const config = createProfileConfiguration('home'); config.names.components = emptyNameControls();
  config.names.components.firstName = { mode: 'set', value: '', list: '' };
  config.payment = { ...config.payment, mode: 'saved', cardIds: [card.id] };
  const [p] = generateConfiguredProfiles(config, [group], [card], [], seededRandom(12));
  assert.equal(p.shippingFirstName, ''); assert.equal(p.status, 'incomplete');
  assert.ok(p.incompleteReasons?.some(r => /Shipping first name/.test(r)));
  assert.equal(p.billingName, 'Jane Doe'); assert.equal(p.nameOnCard, 'Jane Doe');
});
for (const origin of ['unified', 'legacy', 'imported']) test(`shared bulk and Preview validation preserve payer/card and permit explicit Incomplete (${origin})`, () => {
  const generated = generateConfiguredProfiles({ ...createProfileConfiguration('home'), quantity: 2 }, [group], [], [], seededRandom(22));
  const rows = generated.map((p, i) => {
    const bound = bindPaymentCard({ ...mergeProfileUpdates(p, { billingFirstName: 'Jane', billingLastName: 'Doe' }), id: `${origin}-${i}`, groupId: i ? 'other' : 'home', shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', uniqueFields: [], creationFlow: origin === 'unified' ? 'unified' : undefined }, card, false);
    if (origin === 'imported') delete bound.coreIdentity;
    return bound;
  });
  store.setState({ profiles: rows, groups: [group, { ...group, id: 'other' }], cards: [card], history: [], preview: null });
  const form = emptyBulkEditForm(); form.names.firstName = { mode: 'list', value: '', list: 'Michael\n123' };
  const plan = planBulkEdit(form, [], rows, rows), before = JSON.stringify(store.getState().profiles);
  assert.match(store.getState().bulkUpdateProfiles(rows.map(p => p.id), p => plan.updates.get(p.id)!)!, /Shipping first name/);
  assert.equal(JSON.stringify(store.getState().profiles), before, 'no partial batch write');
  assert.equal(store.getState().bulkUpdateProfiles(rows.map(p => p.id), p => ({ ...plan.updates.get(p.id)!, status: 'incomplete' })), undefined);
  const saved = store.getState().profiles;
  assert.equal(saved[1].shippingFirstName, '123'); assert.equal(saved[1].status, 'incomplete');
  assert.ok(saved[1].incompleteReasons?.some(r => /Shipping first name/.test(r)));
  assert.match(store.getState().updateProfile(saved[1].id, { status: 'complete' })!, /Shipping first name/);
  for (let i = 0; i < rows.length; i++) {
    assert.equal(saved[i].groupId, rows[i].groupId); assert.equal(saved[i].billingName, 'Jane Doe');
    assert.deepEqual(saved[i].coreIdentity, rows[i].coreIdentity); assert.deepEqual(saved[i].cardReview, rows[i].cardReview);
    for (const field of paymentFields) assert.equal(saved[i][field], rows[i][field]);
  }
  store.getState().stagePreview([rows[0]], 'home', 'edit', false);
  const preview = store.getState().preview!;
  const proposal = mergeProfileUpdates(preview.profiles[0], { shippingLastName: 'Johnson' });
  const error = store.getState().commitPreview([proposal], 'home');
  assert.equal(error, undefined);
  assert.equal(store.getState().profiles[0].shippingName, 'John Johnson');
  assert.equal(store.getState().profiles[0].billingName, 'Jane Doe');
});

// Phase 2A: wizard choices are explicit; legacy and Bulk Edit controls keep their contract.
for (const method of ['random', 'smart'] as const) for (const first of ['keep', 'generate', 'set', 'list'] as const) for (const last of ['keep', 'generate', 'set', 'list'] as const) test(`wizard ${method}: first ${first}, last ${last} are independent`, () => {
  const c = createProfileConfiguration('home'); c.quantity = 2;
  c.names = { ...c.names, independent: true, mode: method, firstName: 'Daniel', lastName: 'Hamilton', components: {
    firstName: { mode: first, value: 'Pablo', list: 'Michael\nAlex' },
    lastName: { mode: last, value: 'Johnson', list: 'Smith\nJones' }
  } };
  c.payment = { ...c.payment, mode: 'saved', cardIds: [card.id] };
  const before = structuredClone(card);
  const output = generateConfiguredProfiles(c, [group], [card], [], seededRandom(19));
  for (const [i, row] of output.entries()) {
    for (const [mode, field, original, fixed, list] of [[first, 'shippingFirstName', 'Daniel', 'Pablo', ['Michael', 'Alex']], [last, 'shippingLastName', 'Hamilton', 'Johnson', ['Smith', 'Jones']]] as const) {
      if (mode !== 'generate') assert.equal(row[field], mode === 'keep' ? original : mode === 'set' ? fixed : list[i]);
      else assert.ok((field === 'shippingFirstName' ? firstNameCandidates(c.names) : surnameCandidates(c.names)).includes(row[field]));
    }
    assert.equal(row.billingName, 'Jane Doe'); assert.equal(row.nameOnCard, 'Jane Doe'); assert.equal(row.cardId, card.id);
  }
  assert.deepEqual(card, before);
});

test('wizard Keep with no original stays unfinished rather than generating a replacement', () => {
  const c = createProfileConfiguration('home');
  c.names = { ...c.names, independent: true, components: emptyNameControls() };
  const [p] = generateConfiguredProfiles(c, [group], [], [], seededRandom(4));
  assert.equal(p.shippingFirstName, ''); assert.equal(p.shippingLastName, ''); assert.equal(p.status, 'incomplete');
  assert.ok(p.incompleteReasons?.some(r => /Shipping first name/.test(r)));
});

test('wizard saved-address Keep is literal while the other component generates; lists span all rows', () => {
  const c = createAddressJigConfiguration('home', 7);
  c.addressJigs!.addresses = ['Smith', 'Jones'].map((lastName, i) => ({ id: `phase2-${i}`, label: lastName, firstName: i ? 'Maria' : 'John', lastName, phone: '8455550100', address1: `${123 + i} Main Street`, address2: 'Building B Floor A Room C Department 2 Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' }));
  c.addressJigs!.perAddress = 2; c.quantity = 4;
  c.names = { ...c.names, independent: true, components: emptyNameControls() };
  c.names.components!.lastName.mode = 'generate';
  const generated = generateConfiguredProfiles(c, [group], [], [], seededRandom(8));
  assert.deepEqual(generated.map(p => p.shippingFirstName), ['John', 'John', 'Maria', 'Maria']);
  c.names.components!.lastName = { mode: 'list', value: '', list: 'Smith\nJohnson\nJones\nBrown' };
  assert.deepEqual(generateConfiguredProfiles(c, [group], [], [], seededRandom(8)).map(p => p.shippingName), ['John Smith', 'John Johnson', 'Maria Jones', 'Maria Brown']);
});

for (const quantity of [1, 10, 50]) test(`wizard default generation reuses the existing algorithm for ${quantity} profiles`, () => {
  const legacy = { ...createProfileConfiguration('home'), quantity };
  const wizard = withWizardNameControls(legacy);
  const before = generateConfiguredProfiles(legacy, [group], [], [], seededRandom(42));
  const after = generateConfiguredProfiles(wizard, [group], [], [], seededRandom(42));
  assert.deepEqual(after.map(p => [p.shippingName, p.shippingPhone, p.shippingAddress1, p.email, p.syntheticFields, p.lockedFields, p.uniqueFields]), before.map(p => [p.shippingName, p.shippingPhone, p.shippingAddress1, p.email, p.syntheticFields, p.lockedFields, p.uniqueFields]));
  wizard.names.components!.firstName = { mode: 'set', value: 'Pablo', list: '' };
  wizard.names.components!.lastName = { mode: 'keep', value: '', list: '' }; wizard.names.lastName = 'Smith';
  assert.ok(generateConfiguredProfiles(wizard, [group], [], [], seededRandom(42)).every(p => p.shippingName === 'Pablo Smith'));
});

test('wizard validates Set and List choices before generation, without hidden-method reference errors', () => {
  const c = withWizardNameControls(createProfileConfiguration('home')); c.quantity = 2;
  c.names.mode = 'smart'; c.names.components!.firstName = { mode: 'set', value: '', list: '' }; c.names.components!.lastName = { mode: 'list', value: '', list: 'Smith' };
  assert.ok(configurationErrors(c, [group], [], [], 2).some(e => /never repeated/.test(e)));
  assert.ok(configurationErrors(c, [group], [], [], 2).some(e => /must contain letters/.test(e)));
  c.names.components!.firstName.value = 'Pablo'; c.names.components!.lastName.list = 'Smith\n123';
  assert.ok(configurationErrors(c, [group], [], [], 2).some(e => /entry 2.*invalid/.test(e)));
  c.names.components!.lastName.list = 'Smith\nJones';
  assert.deepEqual(configurationErrors(c, [group], [], [], 2), []);
  assert.ok(!creationNameSummary(c.names).includes('Smart'));
  c.names.components!.lastName.mode = 'generate';
  assert.ok(configurationErrors(c, [group], [], [], 2).some(e => /reference last name/.test(e)));
  assert.ok(!configurationErrors(c, [group], [], [], 2).some(e => /reference first name/.test(e)));
  c.names.lastName = 'Q'; c.quantity = 50;
  assert.ok(configurationErrors(c, [group], [], [], 2).some(e => /Not enough generated names/.test(e)));
});

test('wizard positional lists span generator chunks without wrapping or consuming hidden generation settings', () => {
  const c = withWizardNameControls(createAddressJigConfiguration('home', 7));
  c.addressJigs!.addresses = Array.from({ length: 10 }, (_, i) => ({ id: `chunks-${i}`, label: `Address ${i}`, firstName: 'John', lastName: 'Smith', phone: '8455550100', address1: `${100+i} Main Street`, address2: 'Building B Floor A Room C Department 2 Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' }));
  c.addressJigs!.perAddress = 10; c.quantity = 100;
  c.names.components!.firstName = { mode: 'list', value: '', list: Array.from({ length: 100 }, (_, i) => i % 2 ? 'Pablo' : 'Michael').join('\n') };
  c.names.components!.lastName.mode = 'generate';
  const rows = generateConfiguredProfiles(c, [group], [], [], seededRandom(6));
  assert.equal(rows.length, 100); assert.deepEqual(rows.map(p => p.shippingFirstName), c.names.components!.firstName.list.split('\n'));
  c.names.components!.lastName = { mode: 'set', value: 'Johnson', list: '' };
  const random = generateConfiguredProfiles(c, [group], [], [], seededRandom(6)); c.names.mode = 'smart';
  const smart = generateConfiguredProfiles(c, [group], [], [], seededRandom(6));
  assert.deepEqual(smart.map(p => [p.shippingName, p.shippingPhone, p.shippingAddress1, p.email]), random.map(p => [p.shippingName, p.shippingPhone, p.shippingAddress1, p.email]));
  assert.equal(configurationErrors(c, [group], [], [], 2).length, 0);
});


test('wizard preserves the existing saved first-name jig option without replacing kept surnames', () => {
  const legacy = createAddressJigConfiguration('home', 7);
  legacy.addressJigs!.addresses = [{ id: 'saved-names', label: 'Saved names', firstName: 'Daniel', lastName: 'Smith', phone: '8455550100', address1: '123 Main Street', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US' }];
  legacy.addressJigs!.names = 'jig'; legacy.addressJigs!.perAddress = legacy.quantity = 3;
  const expected = generateConfiguredProfiles(legacy, [group], [], [], seededRandom(5)).map(p => p.shippingName);
  const c = withWizardNameControls(legacy); c.names.mode = 'smart'; c.names.savedFirstVariations = true; c.names.components!.firstName.mode = 'generate';
  assert.deepEqual(configurationErrors(c, [group], [], [], 2), []);
  assert.deepEqual(generateConfiguredProfiles(c, [group], [], [], seededRandom(5)).map(p => p.shippingName), expected);
  c.names.lastName = 'Hamilton'; c.names.components!.lastName.mode = 'generate';
  assert.deepEqual(generateConfiguredProfiles(c, [group], [], [], seededRandom(5)).map(p => p.shippingFirstName), expected.map(n => n.split(' ')[0]));
  c.names.components!.lastName.mode = 'keep';
  c.names.components!.firstName = { mode: 'set', value: 'Pablo', list: '' };
  assert.ok(generateConfiguredProfiles(c, [group], [], [], seededRandom(5)).every(p => p.shippingName === 'Pablo Smith'));
});
