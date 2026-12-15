import Papa from 'papaparse';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import type { Field, Mapping, SourceInfo, Values } from './types';

export interface SourceDocument extends SourceInfo {
  bytes: Uint8Array;
  text: string;
  rows: Values[];
  locations: (string | number)[][];
  json?: unknown;
  numericLexemes?: Values[];
  workbook?: boolean;
  sheet?: string;
  headers?: string[];
  delimiter?: string;
  newline?: string;
  bom?: boolean;
  trailingNewline?: boolean;
  indent?: string;
}
// Normalize tokens before compacting, including nested JSON paths and camelCase.
export const normalizeHeader = (value: string) => value
  .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/)
  .map(token => ({ ship: 'shipping', bill: 'billing', addr: 'address',
    street: 'address', num: 'number', tel: 'phone', telephone: 'phone',
    postcode: 'zip', postal: 'zip', cc: 'card', exp: 'expiration' }[token] || token))
  .join('').replace(/zip(code)?/g, 'zip').replace(/addressline/g, 'address');
const key = normalizeHeader;
export const FIELD_ALIASES: Record<string, string[]> = {
  profileName: ['profile_name', 'profileLabel', 'profilename', 'name', 'profile', 'profilenameid'],
  firstName: [
    'shippingfirstname',
    'firstname',
    'shippingfirst',
    'shippingaddressfirstname'
  ],
  lastName: [
    'shippinglastname',
    'lastname',
    'shippinglast',
    'shippingaddresslastname'
  ],
  fullName: [
    'shippingname',
    'shippingfullname',
    'shippingaddressname',
    'shippingaddressfullname'
  ],
  email: ['emailaddress', 'email', 'shippingemail', 'shippingaddressemail'],
  phone: [
    'shippingphone',
    'shippingphonenumber',
    'phone',
    'phonenumber',
    'shippingaddressphone', 'shippingAddressPhoneNumber', 'phone_num'
  ],
  address1: [
    'shippingaddress',
    'shippingaddress1',
    'shippingaddressline1',
    'address1',
    'addressline1',
    'streetaddress',
    'shippingaddressaddress1',
    'shippingaddressline1'
  ],
  address2: [
    'shippingaddress2',
    'shippingaddressline2',
    'address2',
    'addressline2',
    'shippingaddressaddress2',
    'shippingaddressline2'
  ],
  city: ['shippingcity', 'city', 'shippingaddresscity'],
  state: ['shippingstate', 'state', 'province', 'shippingaddressstate'],
  zip: [
    'shippingpostcode',
    'shippingzipcode',
    'shippingzip',
    'zip',
    'zipcode',
    'postalcode',
    'shippingpostalcode',
    'shippingaddresszip',
    'shippingaddresspostalcode'
  ],
  country: ['shippingcountry', 'country', 'shippingaddresscountry'],
  billingName: ['billingname', 'billingfullname', 'billingaddressname'],
  billingPhone: ['billingphone', 'billingphonenumber', 'billingaddressphone'],
  billingAddress1: [
    'billingaddress',
    'billingaddress1',
    'billingaddressline1',
    'billingaddressaddress1',
    'billingaddressline1'
  ],
  billingAddress2: [
    'billingaddress2',
    'billingaddressline2',
    'billingaddressaddress2',
    'billingaddressline2'
  ],
  billingCity: ['billingcity', 'billingaddresscity'],
  billingState: ['billingstate', 'billingaddressstate'],
  billingZip: [
    'billingpostcode',
    'billingzip',
    'billingzipcode',
    'billingpostalcode',
    'billingaddresszip',
    'billingaddresspostalcode'
  ],
  billingCountry: ['billingcountry', 'billingaddresscountry'],
  sameBilling: [
    'samebillingshipping',
    'billingsameasshipping',
    'sameasshipping'
  ],
  cardholderName: ['nameOnCard', 'cardholderName', 'paymentCardholderName', 'paymentName', 'paymentDetailsCardholderName'],
  cardType: ['cardType', 'cardBrand', 'paymentCardType', 'paymentDetailsCardType'],
  card: [
    'cc_number', 'cardnumber',
    'cardnumberlast4',
    'last4',
    'paymentcardnumber', 'paymentDetailsCardNumber', 'paymentDetailsNumber', 'pan',
    'paymentnumber',
    'paymentcard',
    'paymentcardnumberlast4',
    'cardtoken'
  ],
  expirationMonth: ['cc_exp_month', 'cardExpiryMonth', 'expirationMonth', 'paymentExpiryMonth', 'paymentDetailsExpiryMonth', 'paymentDetailsExpirationMonth'],
  expirationYear: ['cc_exp_year', 'cardExpiryYear', 'expirationYear', 'paymentExpiryYear', 'paymentDetailsExpiryYear', 'paymentDetailsExpirationYear'],
  billingFirstName: ['billing_first_name', 'billingAddressFirstName'],
  billingLastName: ['billing_last_name', 'billingAddressLastName'],
  cvv: ['cc_cvv', 'cvv', 'cvc', 'securitycode', 'paymentcvv', 'paymentcvc', 'cardcvv', 'paymentDetailsCvv']
};
export function mappingConflicts(columns: string[]): Field[] {
  return Object.entries(FIELD_ALIASES).filter(([field, aliases]) => {
    const accepted = new Set([field, ...aliases].map(key));
    return columns.filter(column => accepted.has(key(column))).length > 1;
  }).map(([field]) => field as Field);
}
export function autoMap(columns: string[]): Mapping {
  const mapping: Mapping = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const accepted = new Set([field, ...aliases].map(key));
    const candidates = columns.filter(column => accepted.has(key(column)));
    // Conflicting columns require confirmation, rather than silently picking one.
    if (candidates.length === 1) mapping[field as keyof Mapping] = candidates[0];
  }
  return mapping;
}
export function detectTemplate(columns: string[]): string {
  const headers = new Set(columns.map(key));
  if (['phone_num', 'shipping_street', 'cc_number'].every(column => headers.has(key(column)))) return 'Shikari';
  if (columns.some(column => /^(shipping|billing|payment)(address|details)?[/.]/i.test(column))) return 'Stellar AIO / Nested JSON';
  if (['Profile Name', 'Shipping Name', 'Same Billing/Shipping', 'Card Number'].every(column => headers.has(key(column)))) return 'Standard Retail / Stellar AIO';
  return 'Custom';
}
const STRING_FIELDS = new Set<Field>(['zip', 'billingZip', 'phone', 'billingPhone', 'card', 'cvv', 'expirationMonth', 'expirationYear']);
export function isIdentifierColumn(column: string, mapping: Mapping = {}): boolean {
  return Object.entries(mapping).some(([field, mapped]) => mapped === column && STRING_FIELDS.has(field as Field)) ||
    [...STRING_FIELDS].some(field => [field, ...(FIELD_ALIASES[field] || [])].some(alias => key(alias) === key(column))) ||
    /(?:payment|card|cc|account|customer|routing)(?:identifier|id|token|number)$/.test(key(column));
}
export function normalizeIdentifierRows(source: SourceDocument) {
  const identifiers = source.columns.filter(column => isIdentifierColumn(column, source.mapping));
  for (const [index, row] of source.rows.entries()) {
    for (const column of identifiers) {
      const value = source.numericLexemes?.[index]?.[column] ?? row[column];
      if (typeof value === 'number' && !Number.isSafeInteger(value))
        throw new Error('An identifier is stored as an unsafe numeric value. Re-export identifier columns as text from the original application.');
      if (value === null || value === undefined) row[column] = '';
      else if (typeof value === 'string' || typeof value === 'number') row[column] = String(value);
      else throw new Error('Identifier columns must contain text, not formulas or structured cells.');
    }
  }
}
// Capture numeric JSON lexemes before JavaScript can round long identifiers.
function lexicalJSON(input: string): unknown {
  return JSON.parse(input.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token => token.startsWith('"') ? token : JSON.stringify(token)));
}
function numericText(value: unknown, lexical: unknown): Values {
  const flat = flatten(value), strings = flatten(lexical);
  return Object.fromEntries(Object.entries(flat).filter(([, item]) => typeof item === 'number').map(([column]) => [column, strings[column]]));
}
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 24;

function readSafeProperty(target: any, part: string | number): any {
  if (target == null || typeof target !== 'object') throw new Error('Invalid JSON path.');
  if (typeof part === 'string' && FORBIDDEN_KEYS.has(part)) throw new Error('Unsupported JSON property name.');
  if (Array.isArray(target)) {
    if (typeof part !== 'number' || !Number.isInteger(part) || part < 0 || part >= target.length) {
      throw new Error('Invalid JSON array index.');
    }
    return target[part];
  }
  if (!Object.hasOwn(target, part)) throw new Error('JSON path does not exist.');
  return target[part];
}

export function flatten(
  value: unknown,
  prefix = '',
  output: Values = {},
  depth = 0
): Values {
  if (depth > MAX_JSON_DEPTH) throw new Error('JSON file is nested too deeply to review.');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [name, child] of Object.entries(value))
      flatten(
        child,
        prefix
          ? `${prefix}/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`
          : name.replace(/~/g, '~0').replace(/\//g, '~1'),
        output,
        depth + 1
      );
  } else {
    Object.defineProperty(output, prefix, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return output;
}
function setPath(value: any, path: string[], replacement: unknown) {
  if (!path.length) throw new Error('Invalid JSON path.');
  const last = path.pop()!;
  if (FORBIDDEN_KEYS.has(last)) throw new Error('Unsupported JSON property name.');
  let target = value;
  for (const name of path) {
    target = readSafeProperty(target, name);
  }
  if (!target || typeof target !== 'object') throw new Error('Invalid JSON path.');
  Object.defineProperty(target, last, {
    value: replacement,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
const unescapePath = (column: string) =>
  column.split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
const plainObject = (value: unknown) =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

export async function parseSource(
  name: string,
  bytes: Uint8Array,
  id: string
): Promise<SourceDocument[]> {
  const extension = name.split('.').pop()?.toLowerCase();
  if (!['csv', 'txt', 'json', 'xlsx'].includes(extension || ''))
    throw new Error('Use CSV, XLSX, JSON, or delimited/JSON TXT files.');
  const text =
    extension === 'xlsx'
      ? ''
      : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const base = {
    id,
    name,
    bytes,
    text,
    columns: [],
    mapping: {},
    count: 0,
    warnings: [],
    rows: [],
    locations: [],
    format: extension
  } as SourceDocument;
  if (extension === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as any);
    const sheets: SourceDocument[] = [];
    for (const sheet of workbook.worksheets) {
      let first: ExcelJS.Row | undefined;
      sheet.eachRow((row) => {
        if (!first) first = row;
      });
      if (!first) continue;
      const headerRow = first;
      const columns: string[] = [];
      headerRow.eachCell(
        { includeEmpty: true },
        (cell, column) => (columns[column - 1] = cell.text)
      );
      if (
        columns.some((column) => !column.trim()) ||
        new Set(columns).size !== columns.length
      )
        continue;
      const mapping = autoMap(columns);
      const rows: Values[] = [],
        locations: number[][] = [];
      sheet.eachRow((row, number) => {
        if (number <= headerRow.number) return;
        const values: Values = {};
        columns.forEach((column, index) =>
          Object.defineProperty(values, column, {
            value: (() => {
              const cell = row.getCell(index + 1);
              if (!isIdentifierColumn(column, mapping)) return cell.value;
              if (typeof cell.value === 'number') {
                if (!Number.isSafeInteger(cell.value)) throw new Error('An identifier cell contains an unsafe number. Re-export it as text.');
                return /^0+$/.test(cell.numFmt || '') ? String(cell.value).padStart(cell.numFmt.length, '0') : String(cell.value);
              }
              if (cell.value === null) return '';
              if (typeof cell.value !== 'string') throw new Error('Identifier cells must contain text, not formulas.');
              return cell.value;
            })(),
            writable: true,
            enumerable: true
          })
        );
        if (
          !Object.values(values).some((value) => value !== null && value !== '')
        )
          return;
        rows.push(values);
        locations.push([number]);
      });
      sheets.push({
        ...base,
        id: `${id}:${sheet.id}`,
        name: `${name} · ${sheet.name}`,
        columns,
        mapping,
        count: rows.length,
        rows,
        locations,
        workbook: true,
        sheet: sheet.name,
        warnings: [
          ...(Object.keys(mapping).length
            ? []
            : [
                'Unrecognized columns: map this worksheet before fixing profiles.'
              ]),
          'Workbook sheets, styles, and formulas are retained where supported. Advanced Excel features may require checking in Excel after export.'
        ]
      });
    }
    if (!sheets.length)
      throw new Error(
        'No recognizable profile worksheets. Use a CSV with headers for manual mapping.'
      );
    return sheets;
  }
  const cleanText = text.replace(/^\uFEFF/, '');
  if (
    extension === 'json' ||
    (extension === 'txt' && /^[\s]*[\[{]/.test(cleanText))
  ) {
    let json: unknown,
      lexical: unknown,
      ndjson = false;
    try {
      json = JSON.parse(cleanText);
      lexical = lexicalJSON(cleanText);
    } catch {
      if (extension !== 'txt')
        throw new Error('Invalid JSON. Check its syntax.');
      try {
        json = cleanText
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line));
        lexical = cleanText.split(/\r?\n/).filter(line => line.trim()).map(lexicalJSON);
        ndjson = true;
      } catch {
        throw new Error(
          'TXT must contain valid JSON, one JSON record per line, or a delimited table with headers.'
        );
      }
    }
    const rows: Values[] = [],
      locations: (string | number)[][] = [];
    const visit = (value: unknown, path: (string | number)[]) => {
      if (Array.isArray(value)) {
        if (
          value.length &&
          value.every(plainObject) &&
          (path.length === 0 ||
            /profiles|accounts|data|records/i.test(String(path.at(-1))))
        ) {
          value.forEach((row, index) => {
            rows.push(flatten(row));
            locations.push([...path, index]);
          });
        } else value.forEach((child, index) => visit(child, [...path, index]));
      } else if (plainObject(value)) {
        if (
          path.length === 0 &&
          Object.keys(autoMap(Object.keys(flatten(value)))).length >= 2 &&
          !Object.values(value as any).some(Array.isArray)
        ) {
          rows.push(flatten(value));
          locations.push([]);
        } else if (path.length >= MAX_JSON_DEPTH) {
          throw new Error('JSON file is nested too deeply to review.');
        } else
          for (const [name, child] of Object.entries(value as object)) {
            if (FORBIDDEN_KEYS.has(name)) continue;
            visit(child, [...path, name]);
          }
      }
    };
    visit(json, []);
    if (!rows.length && plainObject(json) && Object.keys(flatten(json)).length && !Object.values(json as object).some(Array.isArray)) {
      rows.push(flatten(json)); locations.push([]);
    }
    if (!rows.length)
      throw new Error(
        'No profile records found. JSON needs an array of profiles, a profiles/accounts/records array, or a single profile object.'
      );
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const numericLexemes = locations.map(path => {
      let original: any = json, exact: any = lexical;
      for (const part of path) {
        original = readSafeProperty(original, part);
        exact = readSafeProperty(exact, part);
      }
      return numericText(original, exact);
    });
    const source: SourceDocument = {
        ...base,
        numericLexemes,
        format: ndjson ? 'ndjson' : extension!,
        rows,
        locations,
        json,
        columns,
        mapping: autoMap(columns),
        count: rows.length,
        indent: cleanText.match(/\n([\t ]+)\S/)?.[1] || '',
        newline: text.includes('\r\n') ? '\r\n' : '\n',
        bom: text.startsWith('\uFEFF'),
        trailingNewline: /\r?\n$/.test(text)
    };
    normalizeIdentifierRows(source);
    return [source];
  }
  const parsed = Papa.parse<string[]>(cleanText, { skipEmptyLines: true });
  if (parsed.errors.some((error) => error.code !== 'UndetectableDelimiter'))
    throw new Error(
      'Malformed delimited file. Check quotes and row structure.'
    );
  const data = parsed.data;
  const columns = data.shift() || [];
  if (
    !columns.length ||
    columns.some((column) => !column.trim()) ||
    new Set(columns).size !== columns.length
  )
    throw new Error('Headers must be nonempty and unique.');
  while (data.length && data.at(-1)!.every((value) => value === '')) data.pop();
  if (data.some((row) => row.length !== columns.length))
    throw new Error(
      'A row has a different number of columns than the header. Fix the file before importing.'
    );
  const rows = data.map((row) =>
    Object.fromEntries(columns.map((column, index) => [column, row[index]]))
  );
  return [
    {
      ...base,
      rows,
      locations: rows.map((_, index) => [index + 2]),
      columns,
      headers: columns,
      mapping: autoMap(columns),
      count: rows.length,
      delimiter: parsed.meta.delimiter,
      newline: parsed.meta.linebreak || '\n',
      bom: text.startsWith('\uFEFF'),
      trailingNewline: /\r?\n$/.test(text)
    }
  ];
}

export interface ExportRecord {
  index: number;
  edits: Values;
  removed: boolean;
}
export async function serializeSource(
  source: SourceDocument,
  records: ExportRecord[],
  siblings: { source: SourceDocument; records: ExportRecord[] }[] = []
): Promise<Uint8Array> {
  const included = records.filter((record) => !record.removed);
  if (source.json === undefined && !source.workbook && source.columns.some(column => /^[\s]*[=+@\-\t\r]/.test(column))) throw new Error('A delimited header resembles a spreadsheet formula. Rename it in the original file before exporting.');
  if (source.workbook) {
    // Reload an immutable workbook for every export; never mutate the import.
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(source.bytes as any);
    for (const group of [{ source, records }, ...siblings]) {
      const sheet = workbook.getWorksheet(group.source.sheet!)!;
      for (const record of group.records) {
        if (record.removed) continue;
        const row = Number(group.source.locations[record.index][0]);
        const strings = Object.fromEntries(group.source.columns.filter(column => isIdentifierColumn(column, group.source.mapping)).map(column => [column, group.source.rows[record.index][column]]));
        for (const [column, value] of Object.entries({ ...strings, ...record.edits })) {
          const col = group.source.columns.indexOf(column) + 1;
          if (col < 1)
            throw new Error(
              'Export mapping no longer matches the original worksheet.'
            );
          // Explicit string values cannot execute as formulas.
          sheet.getCell(row, col).value = value as ExcelJS.CellValue;
        }
      }
      const removedRows = group.records
        .filter((record) => record.removed)
        .map((record) => Number(group.source.locations[record.index][0]))
        .sort((a, b) => b - a);
      for (const row of removedRows) sheet.spliceRows(row, 1);
    }
    return new Uint8Array(await workbook.xlsx.writeBuffer());
  }
  if (source.json !== undefined) {
    let json = structuredClone(source.json);
    for (const record of included) {
      let row: any = json;
      for (const part of source.locations[record.index]) row = readSafeProperty(row, part);
      const strings = Object.fromEntries(source.columns.filter(column => isIdentifierColumn(column, source.mapping) && Object.hasOwn(source.rows[record.index], column)).map(column => [column, source.rows[record.index][column]]));
      for (const [column, value] of Object.entries({ ...strings, ...record.edits }))
        setPath(row, unescapePath(column), value);
    }
    const removals = records
      .filter((record) => record.removed)
      .sort((a, b) => b.index - a.index);
    for (const record of removals) {
      const path = [...source.locations[record.index]];
      const last = path.pop();
      if (last === undefined)
        throw new Error('A single-object JSON profile cannot be removed.');
      if (typeof last === 'string' && FORBIDDEN_KEYS.has(last))
        throw new Error('Unsupported JSON property name.');
      let parent: any = json;
      for (const part of path) parent = readSafeProperty(parent, part);
      if (Array.isArray(parent) && typeof last === 'number')
        parent.splice(last, 1);
      else if (Object.hasOwn(parent, last)) delete parent[last!];
    }
    let text =
      source.format === 'ndjson'
        ? (json as unknown[])
            .map((row) => JSON.stringify(row))
            .join(source.newline)
        : JSON.stringify(json, null, source.indent);
    if (source.newline === '\r\n' && source.format !== 'ndjson')
      text = text.replace(/\n/g, '\r\n');
    return new TextEncoder().encode(
      (source.bom ? '\uFEFF' : '') +
        text +
        (source.trailingNewline ? source.newline : '')
    );
  }
  const rows = included.map((record) =>
    source.columns.map(
      (column) =>
        record.edits[column] ?? source.rows[record.index][column] ?? ''
    )
  );
  const protectedRows = rows.map(row => row.map((value, index) => {
    if (typeof value !== 'string' || !/^[\s]*[=+@\-\t\r]/.test(value)) return value;
    const column = source.columns[index];
    // A strict international phone grammar is data, and cannot contain formula operators.
    if ([source.mapping.phone, source.mapping.billingPhone].includes(column) && /^\+\d[\d ()-]*$/.test(value)) return value;
    return "'" + value;
  }));
  const text = Papa.unparse(
    { fields: source.columns, data: protectedRows },
    {
      delimiter: source.delimiter,
      newline: source.newline,
      quotes: true,
      escapeFormulae: false
    }
  );
  return new TextEncoder().encode(
    (source.bom ? '\uFEFF' : '') +
      text +
      (source.trailingNewline ? source.newline : '')
  );
}
export async function zipOutputs(
  files: { name: string; bytes: Uint8Array }[]
): Promise<Uint8Array> {
  const zip = new JSZip();
  const names = new Set<string>();
  for (const file of files) {
    let name = file.name.replace(/[\\/]/g, '_'),
      sequence = 1;
    while (names.has(name))
      name = `${sequence++}_${file.name.replace(/[\\/]/g, '_')}`;
    names.add(name);
    zip.file(name, file.bytes);
  }
  return zip.generateAsync({ type: 'uint8array', streamFiles: true });
}
