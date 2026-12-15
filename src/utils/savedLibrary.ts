import Papa from 'papaparse';
import type { Profile, SavedAddress, SavedList } from '../types';
import { escapeCsvCell, parseCsvFile } from './csvHandler';
import { formatPhoneInput, normalizePhone } from './phoneNumbers';
import { emailListErrors, parseAccounts, type EmailAccount } from './quickGeneration';
import { normalizeCountry, normalizeState } from './regionNames';

type NewAddress = Omit<SavedAddress, 'id'>;
const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Columns of the saved-address CSV template, with other header spellings that are accepted too. */
export const ADDRESS_CSV_COLUMNS = {
  'Nickname': ['label'], 'First Name': ['first'], 'Last Name': ['last', 'surname'],
  'Address 1': ['address', 'addressline1', 'street', 'line1'], 'Address 2': ['addressline2', 'apt', 'unit', 'suite', 'line2'],
  'City': ['town'], 'State': ['province', 'region'], 'ZIP': ['zipcode', 'postalcode', 'postcode', 'postal'],
  'Country': ['countrycode'], 'Phone': ['phonenumber', 'tel']
} as const;
type AddressColumn = keyof typeof ADDRESS_CSV_COLUMNS;
const REQUIRED_ADDRESS_COLUMNS: AddressColumn[] = ['Address 1', 'City', 'State', 'ZIP'];

export const addressCsvTemplate = () => `${Object.keys(ADDRESS_CSV_COLUMNS).join(',')}\r\n`;

/** All saved addresses in the template's layout, so the file can be edited and imported again. */
export function savedAddressesCsv(addresses: readonly SavedAddress[]): string {
  return Papa.unparse({
    fields: Object.keys(ADDRESS_CSV_COLUMNS),
    data: addresses.map(a => [
      escapeCsvCell(a.label),
      escapeCsvCell(a.firstName),
      escapeCsvCell(a.lastName),
      escapeCsvCell(a.address1),
      escapeCsvCell(a.address2 || ''),
      escapeCsvCell(a.city),
      escapeCsvCell(a.state),
      escapeCsvCell(a.zip),
      escapeCsvCell(a.country),
      escapeCsvCell(a.phone, { allowInternationalPhone: true })
    ])
  });
}

/**
 * One address, cleaned up: state names become codes, a US ZIP that lost its leading zero in a
 * spreadsheet gets it back, and phones such as 1231231234 are formatted. A blank nickname uses address line 1.
 */
function normalizeAddress(values: Record<AddressColumn, string>, problem: (message: string) => void): NewAddress | undefined {
  const country = normalizeCountry(values.Country || 'US');
  const state = normalizeState(values.State, country);
  let zip = values.ZIP;
  if (country === 'US' && /^\d{4}$/.test(zip)) zip = `0${zip}`;
  // Many countries have no states or provinces, so only the US and Canada need one.
  const missing = [!values['Address 1'] && 'address line 1', !values.City && 'city', !state && ['US', 'CA'].includes(country) && 'state', !zip && 'ZIP'].filter(Boolean);
  if (missing.length) { problem(`missing ${missing.join(', ')}.`); return; }
  if (country === 'US' && !/^[A-Z]{2}$/.test(state)) { problem(`"${values.State}" is not a US state.`); return; }
  if (country === 'US' && !/^\d{5}(-\d{4})?$/.test(zip)) { problem(`"${values.ZIP}" is not a US ZIP code.`); return; }
  let phone = '';
  if (values.Phone) {
    try { phone = formatPhoneInput(normalizePhone(values.Phone, country), country); }
    catch { problem(`"${values.Phone}" is not a valid phone number; use 10 digits, like 1231231234.`); return; }
  }
  return { label: values.Nickname || values['Address 1'], firstName: values['First Name'], lastName: values['Last Name'], phone, address1: values['Address 1'], address2: values['Address 2'], city: values.City, state, zip, country };
}

/** Check and clean an address typed into Saved Library, the same way imported ones are. */
export function cleanSavedAddress(a: Omit<NewAddress, 'addressJigOptions'>): { address?: NewAddress; error?: string } {
  let error: string | undefined;
  const values: Record<AddressColumn, string> = { 'Nickname': a.label, 'First Name': a.firstName, 'Last Name': a.lastName, 'Address 1': a.address1, 'Address 2': a.address2 || '', 'City': a.city, 'State': a.state, 'ZIP': a.zip, 'Country': a.country, 'Phone': a.phone };
  const address = normalizeAddress(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])) as Record<AddressColumn, string>, message => { error = message.charAt(0).toUpperCase() + message.slice(1); });
  return address ? { address } : { error };
}

/** Read a saved-address CSV. Each row's problems are listed; rows with problems are left out. */
export function parseAddressCsv(text: string): { addresses: NewAddress[]; errors: string[] } {
  const { headers, rows } = parseCsvFile(text, { lenient: true });
  const columns = Object.fromEntries((Object.keys(ADDRESS_CSV_COLUMNS) as AddressColumn[]).map(column => [column, headers.find(h => [headerKey(column), ...ADDRESS_CSV_COLUMNS[column]].includes(headerKey(h)))])) as Record<AddressColumn, string | undefined>;
  const missing = REQUIRED_ADDRESS_COLUMNS.filter(column => !columns[column]);
  if (missing.length) return { addresses: [], errors: [`The file needs these columns: ${missing.join(', ')}. Download the template to see the layout.`] };
  const addresses: NewAddress[] = [], errors: string[] = [];
  rows.forEach((row, i) => {
    const values = Object.fromEntries((Object.keys(ADDRESS_CSV_COLUMNS) as AddressColumn[]).map(column => [column, (columns[column] ? row[columns[column]!] ?? '' : '').trim()])) as Record<AddressColumn, string>;
    if (Object.values(values).every(v => !v)) return;
    // Row 1 is the header.
    const address = normalizeAddress(values, message => errors.push(`Row ${i + 2}: ${message}`));
    if (address) addresses.push(address);
  });
  return { addresses, errors };
}

/** A saved email list needs a name and valid, unrepeated emails; each may carry an account password. */
export function validateEmailList(name: string, text: string): { accounts: EmailAccount[]; emails: string[]; errors: string[] } {
  const accounts = parseAccounts(text);
  const emails = accounts.map(a => a.email);
  const errors: string[] = [];
  if (!name.trim()) errors.push('Needs a list name before saving.');
  if (!accounts.length) errors.push('Add at least one email, one per line.');
  errors.push(...emailListErrors(emails));
  return { accounts, emails, errors };
}

/**
 * The text of an imported email file: one email or email:password per line, or a CSV with an Email
 * column and an optional Password column.
 */
export function emailFileText(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  if (!headerKey(firstLine).includes('email') || firstLine.includes('@')) return text;
  const { headers, rows } = parseCsvFile(text, { lenient: true });
  const email = headers.find(h => headerKey(h).includes('email'));
  const password = headers.find(h => headerKey(h).includes('password'));
  if (!email) return text;
  return rows.map(row => [row[email]?.trim(), password && row[password]?.trim()].filter(Boolean).join(':')).filter(Boolean).join('\n');
}

/** Drop repeated emails (ignoring case), keeping the first; a password from a later repeat fills a missing one. */
export function uniqueAccounts(accounts: readonly EmailAccount[]): EmailAccount[] {
  const byEmail = new Map<string, EmailAccount>();
  for (const account of accounts) {
    const key = account.email.toLowerCase(), seen = byEmail.get(key);
    if (!seen) byEmail.set(key, account);
    else if (!seen.password && account.password) byEmail.set(key, { ...seen, password: account.password });
  }
  return [...byEmail.values()];
}

export const emailLists = (lists: readonly SavedList[]) => lists.filter(list => list.type === 'email');
export const listAccounts = (list: SavedList) => parseAccounts(list.items.join('\n'));

/** Accounts from a saved list whose email no profile in the group uses yet, in list order. */
export function unusedSavedAccounts(list: SavedList, groupId: string, existing: readonly Profile[]): EmailAccount[] {
  const used = new Set(existing.filter(p => p.groupId === groupId).map(p => p.email.trim().toLowerCase()));
  return listAccounts(list).filter(account => {
    const key = account.email.toLowerCase();
    if (used.has(key)) return false;
    used.add(key);
    return true;
  });
}
