import test from 'node:test';
import assert from 'node:assert/strict';
import { addressCsvTemplate, cleanSavedAddress, emailFileText, parseAddressCsv, savedAddressesCsv, uniqueAccounts, unusedSavedAccounts, validateEmailList } from '../src/utils/savedLibrary';
import { cardCsvTemplate, cardFormsFromCsv, readCardImport, reviewCardImport } from '../src/utils/cardImport';
import { formatAccount, parseAccounts } from '../src/utils/quickGeneration';
import { configurationErrors, createProfileConfiguration, generateConfiguredProfiles } from '../src/utils/profileCreation';
import { seededRandom } from '../src/utils/generationInputs';
import type { CardReference, Group, SavedAddress, SavedList } from '../src/types';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) } });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useProfileStore } = await import('../src/store/useProfileStore');
const group: Group = { id: 'home', name: 'Home', color: '#6366f1', createdAt: '' };

test('address CSV: template columns, corrections, nickname from address line 1, and other header spellings', () => {
  assert.equal(addressCsvTemplate(), 'Nickname,First Name,Last Name,Address 1,Address 2,City,State,ZIP,Country,Phone\r\n');
  const csv = [addressCsvTemplate().trim(),
    'Home,John,Smith,123 Main St,Apt 4B,New York,NY,10001,US,2125550143',
    ',Jane,Doe,10 Elm St,,Wayne,New Jersey,7470,usa,9735550143',
    '"","","","1 Main St, Rear",Unit 2,Albany,ny,12207,,',
    ',,,,,,,,,'].join('\r\n');
  const { addresses, errors } = parseAddressCsv(csv);
  assert.deepEqual(errors, []);
  assert.deepEqual(addresses.map(a => [a.label, a.firstName, a.state, a.zip, a.country, a.phone]), [
    ['Home', 'John', 'NY', '10001', 'US', '(212) 555-0143'],
    ['10 Elm St', 'Jane', 'NJ', '07470', 'US', '(973) 555-0143'],
    ['1 Main St, Rear', '', 'NY', '12207', 'US', '']
  ]);
  // Other column names from other tools are understood.
  const other = parseAddressCsv('Street,City,Province,Postal Code\r\n5 Oak Ave,Austin,TX,78701');
  assert.deepEqual(other.addresses.map(a => [a.address1, a.state, a.zip]), [['5 Oak Ave', 'TX', '78701']]);
  // Exporting and importing again gives the same addresses.
  const saved = addresses.map((a, i) => ({ ...a, id: `a${i}` }) as SavedAddress);
  assert.deepEqual(parseAddressCsv(savedAddressesCsv(saved)).addresses, addresses);
});

test('address CSV problems are reported per row, and a file without address columns is explained', () => {
  const { addresses, errors } = parseAddressCsv(['Address 1,Address 2,City,State,ZIP,Phone', ',,Austin,TX,78701,', '9 B St,,Austin,Texass,78701,', '1 A St,,Austin,TX,78701,12345'].join('\n'));
  assert.equal(addresses.length, 0);
  assert.match(errors[0], /^Row 2: missing address line 1/);
  assert.match(errors[1], /^Row 3: "Texass" is not a US state/);
  assert.match(errors[2], /^Row 4: .*1231231234/);
  assert.match(parseAddressCsv('Name,Email\nA,b@c.com').errors[0], /needs these columns: Address 1, City, State, ZIP/);
});

test('email lists hold email or email:password lines; passwords are optional and may contain colons', () => {
  assert.deepEqual(parseAccounts('a@x.com\nb@x.com:p:ss word\n c@x.com , d@x.com \n\n'), [{ email: 'a@x.com' }, { email: 'b@x.com', password: 'p:ss word' }, { email: 'c@x.com' }, { email: 'd@x.com' }]);
  assert.equal(formatAccount({ email: 'b@x.com', password: 'pw' }), 'b@x.com:pw');
  assert.deepEqual(validateEmailList('', 'a@example.com').errors, ['Needs a list name before saving.']);
  assert.match(validateEmailList('Catchall', '').errors.join(' '), /at least one email/);
  assert.match(validateEmailList('Catchall', 'a@example.com:pw\nA@example.com\nbad').errors.join(' '), /duplicate.*invalid|invalid.*duplicate/);
  assert.deepEqual(validateEmailList('Catchall', Array.from({ length: 120 }, (_, i) => `user${i}@example.com:pw${i}`).join('\n')).errors, []);
  // Imported files: plain lines, or a CSV with Email and Password columns.
  assert.equal(emailFileText('a@x.com:pw\nb@x.com'), 'a@x.com:pw\nb@x.com');
  assert.equal(emailFileText('Email,Password\r\na@x.com,pw\r\nb@x.com,'), 'a@x.com:pw\nb@x.com');
});

test('saved emails skip ones already used in the destination group, and their passwords reach the profiles', () => {
  const list: SavedList = { id: 'l1', type: 'email', name: 'Catchall', items: ['a@example.com:pa', 'B@example.com', 'c@example.com:pc', 'b@example.com', 'd@example.com'], createdAt: '' };
  const [p] = generateConfiguredProfiles(createProfileConfiguration('home'), [group], [], [], seededRandom(1));
  const existing = [{ ...p, email: 'b@EXAMPLE.com' }, { ...p, id: 'x', groupId: 'other', email: 'a@example.com' }];
  const unused = unusedSavedAccounts(list, 'home', existing);
  assert.deepEqual(unused.map(a => a.email), ['a@example.com', 'c@example.com', 'd@example.com']);
  const config = { ...createProfileConfiguration('home'), method: 'custom' as const, quantity: 2, email: { mode: 'saved' as const, listId: 'l1', text: unused.slice(0, 2).map(formatAccount).join('\n') } };
  assert.deepEqual(configurationErrors(config, [group], [], [], 1), []);
  const rows = generateConfiguredProfiles(config, [group], [], [], seededRandom(2));
  assert.deepEqual(rows.map(r => [r.email, r.password]), [['a@example.com', 'pa'], ['c@example.com', 'pc']]);
  assert.ok(rows.every(r => !r.unverifiedFields?.includes('email') && !r.syntheticFields?.includes('email')));
  assert.match(configurationErrors({ ...config, quantity: 3 }, [group], [], [], 1).join(' '), /Only 2 unused emails left/);
  assert.match(configurationErrors({ ...config, email: { mode: 'saved', text: '' } }, [group], [], [], 1).join(' '), /Choose a saved email list/);
});

test('card CSV: template, brand and expiry handling, and per-row checks like Add Card', async () => {
  assert.match(cardCsvTemplate(), /^Nickname,Cardholder Name,Card Type,Card Number,Exp Month,Exp Year,CVV,Billing Address 1/);
  const csv = [cardCsvTemplate().trim(),
    'Chase,Jane Payer,,4242,8,28,,500 Broadway,,New York,NY,10012,US,2125550100,',
    'Amex Gold,Jane Payer,American Express,1005,12/2030,,,,,,,,,,',
    'Bad,Jane Payer,Visa,12,13,2030,,,,,,,,,'].join('\r\n');
  const { forms } = cardFormsFromCsv(csv);
  assert.deepEqual(forms.map(f => [f.values.brand, f.values.expirationMonth, f.values.expirationYear, f.values.addBilling]), [['Visa', '08', '2028', true], ['Amex', '12', '2030', false], ['Visa', '13', '2030', false]]);
  const existing: CardReference[] = [{ id: 'c', nickname: 'Old', cardholderName: 'Jane Payer', brand: 'Amex', last4: '1005', expirationMonth: '12', expirationYear: '2030', createdAt: '' }];
  const { items, errors } = await readCardImport(csv);
  const review = await reviewCardImport(items, existing);
  assert.deepEqual(review.map(({ status, entry: { row } }) => [row, status]), [[2, 'ready'], [3, 'review']]);
  assert.deepEqual(items.map(({ card }) => [card.nickname, card.last4]), [['Chase', '4242'], ['Amex Gold', '1005']]);
  assert.deepEqual([items[0].card.billing?.city, items[0].card.billing?.phone], ['New York', '(212) 555-0100']);
  assert.match(review[1].reason!, /Possible match/);
  assert.equal(review[1].update, undefined);
  assert.match(errors.join(' '), /Row 4: add the expiry month/);
  // Full numbers and CVVs are encrypted by the desktop app; outside it they are refused per row.
  const browser = await readCardImport(`${cardCsvTemplate().trim()}\r\nFull,Jane Payer,Visa,4111111111111111,08,2028,123,,,,,,,,`);
  assert.match(browser.errors[0], /^Row 2: Full card numbers require the desktop app/);
});

test('card CSV review trusts verified full numbers, handles repeated rows, and preserves omitted saved fields', async () => {
  const existing: CardReference = { id: 'saved', nickname: 'Sample', brand: 'Visa', last4: '4242', cardholderName: 'Casey Fixture',
    expirationMonth: '8', expirationYear: '28', encryptedCardNumber: 'saved-token', encryptedCardCvv: 'old-code-token', createdAt: '' };
  const { id: _id, createdAt: _createdAt, ...card } = existing;
  const identical = { row: 2, card: { ...card, encryptedCardNumber: 'same-token' }, details: { expirationMonth: '08', expirationYear: '2028' } };
  const distinct = { row: 3, card: { ...card, encryptedCardNumber: 'distinct-token' }, details: identical.details };
  const modified = { row: 4, card: { ...card, encryptedCardNumber: 'same-token', encryptedCardCvv: undefined }, details: { expirationMonth: '09' } };
  const repeated = { ...distinct, row: 5 };
  const key = (token: string) => token === 'same-token' ? 'saved-token' : token;
  const seen: string[] = [];
  const review = await reviewCardImport([identical, distinct, modified, repeated], [existing], async ({ number, candidates }) => {
    seen.push(number, ...candidates);
    return { value: candidates.map(token => key(token) === key(number) ? 'same' : 'different') };
  });
  assert.deepEqual(review.map(row => row.status), ['duplicate', 'ready', 'review', 'duplicate']);
  assert.match(review[3].reason!, /choice for row 3/);
  assert.deepEqual(review[2].update, { id: 'saved', changes: { expirationMonth: '09' } });
  assert.ok(seen.length && seen.every(value => /^(?:saved|same|distinct)-token$/.test(value)));
  const unavailable = await reviewCardImport([identical, { ...identical, row: 3 }], [existing], async () => ({ value: ['unavailable'] }));
  assert.equal(unavailable[0].status, 'review');
  assert.equal(unavailable[0].update, undefined);
});

test('saving many addresses or cards at once gives each its own id', () => {
  useProfileStore.setState({ savedAddresses: [], cards: [] });
  const { addresses } = parseAddressCsv('Address 1,City,State,ZIP\n1 A St,Austin,TX,78701\n2 B St,Austin,TX,78701\n3 C St,Austin,TX,78701');
  useProfileStore.getState().addSavedAddresses(addresses);
  useProfileStore.getState().addSavedAddress(addresses[0]);
  assert.equal(new Set(useProfileStore.getState().savedAddresses.map(a => a.id)).size, 4);
  for (let i = 0; i < 20; i++) useProfileStore.getState().addCard({ nickname: `C${i}`, cardholderName: 'A', brand: 'Visa', last4: '4242', expirationMonth: '01', expirationYear: '2030' });
  assert.equal(new Set(useProfileStore.getState().cards.map(c => c.id)).size, 20);
});

test('typed addresses get the same checks as imported ones; email files merge repeats; short CSV rows still import', () => {
  const typed = cleanSavedAddress({ label: ' ', firstName: 'Jo', lastName: 'Lee', phone: '9735550143', address1: '10 Elm St', address2: '', city: 'Wayne', state: 'new jersey', zip: '7470', country: 'US' });
  assert.deepEqual([typed.address?.label, typed.address?.state, typed.address?.zip, typed.address?.phone], ['10 Elm St', 'NJ', '07470', '(973) 555-0143']);
  assert.match(cleanSavedAddress({ label: '', firstName: '', lastName: '', phone: '555', address1: '1 A St', address2: '', city: 'Austin', state: 'TX', zip: '78701', country: 'US' }).error!, /^"555" is not a valid phone number/);
  // Countries without states do not need one.
  assert.ok(cleanSavedAddress({ label: '', firstName: '', lastName: '', phone: '', address1: '10 Downing St', address2: '', city: 'London', state: '', zip: 'SW1A 2AA', country: 'GB' }).address);
  assert.deepEqual(parseAccounts('a@x.com,Secret1\nb@x.com,c@x.com'), [{ email: 'a@x.com', password: 'Secret1' }, { email: 'b@x.com' }, { email: 'c@x.com' }]);
  assert.deepEqual(uniqueAccounts(parseAccounts('a@x.com\nA@x.com:pw\nb@x.com')), [{ email: 'a@x.com', password: 'pw' }, { email: 'b@x.com' }]);
  assert.equal(emailFileText('E-mail,Password\na@x.com,pw'), 'a@x.com:pw');
  const short = parseAddressCsv(`${addressCsvTemplate()}Home,,,1 Main St,,Albany,NY,12207\r\n`);
  assert.deepEqual([short.errors, short.addresses.map(a => a.address1)], [[], ['1 Main St']]);
});
