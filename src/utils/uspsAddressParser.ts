import type {
  AddressParseDiagnostic, AddressSourceSpan, AddressTextComponent, OriginalUsAddress,
  ParsedUsAddress, PrimaryNumberKind, UsAddressInput, UsSecondaryComponent
} from '../types/address';
import { uspsSecondaryMatch, uspsSuffixMatches } from '../data/uspsAddressVocabulary';

export const US_ADDRESS_PARSER_VERSION = '1.0.0';
const directions: Readonly<Record<string, string>> = {
  N: 'N', NORTH: 'N', S: 'S', SOUTH: 'S', E: 'E', EAST: 'E', W: 'W', WEST: 'W',
  NE: 'NE', NORTHEAST: 'NE', NW: 'NW', NORTHWEST: 'NW',
  SE: 'SE', SOUTHEAST: 'SE', SW: 'SW', SOUTHWEST: 'SW'
};
interface Token { raw: string; source: AddressSourceSpan }
const word = (t: Token) => t.raw.toUpperCase().replace(/[.:]$/, '');
const direction = (t?: Token) => t && directions[word(t)];
function tokens(text: string, field: AddressSourceSpan['field']): Token[] {
  return [...text.matchAll(/#|[^\s,;#]+/g)].map(m => ({
    raw: m[0], source: { field, start: m.index!, end: m.index! + m[0].length }
  }));
}
const identifier = (t: Token) => /^[a-z0-9]+(?:[\/-][a-z0-9]+)*$/i.test(t.raw);
const unitTypes = new Set(['APT', 'STE', 'UNIT', '#']);

/**
 * Read-only syntactic parser, deliberately NOT connected to formatting, generation,
 * validation, persistence, duplicate checking, or export. No calls to the old formatter.
 * Publication 28 §§213, 231–235, C1/C2, D1–D4. Syntax is not delivery verification.
 */
export function parseUsAddress(input: UsAddressInput): ParsedUsAddress {
  // Whitelist address fields: a Profile/SavedAddress caller cannot copy contacts or payments here.
  const original: OriginalUsAddress = {
    address1: input.address1, address2: input.address2 ?? '', city: input.city ?? '',
    state: input.state ?? '', zip: input.zip ?? '', country: input.country ?? ''
  };
  const result: ParsedUsAddress = {
    schemaVersion: 1, parserVersion: US_ADDRESS_PARSER_VERSION,
    vocabularyEdition: 'USPS Publication 28, October 2024', original,
    status: 'parsed', verification: 'not-verified', street: {}, secondary: [],
    unresolved: [], diagnostics: [], formatting: { lineLayout: 'none', normalizationApplied: false }
  };
  const diagnostic = (code: string, kind: AddressParseDiagnostic['kind'], message: string, source?: AddressSourceSpan, alternatives?: string[]) => {
    result.diagnostics.push({ code, kind, message, ...(source ? { source } : {}), ...(alternatives ? { alternatives } : {}) });
    if (kind === 'ambiguity' && source) fragment(source, code);
  };
  const fragment = (source: AddressSourceSpan, reason: string) => {
    result.unresolved.push({ source, raw: original[source.field].slice(source.start, source.end), reason });
  };
  const span = (ts: Token[]): AddressSourceSpan => ({
    field: ts[0].source.field, start: ts[0].source.start, end: ts.at(-1)!.source.end
  });
  const component = (ts: Token[], value?: string, ambiguous = false): AddressTextComponent => {
    const source = span(ts), raw = original[source.field].slice(source.start, source.end);
    return { raw, value: value ?? raw.replace(/\s+/g, ' '), source, confidence: ambiguous ? 'ambiguous' : 'syntactic', evidence: 'input-text' };
  };
  const finish = () => {
    const kinds = new Set(result.diagnostics.map(d => d.kind));
    result.status = kinds.has('unsupported') ? 'unsupported' : kinds.has('unresolved') ? 'unresolved' : kinds.has('ambiguity') ? 'ambiguous' : 'parsed';
    const inline = result.secondary.some(s => s.source.field === 'address1');
    const separate = result.secondary.some(s => s.source.field === 'address2');
    result.formatting.lineLayout = inline && separate ? 'mixed' : inline ? 'inline' : separate ? 'separate' : 'none';
    return result;
  };
  const line1 = tokens(original.address1, 'address1'), line2 = tokens(original.address2, 'address2');
  if (original.country.trim() && original.country.trim().toUpperCase() !== 'US') {
    diagnostic('unsupported-country', 'unsupported', 'This utility parses US street addresses only.');
    for (const ts of [line1, line2]) if (ts.length) fragment(span(ts), 'unsupported-country');
    return finish();
  }
  if (/^(?:P\.?\s*O\.?\s+BOX|RR\b|RURAL\s+ROUTE\b|HC\b|GENERAL\s+DELIVERY\b|PSC\b|CMR\b|URB\b)/i.test(original.address1.trim())) {
    diagnostic('unsupported-address-structure', 'unsupported', 'This non-street US structure requires a dedicated parser; original text is retained.');
    for (const ts of [line1, line2]) if (ts.length) fragment(span(ts), 'unsupported-address-structure');
    return finish();
  }
  let numberLength = 0;
  let numberKind: PrimaryNumberKind = 'unresolved';
  if (line1.length) {
    const first = line1[0].raw;
    if (/^\d+$/.test(first)) {
      numberLength = 1; numberKind = 'simple';
      if (line1[1] && /^\d+\/\d+$/.test(line1[1].raw)) {
        numberLength = 2; numberKind = 'fractional';
        const [n, d] = line1[1].raw.split('/').map(Number);
        if (!d || n >= d) {
          numberKind = 'unresolved';
          diagnostic('unresolved-primary-number', 'unresolved', 'Fractional primary number needs review; it has not been converted.', span(line1.slice(0, 2)));
        }
      } else if (line1[1]?.raw === '-' || line1[1]?.raw === '/') {
        numberLength = Math.min(3, line1.length); numberKind = 'unresolved';
        diagnostic('unresolved-primary-number', 'unresolved', 'Separated primary-number punctuation is ambiguous; exact text is retained.', span(line1.slice(0, numberLength)));
      }
    } else if (/^\d+-\d+[a-z]?$/i.test(first)) { numberLength = 1; numberKind = 'hyphenated'; }
    else if (/^\d+(?:\.\d+)+$/.test(first)) { numberLength = 1; numberKind = 'grid'; }
    else if (/^(?=.*\d)(?=.*[a-z])[a-z0-9]+$/i.test(first)) { numberLength = 1; numberKind = 'alphanumeric'; }
  }
  if (numberLength) {
    result.street.primaryNumber = { ...component(line1.slice(0, numberLength), undefined, numberKind === 'unresolved'), kind: numberKind };
    if (numberKind === 'unresolved') fragment(span(line1.slice(0, numberLength)), 'unresolved-primary-number');
  } else {
    diagnostic('unresolved-primary-number', 'unresolved', 'A supported primary-number boundary could not be identified. No number was invented.', line1[0]?.source);
    if (line1.length) fragment(span(line1), 'unresolved-primary-number');
  }

  // Inline secondary candidates require a street before them; words such as Apartment
  // in "123 Apartment Road" therefore stay in the street name.
  let inlineStart = line1.length;
  let uncertainInline = false;
  if (numberLength) for (let i = numberLength + 1; i < line1.length; i++) {
    if (!uspsSecondaryMatch(word(line1[i]))) continue;
    const before = line1.slice(numberLength, i);
    let suffixIndex = before.length - 1;
    if (direction(before.at(-1))) suffixIndex--;
    const anchored = suffixIndex >= 1 && uspsSuffixMatches(word(before[suffixIndex])).length > 0;
    // A label followed by a street suffix may be part of an unsuffixed street name.
    // Keep both the raw candidate and the uncertainty instead of silently certifying it.
    if (!anchored) {
      uncertainInline = true;
      diagnostic('ambiguous-inline-secondary', 'ambiguity', 'The inline secondary boundary lacks a clear street-suffix anchor; review this interpretation.', line1[i].source);
    }
    inlineStart = i; break;
  }

  const parseSecondary = (ts: Token[], ambiguous = false) => {
    for (let i = 0; i < ts.length;) {
      const label = uspsSecondaryMatch(word(ts[i]));
      if (!label) {
        const start = i++;
        while (i < ts.length && !uspsSecondaryMatch(word(ts[i]))) i++;
        const source = span(ts.slice(start, i));
        fragment(source, 'unresolved-secondary-text');
        diagnostic('unresolved-secondary-text', 'unresolved', 'Secondary text is not a supported C2 component; it has not been interpreted as a unit or delivery instruction.', source);
        continue;
      }
      const labelToken = ts[i], next = ts[i + 1];
      const hasId = next && identifier(next) && !uspsSecondaryMatch(word(next))
        && (label.requiresIdentifier || /\d/.test(next.raw) || /^[a-z]{1,3}$/i.test(next.raw));
      const used = ts.slice(i, i + (hasId ? 2 : 1));
      const source = span(used);
      const secondary: UsSecondaryComponent = {
        type: label.type, designator: component([labelToken], label.type, ambiguous),
        requiresIdentifier: label.requiresIdentifier,
        ...(hasId ? { identifier: component([next], next.raw, ambiguous) } : {}),
        source, raw: original[source.field].slice(source.start, source.end)
      };
      if (label.requiresIdentifier && !hasId) {
        secondary.designator.confidence = 'ambiguous';
        diagnostic('missing-secondary-identifier', 'unresolved', 'A supplied secondary designator needs its actual identifier; none was invented.', labelToken.source);
        fragment(labelToken.source, 'missing-secondary-identifier');
      }
      if (label.type === '#' && hasId && labelToken.source.end === next.source.start) diagnostic('number-sign-spacing', 'info', 'Publication 28 §213.2 calls for a space after #; original text is retained.', source);
      result.secondary.push(secondary); i += used.length;
    }
  };
  if (inlineStart < line1.length) parseSecondary(line1.slice(inlineStart), uncertainInline);
  parseSecondary(line2);

  let streetTokens = numberLength ? line1.slice(numberLength, inlineStart) : [];
  if (streetTokens.length) {
    const last = streetTokens.at(-1)!;
    // A postdirectional after a recognized suffix is unambiguous syntactically.
    // D2's numeric grid streets can also have both directionals without a suffix.
    const beforeLast = streetTokens.at(-2);
    const gridPost = streetTokens.length >= 3 && !!direction(streetTokens[0]) && streetTokens.slice(1, -1).every(t => /^\d+$/.test(t.raw));
    if (direction(last) && ((beforeLast && uspsSuffixMatches(word(beforeLast)).length && streetTokens.length > 2) || gridPost)) {
      result.street.postdirectional = component([last], direction(last));
      streetTokens = streetTokens.slice(0, -1);
      // Preserve a two-word diagonal postdirectional, but note local alphabet ambiguity.
    } else if (streetTokens.length >= 4 && direction(last) && direction(beforeLast)) {
      const suffix = streetTokens.at(-3)!;
      const a = direction(beforeLast)!, b = direction(last)!;
      if (uspsSuffixMatches(word(suffix)).length && /^[NS]$/.test(a) && /^[EW]$/.test(b)) {
        result.street.postdirectional = component(streetTokens.slice(-2), a + b, true);
        diagnostic('ambiguous-directional-sequence', 'ambiguity', 'Two directional words may include a local alphabet indicator; review the syntactic interpretation.', result.street.postdirectional.source);
        streetTokens = streetTokens.slice(0, -2);
      } else {
        diagnostic('ambiguous-directional-sequence', 'ambiguity', 'This trailing directional sequence has no safe automatic interpretation; it remains street text.', span(streetTokens.slice(-2)));
      }
    } else if (direction(last) && streetTokens.length > 1) {
      diagnostic('ambiguous-postdirectional', 'ambiguity', 'A trailing directional without a suffix may belong to the street name; it was kept in the name.', last.source);
    }
    const suffixToken = streetTokens.at(-1);
    const matches = suffixToken ? uspsSuffixMatches(word(suffixToken)) : [];
    if (matches.length && streetTokens.length > 1) {
      const alternatives = [...new Set(matches.map(m => m.abbreviation))];
      result.street.suffix = component([suffixToken!], alternatives.length === 1 ? alternatives[0] : suffixToken!.raw, alternatives.length > 1);
      if (alternatives.length > 1) {
        diagnostic('ambiguous-suffix', 'ambiguity', 'The C1 spelling maps to more than one suffix; no canonical choice was guessed.', suffixToken!.source, alternatives);
      }
      streetTokens = streetTokens.slice(0, -1);
    } else if (matches.length) {
      diagnostic('ambiguous-suffix-only-name', 'ambiguity', 'The only remaining street word resembles a suffix; it was retained as street text rather than leaving an invented empty name.', suffixToken!.source);
    }
    if (streetTokens.length > 1 && direction(streetTokens[0])) {
      const a = direction(streetTokens[0])!, b = direction(streetTokens[1]);
      if (b && streetTokens.length > 2 && /^[NS]$/.test(a) && /^[EW]$/.test(b)) {
        result.street.predirectional = component(streetTokens.slice(0, 2), a + b, true);
        diagnostic('ambiguous-directional-sequence', 'ambiguity', 'Two directional words may include a local alphabet indicator; review the syntactic interpretation.', result.street.predirectional.source);
        streetTokens = streetTokens.slice(2);
      } else {
        result.street.predirectional = component([streetTokens[0]], a);
        streetTokens = streetTokens.slice(1);
        if (b) {
          diagnostic('ambiguous-directional-sequence', 'ambiguity', 'Consecutive directions are retained separately; a second opposite direction stays street-name text.', streetTokens[0].source);
          result.street.predirectional.confidence = 'ambiguous';
        }
      }
    }
    if (streetTokens.length) {
      const ambiguous = result.diagnostics.some(d => d.kind === 'ambiguity');
      result.street.name = component(streetTokens, undefined, ambiguous);
    }
  }
  if (numberLength && !result.street.name) {
    diagnostic('missing-street-name', 'unresolved', 'The primary number has no identifiable street name.');
  }
  const selectContext = (type: 'BLDG' | 'FL', code: string) => {
    const entries = result.secondary.filter(s => s.type === type);
    const ids = new Set(entries.flatMap(s => s.identifier ? [s.identifier.value] : []));
    if (ids.size > 1) {
      diagnostic(code, 'ambiguity', 'Multiple different context identifiers were supplied; none was chosen.');
      return undefined;
    }
    return entries.find(s => s.identifier)?.identifier;
  };
  result.buildingIdentifier = selectContext('BLDG', 'conflicting-building');
  result.floorIdentifier = selectContext('FL', 'conflicting-floor');
  const units = result.secondary.filter(s => unitTypes.has(s.type));
  if (new Set(units.map(s => JSON.stringify([s.type, s.identifier?.value]))).size > 1) diagnostic('multiple-unit-designations', 'ambiguity', 'Multiple unit types or identifiers need review; recognized designators were not treated as interchangeable.');
  return finish();
}

/** Returns an independent copy of the original six address strings, never reconstructed text. */
export function originalUsAddress(parsed: ParsedUsAddress): OriginalUsAddress {
  return { ...parsed.original };
}
