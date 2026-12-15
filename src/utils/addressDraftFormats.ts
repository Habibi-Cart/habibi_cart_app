import type { AddressJigOptions } from '../types';
import type { ParsedUsAddress, UsAddressInput } from '../types/address';
import { componentAddressFormats, componentSuffixSpellings } from './componentAddressGeneration';
import { parseUsAddress } from './uspsAddressParser';
import { addressVariationKey, type AddressJig } from './addressVariations';

export type HouseDescriptorFamily = NonNullable<AddressJigOptions['descriptorFamilies']>[number];

/** Residential-safe default descriptor families for single-family houses (excludes commercial Suite and non-USPS Level). */
export const DEFAULT_HOUSE_DESCRIPTOR_FAMILIES: readonly HouseDescriptorFamily[] = [
  'floor',
  'position',
  'room',
  'building'
];

/** Complete set of descriptor families accepted for backwards-compatible validation of previously saved profiles. */
export const ALL_HOUSE_DESCRIPTOR_FAMILIES: readonly HouseDescriptorFamily[] = [
  'floor',
  'position',
  'room',
  'building',
  'level',
  'suite'
];

const DIRECTIONAL_SPELLINGS: Record<string, readonly [string, string]> = {
  N: ['N', 'North'],
  S: ['S', 'South'],
  E: ['E', 'East'],
  W: ['W', 'West'],
  NE: ['NE', 'Northeast'],
  NW: ['NW', 'Northwest'],
  SE: ['SE', 'Southeast'],
  SW: ['SW', 'Southwest']
};

const PREFIX_CONSONANTS = 'BCDFGHJKLMNPQRSTVWXYZ';
const BLOCKED_PREFIXES = new Set([
  'BLD', 'BSM', 'FRN', 'LWR', 'UPR', 'FLR', 'STR', 'BLV', 'PKW', 'HWY', 'TRL', 'LBB', 'PHT', 'SPC', 'DPT'
]);

const distinctStrings = (values: readonly string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const trimmed = v.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
};

function directionalSpellings(token: { raw: string; value: string } | undefined, vary: boolean): string[] {
  if (!token) return [''];
  if (!vary) return [token.raw];
  const pair = DIRECTIONAL_SPELLINGS[token.value.toUpperCase()];
  return pair ? distinctStrings([token.raw, pair[0], pair[1]]) : [token.raw];
}

function buildStreetLines(p: ParsedUsAddress, options: AddressJigOptions): string[] {
  const s = p.street;
  const varyDir = options.varyDirectionals !== false;
  const suffixes = componentSuffixSpellings(p, options.varySuffix !== false);
  const preDirs = directionalSpellings(s.predirectional, varyDir);
  const postDirs = directionalSpellings(s.postdirectional, varyDir);
  const lines: string[] = [];
  for (const suffix of suffixes) {
    for (const pre of preDirs) {
      for (const post of postDirs) {
        lines.push([s.primaryNumber!.raw, pre, s.name!.raw, suffix, post].filter(Boolean).join(' '));
      }
    }
  }
  return distinctStrings(lines);
}

/** Deterministic 3-consonant Line 1 prefixes seeded from the address key so export re-validation always reproduces them. */
export function deterministicLine1Prefixes(sourceKey: string, count = 20): string[] {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < sourceKey.length; i++) {
    hash ^= sourceKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const codes: string[] = [];
  const used = new Set<string>();
  const len = PREFIX_CONSONANTS.length;
  let state = hash || 0x9e3779b9;
  for (let guard = 0; guard < count * 8 && codes.length < count; guard++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const c1 = PREFIX_CONSONANTS[state % len];
    const c2 = PREFIX_CONSONANTS[Math.floor(state / len) % len];
    const c3 = PREFIX_CONSONANTS[Math.floor(state / (len * len)) % len];
    const code = `${c1}${c2}${c3}`;
    if (c1 === c2 && c2 === c3) continue;
    if (BLOCKED_PREFIXES.has(code) || used.has(code)) continue;
    used.add(code);
    codes.push(code);
  }
  return codes;
}

interface HousePatternEntry {
  label: string;
  root: string;
  floorNum?: number;
}

const HOUSE_DESCRIPTOR_PATTERNS: ReadonlyArray<{
  family: HouseDescriptorFamily;
  entries: readonly HousePatternEntry[];
}> = [
  {
    family: 'floor',
    entries: [
      { label: 'Floor 1', root: 'floor:1', floorNum: 1 },
      { label: 'Floor 2', root: 'floor:2', floorNum: 2 },
      { label: 'Floor 3', root: 'floor:3', floorNum: 3 },
      { label: 'Floor A', root: 'floor:a' },
      { label: 'Floor B', root: 'floor:b' },
      { label: 'Floor C', root: 'floor:c' },
      { label: 'FL 1', root: 'floor:1', floorNum: 1 },
      { label: 'FL 2', root: 'floor:2', floorNum: 2 },
      { label: 'FL 3', root: 'floor:3', floorNum: 3 },
      { label: 'FL A', root: 'floor:a' },
      { label: 'FL B', root: 'floor:b' },
      { label: 'FL C', root: 'floor:c' }
    ]
  },
  {
    family: 'position',
    entries: [
      { label: 'Rear', root: 'position:rear' },
      { label: 'Front', root: 'position:front' },
      { label: 'Side', root: 'position:side' },
      { label: 'Upper', root: 'position:upper' },
      { label: 'Lower', root: 'position:lower' },
      { label: 'Basement', root: 'position:basement' },
      { label: 'FRNT', root: 'position:front' },
      { label: 'UPPR', root: 'position:upper' },
      { label: 'LOWR', root: 'position:lower' },
      { label: 'BSMT', root: 'position:basement' }
    ]
  },
  {
    family: 'room',
    entries: [
      { label: 'Room A', root: 'room:a' },
      { label: 'Room B', root: 'room:b' },
      { label: 'Room C', root: 'room:c' },
      { label: 'Room 1', root: 'room:1' },
      { label: 'Room 2', root: 'room:2' },
      { label: 'Room 3', root: 'room:3' },
      { label: 'RM A', root: 'room:a' },
      { label: 'RM B', root: 'room:b' },
      { label: 'RM C', root: 'room:c' }
    ]
  },
  {
    family: 'building',
    entries: [
      { label: 'Building A', root: 'building:a' },
      { label: 'Building B', root: 'building:b' },
      { label: 'Building C', root: 'building:c' },
      { label: 'BLDG A', root: 'building:a' },
      { label: 'BLDG B', root: 'building:b' }
    ]
  },
  {
    family: 'level',
    entries: [
      { label: 'Level 1', root: 'level:1' },
      { label: 'Level 2', root: 'level:2' },
      { label: 'Level 3', root: 'level:3' },
      { label: 'Level A', root: 'level:a' },
      { label: 'Level B', root: 'level:b' },
      { label: 'Level C', root: 'level:c' }
    ]
  },
  {
    family: 'suite',
    entries: [
      { label: 'Suite 1', root: 'suite:1' },
      { label: 'Suite 2', root: 'suite:2' },
      { label: 'Suite 3', root: 'suite:3' },
      { label: 'Suite A', root: 'suite:a' },
      { label: 'Suite B', root: 'suite:b' },
      { label: 'Suite C', root: 'suite:c' },
      { label: 'STE 1', root: 'suite:1' },
      { label: 'STE 2', root: 'suite:2' },
      { label: 'STE A', root: 'suite:a' }
    ]
  }
];

function residentialUnitLabels(type: 'APT' | 'UNIT' | '#', id: string): Array<{ label: string; root: string }> {
  if (type === 'APT') {
    return [
      { label: `Apartment ${id}`, root: `unit:apartment:${id}` },
      { label: `Apt ${id}`, root: `unit:apt:${id}` },
      { label: `Apt. ${id}`, root: `unit:apt-dot:${id}` },
      { label: `#${id}`, root: `unit:hash:${id}` },
      { label: `# ${id}`, root: `unit:hash-space:${id}` }
    ];
  }
  if (type === 'UNIT') {
    return [
      { label: `Unit ${id}`, root: `unit:unit:${id}` },
      { label: `#${id}`, root: `unit:hash:${id}` },
      { label: `# ${id}`, root: `unit:hash-space:${id}` },
      { label: `Apt ${id}`, root: `unit:apt:${id}` },
      { label: `Apt. ${id}`, root: `unit:apt-dot:${id}` }
    ];
  }
  return [
    { label: `#${id}`, root: `unit:hash:${id}` },
    { label: `# ${id}`, root: `unit:hash-space:${id}` },
    { label: `Apt ${id}`, root: `unit:apt:${id}` },
    { label: `Unit ${id}`, root: `unit:unit:${id}` },
    { label: `Apt. ${id}`, root: `unit:apt-dot:${id}` }
  ];
}

/** Opt-in profile-draft formats. Parsing and explicit Address Tools retain their lossless policy. */
export function addressDraftFormats(input: UsAddressInput, options: AddressJigOptions = {}, advanced = false) {
  const formats = componentAddressFormats(input, options);
  const p = parseUsAddress(input);
  const candidates: AddressJig[] = [...formats.candidates];
  const seen = new Set(candidates.map(a => addressVariationKey(a.address1, a.address2)));
  if (p.status !== 'parsed') return { ...formats, candidates };

  const streets = buildStreetLines(p, options);
  const isApartment = p.secondary.some(c => ['APT', 'STE', 'UNIT', '#'].includes(c.type));
  const unitId = p.secondary.find(c => ['APT', 'STE', 'UNIT', '#'].includes(c.type))?.identifier?.value;
  const propertyType: 'house' | 'apartment' = isApartment ? 'apartment' : 'house';

  const add = (
    address1: string,
    address2: string,
    description: string,
    family: string,
    synthetic = false,
    semanticRoot?: string,
    tierOverride?: 'street' | 'secondary' | 'additional'
  ) => {
    const identity = addressVariationKey(address1, address2);
    if (seen.has(identity) || candidates.length >= 1024) return;
    seen.add(identity);
    candidates.push({
      address1,
      address2,
      description,
      family,
      semanticRoot: semanticRoot ?? family,
      synthetic,
      tier: tierOverride ?? (synthetic ? 'additional' : 'secondary'),
      mode: synthetic ? 'advanced' : 'standard',
      band: synthetic ? 1 : 0,
      sourceKey: formats.sourceKey,
      propertyType,
      unitId
    });
  };

  // Directional-varied bare street lines for plain houses (standard lossless street spellings).
  if (!p.secondary.length && streets.length > 1) {
    for (const street of streets) {
      add(street, '', 'Retains supplied street with USPS directional/suffix spelling.', 'street:directional', false, 'street:bare', 'street');
    }
  }

  // Residential apartment/unit formatting: APT, UNIT, and # keep the exact unit identifier and never cross-type to Suite.
  const residentialUnits = p.secondary.filter(
    (c): c is typeof c & { type: 'APT' | 'UNIT' | '#' } =>
      (c.type === 'APT' || c.type === 'UNIT' || c.type === '#') && !!c.identifier
  );
  const apartmentSecondaries: Array<{ secondary: string; root: string }> = [];
  if (residentialUnits.length === 1) {
    const target = residentialUnits[0];
    const id = target.identifier!.raw;
    for (const { label, root } of residentialUnitLabels(target.type, id)) {
      const secondary = p.secondary.map(c => (c === target ? label : c.raw)).join(' ');
      apartmentSecondaries.push({ secondary, root });
      for (const street of streets) {
        if (options.addUnitToLine2 !== false) {
          add(
            street,
            secondary,
            'Original apartment identity and identifier retained; delivery unverified.',
            'apartment:' + label,
            false,
            root
          );
        }
        if (options.addUnitToLine1 !== false) {
          add(
            street + ' ' + secondary,
            '',
            'Original apartment identity and identifier retained; delivery unverified.',
            'apartment:' + label,
            false,
            root
          );
        }
      }
    }
  } else if (p.secondary.length && streets.length > 1) {
    // Non-APT/UNIT/# secondaries (e.g. STE) still benefit from directional-varied street lines.
    const rawSecondary = p.secondary.map(c => c.raw).join(' ');
    for (const street of streets) {
      if (options.addUnitToLine2 !== false) {
        add(street, rawSecondary, 'Retains supplied secondary details with directional/suffix spelling.', 'secondary:directional', false, 'secondary:supplied');
      }
      if (options.addUnitToLine1 !== false) {
        add(street + ' ' + rawSecondary, '', 'Retains supplied secondary details with directional/suffix spelling.', 'secondary:directional', false, 'secondary:supplied');
      }
    }
  }

  // Collect primary house descriptors (for both plain house descriptors and prefix+descriptor combinations).
  const houseEntries: Array<{ label: string; root: string }> = [];
  if (advanced && options.allowSyntheticDescriptors !== false && options.addressType !== 'apartment' && !p.secondary.length) {
    const families = options.descriptorFamilies ?? DEFAULT_HOUSE_DESCRIPTOR_FAMILIES;
    const maxFloors = options.maxFloors ?? 3;
    for (const { family, entries } of HOUSE_DESCRIPTOR_PATTERNS) {
      if (!families.includes(family)) continue;
      for (const entry of entries) {
        if (family === 'floor' && entry.floorNum !== undefined && entry.floorNum > maxFloors) continue;
        houseEntries.push({ label: entry.label, root: entry.root });
        for (const street of streets) {
          const description = 'Hypothetical ' + entry.label + '; generated secondary detail, not confirmed delivery information.';
          if (options.addUnitToLine2 !== false) {
            add(street, entry.label, description, 'hypothetical:' + entry.label, true, entry.root);
          }
          if (options.addUnitToLine1 !== false) {
            add(street + ' ' + entry.label, '', description, 'hypothetical:' + entry.label, true, entry.root);
          }
        }
      }
    }
  }

  // Optional deterministic 3-letter Line 1 alpha prefix (e.g., "BKP 123 Main St") for high-uniqueness batches.
  if (advanced && options.addRandomPrefix === true) {
    const prefixes = deterministicLine1Prefixes(formats.sourceKey, 20);
    // Pick one clean label per distinct house semantic root so prefixed house variants pair diverse Line 1 + Line 2.
    const primaryHouseTags: Array<{ label: string; root: string }> = [];
    const seenRoots = new Set<string>();
    for (const entry of houseEntries) {
      if (seenRoots.has(entry.root)) continue;
      seenRoots.add(entry.root);
      primaryHouseTags.push(entry);
    }

    prefixes.forEach((prefix, idx) => {
      const street = streets[idx % streets.length];
      const prefixedStreet = `${prefix} ${street}`;
      const desc = `Hypothetical Line 1 prefix ${prefix}; generated routing variation, not confirmed delivery information.`;
      if (isApartment && apartmentSecondaries.length) {
        const unit = apartmentSecondaries[idx % apartmentSecondaries.length];
        if (options.addUnitToLine2 !== false) {
          add(prefixedStreet, unit.secondary, desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
        } else {
          add(`${prefixedStreet} ${unit.secondary}`, '', desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
        }
      } else if (p.secondary.length) {
        const rawSec = p.secondary.map(c => c.raw).join(' ');
        if (options.addUnitToLine2 !== false) {
          add(prefixedStreet, rawSec, desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
        } else {
          add(`${prefixedStreet} ${rawSec}`, '', desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
        }
      } else if (primaryHouseTags.length && options.addUnitToLine2 !== false) {
        const tag = primaryHouseTags[idx % primaryHouseTags.length];
        add(prefixedStreet, tag.label, `Hypothetical prefix ${prefix} + ${tag.label}; generated variation, not confirmed delivery information.`, `prefix:${prefix}`, true, `prefix:${prefix}`);
        add(prefixedStreet, '', desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
      } else {
        add(prefixedStreet, '', desc, `prefix:${prefix}`, true, `prefix:${prefix}`);
      }
    });
  }

  return { ...formats, candidates };
}
