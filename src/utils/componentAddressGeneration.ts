import type { AddressJigOptions } from '../types';
import type { ParsedUsAddress, UsAddressInput } from '../types/address';
import type { AddressJig } from './addressVariations';
import { parseUsAddress } from './uspsAddressParser';
import { USPS_SECONDARY_DEFINITIONS, uspsSuffixMatches } from '../data/uspsAddressVocabulary';

export const COMPONENT_POLICY = 'components-v1:';
export const MAX_COMPONENT_VARIANTS = 256;
const clean = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
const key = (a: string, b = '') => JSON.stringify([clean(a), clean(b)]);
const distinct = (values: string[]) => [...new Map(values.map(v => [clean(v), v])).values()];
const title = (s: string) => s[0] + s.slice(1).toLowerCase();
const units = new Set(['APT', 'STE', 'UNIT', '#']);

/** Generation provenance only. Not a duplicate/delivery-point identity and never USPS verification. */
export function componentSourceKey(parsed: ParsedUsAddress): string {
  const p = parsed, s = p.street;
  const locality = [p.original.city, p.original.state, p.original.zip, p.original.country || 'US'].map(clean);
  if (p.status !== 'parsed') return COMPONENT_POLICY + JSON.stringify(['original', p.original.address1, p.original.address2, ...locality]);
  return COMPONENT_POLICY + JSON.stringify([
    s.primaryNumber?.value, s.predirectional?.value, s.name && clean(s.name.value), s.suffix?.value, s.postdirectional?.value,
    p.secondary.map(c => [c.type, c.identifier?.value ?? '']), ...locality
  ]);
}
export interface ComponentFormats { candidates: AddressJig[]; diagnostics: string[]; sourceKey: string }
export function componentSuffixSpellings(p: ParsedUsAddress, vary = true): string[] {
  const suffix = p.street.suffix;
  if (!suffix) return [''];
  if (!vary || p.status !== 'parsed') return [suffix.raw];
  const definition = uspsSuffixMatches(suffix.raw).find(d=>d.abbreviation === suffix.value);
  return definition ? distinct([suffix.raw,title(definition.name),title(definition.abbreviation)]) : [suffix.raw];
}
export function componentAddressFormats(input: UsAddressInput, options: AddressJigOptions = {}): ComponentFormats {
  // Always parse current input. Optional persisted parser snapshots are intentionally ignored.
  const p = parseUsAddress(input), sourceKey = componentSourceKey(p);
  const diagnostics: string[] = [], candidates: AddressJig[] = [], seen = new Set<string>();
  const unit = p.secondary.find(c => units.has(c.type));
  const add = (address1: string, address2: string, family = 'components') => {
    if (!address1.trim() || candidates.length >= MAX_COMPONENT_VARIANTS) return;
    const identity = key(address1, address2); if (seen.has(identity)) return;
    const candidateParse = parseUsAddress({ ...p.original, address1, address2 });
    if (p.status === 'parsed' && (candidateParse.status !== 'parsed' || componentSourceKey(candidateParse) !== sourceKey)) return;
    seen.add(identity);
    candidates.push({ address1, address2, description: p.status === 'parsed' ? 'Supplied address components retained; delivery unverified.' : 'Original only: address interpretation needs review.',
      synthetic: false, tier: p.secondary.length ? 'secondary' : 'street', family, mode: 'standard', band: 0,
      sourceKey, propertyType: unit ? 'apartment' : 'house', unitId: unit?.identifier?.value });
  };
  add(p.original.address1, p.original.address2, 'original');
  if (p.status !== 'parsed') {
    diagnostics.push('Only the original address is available. ' + (p.diagnostics.find(d => d.kind !== 'info')?.message ?? 'Review the supplied address.'));
    return { candidates, diagnostics, sourceKey };
  }
  const s = p.street;
  const suffixes = componentSuffixSpellings(p, options.varySuffix !== false);
  // Only original wording, the primary spelling and standard abbreviation of this SAME type.
  // Never enumerate common C1 misspellings or substitute APT/STE/UNIT/#.
  let secondaries = [''];
  for (const c of p.secondary) {
    const definition = USPS_SECONDARY_DEFINITIONS.find(d => d.type === c.type)!;
    const labels = distinct([c.designator.raw, definition.name, title(definition.type)]);
    const parts = labels.map(label => [label, c.identifier?.raw].filter(Boolean).join(' '));
    secondaries = distinct(secondaries.flatMap(prefix => parts.map(part => [prefix, part].filter(Boolean).join(' ')))).slice(0, MAX_COMPONENT_VARIANTS);
  }
  for (const suffix of suffixes) {
    const street = [s.primaryNumber!.raw, s.predirectional?.raw, s.name!.raw, suffix, s.postdirectional?.raw].filter(Boolean).join(' ');
    for (const secondary of secondaries) {
      if (!secondary) add(street, '');
      else {
        if (options.addUnitToLine2 !== false) add(street, secondary);
        if (options.addUnitToLine1 !== false) add(street + ' ' + secondary, '');
      }
    }
  }
  if (candidates.length === MAX_COMPONENT_VARIANTS) diagnostics.push('Formatting is limited to 256 distinct component-preserving representations.');
  return { candidates, diagnostics, sourceKey };
}

/** Shared safe standardization for the explicit Address Tools action; not the legacy global formatter. */
export function formatComponentAddress(address1: string, address2 = '', options: { standardizeStreetSuffix?: boolean; normalizeCapitalization?: boolean; formatUnitInfo?: boolean; moveUnitToLine2?: boolean } = {}): { formattedAddress1:string; formattedAddress2:string; limitation?:string } {
  const settings = {standardizeStreetSuffix:true,normalizeCapitalization:true,formatUnitInfo:true,moveUnitToLine2:true,...options};
  const p = parseUsAddress({ address1, address2 });
  const original = { formattedAddress1: address1, formattedAddress2: address2 };
  if (p.status !== 'parsed') return { ...original, limitation: 'Original retained: this address needs review before formatting.' };
  const s = p.street;
  const street = [s.primaryNumber!.raw, s.predirectional?.raw, settings.normalizeCapitalization ? s.name!.raw.toUpperCase() : s.name!.raw,
    settings.standardizeStreetSuffix ? s.suffix?.value : s.suffix?.raw, s.postdirectional?.raw].filter(Boolean).join(' ');
  const renderSecondary = (components: typeof p.secondary) => components.map(c => [settings.formatUnitInfo ? c.type : c.designator.raw, c.identifier?.raw].filter(Boolean).join(' ')).join(' ');
  const inline = settings.moveUnitToLine2 ? '' : renderSecondary(p.secondary.filter(c=>c.source.field==='address1'));
  const line2 = renderSecondary(settings.moveUnitToLine2 ? p.secondary : p.secondary.filter(c=>c.source.field==='address2'));
  const a = { formattedAddress1: [street,inline].filter(Boolean).join(' '), formattedAddress2:line2 };
  // Case-only street-name changes are optional display changes, checked separately from the exact identity key.
  const q = parseUsAddress({ address1: a.formattedAddress1, address2: a.formattedAddress2 });
  const comparable = (x: ParsedUsAddress) => componentSourceKey({ ...x, street: { ...x.street, name: x.street.name && { ...x.street.name, value: x.street.name.value.toLowerCase() } } });
  return q.status === 'parsed' && comparable(p) === comparable(q) ? a : { ...original, limitation: 'Original retained: the requested layout is ambiguous.' };
}
