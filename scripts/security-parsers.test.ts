import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile, SavedAddress } from '../src/types';
import { DEFAULT_TEMPLATE } from '../src/data/templates';
import { escapeCsvCell, exportProfilesToCsv, parseCsvFile } from '../src/utils/csvHandler';
import { verifyExport } from '../src/utils/transferReview';
import { savedAddressesCsv } from '../src/utils/savedLibrary';
import { importProfileRows } from '../src/utils/cardCsv';
import { parseProfileFile } from '../src/utils/profileImport';
import { parseLibraryBackup } from '../src/utils/libraryBackup';
import { withoutSecurityCodes } from '../src/store/libraryMigration';
import { parseSource, serializeSource } from '../src/reviewer/formats';

const baseProfile: Profile = {
  id: 'sec-1',
  profileName: '=CMD("calc")',
  groupId: 'g1',
  onlyOneCheckout: true,
  email: 'user@example.com',
  shippingFirstName: 'Casey',
  shippingLastName: 'Tester',
  shippingName: 'Casey Tester',
  shippingPhone: '+1 (845) 999-9999',
  shippingAddress1: '123 Main St',
  shippingAddress2: '@SUM(A1:A2)',
  shippingCity: 'Troy',
  shippingState: 'NY',
  shippingZip: '12180',
  shippingCountry: 'US',
  billingSameAsShipping: false,
  billingFirstName: 'Robin',
  billingLastName: 'Payer',
  billingName: 'Robin Payer',
  billingPhone: '+1 (845) 999-9999',
  billingAddress1: '500 Billing Rd',
  billingAddress2: '-1+1',
  billingCity: 'Albany',
  billingState: 'NY',
  billingZip: '12207',
  billingCountry: 'US',
  nameOnCard: 'Robin Payer',
  cardType: 'Visa',
  cardNumberLast4: '1111',
  expirationMonth: '08',
  expirationYear: '2030',
  createdAt: '',
  updatedAt: ''
};

test('CSV exports neutralize formula injection while preserving international phone numbers and passing verifyExport', () => {
  assert.equal(escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(escapeCsvCell('+1+1'), "'+1+1");
  assert.equal(escapeCsvCell('-2+3'), "'-2+3");
  assert.equal(escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(escapeCsvCell('  =CMD()'), "'  =CMD()");
  assert.equal(escapeCsvCell('+1 (845) 999-9999', { allowInternationalPhone: true }), '+1 (845) 999-9999');
  assert.equal(escapeCsvCell('+1 (845) 999-9999+CMD()', { allowInternationalPhone: true }), "'+1 (845) 999-9999+CMD()");

  const rawPhoneTemplate = {
    ...DEFAULT_TEMPLATE,
    columns: ['Profile Name', 'Shipping Phone', 'Billing Phone', 'Shipping Address 2', 'Billing Address 2'],
    mappings: {
      'Profile Name': 'profileName',
      'Shipping Phone': 'shippingPhone',
      'Billing Phone': 'billingPhone',
      'Shipping Address 2': 'shippingAddress2',
      'Billing Address 2': 'billingAddress2'
    }
  };
  const csv = exportProfilesToCsv([baseProfile], rawPhoneTemplate);
  verifyExport(csv, [baseProfile], rawPhoneTemplate);
  const parsed = parseCsvFile(csv);
  assert.equal(parsed.rows[0]['Profile Name'], '\'=CMD("calc")');
  assert.equal(parsed.rows[0]['Shipping Address 2'], '\'@SUM(A1:A2)');
  assert.equal(parsed.rows[0]['Billing Address 2'], '\'-1+1');
  assert.equal(parsed.rows[0]['Shipping Phone'], '+1 (845) 999-9999');
  assert.equal(parsed.rows[0]['Billing Phone'], '+1 (845) 999-9999');

  const addresses: SavedAddress[] = [{
    id: 'a1',
    label: '=HYPERLINK("http://evil")',
    firstName: 'Dan',
    lastName: 'User',
    address1: '123 Main St',
    address2: '+Apt 2',
    city: 'Troy',
    state: 'NY',
    zip: '12180',
    country: 'US',
    phone: '+1 (845) 555-0100'
  }];
  const addrCsv = savedAddressesCsv(addresses);
  const parsedAddr = parseCsvFile(addrCsv);
  assert.equal(parsedAddr.rows[0]['Nickname'], '\'=HYPERLINK("http://evil")');
  assert.equal(parsedAddr.rows[0]['Address 2'], '\'+Apt 2');
  assert.equal(parsedAddr.rows[0]['Phone'], '+1 (845) 555-0100');
});

test('CSV, JSON, and backup parsers enforce size, row, column, and nesting depth caps', async () => {
  // Oversized CSV text (> 20 MB)
  assert.throws(() => parseCsvFile('a'.repeat(20 * 1024 * 1024 + 10)), /too large/i);
  // Too many CSV columns (> 256)
  const wideHeader = Array.from({ length: 260 }, (_, i) => `c${i}`).join(',');
  const wideRow = Array.from({ length: 260 }, () => 'x').join(',');
  assert.throws(() => parseCsvFile(`${wideHeader}\n${wideRow}`), /too many columns/i);
  // Too many CSV rows (> 25,000)
  const manyRows = `Name,Email\n${'a,b@x.com\n'.repeat(25_001)}`;
  assert.throws(() => parseCsvFile(manyRows), /too many rows/i);

  // importProfileRows row cap
  const oversizedRows = Array.from({ length: 25_001 }, () => ({ Name: 'x' }));
  await assert.rejects(() => importProfileRows(oversizedRows, 'g1'), /too many rows/i);

  // Deeply nested JSON in profileImport (> 20)
  let deep: Record<string, unknown> = { email: 'a@b.com' };
  for (let i = 0; i < 25; i++) deep = { nested: deep };
  assert.throws(() => parseProfileFile(JSON.stringify([deep]), parseCsvFile), /nested too deeply/i);

  // Backup size cap (> 25 MB) and nesting depth cap (> 24)
  assert.throws(() => parseLibraryBackup(' '.repeat(25 * 1024 * 1024 + 5)), /too large/i);
  let deepBackup: Record<string, unknown> = { v: 1 };
  for (let i = 0; i < 30; i++) deepBackup = { a: deepBackup };
  assert.throws(() => withoutSecurityCodes(deepBackup), /nested too deeply/i);
});

test('reviewer formats.ts blocks prototype pollution on __proto__/constructor/prototype edits and deep nesting', async () => {
  const payload = JSON.stringify([{ profileName: 'Safe', email: 'a@example.com' }]);
  const [source] = await parseSource('profiles.json', new TextEncoder().encode(payload), 'src-1');
  await assert.rejects(
    () => serializeSource(source, [{
      index: 0,
      edits: { '__proto__/polluted': 'yes' },
      removed: false
    } as any]),
    /Unsupported JSON property name/i
  );
  await assert.rejects(
    () => serializeSource(source, [{
      index: 0,
      edits: { 'constructor/prototype/polluted': 'yes' },
      removed: false
    } as any]),
    /Unsupported JSON property name/i
  );
  assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);

  // Deep JSON rejected
  let deep: Record<string, unknown> = { email: 'a@example.com' };
  for (let i = 0; i < 30; i++) deep = { n: deep };
  await assert.rejects(
    () => parseSource('deep.json', new TextEncoder().encode(JSON.stringify([deep])), 'src-2'),
    /nested too deeply/i
  );
});
