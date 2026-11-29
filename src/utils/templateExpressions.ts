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

/** Field values read back from a column value. Generated fields and fixed values give nothing. */
export function decodeExpression(expression: string, raw: string, preserveWhitespace = false): Array<[string, string]> {
  const parsed = parse(expression);
  const value = preserveWhitespace ? raw : raw.trim();
  if (parsed.kind === 'literal' || !value.trim()) return [];
  if (parsed.kind === 'reference') return GENERATED_FIELDS.has(parsed.reference.field) ? [] : [[parsed.reference.field, decodeReference(parsed.reference, value)]];
  const refs = parsed.parts.filter((p): p is Reference => typeof p !== 'string');
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  const regex = new RegExp(`^${parsed.parts.map(p => typeof p === 'string' ? escape(p) : '(.*?)').join('')}$`);
  const match = value.match(regex);
  if (!match) return [];
  return refs.flatMap((ref, i) => GENERATED_FIELDS.has(ref.field) || !match[i + 1]?.trim() ? [] : [[ref.field, decodeReference(ref, preserveWhitespace ? match[i + 1] : match[i + 1].trim())] as [string, string]]);
}

/** Profile fields an expression reads, for detecting card columns and coverage. */
export function expressionFields(expression: string): string[] {
  const parsed = parse(expression);
  if (parsed.kind === 'literal') return [];
  if (parsed.kind === 'reference') return [parsed.reference.field];
  return parsed.parts.filter((p): p is Reference => typeof p !== 'string').map(p => p.field);
}
