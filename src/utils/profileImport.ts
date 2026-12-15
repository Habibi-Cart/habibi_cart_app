import type { Profile, Template } from '../types';
import { STANDARD_TEMPLATES, blankJsonShape } from '../data/templates';
import { TEMPLATE_FIELDS } from './templateMapping';
import { normalizeCountry, normalizeState } from './regionNames';
import { decodeExpression, expressionFields } from './templateExpressions';
export { normalizeCountry, normalizeState } from './regionNames';

/** Profile fields a CSV column can fill. `cardExpiry` splits a combined MM/YY column. */
export type ImportField = (typeof TEMPLATE_FIELDS)[number]['key'] | 'cardExpiry';
export const IMPORT_FIELDS: { key: ImportField; label: string }[] = [
  ...TEMPLATE_FIELDS.map(f => ({ key: f.key, label: f.label })),
  { key: 'cardExpiry', label: 'Card Expiry (MM/YY together)' }
];

const SYNONYMS: Record<string, string> = {
  ship: 'shipping', bill: 'billing', addr: 'address', street: 'address', tel: 'phone', telephone: 'phone', mobile: 'phone', cell: 'phone',
  postcode: 'zip', postal: 'zip', post: 'zip', zipcode: 'zip', cc: 'card', exp: 'expiration', expiry: 'expiration', expire: 'expiration',
  expires: 'expiration', expiration: 'expiration', num: 'number', no: 'number', province: 'state', region: 'state', fname: 'firstname', lname: 'lastname'
};
/** "Shipping Address Line 1", "shipping_street_1" and "shippingAddress1" all become "shippingaddress1". */
export function normalizeImportHeader(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
    .map(token => SYNONYMS[token] || token).join('')
    .replace(/zip(code)?/g, 'zip').replace(/addressline/g, 'address').replace(/^e?mail(address)?$/, 'email');
}

/** Column names used by bot exports for each field. Matching ignores case, spacing and punctuation. */
const ALIASES: Partial<Record<ImportField, string[]>> = {
  profileName: ['Profile Name', 'Profile', 'Name', 'Profile Label', 'Profile Title', 'Title', 'Task Profile'],
  email: ['Email', 'Email Address', 'E-mail', 'Shipping Email', 'Mail'],
  accountEmail: ['Account Email', 'Login Email', 'Account Username', 'Username'],
  password: ['Password', 'Account Password'],
  onlyOneCheckout: ['Only One Checkout', 'One Checkout', 'One Checkout Per Profile', 'Single Checkout', 'Only Checkout Once', 'Checkout Once', 'Limit One Checkout'],
  shippingFirstName: ['Shipping First Name', 'First Name', 'First', 'Given Name', 'Shipping First'],
  shippingLastName: ['Shipping Last Name', 'Last Name', 'Last', 'Surname', 'Family Name', 'Shipping Last'],
  shippingName: ['Shipping Name', 'Full Name', 'Shipping Full Name', 'Recipient', 'Recipient Name'],
  shippingPhone: ['Shipping Phone', 'Phone', 'Phone Number', 'Shipping Phone Number', 'Mobile Number', 'Phone Num'],
  shippingAddress1: ['Shipping Address', 'Shipping Address 1', 'Shipping Address Line 1', 'Shipping Line 1', 'Address', 'Address 1', 'Address Line 1', 'Street', 'Street Address', 'Shipping Street', 'Shipping Street 1'],
  shippingAddress2: ['Shipping Address 2', 'Shipping Address Line 2', 'Shipping Line 2', 'Address 2', 'Address Line 2', 'Apt', 'Apartment', 'Unit', 'Suite', 'Shipping Street 2', 'Shipping Apt'],
  shippingCity: ['Shipping City', 'City', 'Town', 'Shipping Town'],
  shippingState: ['Shipping State', 'State', 'Province', 'Region', 'Shipping Province', 'Shipping Region', 'State Code', 'Shipping State Code'],
  shippingZip: ['Shipping Zip', 'Shipping Post Code', 'Shipping Postal Code', 'Shipping Zip Code', 'Zip', 'Zip Code', 'Post Code', 'Postcode', 'Postal Code'],
  shippingCountry: ['Shipping Country', 'Country', 'Country Code', 'Shipping Country Code'],
  billingFirstName: ['Billing First Name', 'Billing First'],
  billingLastName: ['Billing Last Name', 'Billing Last'],
  billingName: ['Billing Name', 'Billing Full Name'],
  billingPhone: ['Billing Phone', 'Billing Phone Number'],
  billingAddress1: ['Billing Address', 'Billing Address 1', 'Billing Address Line 1', 'Billing Line 1', 'Billing Street', 'Billing Street 1'],
  billingAddress2: ['Billing Address 2', 'Billing Address Line 2', 'Billing Line 2', 'Billing Street 2', 'Billing Apt'],
  billingCity: ['Billing City', 'Billing Town'],
  billingState: ['Billing State', 'Billing Province', 'Billing Region', 'Billing State Code'],
  billingZip: ['Billing Zip', 'Billing Post Code', 'Billing Postal Code', 'Billing Zip Code'],
  billingCountry: ['Billing Country', 'Billing Country Code'],
  billingSameAsShipping: ['Same Billing/Shipping', 'Same Billing Shipping', 'Billing Same As Shipping', 'Same As Shipping', 'Same Billing And Shipping', 'Same Billing And Shipping Address', 'Use Shipping For Billing', 'Billing Same'],
  nameOnCard: ['Name on Card', 'Card Holder', 'Card Holder Name', 'Cardholder', 'Cardholder Name', 'Card Name', 'Card Owner', 'Payment Name'],
  cardType: ['Card Type', 'Card Brand', 'Brand', 'Card Network', 'Payment Type'],
  cardNumber: ['Card Number', 'CC Number', 'Credit Card Number', 'Card No', 'Card', 'Card Num', 'PAN', 'Payment Card Number'],
  expirationMonth: ['Expiration Month', 'Exp Month', 'Expiry Month', 'Card Exp Month', 'Card Expiry Month', 'Card Expiration Month', 'CC Exp Month', 'Month', 'MM'],
  expirationYear: ['Expiration Year', 'Exp Year', 'Expiry Year', 'Card Exp Year', 'Card Expiry Year', 'Card Expiration Year', 'CC Exp Year', 'Year', 'YY', 'YYYY'],
  cardExpiry: ['Expiration', 'Expiration Date', 'Expiry', 'Expiry Date', 'Exp', 'Exp Date', 'Card Expiry', 'Card Expiration', 'Card Exp', 'CC Exp', 'MM/YY', 'MM/YYYY'],
  cvv: ['CVV', 'CVC', 'CVV2', 'Security Code', 'Card CVV', 'Card CVC', 'CC CVV', 'Card Security Code', 'Card Code']
};
const ALIAS_INDEX = (() => {
  const index = new Map<string, ImportField>();
  for (const f of TEMPLATE_FIELDS) for (const name of [f.key, f.label, ...(f.aliases || [])]) if (!index.has(normalizeImportHeader(name))) index.set(normalizeImportHeader(name), f.key);
  for (const [field, names] of Object.entries(ALIASES) as [ImportField, string[]][]) for (const name of names) index.set(normalizeImportHeader(name), field);
  return index;
})();

function aliasField(header: string): ImportField | undefined {
  const lookup = (name: string) => {
    const key = normalizeImportHeader(name);
    // "Shipping Email" or "Shipping Phone Number" fall back to the plain field name.
    return ALIAS_INDEX.get(key) ?? (key.startsWith('shipping') ? ALIAS_INDEX.get(key.slice('shipping'.length)) : undefined);
  };
  const direct = lookup(header);
  if (direct || !header.includes('.')) return direct;
  // Nested JSON such as contact.email: try the last key, keeping a billing parent's meaning.
  const parts = header.split('.');
  return lookup(`${/bill/i.test(parts.slice(0, -1).join(' ')) ? 'billing ' : ''}${parts[parts.length - 1]}`);
}

export interface ImportMapping {
  /** The template whose columns matched the file, if any. */
  template?: Template;
  /** How many of the template's columns were found in the file. */
  templateMatched?: number;
  /** Column → template expression (usually just a profile field); '' means the column is ignored. */
  fields: Record<string, string>;
}

/**
 * The chosen bot's template maps its own columns; any other column is matched by name.
 * Without a chosen bot, the template whose columns cover most of the file is used.
 */
export function resolveImportMapping(headers: readonly string[], templates: readonly Template[] = STANDARD_TEMPLATES, templateId?: string, format: 'csv' | 'json' = 'csv'): ImportMapping {
  const normalized = new Map(headers.map(h => [normalizeImportHeader(h), h]));
  let best: { template: Template; matched: number; score: number } | undefined;
  for (const template of templates) {
    const forced = template.id === templateId;
    if (!forced && (template.format || 'csv') !== format) continue;
    const matched = template.columns.filter(c => normalized.has(normalizeImportHeader(c))).length;
    const score = matched / Math.max(template.columns.length, headers.length);
    if (forced || (!templateId && matched >= 3 && score >= 0.5 && (!best || score > best.score))) best = { template, matched, score: forced ? Infinity : score };
  }
  const fields: Record<string, string> = {};
  const legacy: Record<string, string> = { cardNumberLast4: 'cardNumber', cvvNote: 'cvv' };
  if (best) for (const column of best.template.columns) {
    const header = normalized.get(normalizeImportHeader(column));
    const expression = best.template.mappings[column];
    if (header && expression && !(header in fields)) fields[header] = (column === 'Card Number' || column === 'CVV') && legacy[expression] ? legacy[expression] : expression;
  }
  for (const header of headers) if (!(header in fields)) fields[header] = aliasField(header) ?? '';
  return { ...(best ? { template: best.template, templateMatched: best.matched } : {}), fields };
}

type JsonLeaf = string | number | boolean | null;
const MAX_PROFILE_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PROFILE_RECORDS = 25_000;
const MAX_PROFILE_HEADERS = 512;
const MAX_JSON_DEPTH = 20;

function flattenRecord(value: unknown, prefix = '', output: Record<string, string> = {}, depth = 0): Record<string, string> {
  if (depth > MAX_JSON_DEPTH) throw new Error('This JSON file is nested too deeply to import.');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenRecord(child, prefix ? `${prefix}.${key}` : key, output, depth + 1);
    }
  } else if (prefix) {
    const serialized = Array.isArray(value) ? JSON.stringify(value) : value === null || value === undefined ? '' : String(value as JsonLeaf);
    Object.defineProperty(output, prefix, { value: serialized, writable: true, enumerable: true, configurable: true });
  }
  return output;
}
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface ParsedProfileFile {
  format: 'csv' | 'json';
  /** CSV headers, or every JSON dot path found in any record. */
  headers: string[];
  rows: Record<string, string>[];
  /** JSON files whose top level is an object keyed by profile ID instead of a list. */
  keyed?: boolean;
  /** The first JSON record, kept to save a custom bot's layout. */
  sample?: unknown;
}

/**
 * CSV, or JSON as a list of profiles, one profile, a { profiles: [...] } wrapper, or an object
 * keyed by profile ID. Nested JSON becomes dot paths such as shipping.address.
 */
export function parseProfileFile(text: string, parseCsv: (text: string) => { headers: string[]; rows: Record<string, string>[] }): ParsedProfileFile {
  if (typeof text !== 'string' || text.length > MAX_PROFILE_FILE_BYTES) {
    throw new Error('This file is too large to import (20 MB limit).');
  }
  const trimmed = text.replace(/^﻿/, '').trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return { format: 'csv', ...parseCsv(text) };
  let root: unknown;
  try { root = JSON.parse(trimmed); } catch (error) { throw new Error(`This JSON file could not be read: ${(error as Error).message}`); }
  let records: unknown[];
  let keyed = false;
  if (Array.isArray(root)) records = root;
  else if (isRecord(root) && Array.isArray(root.profiles)) records = root.profiles;
  else if (isRecord(root) && Object.values(root).length > 0 && Object.values(root).every(isRecord)) {
    // An object of objects: keyed by ID when its values look like profiles, otherwise a single profile.
    const entries = Object.entries(root) as [string, Record<string, unknown>][];
    const values = entries.map(([, v]) => v);
    const isSectionKey = (k: string) => /^(shipping|billing)(address)?$|^(payment(details)?|card(info)?|cc|contact)$/i.test(k);
    const hasProfileStructure = (k: string, v: Record<string, unknown>) =>
      (typeof v.id === 'string' && v.id === k) ||
      Object.entries(v).some(([ck, cv]) => isRecord(cv) && isSectionKey(ck));
    const looksKeyed =
      values.every(v => Object.keys(v).length >= 4) &&
      (entries.every(([k, v]) => hasProfileStructure(k, v)) || entries.every(([k]) => !isSectionKey(k)));
    records = looksKeyed ? values : [root];
    keyed = looksKeyed;
  } else records = [root];
  records = records.filter(isRecord);
  if (!records.length) throw new Error('No profiles were found in this JSON file.');
  if (records.length > MAX_PROFILE_RECORDS) {
    throw new Error(`This JSON file has too many profiles (${MAX_PROFILE_RECORDS.toLocaleString()} maximum).`);
  }
  const rows = records.map(record => flattenRecord(record));
  const headers = [...new Set(rows.flatMap(row => Object.keys(row)))];
  if (headers.length > MAX_PROFILE_HEADERS) {
    throw new Error(`This JSON file has too many distinct fields (${MAX_PROFILE_HEADERS} maximum).`);
  }
  return { format: 'json', headers, rows, keyed, sample: records[0] };
}

/** Fields the app needs for a usable profile, with the columns that would fill them. */
const REQUIRED: [string, string[]][] = [
  ['Email', ['email', 'accountEmail']],
  ['Shipping name', ['shippingName', 'shippingFirstName', 'shippingLastName']],
  ['Street address', ['shippingAddress1']],
  ['City', ['shippingCity']],
  ['State', ['shippingState']],
  ['ZIP / postal code', ['shippingZip']]
];
const RECOMMENDED: [string, string[]][] = [
  ['Phone', ['shippingPhone', 'billingPhone']],
  ['Profile name', ['profileName']],
  ['Card number', ['cardNumber', 'cardNumberLast4']]
];
/** Labels of required and recommended fields that no column fills. */
export function importCoverage(mapping: ImportMapping) {
  const filled = new Set(Object.values(mapping.fields).flatMap(expression => expression ? expressionFields(expression) : []));
  const missing = (list: [string, string[]][]) => list.filter(([, fields]) => !fields.some(f => filled.has(f))).map(([label]) => label);
  return { missingRequired: missing(REQUIRED), missingRecommended: missing(RECOMMENDED) };
}

/** A reusable template from an imported file and the column mapping the user confirmed. */
export function templateFromImport(name: string, file: ParsedProfileFile, mapping: ImportMapping): Omit<Template, 'id'> {
  const mappings = Object.fromEntries(Object.entries(mapping.fields).filter(([, expression]) => expression));
  const base = { name: name.trim(), description: `Custom ${file.format.toUpperCase()} layout saved from an import.`, isDefault: false, format: file.format, columns: file.headers, mappings };
  if (file.format === 'csv') return base;
  const idPath = file.headers.find(h => /^id$/i.test(h));
  return { ...base, jsonShape: blankJsonShape(file.sample), ...(file.keyed ? { jsonRoot: 'keyed' as const, jsonKey: idPath || 'id' } : {}) };
}

/** VISA, visa and Visa all become Visa; unknown types are kept. */
export function normalizeCardType(value: string): string {
  const key = value.toLowerCase().replace(/[^a-z]/g, '');
  return ({ visa: 'Visa', mastercard: 'Mastercard', mc: 'Mastercard', master: 'Mastercard', amex: 'Amex', americanexpress: 'Amex', discover: 'Discover' } as Record<string, string>)[key] || value.trim();
}
export function cardBrand(number: string): string {
  if (/^4/.test(number)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'Mastercard';
  if (/^3[47]/.test(number)) return 'Amex';
  if (/^(6011|65|64[4-9])/.test(number)) return 'Discover';
  return '';
}
const truthy = (value: string, fallback: boolean) => value === '' ? fallback : !['false', '0', 'no', 'n', 'off'].includes(value.toLowerCase());
const splitName = (full: string) => { const [first = '', ...rest] = full.trim().split(/\s+/); return { first, last: rest.join(' ') }; };

export type ImportedProfile = Omit<Profile, 'id' | 'createdAt' | 'updatedAt'>;
/** One CSV row as a profile, plus the raw card number and CVV that still need encrypting. */
export function rowToImportedProfile(row: Record<string, string>, mapping: ImportMapping, index: number, groupId: string): { profile: ImportedProfile; cardNumber: string; cvv: string } {
  // Each column's expression turns the bot's value back into profile fields; the first non-empty value wins.
  const values = new Map<string, string>();
  for (const [header, expression] of Object.entries(mapping.fields)) {
    if (!expression) continue;
    const fields = expressionFields(expression);
    const billingText = fields.length > 0 && fields.every(field => field.startsWith('billing') && field !== 'billingSameAsShipping');
    for (const [field, value] of decodeExpression(expression, row[header] ?? '', billingText)) if (value && !values.has(field)) values.set(field, value);
  }
  const get = (field: ImportField) => values.get(field) || '';

  const email = get('email') || get('accountEmail');
  let first = get('shippingFirstName'), last = get('shippingLastName');
  const full = get('shippingName') || [first, last].filter(Boolean).join(' ');
  if (!first && !last && full) ({ first, last } = splitName(full));
  const shippingCountry = normalizeCountry(get('shippingCountry')) || 'US';

  let billFirst = get('billingFirstName'), billLast = get('billingLastName');
  const billingName = get('billingName') || [billFirst, billLast].filter(Boolean).join(' ');
  if (!billFirst && !billLast && billingName) ({ first: billFirst, last: billLast } = splitName(billingName));
  // Only template-declared modifiers transform billing text. Missing separate billing stays missing.
  const rawBillingCountry = get('billingCountry');
  const mapsBillingCountry = Object.values(mapping.fields).some(expr => expr && expressionFields(expr).includes('billingCountry'));
  const shippingState = normalizeState(get('shippingState'), shippingCountry);
  const shippingPhone = get('shippingPhone') || get('billingPhone');
  const billingPairs = [
    [get('billingName'), full], [get('billingFirstName'), first], [get('billingLastName'), last],
    [get('billingPhone'), shippingPhone], [get('billingAddress1'), get('shippingAddress1')],
    [get('billingAddress2'), get('shippingAddress2')], [get('billingCity'), get('shippingCity')],
    [get('billingState'), shippingState], [get('billingZip'), get('shippingZip')], [rawBillingCountry, shippingCountry]
  ];
  // Even a true source flag cannot discard conflicting supplied values (including their text formatting).
  const hasBilling = billingPairs.some(([billing]) => billing !== '');
  const completeBilling = !!billingName && ['billingPhone', 'billingAddress1', 'billingCity', 'billingState', 'billingZip', 'billingCountry'].every(field => !!values.get(field));
  const sameRequested = values.has('billingSameAsShipping') ? truthy(get('billingSameAsShipping'), true) : !hasBilling || completeBilling;
  const billingSame = sameRequested && !billingPairs.some(([billing, shipping]) => billing !== '' && billing !== shipping);
  // Bot formats without a billing country column (e.g. Swft AIO / Swft iOS) default complete separate billing to the shipping country.
  const hasCompleteSeparateBillingAddress = Boolean(get('billingAddress1') && get('billingCity') && get('billingState') && get('billingZip'));
  const billingCountry = !billingSame && !rawBillingCountry && !mapsBillingCountry && hasCompleteSeparateBillingAddress
    ? shippingCountry
    : rawBillingCountry;

  const cardNumber = (get('cardNumber') || get('cardNumberLast4')).replace(/[\s-]/g, '');
  let month = get('expirationMonth'), year = get('expirationYear');
  const expiry = get('cardExpiry').match(/^(\d{1,2})\s*[/\-. ]\s*(\d{2}|\d{4})$/) || get('cardExpiry').match(/^(\d{2})(\d{2})$/);
  if (expiry && !month) month = expiry[1];
  if (expiry && !year) year = expiry[2];
  if (/^\d$/.test(month)) month = `0${month}`;

  const profile: ImportedProfile = {
    profileName: get('profileName') || `IMPORTED-${index + 1}`,
    groupId,
    onlyOneCheckout: truthy(get('onlyOneCheckout'), true),
    email,
    accountEmail: get('accountEmail') || email,
    password: get('password'),
    shippingFirstName: first,
    shippingLastName: last,
    shippingName: full,
    shippingPhone,
    shippingAddress1: get('shippingAddress1'),
    shippingAddress2: get('shippingAddress2'),
    shippingZip: get('shippingZip'),
    shippingCity: get('shippingCity'),
    shippingState,
    shippingCountry,
    billingSameAsShipping: billingSame,
    billingName,
    billingFirstName: billFirst,
    billingLastName: billLast,
    billingPhone: get('billingPhone'),
    billingAddress1: get('billingAddress1'),
    billingAddress2: get('billingAddress2'),
    billingCity: get('billingCity'),
    billingState: get('billingState'),
    billingZip: get('billingZip'),
    billingCountry,
    cardType: normalizeCardType(get('cardType')) || (/^\d{12,19}$/.test(cardNumber) ? cardBrand(cardNumber) : ''),
    nameOnCard: get('nameOnCard') || billingName || full,
    cardNumberLast4: cardNumber.replace(/\D/g, '').slice(-4),
    expirationMonth: month,
    expirationYear: year,
    cvvNote: ''
  };
  return { profile, cardNumber, cvv: get('cvv') || get('cvvNote') };
}

/** Columns found, ignored and the fields they fill, for the import review. */
export function describeImportMapping(mapping: ImportMapping) {
  const mapped = Object.entries(mapping.fields).filter(([, field]) => field) as [string, ImportField][];
  const ignored = Object.entries(mapping.fields).filter(([, field]) => !field).map(([header]) => header);
  return { mapped, ignored };
}
