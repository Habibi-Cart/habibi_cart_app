import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfileConfiguration, configurationErrors, configurationWarnings, followsGroupNumbering, generateConfiguredProfiles, groupProfileName, nextProfileNames, profileNamePreview, regenerateSyntheticField, updateConfiguration } from '../src/utils/profileCreation';
import { firstNameCandidates, generateNames, NICKNAME_DATA_STATS } from '../src/data/nameVariations';
import { seededRandom } from '../src/utils/generationInputs';
import { validateQuickEmails, generateQuickRandom } from '../src/utils/quickGeneration';
import { generateBulkProfiles, enumerateAddressVariations } from '../src/utils/jigEngine';
import { equivalentAddressKey, draftCommitErrors, draftCommitWarnings } from '../src/utils/profileWorkflow';
import { formatAddress } from '../src/utils/addressFormatter';
import { formatPhoneInput, jigPhoneKeepingArea, normalizePhone, phoneAreaCode, syntheticPhone } from '../src/utils/phoneNumbers';
import { STATE_AREA_CODES } from '../src/data/areaCodes';
import { parsePropertyAddress } from '../src/utils/propertyAddress';
import { detectAddressType, shippingErrors } from '../src/utils/shippingValidation';
import { migrateProfileLibrary, withoutSecurityCodes } from '../src/store/libraryMigration';
import { billingContactConflicts, mergeProfileUpdates, synchronizeGeneratedProfile } from '../src/utils/profileUpdates';
import { billingIdentityIssues, captureCoreIdentity, paymentFields, preserveCoreIdentity } from '../src/utils/profileIdentity';
import { emptyBulkEditForm, planBulkEdit } from '../src/utils/bulkEdit';
import { DEFAULT_TEMPLATE } from '../src/utils/csvHandler';
import type { CardReference, Group, Profile } from '../src/types';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore } = await import('../src/store/useProfileStore');
const group: Group = { id: 'home', name: 'Group', color: '#6366f1', createdAt: '' };
const shipping = { mode: 'custom' as const, address1: '123 North Main Street', address2: 'Building B Floor A Room C Department 2 Apartment 007A', city: 'Albany', state: 'NY', zip: '01234', country: 'US', phone: '+1 (212) 234-5678', addressType: 'auto' as const };
const card: CardReference = { id: 'test', nickname: 'Approved sandbox', cardholderName: 'Daniel Hatab', brand: 'Visa', last4: '4242', expirationMonth: '12', expirationYear: '2030', createdAt: '', isTest: true };
const setup = () => useProfileStore.setState({ profiles: [], groups: [group], cards: [], preview: null, history: [], restoreRecovery: null });

test('new groups appear first and manual ordering persists without changing profiles or the open group', () => {
  setup();
  const rows = generateConfiguredProfiles({ ...createProfileConfiguration(group.id), quantity: 2 }, [group], [], [], seededRandom(105));
  useProfileStore.setState({ profiles: rows, filterGroupId: group.id, selectedProfileIds: [rows[0].id] });
  const second = useProfileStore.getState().addGroup('Second', '#fff');
  const third = useProfileStore.getState().addGroup('Third', '#fff');
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), [third.id, second.id, group.id]);
  useProfileStore.getState().moveGroup(group.id, third.id);
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), [group.id, third.id, second.id]);
  useProfileStore.getState().moveGroup(group.id, second.id, 'after');
  const order = [third.id, second.id, group.id];
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), order);
  assert.deepEqual(JSON.parse(memory.get('profileforge_storage')!).state.groups.map((g: Group) => g.id), order);
  useProfileStore.getState().moveGroup('missing', third.id);
  useProfileStore.getState().moveGroup(third.id, 'missing');
  useProfileStore.getState().moveGroup(third.id, third.id);
  assert.deepEqual(useProfileStore.getState().groups.map(g => g.id), order);
  assert.deepEqual(useProfileStore.getState().profiles, rows);
  assert.equal(useProfileStore.getState().filterGroupId, group.id);
  assert.deepEqual(useProfileStore.getState().selectedProfileIds, [rows[0].id]);
});

for (const quantity of [1, 10, 50]) test(`unified random generation creates ${quantity} valid unsaved drafts with unique names, surnames, emails, IDs and fictional phones`, () => {
  const c = { ...createProfileConfiguration(group.id), quantity };
  const rows = generateConfiguredProfiles(c, [group], [], [], seededRandom(quantity));
  assert.equal(rows.length, quantity);
  for (const key of ['id', 'profileName', 'email', 'shippingName', 'shippingLastName', 'shippingPhone'] as const) assert.equal(new Set(rows.map(p => p[key])).size, quantity, key);
  assert.deepEqual(rows.map(p => p.profileName), Array.from({length: quantity}, (_, i) => `Group${i+1}`));
  // Fictional 555-01xx numbers in an area code from the address's state.
  assert.ok(rows.every(p => p.email.endsWith('@example.invalid') && /^\(\d{3}\) 555-01\d{2}$/.test(p.shippingPhone) && STATE_AREA_CODES[p.shippingState].includes(p.shippingPhone.slice(1, 4))));
  assert.deepEqual(draftCommitErrors(rows, [], group.id, []), []);
});
test('all shared creation services reject batches over 50', () => {
  const row = generateQuickRandom(1, 'home')[0];
  for (const n of [51, 1000, NaN, Infinity, -1, 1.5]) {
    assert.throws(() => generateQuickRandom(n, 'home'), /count/);
    assert.throws(() => generateBulkProfiles(row, n), /count/);
    assert.throws(() => generateConfiguredProfiles({...createProfileConfiguration('home'), quantity:n}, [group], [], []), /count/);
  }
});
test('numbering continues after gaps, sessions, renames, and regex characters without touching old names', () => {
  const rows = generateConfiguredProfiles({...createProfileConfiguration('home'), quantity:3}, [group], [], [], seededRandom(1));
  assert.deepEqual(nextProfileNames(group, [rows[0], rows[2]], 2), ['Group4', 'Group5']);
  assert.deepEqual(nextProfileNames({...group, name:'A.+'}, [{...rows[0], profileName:'A.+9'}], 1), ['A.+10']);
  assert.deepEqual(nextProfileNames({...group, name:'Renamed'}, rows, 1), ['Renamed1']);
  assert.equal(rows[0].profileName, 'Group1');
  const next = generateConfiguredProfiles({...createProfileConfiguration('home'), quantity:10}, [group], [], rows, seededRandom(1));
  assert.equal(next[0].profileName, 'Group4');
  assert.equal(new Set([...rows, ...next].map(p => p.email)).size, 13);
});
test('numbering continues the highest number in the group, keeping its separator and zero padding', () => {
  const [row] = generateConfiguredProfiles(createProfileConfiguration('home'), [group], [], [], seededRandom(1));
  const named = (...names: string[]) => names.map((profileName, i) => ({ ...row, id: `n${i}`, profileName }));
  assert.deepEqual(nextProfileNames(group, named('Group-02', 'Group-05', 'Group-03'), 2), ['Group-06', 'Group-07']);
  assert.deepEqual(nextProfileNames({ ...group, name: 'TARGET' }, named('TARGET16', 'TARGET9'), 1), ['TARGET17']);
  assert.deepEqual(nextProfileNames(group, named('Group 09'), 1), ['Group 10']);
  // Other groups' numbers do not count.
  assert.deepEqual(nextProfileNames(group, [...named('Group-05'), { ...row, id: 'x', groupId: 'other', profileName: 'Group-40' }], 1), ['Group-06']);
  // Editing one profile: a name that already follows the numbering is kept; anything else gets the next number.
  const others = named('Group-04', 'Group-05');
  assert.equal(groupProfileName(group, { id: 'n0', groupId: 'home', profileName: 'Group-04' }, others), 'Group-04');
  assert.equal(groupProfileName(group, { id: 'edit', groupId: 'home', profileName: 'Daniel Smith' }, others), 'Group-06');
  assert.equal(groupProfileName(group, { id: 'edit', groupId: 'other', profileName: 'Group-02' }, others), 'Group-06');
  assert.equal(followsGroupNumbering('Group-05', group), true);
  assert.equal(followsGroupNumbering('Daniel Smith', group), false);
});
test('regenerating a random name or email in review keeps a profile name that follows it in step', () => {
  const [byName] = generateConfiguredProfiles({ ...createProfileConfiguration('home'), naming: { mode: 'fullName', text: '' } }, [group], [], [], seededRandom(3));
  assert.equal(byName.matchProfileNameToFullName, true);
  const renamed = synchronizeGeneratedProfile(byName, regenerateSyntheticField(byName, 'name', [byName], seededRandom(4)));
  assert.notEqual(renamed.shippingName, byName.shippingName);
  assert.equal(renamed.profileName, `${renamed.shippingFirstName} ${renamed.shippingLastName}`);
  const [byEmail] = generateConfiguredProfiles({ ...createProfileConfiguration('home'), naming: { mode: 'email', text: '' } }, [group], [], [], seededRandom(5));
  const reemailed = synchronizeGeneratedProfile(byEmail, regenerateSyntheticField(byEmail, 'email', [byEmail], seededRandom(6)));
  assert.notEqual(reemailed.email, byEmail.email);
  assert.equal(reemailed.profileName, reemailed.email);
  assert.equal(reemailed.coreIdentity?.email, reemailed.email);
});
test('pasted mailboxes trim whitespace, detect case-insensitive duplicates and syntax errors, and cap quantity', () => {
  assert.deepEqual(validateQuickEmails(' one@example.com \r\n two@example.com ').emails, ['one@example.com', 'two@example.com']);
  assert.match(validateQuickEmails('a@example.com\nA@example.com').errors.join(' '), /duplicate/);
  assert.match(validateQuickEmails('bad\na..b@example.com').errors.join(' '), /invalid/);
  assert.match(validateQuickEmails(Array.from({length:51}, (_,i) => `p${i}@example.com`).join('\n')).errors.join(' '), /50/);
  assert.match(validateQuickEmails('').errors.join(' '), /at least one/);
});
test('email edits recalculate quantity and preserve unrelated settings while reporting downstream shortages', () => {
  let c = createProfileConfiguration('home'); c.names = { mode:'smart', gender:'masculine', firstName:'Daniel', lastName:'Zephyr', sameInitial:false }; c.shipping = shipping;
  const twentyFive = Array.from({ length: 25 }, (_, i) => `p${i + 1}@example.com`).join('\n');
  c = updateConfiguration(c, { section:'email', value:{mode:'paste', text:twentyFive} });
  assert.equal(c.quantity, 25); assert.deepEqual(c.shipping, shipping);
  assert.match(configurationErrors(c,[group],[],[]).join(' '), /distinct surnames/);
});
test('curated names prioritize nicknames, spellings, and optional same-initial fallback with gender filtering', () => {
  const config = { mode:'smart' as const, gender:'masculine' as const, firstName:'Daniel', lastName:'Hatab', sameInitial:false };
  assert.deepEqual(firstNameCandidates(config).slice(0,5), ['Dan', 'Danny', 'Dani', 'Danial', 'Danyal']);
  assert.ok(!firstNameCandidates(config).includes('David'));
  assert.ok(firstNameCandidates({...config, sameInitial:true}).includes('David'));
  assert.ok(!firstNameCandidates({...config, gender:'feminine', sameInitial:true}).includes('Dan'));
  assert.ok(firstNameCandidates({...config, gender:'feminine', sameInitial:true}).includes('Deborah'));
  const names = generateNames(config, 10); assert.equal(new Set(names.map(n=>n.lastName)).size,10); assert.ok(names.every(n => n.lastName.startsWith('H')));
  assert.throws(() => generateNames({...config,lastName:'Zephyr'}, 50), /Only 1/);
});
test('seeded generation reproduces fields while allocating fresh record identifiers', () => {
  const c = {...createProfileConfiguration('home'), quantity:50};
  const a = generateConfiguredProfiles(c,[group],[],[],seededRandom(42)), b = generateConfiguredProfiles(c,[group],[],[],seededRandom(42));
  assert.deepEqual(a.map(p=>[p.shippingName,p.shippingPhone,p.email,p.shippingAddress1]), b.map(p=>[p.shippingName,p.shippingPhone,p.email,p.shippingAddress1]));
  assert.notEqual(a[0].id,b[0].id);
});

test('nickname matching resolves both directions across the expanded name dataset', () => {
  const c = {mode:'smart' as const, gender:'mixed' as const, firstName:'Danny', lastName:'Hatab', sameInitial:false};
  assert.equal(firstNameCandidates(c)[0], 'Daniel');
  assert.deepEqual(firstNameCandidates({...c, gender:'feminine'}), []);
  assert.ok(firstNameCandidates({...c, firstName:'Patricia'}).includes('Patty'));
  assert.ok(firstNameCandidates({...c, firstName:'Patty'}).includes('Patricia'));
  assert.ok(firstNameCandidates({...c, firstName:'Abigail'}).includes('Abby'));
  assert.ok(firstNameCandidates({...c, firstName:'Abby'}).includes('Abigail'));
  assert.ok(firstNameCandidates({...c, firstName:'Pat', gender:'feminine'}).includes('Patricia'));
  assert.ok(!firstNameCandidates({...c, firstName:'Pat', gender:'feminine'}).includes('Patrick'));
  assert.ok(NICKNAME_DATA_STATS.names >= 2000);
  assert.ok(NICKNAME_DATA_STATS.relationships >= 2800);
});

test('phone input formats partial numbers and preserves actual digits, extensions and international inputs', () => {
  assert.equal(formatPhoneInput('9732345678'), '(973) 234-5678');
  assert.equal(formatPhoneInput('+1 (973) 234-5678'), '(973) 234-5678');
  assert.equal(formatPhoneInput('9732'), '(973) 2');
  assert.equal(formatPhoneInput(''), '');
  assert.equal(normalizePhone(formatPhoneInput('9732345678 ext 42')), '9732345678 ext 42');
  assert.equal(formatPhoneInput('973234567899'), '973234567899');
  assert.equal(formatPhoneInput('+44 20 7946 0958', 'GB'), '+44 20 7946 0958');
  assert.equal(formatPhoneInput('+44 20 7946 0958'), '+44 20 7946 0958');
});

test('phone generation uses the main number when an extension is present', () => {
  const phone = '+1 (973) 555-0123 ext. 42';
  assert.equal(phoneAreaCode(phone), '973');
  assert.match(jigPhoneKeepingArea(phone, 'US', seededRandom(2)), /^\(973\) \d{3}-\d{4}$/);
  const config = createProfileConfiguration('home');
  config.shipping = { ...shipping, phone, phoneMode: 'jig' };
  const [row] = generateConfiguredProfiles(config, [group], [], [], seededRandom(2));
  assert.match(row.shippingPhone, /^\(973\) \d{3}-\d{4}$/);
  assert.equal(normalizePhone(row.billingPhone!), '9735550123 ext 42');
});

test('custom house batches preserve blank secondary and report reuse across successive batches', () => {
 const c={...createProfileConfiguration('home'),quantity:2,shipping:{...shipping,address1:'24 Fisk Road',address2:'',addressType:'house' as const}};
 const rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(2));
 assert.deepEqual(new Set(rows.map(p=>p.shippingAddress1)),new Set(['24 Fisk Road','24 Fisk Rd']));
 assert.ok(rows.every(p=>p.shippingAddress2==='' && !p.syntheticAddressDescriptor && p.baseAddress?.address1==='24 Fisk Road' && p.status==='complete'));
 assert.equal(new Set(rows.map(equivalentAddressKey)).size,1);
 assert.ok(generateConfiguredProfiles(c,[group],[],rows,seededRandom(2)).every(p=>p.addressRepresentation?.reused));
 assert.deepEqual(draftCommitErrors(rows,[],'home',[]),[]);
});
test('postal formatting preserves house, unit, locality and phone digits; shared destinations are equivalent', () => {
  assert.deepEqual(formatAddress('123 North Main Street Apt 007A'), {formattedAddress1:'123 N Main St', formattedAddress2:'Apt 007A'});
  assert.equal(detectAddressType('123 Main St'), 'house'); assert.equal(detectAddressType('123 Main St Unit 7'), 'apartment');
  const c = {...createProfileConfiguration('home'), quantity:10, shipping};
  const rows=generateConfiguredProfiles(c,[group],[],[],seededRandom(1));
  assert.ok(rows.every(p=>formatAddress(p.shippingAddress1,p.shippingAddress2).formattedAddress1==='123 N Main St' && parsePropertyAddress(p.shippingAddress1,p.shippingAddress2).unitIdentifier==='007A' && p.shippingPhone==='(212) 234-5678' && p.shippingZip==='01234'));
  assert.ok(new Set(rows.map(p=>[p.shippingAddress1,p.shippingAddress2].join('|'))).size > 1);
  assert.equal(new Set(rows.map(equivalentAddressKey)).size,2);
  assert.notEqual(equivalentAddressKey(rows[0]),equivalentAddressKey({...rows[0],shippingAddress1:'123 North Main Street '+shipping.address2.replace('Apartment','Unit'),shippingAddress2:''}));
  assert.notEqual(equivalentAddressKey(rows[0]),equivalentAddressKey({...rows[0],shippingAddress1:'124 Main St'}));
  assert.deepEqual(draftCommitErrors(rows,[],'home',[]),[]);
});
test('invalid secondary addresses and phone numbers fail validation without inventing replacements', () => {
  assert.ok(shippingErrors({...shipping,address2:'Apt'}).length);
  assert.ok(shippingErrors({...shipping,address1:'123 Main St Apt 2',address2:'Unit 3'}).some(e=>e.includes('conflicting')));
  assert.ok(shippingErrors({...shipping,state:'XX'}).some(e=>e.includes('state')));
  assert.ok(shippingErrors({...shipping,address2:'',addressType:'apartment'}).length);
  assert.equal(normalizePhone('+1 (212) 234-5678'), '2122345678');
  assert.throws(()=>normalizePhone('1112345678'),/area code/);
  assert.throws(()=>normalizePhone('2121234567'),/exchange/);
  assert.throws(()=>syntheticPhone(100),/exhausted/);
  assert.equal(new Set(Array.from({length:50},(_,i)=>syntheticPhone(i))).size,50);
  const pool=enumerateAddressVariations('123 Main Street','',{addressType:'house',allowSyntheticDescriptors:true,additionalMode:'mixed',additionalTechniques:['prefix','digits','spelling']});
  assert.equal(pool.length,2); assert.ok(pool.every(p=>!p.address2 && !p.synthetic && p.tier==='street' && /^123 Main (Street|St)$/.test(p.address1)));
});
test('one card requires the cardholder billing; several cards rotate with their own saved billing', () => {
  const c = {...createProfileConfiguration('home'),quantity:10};
  const real={...card,isTest:false};
  c.payment={mode:'saved',cardIds:[real.id],purpose:'real',authorized:true};
  // The shipping address may be used as billing (not recommended); the cardholder is still the billing name.
  assert.deepEqual(configurationErrors(c,[group],[real],[]),[]);
  assert.ok(generateConfiguredProfiles(c,[group],[real],[],seededRandom(1)).every(p=>p.billingName===real.cardholderName && p.billingAddress1===p.baseAddress?.address1 && p.status==='complete'));
  c.billing={...shipping,mode:'custom',firstName:'Daniel',lastName:'Hatab'};
  const realRows=generateConfiguredProfiles(c,[group],[real],[],seededRandom(1));
  assert.ok(realRows.every(p=>p.cardId===real.id && p.billingAddress1==='123 N Main St' && p.billingName==='Daniel Hatab'));
  assert.deepEqual(draftCommitErrors(realRows,[],'home',[real]),[]);
  c.shipping = {...shipping,phone:'9732345678'};
  const differentPhones=generateConfiguredProfiles(c,[group],[real],[],seededRandom(1));
  assert.ok(differentPhones.every(p=>p.shippingPhone==='(973) 234-5678' && p.billingPhone==='(212) 234-5678'));
  // Three saved cards across six profiles: each card is used twice, each with its own billing.
  const vault=['Ann Lee','Bob Ray','Cy Fox'].map((name,i)=>({...real,id:`c${i}`,nickname:`Card ${i}`,cardholderName:name,last4:`000${i}`,encryptedCardCvv:`cvv${i}`,
    billing:{address1:`${i+1}00 Main St`,city:'Albany',state:'NY',zip:'12207',country:'US',phone:`(518) 555-010${i}`}}));
  const multi={...createProfileConfiguration('home'),quantity:6};
  multi.payment={mode:'saved',cardIds:vault.map(v=>v.id),purpose:'real',authorized:true};
  multi.billing={...multi.billing,mode:'custom',firstName:'Ann',lastName:'Lee'};
  assert.match(configurationErrors(multi,[group],vault,[]).join(' '),/own saved billing/);
  multi.billing.mode='card';
  const rows=generateConfiguredProfiles(multi,[group],vault,[],seededRandom(2));
  assert.deepEqual(rows.map(p=>p.cardId),['c0','c1','c2','c0','c1','c2']);
  rows.forEach((p,i)=>{ const v=vault[i%3];
    assert.equal(p.billingName,v.cardholderName); assert.equal(p.billingAddress1,v.billing.address1); assert.equal(p.billingPhone,v.billing.phone);
    assert.equal(p.encryptedCardCvv,v.encryptedCardCvv); assert.equal(p.billingSameAsShipping,false); assert.equal(p.status,'complete',String(p.incompleteReasons)); });
  assert.deepEqual(draftCommitErrors(rows,[],'home',vault),[]);
  assert.match(configurationErrors(multi,[group],[...vault.slice(0,2),{...vault[2],billing:undefined}],[]).join(' '),/"Card 2" has no saved billing/);
});

test('a new card entered without saving is used for the batch but not linked to Card Vault', () => {
  const c = createProfileConfiguration('home'); c.payment.mode = 'add';
  assert.match(configurationErrors(c,[group],[],[],4).join(' '), /Finish entering the new card/);
  c.payment.mode = 'saved';
  assert.match(configurationErrors(c,[group],[],[],4).join(' '), /Select at least one saved card/);
  c.payment.mode = 'later';
  assert.deepEqual(configurationErrors(c,[group],[],[],4), []);
  const fresh: CardReference = {...card,id:'unsaved-1',isTest:false,cardholderName:'Ann Lee',encryptedCardNumber:'enc-pan',encryptedCardCvv:'enc-cvv',
    billing:{address1:'9 Elm St',city:'Albany',state:'NY',zip:'12207',country:'US',phone:'(518) 555-0199'}};
  const add={...createProfileConfiguration('home'),quantity:3};
  add.payment={mode:'add',cardIds:[],purpose:'real',authorized:true,newCard:fresh};
  add.billing={...add.billing,mode:'card'};
  const rows=generateConfiguredProfiles(add,[group],[],[],seededRandom(3));
  assert.ok(rows.every(p=>p.cardId===undefined && p.coreIdentity?.payment.cardId===undefined && p.encryptedCardNumber==='enc-pan' && p.encryptedCardCvv==='enc-cvv' && p.billingAddress1==='9 Elm St' && p.billingName==='Ann Lee'));
  assert.deepEqual(draftCommitErrors(rows,[],'home',[]),[]);
});
test('migration preserves records and IDs, repairs orphan references and guarantees a group', () => {
  assert.equal(migrateProfileLibrary({groups:[],profiles:[]}).groups.length,1);
  const [p]=generateQuickRandom(1,'lost');
  const result=migrateProfileLibrary({groups:[group],profiles:[p,{...p,id:'blank',groupId:''}],cards:[{...card,encryptedCardCvv:'encrypted',cvv:'123'} as typeof card]});
  assert.equal(result.profiles.length,2); assert.ok(result.groups.some(g=>g.id==='lost')); assert.equal(result.profiles[0].id,p.id); assert.equal(result.profiles[1].groupId,group.id);
  assert.equal(result.cards[0].encryptedCardCvv,'encrypted'); assert.equal('cvv' in result.cards[0],false);
  assert.deepEqual(withoutSecurityCodes({templates:[DEFAULT_TEMPLATE]}).templates[0],DEFAULT_TEMPLATE);
});
test('cards saved with billing and CVV load both when assigned, generated, or edited', () => {
  setup();
  const billed: CardReference = { ...card, id: 'billed', isTest: false, cardholderName: 'Jane Payer', encryptedCardCvv: 'enc-cvv', encryptedCardNumber: 'enc-pan',
    billing: { address1: '500 Broadway', address2: 'Ste 101', city: 'New York', state: 'NY', zip: '10012', country: 'US', phone: '(212) 555-0100' } };
  const drafts = generateConfiguredProfiles({ ...createProfileConfiguration('home'), quantity: 3 }, [group], [], [], seededRandom(4));
  useProfileStore.setState({ profiles: drafts, cards: [billed] });
  useProfileStore.getState().assignCardToProfiles(billed.id, drafts.map(p => p.id));
  for (const p of useProfileStore.getState().profiles) {
    assert.equal(p.encryptedCardCvv, 'enc-cvv'); assert.equal(p.coreIdentity?.payment.encryptedCardCvv, 'enc-cvv');
    assert.equal(p.billingSameAsShipping, false); assert.equal(p.billingName, 'Jane Payer'); assert.equal(p.billingAddress1, '500 Broadway');
    assert.equal(p.billingZip, '10012'); assert.equal(p.billingPhone, '(212) 555-0100'); assert.equal(p.coreIdentity?.billingName, 'Jane Payer');
    assert.notEqual(p.status, 'incomplete', String(p.incompleteReasons));
  }
  useProfileStore.getState().updateCard(billed.id, { billing: { ...billed.billing!, address1: '1 Main St' } });
  assert.ok(useProfileStore.getState().profiles.every(p => p.billingAddress1 === '1 Main St'));
  // Wizard billing is prefilled from the card and generation keeps the reviewed values.
  const c = { ...createProfileConfiguration('home'), quantity: 2 };
  c.payment = { mode: 'saved', cardIds: [billed.id], purpose: 'real', authorized: true };
  c.billing = { ...c.billing, ...billed.billing!, address2: 'Ste 101', phone: '(212) 555-0100', mode: 'custom', firstName: 'Jane', lastName: 'Payer' };
  const rows = generateConfiguredProfiles(c, [group], [billed], [], seededRandom(5));
  assert.ok(rows.every(p => p.billingAddress1 === '500 Broadway' && p.billingCity === 'New York' && p.encryptedCardCvv === 'enc-cvv'));
  assert.deepEqual(draftCommitErrors(rows, [], 'home', [billed]), []);
});
test('store prevents last-group deletion, deletes a group with its profiles, and preserves names on rename', () => {
  setup(); useProfileStore.getState().deleteGroup(group.id); assert.equal(useProfileStore.getState().groups.length,1);
  const added=useProfileStore.getState().addGroup('Second','#fff');
  const [p]=generateQuickRandom(1,group.id); const [kept]=generateQuickRandom(1,added.id);
  useProfileStore.setState({profiles:[p,kept],selectedProfileIds:[p.id,kept.id]});
  useProfileStore.getState().updateGroup(group.id,{name:'Renamed',id:'overwritten'});
  assert.equal(useProfileStore.getState().groups.find(g => g.name === 'Renamed')?.id,group.id); assert.equal(useProfileStore.getState().profiles[0].profileName,p.profileName);
  useProfileStore.getState().updateProfile(p.id,{shippingCity:'Boston'});
  useProfileStore.getState().deleteGroup(group.id);
  assert.deepEqual(useProfileStore.getState().groups.map(g=>g.id),[added.id]);
  assert.deepEqual(useProfileStore.getState().profiles.map(x=>x.id),[kept.id]);
  assert.deepEqual(useProfileStore.getState().selectedProfileIds,[kept.id]);
  // Deletion is permanent: undoing the earlier edit must not bring the profile back elsewhere.
  useProfileStore.getState().undo();
  assert.deepEqual(useProfileStore.getState().groups.map(g=>g.id),[added.id]);
  assert.deepEqual(useProfileStore.getState().profiles.map(x=>x.id),[kept.id]);
});
test('cancellation, selected saves, repeated commits, live conflicts and security-code stripping are atomic', () => {
  setup(); const drafts=generateConfiguredProfiles({...createProfileConfiguration('home'),quantity:10},[group],[],[],seededRandom(1));
  useProfileStore.getState().stagePreview(drafts,'home','new',false); assert.equal(useProfileStore.getState().profiles.length,0);
  useProfileStore.getState().setPreview(null); assert.equal(useProfileStore.getState().profiles.length,0);
  useProfileStore.getState().stagePreview(drafts,'home','new',false); let staged=useProfileStore.getState().preview!.profiles;
  assert.equal(useProfileStore.getState().commitPreview([staged[0],staged[4]],'home'),undefined);
  assert.equal(useProfileStore.getState().profiles.length,2); assert.match(useProfileStore.getState().commitPreview(staged,'home')!,/destination/);
  useProfileStore.getState().stagePreview([drafts[1]],'home','new',false); staged=useProfileStore.getState().preview!.profiles;
  useProfileStore.setState(s=>({profiles:[...s.profiles,{...drafts[1],id:'concurrent'}]}));
  assert.match(useProfileStore.getState().commitPreview(staged,'home')!,/already used/);
  assert.equal(useProfileStore.getState().profiles.length,3);
  const edited=mergeProfileUpdates(staged[0],{email:'edited@example.com'}); assert.equal(edited.coreIdentity?.email,'edited@example.com');
  assert.equal(useProfileStore.getState().profiles.some(p=>p.email==='edited@example.com'),false);
  // Repeated full names and emails warn but never block saving.
  assert.deepEqual(draftCommitErrors([{...edited,profileName:'Unique label'}],[{...edited,id:'other-id',email:'different@example.com',profileName:'Other label'}],'home',[]),[]);
  assert.match(draftCommitWarnings([{...edited,profileName:'Unique label'}],[{...edited,id:'other-id',email:'different@example.com',profileName:'Other label'}],'home')[edited.id].join(' '),/Full name already in this group/);
  const persisted=JSON.stringify(withoutSecurityCodes({profiles:[{...edited,cvv:'secret',encryptedCardCvv:'kept',coreIdentity:{...edited.coreIdentity!,payment:{cvv:'nested-plain',encryptedCardCvv:'nested-encrypted'}}}]}));
  assert.ok(!persisted.includes('secret') && !persisted.includes('nested-plain') && persisted.includes('"kept"') && persisted.includes('nested-encrypted'));
});
test('regeneration is restricted to synthetic fields and remains bounded', () => {
  const [p]=generateConfiguredProfiles(createProfileConfiguration('home'),[group],[],[],seededRandom(1));
  assert.notEqual(regenerateSyntheticField(p,'email',[],seededRandom(3)).email,p.email);
  assert.throws(()=>regenerateSyntheticField({...p,syntheticFields:[]},'address',[]),/Only synthetic/);
});

test('rehydration migrates every record, preserves preferences and cleans nested recovery credentials', async () => {
  setup();
  const [p] = generateConfiguredProfiles(createProfileConfiguration('home'), [group], [], [], seededRandom(2));
  const saved = { profiles:[{...p,cvv:'secret',cardNumber:'4111111111111111'}],groups:[group],cards:[{...card,cvv:'vault-secret',encryptedCardCvv:'vault-encrypted'}],generationPreferences:{emailMode:'paste',emailPasteVal:'saved@example.com'}, restoreRecovery:{profiles:[{...p,cvv:'recovery-secret'}],groups:[group],cards:[],savedAddresses:[],savedLists:[],templates:[DEFAULT_TEMPLATE],activeTemplateId:DEFAULT_TEMPLATE.id,filterGroupId:'home'} };
  memory.set('profileforge_storage', JSON.stringify({state:saved,version:1}));
  await useProfileStore.persist.rehydrate();
  const current=useProfileStore.getState();
  assert.equal(current.profiles[0].id,p.id); assert.equal(current.groups[0].id,group.id);
  assert.equal(current.generationPreferences.emailPasteVal,'saved@example.com');
  assert.equal(current.filterGroupId,'all');
  const persisted=memory.get('profileforge_storage')!;
  assert.equal(JSON.parse(persisted).version,2);
  assert.ok(!persisted.includes('secret') && !persisted.includes('4111111111111111') && persisted.includes('vault-encrypted'));
});

test('undo after group deletion keeps valid references and duplicated profiles remain editable drafts', () => {
  setup(); const store=useProfileStore.getState();
  const other=store.addGroup('Second','#fff');
  const [p]=generateConfiguredProfiles(createProfileConfiguration('home'),[group],[],[],seededRandom(4));
  // A profile moved into the group after an Undo point is deleted with it too.
  const moved={...p,id:'moved',profileName:'Moved',groupId:other.id};
  useProfileStore.setState({profiles:[p,moved]});
  store.updateProfile(p.id,{shippingCity:'Boston'});
  useProfileStore.setState(s=>({profiles:s.profiles.map(x=>x.id==='moved'?{...x,groupId:group.id}:x)}));
  store.deleteGroup(group.id); store.undo();
  assert.deepEqual(useProfileStore.getState().profiles,[]);
  assert.deepEqual(useProfileStore.getState().groups.map(g=>g.id),[other.id]);
  useProfileStore.setState({profiles:[p],groups:[group,other]});
  store.duplicateProfile(p.id); const staged=useProfileStore.getState().preview!.profiles[0];
  const edited=mergeProfileUpdates(staged,{email:'clone@example.com',shippingFirstName:'Alex'});
  assert.equal(store.commitPreview([{...edited,status:'complete',incompleteReasons:[]}],group.id),undefined);
  assert.equal(useProfileStore.getState().profiles.length,2);
  assert.equal(useProfileStore.getState().profiles.find(row=>row.id===p.id)?.email,p.email);
});

for (const quantity of [1, 10, 50]) test(`confirmed random creation directly saves ${quantity} profiles without opening a draft review`, () => {
  setup();
  useProfileStore.setState({cards:[card],bulkModalOpen:true,searchQuery:'previous search',filterStatus:'error',incompleteView:true});
  useProfileStore.getState().setGenerationPreference('emailMode','paste');
  useProfileStore.getState().setGenerationPreference('emailPasteVal','saved-person@example.com');
  const rows=useProfileStore.getState().createRandomProfiles(quantity,group.id);
  const current=useProfileStore.getState();
  assert.equal(rows.length,quantity); assert.equal(current.profiles.length,quantity);
  assert.equal(current.preview,null); assert.equal(current.bulkModalOpen,false);
  assert.equal(current.filterGroupId,group.id); assert.equal(current.activeTab,'profiles');
  assert.equal(current.searchQuery,''); assert.equal(current.filterStatus,'all'); assert.equal(current.incompleteView,false);
  assert.deepEqual(draftCommitErrors(rows,[],group.id,[]),[]);
  assert.ok(rows.every(p=>p.creationMethod==='random' && !p.cardId && p.email.endsWith('@example.invalid') && p.billingSameAsShipping && p.syntheticFields?.includes('address')));
  assert.ok(!JSON.stringify(rows).includes('saved-person@example.com'));
  assert.equal(new Set(rows.map(p=>p.id)).size,quantity);
  const persisted=JSON.parse(memory.get('profileforge_storage')!).state;
  assert.equal(persisted.profiles.length,quantity); assert.equal(persisted.preview,undefined);
  current.undo(); assert.equal(useProfileStore.getState().profiles.length,0);
});

test('direct random creation validates the entire batch before writing and continues numbering', () => {
  setup();
  const store=useProfileStore.getState();
  const first=store.createRandomProfiles(10,group.id);
  for (const quantity of [0,51,1000,NaN,1.5]) assert.throws(()=>store.createRandomProfiles(quantity,group.id),/count/);
  assert.throws(()=>store.createRandomProfiles(1,'removed-group'),/group/);
  assert.deepEqual(useProfileStore.getState().profiles,first);
  const second=store.createRandomProfiles(1,group.id);
  assert.equal(second[0].profileName,'Group11');
  assert.equal(useProfileStore.getState().profiles.length,11);
  assert.equal(new Set(useProfileStore.getState().profiles.map(p=>p.email)).size,11);
  assert.equal(useProfileStore.getState().preview,null);
});

test('saved advanced address consent, bands and reservations survive backup restore and hydration', async () => {
  setup();
  const config={...createProfileConfiguration(group.id),method:'custom' as const,quantity:50,shipping:{...shipping,address1:'123 Main Street',address2:'Building B Floor A Room C Department 2 Apartment 320',addressType:'auto' as const}};
  const rows=generateConfiguredProfiles(config,[group],[],[],seededRandom(15),{allowAdvanced:true});
  rows[0]={...rows[0],addressRepresentation:undefined,addressJigMode:'advanced',addressAdvancedConfirmed:true};
  useProfileStore.getState().stagePreview(rows,group.id,'new',false,50);
  assert.equal(useProfileStore.getState().commitPreview(useProfileStore.getState().preview!.profiles,group.id),undefined);
  const saved=JSON.parse(JSON.stringify(useProfileStore.getState().profiles));
  const backup=useProfileStore.getState().exportAllDataJson();
  setup();
  assert.equal(useProfileStore.getState().importAllDataJson(backup),true);
  assert.deepEqual(useProfileStore.getState().profiles,saved);
  const persisted=memory.get('profileforge_storage')!;
  setup(); memory.set('profileforge_storage',persisted);
  await useProfileStore.persist.rehydrate();
  assert.deepEqual(useProfileStore.getState().profiles,saved);
  const next=generateConfiguredProfiles({...config,quantity:10},[group],[],useProfileStore.getState().profiles,seededRandom(16),{allowAdvanced:true});
  // Supported component forms remain available without invented bands.
  assert.deepEqual(next.map(p=>p.addressJigBand),Array(10).fill(0));
  const malformed=JSON.parse(backup); malformed.profiles[malformed.profiles.findIndex((p:any)=>p.addressJigMode==='advanced')].addressAdvancedConfirmed='yes';
  assert.equal(useProfileStore.getState().importAllDataJson(JSON.stringify(malformed)),false);
  assert.deepEqual(useProfileStore.getState().profiles,saved);
});

test('profile names follow the group, the email, or custom text with continuing numbers', () => {
  const saved=[{...generateConfiguredProfiles(createProfileConfiguration('home'),[group],[],[],seededRandom(4))[0],profileName:'Nike3'}];
  const custom=generateConfiguredProfiles({...createProfileConfiguration('home'),quantity:2,naming:{mode:'custom',text:'Nike'}},[group],[],saved,seededRandom(5));
  assert.deepEqual(custom.map(p=>p.profileName),['Nike4','Nike5']);
  assert.deepEqual(profileNamePreview({mode:'custom',text:'Nike'},group,saved,2),['Nike4','Nike5']);
  const byEmail=generateConfiguredProfiles({...updateConfiguration(createProfileConfiguration('home'),{section:'email',value:{mode:'paste',text:'a@example.com\nb@example.com'}}),naming:{mode:'email',text:''}},[group],[],[],seededRandom(6));
  assert.deepEqual(byEmail.map(p=>p.profileName),['a@example.com','b@example.com']);
  assert.match(configurationErrors({...createProfileConfiguration('home'),naming:{mode:'custom',text:' '}},[group],[],[],0).join(' '),/text to start each profile name/);
  assert.equal(generateConfiguredProfiles({...createProfileConfiguration('home'),quantity:1},[group],[],[],seededRandom(7))[0].profileName.startsWith(group.name),true);
});
test('pasted emails already in the library warn instead of blocking', () => {
  const [saved]=generateConfiguredProfiles(createProfileConfiguration('home'),[group],[],[],seededRandom(8));
  const reused={...saved,email:'taken@example.com'};
  const config=updateConfiguration(createProfileConfiguration('home'),{section:'email',value:{mode:'paste',text:'taken@example.com\nfree@example.com'}});
  assert.deepEqual(configurationErrors(config,[group],[],[reused],1),[]);
  assert.match(configurationWarnings(config,[reused],1).join(' '),/already used in this group/);
  const drafts=generateConfiguredProfiles(config,[group],[],[reused],seededRandom(9));
  assert.equal(drafts.length,2);
  assert.deepEqual(draftCommitErrors(drafts,[reused],'home',[]),[]);
  assert.match(draftCommitWarnings(drafts,[reused],'home')[drafts[0].id].join(' '),/Email already used in this group/);
  // The same email in another group (another site) is normal and not reported.
  const elsewhere={...reused,groupId:'other-group'};
  assert.deepEqual(configurationWarnings(config,[elsewhere],1),[]);
  assert.ok(!(draftCommitWarnings(drafts,[elsewhere],'home')[drafts[0].id] ?? []).some(w=>/Email already used/.test(w)));
  const sameSurname=drafts.map(p=>({...p,shippingLastName:'Twice',shippingName:`${p.shippingFirstName} Twice`}));
  assert.deepEqual(draftCommitErrors(sameSurname,[reused],'home',[]),[]);
  assert.ok(Object.values(draftCommitWarnings(sameSurname,[reused],'home')).flat().some(w=>/Last name repeated|Full name repeated/.test(w)));
});
test('custom shipping can keep the phone or jig it within its area code while billing keeps the real number', () => {
  const custom = (phoneMode: 'keep' | 'jig') => ({ ...createProfileConfiguration('home'), method: 'custom' as const, quantity: 4,
    shipping: { mode: 'custom' as const, address1: '24 Fisk Road', address2: 'Apt 100', city: 'Albany', state: 'NY', zip: '12207', country: 'US', phone: '9735550123', addressType: 'auto' as const, phoneMode } });
  const kept = generateConfiguredProfiles(custom('keep'), [group], [], [], seededRandom(21));
  assert.ok(kept.every(p => p.shippingPhone === '(973) 555-0123'));
  const jigged = generateConfiguredProfiles(custom('jig'), [group], [], [], seededRandom(22));
  assert.equal(new Set(jigged.map(p => p.shippingPhone)).size, 4);
  assert.ok(jigged.every(p => /^\(973\) \d{3}-\d{4}$/.test(p.shippingPhone) && p.shippingPhone !== '(973) 555-0123' && !/^\(973\) 555/.test(p.shippingPhone)));
  assert.ok(jigged.every(p => p.billingPhone?.replace(/\D/g, '') === '9735550123' && p.coreIdentity?.phone.replace(/\D/g, '') === '9735550123'));
  assert.ok(jigged.every(p => p.unverifiedFields?.includes('phone')));
  assert.deepEqual(draftCommitErrors(jigged, [], 'home', []), []);
});
test('full-name naming follows the shipping name and numbers repeats', () => {
  const rows = generateConfiguredProfiles({ ...createProfileConfiguration('home'), quantity: 3, naming: { mode: 'fullName', text: '' } }, [group], [], [], seededRandom(23));
  assert.ok(rows.every(p => p.profileName === p.shippingName && p.matchProfileNameToFullName));
  const renamed = mergeProfileUpdates(rows[0], { shippingFirstName: 'Zed' });
  assert.equal(renamed.profileName, `Zed ${rows[0].shippingLastName}`);
});

const phoneIntegrityCard: CardReference = { ...card, encryptedCardNumber: 'encrypted-test-pan', encryptedCardCvv: 'encrypted-test-cvv' };
function phoneIntegrityProfile(origin: 'unified' | 'legacy' | 'imported', billingSameAsShipping: boolean): Profile {
  const profile: Profile = {
    id: 'phone-integrity', profileName: 'Phone integrity', groupId: group.id, onlyOneCheckout: true,
    email: 'phone-integrity@example.invalid', shippingFirstName: 'Alex', shippingLastName: 'Recipient', shippingName: 'Alex Recipient',
    shippingPhone: '8452341111', shippingAddress1: '123 Main Street', shippingAddress2: 'Apt 100',
    shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US',
    billingSameAsShipping, billingFirstName: 'Daniel', billingLastName: 'Hatab', billingName: 'Daniel Hatab', billingPhone: '8459999999',
    billingAddress1: '500 Billing Road', billingAddress2: 'Ste 200', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
    cardId: card.id, cardNickname: card.nickname, cardType: card.brand, nameOnCard: card.cardholderName, cardNumberLast4: card.last4,
    encryptedCardNumber: 'encrypted-test-pan', encryptedCardCvv: 'encrypted-test-cvv', expirationMonth: card.expirationMonth, expirationYear: card.expirationYear,
    ...(origin === 'unified' ? { creationFlow: 'unified' as const } : {}), createdAt: 'created', updatedAt: 'original'
  };
  // Imported records can lack a core snapshot; older generated records can already have one.
  return origin === 'imported' ? profile : preserveCoreIdentity(profile);
}

function assertShippingPhoneOnly(actual: Profile, before: Profile, shippingPhone: string) {
  assert.equal(actual.shippingPhone, shippingPhone);
  assert.equal(actual.billingPhone, before.billingPhone, 'billing phone must remain exactly unchanged');
  assert.deepEqual(actual.coreIdentity, captureCoreIdentity(before), 'payer, contact snapshot and payment identity must stay unchanged');
  assert.equal(actual.groupId, before.groupId);
  assert.equal(actual.billingSameAsShipping, before.billingSameAsShipping);
  for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) {
    assert.equal(actual[`billing${field}`], before[`${before.billingSameAsShipping ? 'shipping' : 'billing'}${field}`]);
  }
}

for (const origin of ['unified', 'legacy', 'imported'] as const) for (const same of [true, false]) {
  const label = `${origin}, billingSameAsShipping=${same}`;

  test(`Preview shipping-phone edits and regeneration preserve billing (${label})`, () => {
    setup();
    useProfileStore.setState({ cards: [phoneIntegrityCard] });
    const original = phoneIntegrityProfile(origin, same);
    const snapshot = structuredClone(original);
    useProfileStore.getState().stagePreview([original], group.id, 'new', false);
    const draft = useProfileStore.getState().preview!.profiles[0];
    // Preview's cell editor submits a partial update; synthetic regeneration submits a diff.
    const edited = mergeProfileUpdates(draft, { shippingPhone: '8452222222' });
    assertShippingPhoneOnly(edited, draft, '8452222222');
    const generated = regenerateSyntheticField({ ...edited, syntheticFields: ['phone'] }, 'phone', [], seededRandom(32));
    const regenerated = synchronizeGeneratedProfile(edited, generated);
    assert.notEqual(regenerated.shippingPhone, edited.shippingPhone);
    assertShippingPhoneOnly(regenerated, draft, generated.shippingPhone);
    assert.deepEqual(original, snapshot, 'editing drafts must not mutate the source');
    assert.equal(useProfileStore.getState().profiles.length, 0);
    assert.equal(useProfileStore.getState().commitPreview([regenerated], group.id), undefined);
    assertShippingPhoneOnly(useProfileStore.getState().profiles[0], draft, generated.shippingPhone);
  });

  test(`single-profile partial and full saves preserve billing (${label})`, () => {
    const original = phoneIntegrityProfile(origin, same);
    const untouched = { ...original, id: 'untouched', profileName: 'Untouched' };
    for (const full of [false, true]) {
      setup();
      useProfileStore.setState({ profiles: [original, untouched], cards: [phoneIntegrityCard] });
      useProfileStore.getState().updateProfile(original.id, { ...(full ? original : {}), shippingPhone: '8452222222' });
      assertShippingPhoneOnly(useProfileStore.getState().profiles[0], original, '8452222222');
      assert.deepEqual(useProfileStore.getState().profiles[1], untouched);
    }
  });

  test(`bulk shipping-phone fields and generated phones preserve billing (${label})`, () => {
    const original = phoneIntegrityProfile(origin, same);
    const untouched = { ...original, id: 'untouched', profileName: 'Untouched' };
    setup();
    useProfileStore.setState({ profiles: [original, untouched], cards: [phoneIntegrityCard] });
    useProfileStore.getState().bulkUpdateProfiles([original.id], { shippingPhone: '8452222222' });
    assertShippingPhoneOnly(useProfileStore.getState().profiles[0], original, '8452222222');
    for (const generated of [false, true]) {
      setup();
      useProfileStore.setState({ profiles: [original, untouched], cards: [phoneIntegrityCard] });
      const plan = planBulkEdit(
        { ...emptyBulkEditForm(), shippingPhone: generated ? '' : '8452222222' },
        generated ? ['phone'] : [], [original], [original, untouched], 'family', seededRandom(33)
      );
      const planned = plan.updates.get(original.id)!;
      assert.notEqual(planned.shippingPhone, original.shippingPhone);
      assertShippingPhoneOnly(planned, original, generated ? planned.shippingPhone : '8452222222');
      useProfileStore.getState().bulkUpdateProfiles([original.id], p => plan.updates.get(p.id)!);
      assertShippingPhoneOnly(useProfileStore.getState().profiles[0], original, planned.shippingPhone);
      assert.deepEqual(useProfileStore.getState().profiles[1], untouched);
    }
  });
}

for (const origin of ['unified', 'legacy', 'imported'] as const) {
  test(`billing edits retain linked payment details and report authoritative card conflicts (${origin})`, () => {
    const linked: CardReference = { ...card, cardholderName: 'Jane Smith', billing: { phone: '(845) 999-9999', address1: '500 Billing Road', city: 'Troy', state: 'NY', zip: '12180', country: 'US' } };
    const payment = phoneIntegrityProfile(origin, false);
    const original: Profile = { ...billingEditProfile(origin), ...Object.fromEntries(paymentFields.map(key => [key, payment[key]])), nameOnCard: 'Jane Smith', coreIdentity: undefined };
    const payer = captureCoreIdentity(original);
    if (origin !== 'imported') original.coreIdentity = payer;
    const snapshot = structuredClone(linked);
    const edited = mergeProfileUpdates(original, { billingName: 'Jane Johnson', billingPhone: '8458888888' });
    assertBillingEdit(edited, original);
    assert.deepEqual(edited.coreIdentity!.payment, payer.payment);
    assert.equal(edited.nameOnCard, 'Jane Smith');
    assert.equal(edited.cardId, linked.id);
    assert.equal(billingContactConflicts(edited, linked).length, 2);
    assert.deepEqual(billingContactConflicts(original, linked), []);
    assert.deepEqual(billingContactConflicts({ ...original, billingPhone: '+1 (845) 999-9999' }, linked), []);
    assert.deepEqual(billingContactConflicts(edited), []);
    assert.deepEqual(billingContactConflicts(edited, { ...linked, id: 'different-card' }), []);
    assert.deepEqual(billingContactConflicts(original, { ...linked, billing: { ...linked.billing!, phone: '8458888888' } }, original), [], 'untouched, previously reviewed billing is outside this edit');
    assert.deepEqual(linked, snapshot);
  });

  test(`individual and cleared billing contact fields are never silently restored (${origin})`, () => {
    const original = billingEditProfile(origin);
    const name = mergeProfileUpdates(original, { billingName: 'Jane Johnson' });
    assert.equal(name.billingName, 'Jane Johnson');
    assert.equal(name.billingPhone, original.billingPhone);
    const phone = mergeProfileUpdates(original, { billingPhone: '8458888888' });
    assert.equal(phone.billingName, original.billingName);
    assert.equal(phone.billingPhone, '8458888888');
    const cleared = mergeProfileUpdates(original, { billingName: '', billingPhone: '' });
    assert.equal(cleared.billingName, '');
    assert.equal(cleared.billingFirstName, '');
    assert.equal(cleared.billingLastName, '');
    assert.equal(cleared.billingPhone, '');
    assert.equal(cleared.nameOnCard, original.nameOnCard);
    assert.ok(billingIdentityIssues(cleared).some(issue => issue.field === 'billingName' && issue.severity === 'error'));
    assert.ok(billingIdentityIssues(cleared).some(issue => issue.field === 'billingPhone' && issue.severity === 'error'));
  });
}

for (const same of [true, false]) {
  test(`explicit unified billing-phone edits still update the payer phone (same=${same})`, () => {
    const original = phoneIntegrityProfile('unified', same);
    const edited = mergeProfileUpdates(original, { shippingPhone: '8452222222', billingPhone: '8458888888' });
    assert.equal(edited.shippingPhone, '8452222222');
    assert.equal(edited.billingPhone, '8458888888');
    assert.deepEqual(edited.coreIdentity, { ...original.coreIdentity!, phone: '8458888888' });
    setup();
    useProfileStore.setState({ profiles: [original], cards: [phoneIntegrityCard] });
    const plan = planBulkEdit({ ...emptyBulkEditForm(), billing: 'set', billingValues: { billingPhone: '8458888888' } }, [], [original], [original]);
    useProfileStore.getState().bulkUpdateProfiles([original.id], p => plan.updates.get(p.id)!);
    const saved = useProfileStore.getState().profiles[0];
    assert.equal(saved.shippingPhone, original.shippingPhone);
    assert.equal(saved.billingPhone, '8458888888');
    assert.deepEqual(saved.coreIdentity, { ...original.coreIdentity!, phone: '8458888888' });
  });

  test(`shipping-phone separation leaves billing-address synchronization unchanged (same=${same})`, () => {
    const original = phoneIntegrityProfile('unified', same);
    const edited = mergeProfileUpdates(original, { shippingPhone: '8452222222', shippingAddress1: '124 Main Street' });
    assert.equal(edited.billingAddress1, same ? '124 Main Street' : original.billingAddress1);
    assert.equal(edited.billingPhone, original.billingPhone);
    assert.deepEqual(edited.coreIdentity, original.coreIdentity);
  });
}

function billingEditProfile(origin: 'unified' | 'legacy' | 'imported', same = false): Profile {
  const profile: Profile = {
    ...phoneIntegrityProfile(origin, same), shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith',
    billingFirstName: 'Jane', billingLastName: 'Smith', billingName: 'Jane Smith',
    cardId: undefined, cardNickname: undefined, cardType: undefined, nameOnCard: undefined, cardNumberLast4: undefined,
    encryptedCardNumber: undefined, encryptedCardCvv: undefined, expirationMonth: undefined, expirationYear: undefined,
    coreIdentity: undefined
  };
  if (origin === 'imported') return profile;
  const identity = captureCoreIdentity(profile);
  identity.payment.nameOnCard = undefined;
  return preserveCoreIdentity(profile, identity);
}

function assertBillingEdit(actual: Profile, original: Profile) {
  assert.equal(actual.billingName, 'Jane Johnson');
  assert.equal(actual.billingFirstName, 'Jane');
  assert.equal(actual.billingLastName, 'Johnson');
  assert.equal(actual.billingPhone, '8458888888');
  assert.equal(actual.coreIdentity?.billingName, 'Jane Johnson');
  assert.equal(actual.coreIdentity?.phone, '8458888888');
  assert.equal(actual.shippingName, 'John Smith');
  assert.equal(actual.shippingPhone, original.shippingPhone);
  assert.equal(actual.nameOnCard, original.nameOnCard);
  assert.equal(actual.id, original.id);
  assert.equal(actual.groupId, original.groupId);
  assert.equal(actual.createdAt, original.createdAt);
  const later = mergeProfileUpdates(actual, { shippingPhone: '8452222222', shippingFirstName: 'Jack' });
  assert.equal(later.billingName, actual.billingName);
  assert.equal(later.billingPhone, actual.billingPhone);
  assert.deepEqual(later.coreIdentity, actual.coreIdentity);
}

for (const origin of ['unified', 'legacy', 'imported'] as const) for (const same of [true, false]) {
  test(`explicit combined and split billing edits survive partial and full saves (${origin}, same=${same})`, () => {
    const original = billingEditProfile(origin, same);
    const snapshot = structuredClone(original);
    for (const full of [false, true]) for (const split of [false, true]) {
      setup();
      useProfileStore.setState({ profiles: [original] });
      useProfileStore.getState().updateProfile(original.id, {
        ...(full ? original : {}),
        ...(split ? { billingFirstName: 'Jane', billingLastName: 'Johnson' } : { billingName: 'Jane Johnson' }),
        billingPhone: '8458888888'
      });
      const saved = useProfileStore.getState().profiles[0];
      assertBillingEdit(saved, original);
      assert.equal(saved.billingSameAsShipping, same);
      for (const field of ['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const) {
        assert.equal(saved[`billing${field}`], original[`${same ? 'shipping' : 'billing'}${field}`]);
      }
    }
    assert.deepEqual(original, snapshot);
  });

  test(`Preview and bulk billing edits preserve supplied contact values (${origin}, same=${same})`, () => {
    // Preview retains its existing structural phone validation; the acceptance example uses an N11 exchange.
    const original = { ...billingEditProfile(origin, same), shippingPhone: '8452341111' };
    setup();
    useProfileStore.setState({ profiles: [original] });
    useProfileStore.getState().stagePreview([original], group.id, 'edit', false);
    const draft = useProfileStore.getState().preview!.profiles[0];
    const edited = mergeProfileUpdates(draft, { billingLastName: 'Johnson', billingPhone: '8458888888' });
    assertBillingEdit(edited, draft);
    assert.equal(useProfileStore.getState().commitPreview([edited], group.id), undefined);
    assertBillingEdit(useProfileStore.getState().profiles[0], draft);
    setup();
    useProfileStore.setState({ profiles: [original] });
    const plan = planBulkEdit({ ...emptyBulkEditForm(), billing: 'set', billingValues: { billingLastName: 'Johnson', billingPhone: '8458888888' } }, [], [original], [original]);
    useProfileStore.getState().bulkUpdateProfiles([original.id], p => plan.updates.get(p.id)!);
    assertBillingEdit(useProfileStore.getState().profiles[0], original);
  });
}
