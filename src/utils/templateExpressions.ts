import { countryName, normalizeCountry, normalizeState, stateName } from './regionNames';

/**
 * A template mapping value says how a bot column relates to profile fields:
 *   shippingState            the field as stored
 *   shippingState|stateName  the field through modifiers (New Jersey instead of NJ)
 *   {expirationMonth}/{expirationYear|year2}   several fields in one column
 *   =value                   a fixed value
 * The same expression both writes the column on export and reads it back on import.
 */

/** Filled per export, never read back from a file. */
export const GENERATED_FIELDS = new Set(['uuid', 'batchId', 'timestamp', 'groupName']);

const truthy = (value: string) => /^(true|1|yes|y|on)$/i.test(value.trim());
const digits = (value: string) => value.replace(/\D/g, '');

interface Modifier { encode: (value: string) => string; decode: (value: string) => string }
const MODIFIERS: Record<string, Modifier> = {
  lower: { encode: v => v.toLowerCase(), decode: v => v },
  upper: { encode: v => v.toUpperCase(), decode: v => v },
  digits: { encode: digits, decode: v => v },
  /** 973-692-5953 */
  dashed: { encode: v => { const d = digits(v).slice(-10); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : v; }, decode: v => v },
  /** 4111 1111 1111 1111 */
  spaced: { encode: v => /^\d+$/.test(v) ? v.replace(/(\d{4})(?=\d)/g, '$1 ') : v, decode: v => v.replace(/\s+/g, '') },
  /** 08 → 8 */
  unpad: { encode: v => /^\d+$/.test(v) ? String(Number(v)) : v, decode: v => /^\d$/.test(v.trim()) ? `0${v.trim()}` : v },
  /** 2029 → 29 */
  year2: { encode: v => /^\d{4}$/.test(v) ? v.slice(2) : v, decode: v => /^\d{2}$/.test(v.trim()) ? `20${v.trim()}` : v },
  /** 29 → 2029 */
  year4: { encode: v => /^\d{2}$/.test(v) ? `20${v}` : v, decode: v => v },
  countryName: { encode: countryName, decode: normalizeCountry },
  stateName: { encode: stateName, decode: v => normalizeState(v, 'US') },
  /** New Jersey → NJ */
  stateCode: { encode: v => normalizeState(v, 'US'), decode: v => normalizeState(v, 'US') },
  /** United States → US */
  countryCode: { encode: normalizeCountry, decode: normalizeCountry },
  /** TRUE → 1 */
  bool01: { encode: v => truthy(v) ? '1' : '0', decode: v => truthy(v) ? 'TRUE' : 'FALSE' }
};

interface Reference { field: string; modifiers: string[] }
type Parsed = { kind: 'literal'; value: string } | { kind: 'reference'; reference: Reference } | { kind: 'pattern'; parts: Array<string | Reference> };

const reference = (text: string): Reference => { const [field, ...modifiers] = text.split('|').map(s => s.trim()); return { field, modifiers }; };
function parse(expression: string): Parsed {
  if (expression.startsWith('=')) return { kind: 'literal', value: expression.slice(1) };
  if (!expression.includes('{')) return { kind: 'reference', reference: reference(expression) };
  const parts: Array<string | Reference> = [];
  for (const piece of expression.split(/(\{[^}]+\})/)) {
    if (!piece) continue;
    parts.push(piece.startsWith('{') && piece.endsWith('}') ? reference(piece.slice(1, -1)) : piece);
  }
  return { kind: 'pattern', parts };
}

const encodeReference = (ref: Reference, values: Readonly<Record<string, string>>) =>
  ref.modifiers.reduce((value, name) => MODIFIERS[name]?.encode(value) ?? value, values[ref.field] ?? '');
const decodeReference = (ref: Reference, raw: string) =>
  [...ref.modifiers].reverse().reduce((value, name) => MODIFIERS[name]?.decode(value) ?? value, raw);

/** The column value for a profile's field values. */
export function evaluateExpression(expression: string, values: Readonly<Record<string, string>>): string {
  const parsed = parse(expression);
  if (parsed.kind === 'literal') return parsed.value;
  if (parsed.kind === 'reference') return encodeReference(parsed.reference, values);
  // A pattern with every field empty is blank rather than just its separators.
  const filled = parsed.parts.filter((p): p is Reference => typeof p !== 'string').some(ref => encodeReference(ref, values) !== '');
  return filled ? parsed.parts.map(p => typeof p === 'string' ? p : encodeReference(p, values)).join('') : '';
}

const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v' || /\s/.test(ch);

function skipSpacesForward(text: string, pos: number, end: number): number {
  while (pos < end && isSpace(text[pos])) pos++;
  return pos;
}

function skipSpacesBackward(text: string, start: number, pos: number): number {
  while (pos > start && isSpace(text[pos - 1])) pos--;
  return pos;
}

/** Match a literal prefix at `pos` (whitespace runs in literal match 0+ spaces). Returns end index or -1. */
function matchLiteralAt(text: string, pos: number, end: number, literal: string): number {
  let cursor = pos;
  const tokens = literal.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return skipSpacesForward(text, cursor, end);
  if (isSpace(literal[0])) cursor = skipSpacesForward(text, cursor, end);
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0) cursor = skipSpacesForward(text, cursor, end);
    const token = tokens[i];
    if (cursor + token.length > end || text.slice(cursor, cursor + token.length) !== token) return -1;
    cursor += token.length;
  }
  if (isSpace(literal[literal.length - 1])) cursor = skipSpacesForward(text, cursor, end);
  return cursor;
}

/** Match a literal suffix ending at `end` (whitespace runs in literal match 0+ spaces). Returns start index or -1. */
function matchLiteralAtEnd(text: string, start: number, end: number, literal: string): number {
  let cursor = end;
  const tokens = literal.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return skipSpacesBackward(text, start, cursor);
  if (isSpace(literal[literal.length - 1])) cursor = skipSpacesBackward(text, start, cursor);
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (i < tokens.length - 1) cursor = skipSpacesBackward(text, start, cursor);
    const token = tokens[i];
    if (cursor - token.length < start || text.slice(cursor - token.length, cursor) !== token) return -1;
    cursor -= token.length;
  }
  if (isSpace(literal[0])) cursor = skipSpacesBackward(text, start, cursor);
  return cursor;
}

/** Find earliest occurrence of a separator literal inside `text[pos..end]`. Linear-time, zero backtracking ReDoS. */
function findSeparator(text: string, pos: number, end: number, separator: string): { captureEnd: number; nextPos: number } | null {
  const tokens = separator.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    // Pure whitespace separator (e.g. "{first} {last}"): consume first non-empty token, then split on 1+ spaces.
    const tokenStart = skipSpacesForward(text, pos, end);
    let wsStart = tokenStart;
    while (wsStart < end && !isSpace(text[wsStart])) wsStart++;
    if (wsStart === tokenStart || wsStart >= end) return null;
    const nextPos = skipSpacesForward(text, wsStart, end);
    return { captureEnd: wsStart, nextPos };
  }
  const hasLeadingSpace = isSpace(separator[0]);
  const hasTrailingSpace = isSpace(separator[separator.length - 1]);
  const first = tokens[0];
  let searchFrom = pos;
  while (searchFrom <= end - first.length) {
    const idx = text.indexOf(first, searchFrom);
    if (idx === -1 || idx + first.length > end) return null;
    let cursor = idx + first.length;
    let ok = true;
    for (let i = 1; i < tokens.length; i++) {
      cursor = skipSpacesForward(text, cursor, end);
      const token = tokens[i];
      if (cursor + token.length > end || text.slice(cursor, cursor + token.length) !== token) {
        ok = false;
        break;
      }
      cursor += token.length;
    }
    if (ok) {
      const captureEnd = hasLeadingSpace ? skipSpacesBackward(text, pos, idx) : idx;
      const nextPos = hasTrailingSpace ? skipSpacesForward(text, cursor, end) : cursor;
      return { captureEnd, nextPos };
    }
    searchFrom = idx + 1;
  }
  return null;
}

/** Field values read back from a column value. Generated fields and fixed values give nothing. */
export function decodeExpression(expression: string, raw: string, preserveWhitespace = false): Array<[string, string]> {
  const parsed = parse(expression);
  const value = preserveWhitespace ? raw : raw.trim();
  if (parsed.kind === 'literal' || !value.trim()) return [];
  if (parsed.kind === 'reference') return GENERATED_FIELDS.has(parsed.reference.field) ? [] : [[parsed.reference.field, decodeReference(parsed.reference, value)]];

  const parts = parsed.parts;
  let startIndex = 0;
  let endIndex = parts.length;
  let pos = 0;
  let end = value.length;

  if (startIndex < endIndex && typeof parts[startIndex] === 'string') {
    const afterPrefix = matchLiteralAt(value, pos, end, parts[startIndex] as string);
    if (afterPrefix < 0) return [];
    pos = afterPrefix;
    startIndex++;
  }
  if (endIndex > startIndex && typeof parts[endIndex - 1] === 'string') {
    const beforeSuffix = matchLiteralAtEnd(value, pos, end, parts[endIndex - 1] as string);
    if (beforeSuffix < 0) return [];
    end = beforeSuffix;
    endIndex--;
  }

  const refs: Reference[] = [];
  const separators: string[] = [];
  for (let i = startIndex; i < endIndex; i++) {
    const part = parts[i];
    if (typeof part === 'string') {
      if (separators.length !== refs.length - 1) return [];
      separators.push(part);
    } else {
      // Adjacent references without a separator cannot be unambiguously split.
      if (refs.length > separators.length) return [];
      refs.push(part);
    }
  }
  if (!refs.length || separators.length !== refs.length - 1) return [];

  const captures: string[] = [];
  for (let i = 0; i < separators.length; i++) {
    const found = findSeparator(value, pos, end, separators[i]);
    if (!found) return [];
    captures.push(value.slice(pos, found.captureEnd));
    pos = found.nextPos;
  }
  captures.push(value.slice(pos, end));

  return refs.flatMap((ref, i) => {
    const captured = captures[i];
    if (GENERATED_FIELDS.has(ref.field) || !captured?.trim()) return [];
    return [[ref.field, decodeReference(ref, preserveWhitespace ? captured : captured.trim())] as [string, string]];
  });
}

/** Profile fields an expression reads, for detecting card columns and coverage. */
export function expressionFields(expression: string): string[] {
  const parsed = parse(expression);
  if (parsed.kind === 'literal') return [];
  if (parsed.kind === 'reference') return [parsed.reference.field];
  return parsed.parts.filter((p): p is Reference => typeof p !== 'string').map(p => p.field);
}
