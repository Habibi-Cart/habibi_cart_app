import test from 'node:test';
import assert from 'node:assert/strict';
import { planSavedAddressJigs } from '../src/utils/addressJigBatch';
import { planCreationNames } from '../src/utils/creationNameSettings';
import { firstNameCandidates, surnameCandidates } from '../src/data/nameVariations';
import { addressCardPlanDetails } from '../src/utils/addressCardAssignments';
import {
  createAddressJigConfiguration,
  withWizardNameControls,
  prepareConfiguredProfiles,
  completeConfiguredProfiles,
  configurationErrors
} from '../src/utils/profileCreation';
import { draftCommitErrors } from '../src/utils/profileWorkflow';
import { reviewExport, verifyExport } from '../src/utils/transferReview';
import { exportProfilesWithCards } from '../src/utils/cardCsv';
import { saveExportFile, summarizeExportIssues } from '../src/utils/profileExport';
import { STANDARD_TEMPLATES } from '../src/data/templates';
import { seededRandom } from '../src/utils/generationInputs';
import type { CardReference, Group, Profile, SavedAddress } from '../src/types';

const sampleCards: CardReference[] = Array.from({ length: 5 }, (_, i) => ({
  id: `card-${i + 1}`,
  nickname: `Sample Visa ${i + 1}`,
  brand: 'Visa',
  cardholderName: 'Daniel Sample',
  last4: `100${i + 1}`,
  cvvNote: '',
  encryptedCardNumber: `enc-num-${i + 1}`,
  encryptedCardCvv: `enc-cvv-${i + 1}`,
  expirationMonth: '08',
  expirationYear: '2029',
  createdAt: '',
  billing: {
    address1: `${100 + i} Billing Street`,
    address2: '',
    city: 'Clifton',
    state: 'NJ',
    zip: '07013',
    country: 'US',
    phone: '2015559999'
  }
}));

const sampleAddresses: SavedAddress[] = [
  { id: 'addr-1', label: 'Dan Home 1', firstName: 'Daniel', lastName: 'Sample', phone: '2015550101', address1: '1455 Valley Way', address2: 'Apt 320', city: 'Clifton', state: 'NJ', zip: '07013', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-2', label: 'Harbor Apt 2', firstName: 'Jessica', lastName: 'Sample', phone: '2015550102', address1: '88 Harbor Loop', address2: 'Apt 4B', city: 'Clifton', state: 'NJ', zip: '07013', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-3', label: 'Patty House', firstName: 'Patty', lastName: 'Sample', phone: '2015550103', address1: '12 Stone Hill Road', address2: '', city: 'Wayne', state: 'NJ', zip: '07470', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-4', label: 'Dan Baba', firstName: 'Nawal', lastName: 'Sample', phone: '2015550104', address1: '44 Cedar Lane', address2: '', city: 'Wayne', state: 'NJ', zip: '07470', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-5', label: 'Leo House', firstName: 'Leonardo', lastName: 'Bitondo', phone: '2015550105', address1: '91 Maple Avenue', address2: '', city: 'Totowa', state: 'NJ', zip: '07512', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-6', label: 'Muska House', firstName: 'Johnathon', lastName: 'Muska', phone: '2015550106', address1: '205 North Oak Street', address2: '', city: 'Totowa', state: 'NJ', zip: '07512', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-7', label: 'Sohil House', firstName: 'Sohil', lastName: 'Patel', phone: '2015550107', address1: '73 Pine Drive', address2: '', city: 'Fairfield', state: 'NJ', zip: '07004', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-8', label: 'Ali House', firstName: 'Ali', lastName: 'Hassan', phone: '2015550108', address1: '26 Bellows Lane', address2: '', city: 'Fairfield', state: 'NJ', zip: '07004', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-9', label: 'Mike House', firstName: 'Michael', lastName: 'Carter', phone: '2015550109', address1: '310 Birch Court', address2: '', city: 'Verona', state: 'NJ', zip: '07044', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } },
  { id: 'addr-10', label: 'Ron House', firstName: 'Ronald', lastName: 'Brooks', phone: '2015550110', address1: '58 Elm Road', address2: '', city: 'Verona', state: 'NJ', zip: '07044', country: 'US', cardAssignment: { cardIds: sampleCards.map(c => c.id), allowReuse: false } }
];

const groups: Group[] = [
  { id: 'old-group', name: 'PKC ACCOUNTS', color: '#8b5cf6', createdAt: '' },
  { id: 'new-group', name: 'New Drop', color: '#6366f1', createdAt: '' }
];

const mockBridge = {
  decryptCardNumber: async (enc: string) => ({ value: `411122223333100${enc.slice(-1)}` }),
  decryptCardCvv: async (enc: string) => ({ value: `12${enc.slice(-1)}` }),
  encryptCardNumber: async (v: string) => ({ value: v }),
  encryptCardCvv: async (v: string) => ({ value: v })
};

test('50-profile / 10-address / 5-per-address / 50-email scenario generates 50 ready profiles out of the box, even after an older group used the same addresses and cards', async () => {
  // Step 1: Generate an older group ('old-group') first using all 10 addresses & 5 cards
  let oldCfg = withWizardNameControls(createAddressJigConfiguration('old-group', 101), true);
  assert.equal(oldCfg.addressJigs?.allowAdvanced, true, 'saved address jigging mixes residential house tags by default');
  oldCfg = {
    ...oldCfg,
    quantity: 50,
    email: {
      mode: 'saved',
      listId: 'list-old',
      text: Array.from({ length: 50 }, (_, i) => `old${i + 1}@example.com:OldPass${i + 1}!`).join('\n')
    },
    addressJigs: { ...oldCfg.addressJigs!, perAddress: 5, phone: 'jig', addresses: sampleAddresses },
    names: {
      ...oldCfg.names,
      components: {
        firstName: { ...oldCfg.names.components!.firstName, mode: 'generate', generationMethod: 'smart' },
        lastName: { ...oldCfg.names.components!.lastName, mode: 'keep' }
      }
    },
    payment: { ...oldCfg.payment, mode: 'address' }
  };
  const oldProfiles = completeConfiguredProfiles(
    prepareConfiguredProfiles(oldCfg, groups, sampleCards, [], seededRandom(11)),
    groups,
    sampleCards,
    []
  );
  assert.equal(oldProfiles.length, 50);
  assert.ok(oldProfiles.every(p => p.status === 'complete'));

  // Step 2: Now create a brand-new group ('new-group') with the SAME 10 addresses, 5 cards (allowReuse=false), and Smart First Name Variation
  let newCfg = withWizardNameControls(createAddressJigConfiguration('new-group', 202), true);
  newCfg = {
    ...newCfg,
    quantity: 50,
    email: {
      mode: 'saved',
      listId: 'list-new',
      text: Array.from({ length: 50 }, (_, i) => `buyer${String(i + 1).padStart(2, '0')}@example.com:Pass${i + 1}!`).join('\n')
    },
    addressJigs: { ...newCfg.addressJigs!, perAddress: 5, phone: 'jig', addresses: sampleAddresses },
    names: {
      ...newCfg.names,
      components: {
        firstName: { ...newCfg.names.components!.firstName, mode: 'generate', generationMethod: 'smart' },
        lastName: { ...newCfg.names.components!.lastName, mode: 'keep' }
      }
    },
    payment: { ...newCfg.payment, mode: 'address' }
  };

  // Verify group-scoped address plan: 50 ready, 50 unique in batch, 0 reused!
  const newGroupExisting = oldProfiles.filter(p => p.groupId === 'new-group');
  const jigPlan = planSavedAddressJigs(newCfg.addressJigs!, newGroupExisting);
  assert.equal(jigPlan.requested, 50);
  assert.equal(jigPlan.total, 50);
  assert.equal(jigPlan.uniqueInBatch, 50);
  assert.equal(jigPlan.reused, 0);
  assert.equal((jigPlan.formattingCount ?? 0) + (jigPlan.houseTagCount ?? 0), 50);

  // Apartments always keep real unit identifier and never use Floor/Level as unit number
  const aptRows = jigPlan.rows.filter(r => r.address.id === 'addr-1' || r.address.id === 'addr-2');
  assert.equal(aptRows.length, 10);
  for (const r of aptRows) {
    const expectedUnit = r.address.id === 'addr-1' ? '320' : '4B';
    assert.ok(`${r.jig.address1} ${r.jig.address2}`.includes(expectedUnit));
    assert.ok(!/\b(Floor|Level)\s+(320|4B)\b/i.test(`${r.jig.address1} ${r.jig.address2}`));
  }

  // Verify Smart Name Variation produces 50 of 50 ready names (including Nawal, Leonardo, Sohil, Jessica, and masculine Ali)
  const namePlan = planCreationNames(newCfg.names, 50, jigPlan.rows, seededRandom(33));
  assert.equal(namePlan.rows.length, 50, 'all 50 profiles have ready name choices without extra checkboxes');
  assert.deepEqual(namePlan.limitations, []);
  assert.deepEqual(configurationErrors(newCfg, groups, sampleCards, oldProfiles), []);

  // Verify card coverage details in new group: 5 selected, 5 eligible, 5/5 assigned (not blocked by old-group!)
  const danCardDetails = addressCardPlanDetails(sampleAddresses[0].cardAssignment, 'addr-1', 5, sampleCards, newGroupExisting);
  assert.equal(danCardDetails.selected, 5);
  assert.equal(danCardDetails.eligible, 5);
  assert.equal(danCardDetails.assigned, 5);
  assert.equal(danCardDetails.waiting, 0);
  assert.deepEqual(danCardDetails.slots.map(s => s.cardId), ['card-1', 'card-2', 'card-3', 'card-4', 'card-5']);

  // Generate & commit against library containing oldProfiles
  const newProfiles = completeConfiguredProfiles(
    prepareConfiguredProfiles(newCfg, groups, sampleCards, oldProfiles, seededRandom(44)),
    groups,
    sampleCards,
    oldProfiles
  );
  assert.equal(newProfiles.length, 50);
  assert.ok(newProfiles.every(p => p.status === 'complete'));
  assert.equal(new Set(newProfiles.map(p => p.email)).size, 50);
  assert.ok(newProfiles.every(p => p.password?.startsWith('Pass')));
  assert.deepEqual(draftCommitErrors(newProfiles, oldProfiles, 'new-group', sampleCards), []);

  // Export all 50 new profiles across all 13 CSV & JSON templates
  const review = reviewExport(newProfiles, false, sampleCards);
  assert.equal(review.profiles.length, 50);
  for (const tpl of STANDARD_TEMPLATES) {
    const out = await exportProfilesWithCards(review.profiles, tpl, sampleCards, mockBridge, groups, { allowCardReferences: true });
    verifyExport(out, review.profiles, tpl);
  }
});

test('Smart name pools: Leonardo includes Leo/Leon, Ali stays masculine, Sohil/Nawal combine same-initial pools, Hatab gets H surnames including Harold', () => {
  const leo = firstNameCandidates({ mode: 'smart', gender: 'mixed', firstName: 'Leonardo', lastName: 'Bitondo', sameInitial: false });
  assert.ok(leo.includes('Leo') && leo.includes('Leon'));

  const ali = firstNameCandidates({ mode: 'smart', gender: 'mixed', firstName: 'Ali', lastName: 'Hassan', sameInitial: true });
  assert.ok(!ali.includes('Alison') && !ali.includes('Allisandra'), 'masculine Ali must not pull feminine Alison/Allisandra parents');
  assert.ok(ali.includes('Aaron') && ali.includes('Adam'));

  const sohil = firstNameCandidates({ mode: 'smart', gender: 'mixed', firstName: 'Sohil', lastName: 'Patel', sameInitial: true });
  assert.ok(sohil.includes('Sohil') && sohil.includes('Sal') && sohil.includes('Santi') && sohil.includes('Sanji'));

  const hatabSurnames = surnameCandidates({ mode: 'smart', gender: 'mixed', firstName: 'Daniel', lastName: 'Hatab', sameInitial: false });
  assert.ok(hatabSurnames.includes('Hatab') && hatabSurnames.includes('Harold') && hatabSurnames.includes('Harrison'));
});

test('saved profiles with compacted $profile payment tokens, directional >256 house pools, and legacy standard houses export cleanly', async () => {
  // Build a directional house profile picking a late descriptor + compacted $profile payment tokens (exact PKC ACCOUNTS screenshot case)
  let cfg = withWizardNameControls(createAddressJigConfiguration('old-group', 55), true);
  const directionalHouse: SavedAddress = {
    id: 'dir-1',
    label: 'North Main House',
    firstName: 'Daniel',
    lastName: 'Sample',
    phone: '2015550177',
    address1: '205 North Oak Street',
    address2: '',
    city: 'Totowa',
    state: 'NJ',
    zip: '07512',
    country: 'US',
    cardAssignment: { cardIds: ['card-1'], allowReuse: true }
  };
  cfg = {
    ...cfg,
    quantity: 5,
    addressJigs: { ...cfg.addressJigs!, perAddress: 5, allowAdvanced: true, secondaryOptions: { addRandomPrefix: true }, addresses: [directionalHouse] },
    payment: { ...cfg.payment, mode: 'address' }
  };
  const generated = completeConfiguredProfiles(prepareConfiguredProfiles(cfg, groups, sampleCards, [], seededRandom(77)), groups, sampleCards, []);
  const compacted = generated.map(p => ({
    ...p,
    coreIdentity: {
      ...p.coreIdentity!,
      payment: {
        ...p.coreIdentity!.payment,
        encryptedCardNumber: '$profile',
        encryptedCardCvv: '$profile'
      }
    }
  }));

  // Also include a pre-addressRepresentation legacy standard house profile
  const legacyHouse: Profile = {
    ...compacted[0],
    id: 'legacy-house-1',
    profileName: 'Legacy House 1',
    shippingAddress1: '12 Stone Hill Rd',
    shippingAddress2: '',
    shippingCity: 'Wayne',
    shippingState: 'NJ',
    shippingZip: '07470',
    baseAddress: { address1: '12 Stone Hill Road', address2: '' },
    addressRepresentation: undefined,
    addressJigSourceKey: undefined,
    addressCardAssignment: undefined,
    syntheticAddressDescriptor: false,
    addressJigMode: 'standard',
    addressJigPropertyType: 'house'
  };

  const all = [...compacted, legacyHouse];
  const review = reviewExport(all, false, sampleCards);
  assert.equal(review.profiles.length, all.length, 'neither $profile tokens nor directional/legacy houses block reviewExport');
  const csv = await exportProfilesWithCards(review.profiles, STANDARD_TEMPLATES[0], sampleCards, mockBridge, groups);
  verifyExport(csv, review.profiles, STANDARD_TEMPLATES[0]);
});

test('saveExportFile uses desktop Save As IPC when available, suppresses success on cancel, and summarizeExportIssues stays compact', async () => {
  const prevWindow = (globalThis as any).window;
  let calls: any[] = [];
  (globalThis as any).window = {
    ...prevWindow,
    desktopApp: {
      saveExportFile: async (input: any) => {
        calls.push(input);
        return { value: { canceled: true } };
      }
    }
  };
  const canceledRes = await saveExportFile('a,b\n1,2\n', 'test.csv', 'text/csv', 'Export profiles');
  assert.equal(canceledRes.canceled, true);
  assert.equal(calls.length, 1);

  (globalThis as any).window.desktopApp.saveExportFile = async (input: any) => {
    calls.push(input);
    return { value: { canceled: false, filename: 'CustomFolderExport.csv', filePath: 'C:\\Exports\\CustomFolderExport.csv' } };
  };
  const savedRes = await saveExportFile('a,b\n1,2\n', 'test.csv', 'text/csv', 'Export profiles');
  assert.equal(savedRes.canceled, false);
  assert.equal(savedRes.filename, 'CustomFolderExport.csv');
  (globalThis as any).window = prevWindow;

  const thirtyIssues = Array.from({ length: 30 }, (_, i) => ({ label: `user${i + 1}@outlook.com`, reason: 'Missing card.' }));
  const summary = summarizeExportIssues(thirtyIssues, 3);
  assert.ok(summary.includes('(+27 more profiles)'));
  assert.ok(summary.length < 220, 'toast summary never grows into a full-screen wall of text');
});
