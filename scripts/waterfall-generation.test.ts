import { confirmManualAddressCorrection } from '../src/utils/manualAddressCorrection';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardReference, Profile } from '../src/types';
import { generateBulkProfiles, generationAddressKey, getSmartAddressVariations } from '../src/utils/jigEngine';
import { assertBillingIdentity, billingIdentityIssues, bindPaymentCard, paymentFields, preserveCoreIdentity } from '../src/utils/profileIdentity';
import { mergeProfileUpdates } from '../src/utils/profileUpdates';
import { autoFixField, completionReasons, draftCommitErrors, GroupDuplicateIndex, prepareGeneration, prepareProfileSave, randomizeDraftAddress } from '../src/utils/profileWorkflow';
import { validateProfile } from '../src/utils/validator';
import { exportProfilesToCsv, parseCsvFile } from '../src/utils/csvHandler';
import { exportProfiles, profileToAycd } from '../src/utils/profileExport';
import { exportProfilesWithCards } from '../src/utils/cardCsv';
import { reviewExport } from '../src/utils/transferReview';
import { DEFAULT_TEMPLATE, AYCD_TEMPLATE, SHIKARI_TEMPLATE } from '../src/data/templates';
import { parseLibraryBackup } from '../src/utils/libraryBackup';

const base: Profile = {
  smartVariationLimit:3, id: 'primary', profileName: 'Home', groupId: 'home', onlyOneCheckout: true,
  email: 'daniel@catchall.example', shippingFirstName: 'Daniel', shippingLastName: 'Hatab', shippingName: 'Daniel Hatab',
  shippingPhone: '2125550123', shippingAddress1: '123 Main Street', shippingAddress2: '',
  shippingCity: 'Albany', shippingState: 'NY', shippingZip: '01234', shippingCountry: 'US',
  billingSameAsShipping: true, nameOnCard: 'Daniel Hatab', cardId: 'card', cardType: 'Visa', cardNumberLast4: '4242', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: 'primary-pan', encryptedCardCvv: 'primary-cvv',
  createdAt: 'original', updatedAt: 'original'
};
const fallback = (i: number): Partial<Profile> => ({ shippingAddress1: `${900 + i} Test Avenue`, shippingFirstName: 'Synthetic', shippingLastName: 'Recipient', shippingName: 'Synthetic Recipient', shippingPhone: '6465550123', email: `fallback${i}@secondary.example` });

test('format exhaustion never calls a fabricated fallback and preserves primary identity', () => {
 let calls=0;const count=getSmartAddressVariations(base).length;assert.equal(count,2);
 const rows=generateBulkProfiles(base,count+2,{mode:'overflow',generateFallback:i=>{calls++;return fallback(i);}});
 assert.equal(calls,0);assert.equal(rows.filter(p=>p.status==='complete').length,2);
 assert.ok(rows.slice(2).every(p=>p.status==='incomplete' && /exhausted/.test(p.generationError!)));
 assert.equal(new Set(rows.slice(0,count).map(generationAddressKey)).size,count);
 for(const p of rows){assert.equal(p.billingName,'Daniel Hatab');assert.equal(p.nameOnCard,'Daniel Hatab');assert.equal(p.coreIdentity?.phone,base.shippingPhone);assert.equal(p.billingPhone,base.shippingPhone);assert.equal(p.coreIdentity?.email,base.email);assert.equal(p.encryptedCardNumber,base.encryptedCardNumber);if(p.status==='complete') assertBillingIdentity(p);else assert.throws(()=>assertBillingIdentity(p),/exhausted/);}
});

test('disabled overflow is preserved as incomplete and cannot be promoted by retry or exported', () => {
  const rows = generateBulkProfiles(base, 5);
  assert.deepEqual(rows.map(p => p.status), ['complete','complete','incomplete','incomplete','incomplete']);
  assert.match(rows[3].generationError!, /exhausted/);
  const retried = prepareGeneration(rows, [], base.groupId);
  assert.equal(retried[3].status, 'incomplete');
  assert.equal(reviewExport(rows, true).profiles.length, 2);
  assert.throws(() => exportProfilesToCsv([rows[2]]), /exhausted/);
  assert.throws(() => exportProfilesToCsv(rows), /Duplicate generated/);
});

test('threshold and forced mode use fallback even when more smart candidates exist', () => {
  const limited = generateBulkProfiles(base, 3, { mode: 'overflow', maxSmartVariations: 1, generateFallback: fallback });
  assert.deepEqual(limited.map(p => p.status), ['complete','incomplete','incomplete']);
  assert.match(limited[1].generationError!, /exhausted/);
  const forced = generateBulkProfiles(base, 2, { mode: 'forced', generateFallback: fallback });
  assert.ok(forced.every(p => p.generationTier === 'fallback_overflow' && p.fallbackReason === 'forced'));
  assert.equal(generateBulkProfiles(base, 1, { maxSmartVariations: 0 })[0].status, 'incomplete');
});

test('existing group variants, including case equivalents, are skipped before overflow', () => {
  const first = generateBulkProfiles(base, 2);
  first[0].shippingAddress1 = first[0].shippingAddress1.toUpperCase();
  const rows = generateBulkProfiles(base, 3, { mode: 'overflow', existingProfiles: first, generateFallback: fallback });
  assert.ok(rows.every(p=>p.status==='incomplete'));
  const foreign = first.map(p => ({ ...p, groupId: 'other' }));
  assert.equal(generateBulkProfiles(base, 3, { existingProfiles: foreign }).filter(p=>p.status==='complete').length,0);
});

test('legacy mixed techniques cannot interleave fallback with either smart tier', () => {
  const house: Profile = { ...base, shippingAddressType:'house', addressJigOptions:{ addressType:'house', allowSyntheticDescriptors:true, additionalMode:'mixed', additionalTechniques:['prefix'] } };
  const smartCount = getSmartAddressVariations(house).length;
  let callbacks = 0;
  const consumed = getSmartAddressVariations(house)[0];
  const rows = generateBulkProfiles(house, smartCount + 1, { mode: 'overflow', generateFallback: () => { callbacks++; return {shippingAddress1:consumed.address1,shippingAddress2:consumed.address2}; } });
  assert.ok(rows.slice(0, smartCount).every(p => p.generationTier === 'base_jig' && p.addressJigTier !== 'additional'));
  assert.equal(rows[smartCount].generationTier, 'base_jig');
  assert.equal(rows[smartCount].shippingAddress1,base.shippingAddress1);
  assert.equal(rows[smartCount].status,'incomplete');
  assert.equal(callbacks,0);
});

test('actual units and supplied ZIP+4 extensions are deterministic and never stack across runs', () => {
  const apartment: Profile = { ...base, shippingAddress1:'12-14 St John Road #007A', shippingAddressType:'apartment', addressJigOptions:{ addressType:'apartment', zipPlus4Extensions:['0001','0002','bad','0001'] } };
  const original = JSON.stringify(apartment);
  const rows = generateBulkProfiles(apartment, 50);
  assert.deepEqual(rows, generateBulkProfiles(apartment, 50));
  for (const p of rows.filter(p => p.status !== 'incomplete')) {
    assert.equal((`${p.shippingAddress1} ${p.shippingAddress2}`.match(/007A/g) || []).length, 1);
    assert.match(p.shippingZip, /^01234(?:-000[12])?$/);
    assert.equal(p.jiggedVariables?.shippingZip, p.shippingZip);
  }
  let p = rows[0];
  for (let i = 0; i < 10; i++) p = randomizeDraftAddress(p, []);
  assert.deepEqual(p.baseAddress, {address1:apartment.shippingAddress1,address2:''});
  assert.equal(JSON.stringify(apartment), original);
  rows[0].coreIdentity!.payment.cardId = 'changed';
  assert.equal(rows[1].coreIdentity!.payment.cardId, base.cardId);
  assert.equal(generateBulkProfiles(apartment, 1)[0].coreIdentity!.payment.cardId, base.cardId);
});

test('formatting overflow never silently routes to another address or payer', () => {
 const route={...base,id:'secondary',shippingFirstName:'Alex',shippingLastName:'Rivera',shippingName:'Alex Rivera',nameOnCard:'Alex Rivera',cardId:'secondary-card',shippingAddress1:'500 Other Road'};
 const rows=generateBulkProfiles(base,4,{mode:'overflow',secondaryProfiles:[route]});
 assert.ok(rows.slice(2).every(p=>p.status==='incomplete'));
 for(const p of rows){assert.equal(p.cardId,'card');assert.equal(p.billingName,'Daniel Hatab');assert.deepEqual(p.baseAddress,{address1:base.shippingAddress1,address2:''});}
});

test('repeated fallback output is bounded and cannot overwrite primary identity or tokens', () => {
  let attempts = 0;
  const rows = generateBulkProfiles(base, 2, { mode:'forced', generateFallback: () => { attempts++; return { ...fallback(0), billingName:'Wrong Name', nameOnCard:'Wrong Name', cardId:'wrong', coreIdentity:preserveCoreIdentity({...base,shippingName:'Wrong Name'}).coreIdentity }; } });
  assert.equal(attempts, 65); assert.equal(rows[1].status,'incomplete');
  assert.match(rows[1].generationError!, /64 attempts/);
  assert.equal(rows[0].billingName,'Daniel Hatab'); assert.equal(rows[0].cardId,'card');
});

test('shipping edits and same-as-shipping serialization preserve the primary payer in CSV and JSON', () => {
  const row = generateBulkProfiles(base, 1)[0];
  const edited = confirmManualAddressCorrection(row, mergeProfileUpdates(row, { shippingFirstName:'Nickname', shippingLastName:'Recipient', shippingName:'Nickname Recipient', shippingAddress2:'Floor 2', nameOnCard:'Nickname Recipient', cardId:'other' }));
  assert.equal(edited.billingName, 'Daniel Hatab'); assert.equal(edited.nameOnCard,'Daniel Hatab'); assert.equal(edited.cardId,'card');
  const csv = parseCsvFile(exportProfilesToCsv([edited], SHIKARI_TEMPLATE)).rows[0];
  assert.equal(csv.billing_first_name,'Daniel'); assert.equal(csv.billing_last_name,'Hatab');
  const json = profileToAycd(edited);
  assert.equal(json.billingAddress.name,'Daniel Hatab'); assert.equal(json.shippingAddress.name,'Nickname Recipient');
});

test('malformed billing is blocked in both exports regardless of fallback permission', async () => {
  const row = generateBulkProfiles(base, 1)[0];
  const broken = { ...row, billingName:'xyz 123 main' };
  assert.throws(() => exportProfiles([broken], DEFAULT_TEMPLATE), /billing|Billing/);
  assert.throws(() => exportProfiles([broken], AYCD_TEMPLATE), /billing|Billing/);
  assert.equal(reviewExport([broken],true).profiles.length,0);
  const permitted = { ...broken, generationTier:'fallback_overflow' as const, fallbackPermitted:true };
  assert.throws(() => assertBillingIdentity(permitted), /billing|Billing/);
  assert.throws(() => exportProfiles([permitted], DEFAULT_TEMPLATE), /billing|Billing/);
  assert.throws(() => exportProfiles([permitted], AYCD_TEMPLATE), /billing|Billing/);
  assert.equal(reviewExport([permitted], true).profiles.length, 0);
  assert.throws(() => assertBillingIdentity({...permitted,fallbackPermitted:false}), /Fallback overflow/);
  const card:CardReference = { id:'card',nickname:'Primary',brand:'Visa',last4:'1111',cardholderName:'Other Person',expirationMonth:'01',expirationYear:'2030',createdAt:'' };
  await assert.rejects(exportProfilesWithCards([row], SHIKARI_TEMPLATE, [card]), /cardholder/);
  const rebound = bindPaymentCard(row, card);
  assert.equal(rebound.billingName, 'Daniel Hatab'); assert.ok(billingIdentityIssues(rebound).some(i => i.severity === 'error'));
  assert.equal(bindPaymentCard(row).cardId, undefined);
  assert.equal(bindPaymentCard(row).encryptedCardNumber, undefined);
});

test('primary duplicate repairs cannot substitute random names, emails, or phone numbers', () => {
  const row = generateBulkProfiles(base, 1)[0];
  for (const field of ['name','email','phone'] as const) {
    const result = autoFixField(row, field, new GroupDuplicateIndex('home',[base]));
    assert.match(result.error!, /Primary identity/); assert.deepEqual(result.profile,row);
  }
});

test('counts and limits reject malformed inputs without calling fallback', () => {
  for (const count of [-1,1.5,NaN,Infinity,10001]) assert.throws(() => generateBulkProfiles(base,count), /count/);
  for (const limit of [-1,0.5,NaN,Infinity,10001]) assert.throws(() => generateBulkProfiles(base,1,{maxSmartVariations:limit}), /limit/);
  assert.deepEqual(generateBulkProfiles(base,0),[]);
});

test('preview cannot activate malformed billing or invent fallback permission; backup metadata is validated', async () => {
  const memory = new Map<string,string>();
  Object.assign(globalThis, { localStorage:{getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>memory.set(k,v),removeItem:(k:string)=>memory.delete(k)} });
  Object.assign(globalThis, { window:{localStorage:globalThis.localStorage} });
  const {useProfileStore} = await import('../src/store/useProfileStore');
  useProfileStore.setState({ profiles:[], cards:[{id:'card',nickname:'Reference',brand:'Visa',last4:'4242',cardholderName:'Daniel Hatab',expirationMonth:'12',expirationYear:'2030',encryptedCardNumber:base.encryptedCardNumber,encryptedCardCvv:base.encryptedCardCvv,createdAt:''}], groups:[{id:'home',name:'Home',color:'#fff',createdAt:''}], history:[] });
  useProfileStore.getState().stagePreview(generateBulkProfiles(base,1),'home');
  const staged = useProfileStore.getState().preview!.profiles[0];
  assert.match(useProfileStore.getState().commitPreview([{...staged,billingName:'Nickname'}],'home')!, /[Bb]illing/);
  assert.match(useProfileStore.getState().commitPreview([{...staged,generationTier:'fallback_overflow',fallbackPermitted:true}],'home')!, /not permitted/);
  assert.equal(useProfileStore.getState().profiles.length,0);
  assert.equal(useProfileStore.getState().commitPreview([staged],'home'),undefined);
  const backup = JSON.parse(useProfileStore.getState().exportAllDataJson());
  assert.deepEqual(parseLibraryBackup(JSON.stringify(backup)).profiles[0].coreIdentity,JSON.parse(JSON.stringify(staged.coreIdentity)));
  backup.profiles[0].coreIdentity.phone = 123;
  assert.throws(() => parseLibraryBackup(JSON.stringify(backup)), /invalid primary identity/);
});

const validationCard: CardReference = { id: 'card', nickname: 'Validation reference', cardholderName: 'Jane Payer', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', encryptedCardNumber: base.encryptedCardNumber, encryptedCardCvv: base.encryptedCardCvv, createdAt: 'original' };
function billingValidationProfile(origin: 'unified' | 'legacy' | 'imported', generationTier: Profile['generationTier'], fallbackPermitted: boolean): Profile {
  const p: Profile = {
    ...base, profileName: 'Billing validation', status: 'complete', generationTier, fallbackPermitted,
    shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith',
    billingSameAsShipping: false, billingName: 'Jane Payer', billingFirstName: 'Jane', billingLastName: 'Payer', billingPhone: '8459999999',
    billingAddress1: '500 Billing Road', billingAddress2: 'Ste 200', billingCity: 'Albany', billingState: 'NY', billingZip: '12207', billingCountry: 'US',
    nameOnCard: validationCard.cardholderName, creationFlow: origin === 'unified' ? 'unified' : undefined
  };
  return origin === 'imported' ? p : preserveCoreIdentity(p);
}
async function validationStore(profiles: Profile[] = []) {
  const memory = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
  Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
  const { useProfileStore } = await import('../src/store/useProfileStore');
  useProfileStore.setState({ profiles, cards: [validationCard], groups: [{ id: 'home', name: 'Home', color: '#fff', createdAt: '' }], preview: null, history: [] });
  return useProfileStore;
}

for (const origin of ['unified', 'legacy', 'imported'] as const) for (const tier of ['base_jig', 'fallback_overflow'] as const) for (const permitted of [true, false]) {
  const label = `${origin}, ${tier}, permission=${permitted}`;
  test(`billing errors remain errors at validation and export entry points (${label})`, () => {
    const original = billingValidationProfile(origin, tier, permitted);
    const snapshot = structuredClone(original);
    const cases: Array<[string, Partial<Profile>]> = [
      ['billingName', { billingName: 'Invalid 123', billingFirstName: 'Invalid', billingLastName: '123' }],
      ['billingName', { nameOnCard: 'Different Cardholder' }],
      ['billingAddress1', { billingAddress1: '' }], ['billingCity', { billingCity: '' }],
      ['billingState', { billingState: '' }], ['billingZip', { billingZip: '' }],
      ['billingCountry', { billingCountry: '' }], ['billingZip', { billingZip: 'invalid' }]
    ];
    if (original.coreIdentity) cases.push(['billingPhone', { billingPhone: '8458888888' }], ['cardId', { cardNickname: 'Inconsistent reference' }]);
    for (const [field, changes] of cases) {
      const invalid = { ...original, ...changes };
      const issues = billingIdentityIssues(invalid);
      assert.ok(issues.some(issue => issue.field === field && issue.severity === 'error'), `Expected a strict ${field} error`);
      assert.ok(issues.every(issue => issue.severity === 'error'), 'Generation permission cannot downgrade billing/payment issues');
      assert.equal(validateProfile(invalid).status, 'error');
      assert.throws(() => assertBillingIdentity(invalid));
      assert.throws(() => exportProfilesToCsv([invalid]));
      assert.throws(() => exportProfiles([invalid], AYCD_TEMPLATE));
      assert.equal(reviewExport([invalid], true).profiles.length, 0);
    }
    assert.deepEqual(original, snapshot, 'Validation must not mutate profile or payment data');
  });

  test(`valid billing and optional card references retain existing validation behavior (${label})`, () => {
    const valid = billingValidationProfile(origin, tier, permitted);
    const allowed = tier !== 'fallback_overflow' || permitted;
    assert.ok(!billingIdentityIssues(valid).some(issue => issue.field.startsWith('billing') || issue.field === 'cardId'));
    if (allowed) {
      assert.doesNotThrow(() => assertBillingIdentity(valid));
      assert.notEqual(validateProfile(valid).status, 'error');
      assert.doesNotThrow(() => exportProfilesToCsv([valid]));
      assert.doesNotThrow(() => exportProfiles([valid], AYCD_TEMPLATE));
    } else assert.throws(() => assertBillingIdentity(valid), /Fallback overflow/);
    const withoutCard = bindPaymentCard(valid);
    if (allowed) assert.doesNotThrow(() => assertBillingIdentity(withoutCard));
    assert.ok(!billingIdentityIssues(withoutCard).some(issue => issue.field === 'cardId'));
    assert.ok(validateProfile(withoutCard).issues.some(issue => issue.field === 'cardId' && issue.severity === 'warning'));
  });
}

for (const origin of ['unified', 'legacy', 'imported'] as const) for (const permitted of [true, false]) {
  const tier = permitted ? 'fallback_overflow' : 'base_jig';
  test(`billing-invalid drafts save only as Incomplete with visible errors (${origin}, permission=${permitted})`, async () => {
    const original = billingValidationProfile(origin, tier, permitted);
    const untouched = { ...original, id: 'untouched', profileName: 'Untouched', shippingAddress1: '900 Other Road' };
    const store = await validationStore([untouched]);
    const cardsBefore = structuredClone(store.getState().cards);
    const broken: Profile = { ...original, billingName: 'Invalid 123', billingFirstName: 'Invalid', billingLastName: '123', billingAddress1: '' };
    store.getState().stagePreview([broken], 'home');
    const staged = store.getState().preview!.profiles[0];
    assert.equal(staged.status, 'incomplete');
    assert.ok(staged.incompleteReasons!.some(reason => /billing/i.test(reason)));
    const completed = { ...staged, status: 'complete' as const, incompleteReasons: [] };
    assert.ok(store.getState().commitPreview([completed], 'home'), 'Invalid completed profiles must be rejected');
    assert.equal(store.getState().profiles.length, 1);
    assert.equal(store.getState().commitPreview([staged], 'home'), undefined, 'An explicit Incomplete draft must remain saveable');
    const saved = store.getState().profiles.find(p => p.id === staged.id)!;
    assert.equal(saved.status, 'incomplete');
    assert.equal(saved.billingName, broken.billingName);
    assert.equal(saved.billingAddress1, '');
    assert.deepEqual(saved.incompleteReasons, staged.incompleteReasons);
    assert.equal(validateProfile(saved).status, 'error');
    assert.equal(reviewExport([saved], true).profiles.length, 0);
    assert.throws(() => exportProfilesToCsv([saved]));
    for (const key of paymentFields) assert.equal(saved[key], broken[key], 'Saving an Incomplete draft must retain payment data');
    assert.deepEqual(store.getState().cards, cardsBefore);
    assert.deepEqual(store.getState().profiles.find(p => p.id === untouched.id), untouched);
  });

  test(`waiting email/card drafts retain billing errors without requiring a card (${origin}, permission=${permitted})`, async () => {
    for (const resource of ['email', 'card'] as const) {
      const waiting = billingValidationProfile(origin, tier, permitted);
      waiting.status = 'incomplete'; waiting.waitingFor = [resource]; waiting.billingAddress1 = '';
      if (resource === 'email') {
        waiting.email = '';
        if (waiting.coreIdentity) waiting.coreIdentity.email = '';
      } else {
        for (const key of paymentFields) waiting[key] = undefined;
        if (waiting.coreIdentity) waiting.coreIdentity.payment = {};
      }
      const store = await validationStore();
      store.getState().stagePreview([waiting], 'home');
      const staged = store.getState().preview!.profiles[0];
      assert.equal(staged.status, 'incomplete');
      assert.ok(completionReasons(staged).some(reason => /Waiting/.test(reason)));
      assert.ok(billingIdentityIssues(staged).some(issue => issue.field === 'billingAddress1' && issue.severity === 'error'));
      assert.ok(draftCommitErrors([{ ...staged, status: 'complete' }], [], 'home', [validationCard]).length, 'Waiting must not exempt a completed profile from billing validation');
      assert.deepEqual(draftCommitErrors([staged], [], 'home', [validationCard]), []);
      assert.equal(store.getState().commitPreview([staged], 'home'), undefined);
      assert.equal(store.getState().profiles[0].status, 'incomplete');
      assert.ok(store.getState().profiles[0].incompleteReasons!.some(reason => /Billing street address/.test(reason)));
      assert.equal(reviewExport(store.getState().profiles).profiles.length, 0);
    }
  });
}

test('Incomplete saves retain shipping, card-reference and generation issues while structural checks remain strict', () => {
  const draft: Profile = { ...billingValidationProfile('unified', 'base_jig', false), status: 'incomplete', billingAddress1: '' };
  assert.deepEqual(draftCommitErrors([draft], [], 'home', [validationCard]), []);
  const unfinished = prepareProfileSave({ ...draft, shippingAddress1: '' }, [validationCard]);
  assert.deepEqual(unfinished.errors, []);
  assert.ok(unfinished.profile.incompleteReasons!.some(reason => /Shipping street address/.test(reason)));
  assert.ok(draftCommitErrors([draft, draft], [], 'home', [validationCard]).some(reason => /identifiers must be unique/.test(reason)));
  assert.ok(draftCommitErrors([draft], [{ ...draft, id: 'existing' }], 'home', [validationCard]).some(reason => /already used in this group/.test(reason)));
  assert.ok(prepareProfileSave(draft, []).profile.incompleteReasons!.some(reason => /payment method was removed/.test(reason)));
  assert.ok(prepareProfileSave({ ...draft, generationTier: 'fallback_overflow' }, [validationCard]).profile.incompleteReasons!.some(reason => /Fallback overflow requires/.test(reason)));
});
