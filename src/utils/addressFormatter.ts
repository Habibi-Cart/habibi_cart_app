export interface AddressFormatOptions {
  standardizeStreetSuffix: boolean;
  normalizeCapitalization: boolean;
  formatUnitInfo: boolean;
  moveUnitToLine2: boolean;
}

export const STREET_SUFFIX_MAP: Record<string, string> = {
  alley: 'Aly', aly: 'Aly', annex: 'Anx', anx: 'Anx', arcade: 'Arc', arc: 'Arc', bend: 'Bnd', bnd: 'Bnd',
  bridge: 'Brg', brg: 'Brg', brook: 'Brk', brk: 'Brk', bypass: 'Byp', byp: 'Byp', center: 'Ctr', ctr: 'Ctr',
  commons: 'Cmns', cmns: 'Cmns', corner: 'Cor', cor: 'Cor', cove: 'Cv', cv: 'Cv', creek: 'Crk', crk: 'Crk',
  crescent: 'Cres', cres: 'Cres', crossing: 'Xing', xing: 'Xing', estate: 'Est', est: 'Est', extension: 'Ext', ext: 'Ext',
  freeway: 'Fwy', fwy: 'Fwy', garden: 'Gdn', gdn: 'Gdn', gardens: 'Gdns', gdns: 'Gdns', gateway: 'Gtwy', gtwy: 'Gtwy',
  glen: 'Gln', gln: 'Gln', grove: 'Grv', grv: 'Grv', harbor: 'Hbr', hbr: 'Hbr', heights: 'Hts', hts: 'Hts',
  hill: 'Hl', hl: 'Hl', hills: 'Hls', hls: 'Hls', junction: 'Jct', jct: 'Jct', lake: 'Lk', lk: 'Lk',
  landing: 'Lndg', lndg: 'Lndg', loop: 'Loop', manor: 'Mnr', mnr: 'Mnr', meadow: 'Mdw', mdw: 'Mdw',
  mews: 'Mews', mount: 'Mt', mt: 'Mt', mountain: 'Mtn', mtn: 'Mtn', pass: 'Pass', path: 'Path',
  pike: 'Pike', point: 'Pt', pt: 'Pt', ridge: 'Rdg', rdg: 'Rdg', river: 'Riv', riv: 'Riv',
  route: 'Rte', rte: 'Rte', square: 'Sq', sq: 'Sq', trail: 'Trl', trl: 'Trl', turnpike: 'Tpke', tpke: 'Tpke',
  valley: 'Vly', vly: 'Vly', view: 'Vw', vw: 'Vw', village: 'Vlg', vlg: 'Vlg', vista: 'Vis', vis: 'Vis',
  street: 'St',
  st: 'St',
  avenue: 'Ave',
  ave: 'Ave',
  boulevard: 'Blvd',
  blvd: 'Blvd',
  road: 'Rd',
  rd: 'Rd',
  drive: 'Dr',
  dr: 'Dr',
  lane: 'Ln',
  ln: 'Ln',
  court: 'Ct',
  ct: 'Ct',
  place: 'Pl',
  pl: 'Pl',
  parkway: 'Pkwy',
  pkwy: 'Pkwy',
  circle: 'Cir',
  cir: 'Cir',
  terrace: 'Ter',
  ter: 'Ter',
  highway: 'Hwy',
  hwy: 'Hwy',
  expressway: 'Expy',
  expy: 'Expy',
  way: 'Way'
};

export const UNIT_MAP: Record<string, string> = {
  apartment: 'Apt',
  apt: 'Apt',
  suite: 'Ste',
  ste: 'Ste',
  floor: 'Fl',
  fl: 'Fl',
  building: 'Bldg',
  bldg: 'Bldg',
  unit: 'Unit',
  level: 'Lvl',
  lvl: 'Lvl',
  room: 'Rm',
  rm: 'Rm',
  department: 'Dept',
  dept: 'Dept'
};

export function formatAddress(
  address1: string,
  address2: string = '',
  options: AddressFormatOptions = {
    standardizeStreetSuffix: true,
    normalizeCapitalization: true,
    formatUnitInfo: true,
    moveUnitToLine2: true
  }
): { formattedAddress1: string; formattedAddress2: string } {
  let line1 = address1 ? address1.trim() : '';
  let line2 = address2 ? address2.trim() : '';

  if (!line1) {
    return { formattedAddress1: '', formattedAddress2: line2 };
  }

  // Normalize excessive commas and whitespace
  line1 = line1.replace(/,/g, ' ').replace(/\s+/g, ' ');

  // Detect and extract unit if present in line1
  let detectedUnit = '';
  let detectedUnits: string[] = [];
  if (options.moveUnitToLine2) {
    // Look for unit pattern like "Apt 4B", "Unit 12", "Suite 300", "#4B", "Floor 2", "Fl 1"
    const unitRegex = /(?:^|\s)(apartment|suite|floor|building|department|room|level|apt|ste|unit|bldg|dept|lvl|fl|rm|#)\.?\s*(?:[:,-]\s*)?([a-zA-Z0-9][a-zA-Z0-9\/-]*)$/i;
    let match = line1.match(unitRegex);
    const units: string[] = [];
    while (match && line1.slice(0, match.index).trim().split(/\s+/).length >= 2 && !STREET_SUFFIX_MAP[match[2].toLowerCase()]) {
      const rawType = match[1].toLowerCase().replace('.', '').replace('#', 'apt');
      const unitNum = match[2].toUpperCase();
      const standardType = match[1] === '#' ? '#' : UNIT_MAP[rawType];
      units.unshift(`${standardType} ${unitNum}`);
      // Remove from line1
      line1 = line1.slice(0, match.index).trim();
      match = line1.match(unitRegex);
    }
    detectedUnit = units.join(' ');
    detectedUnits = units;
  }

  // Format line1 words
  const words = line1.split(' ');
  const formattedWords = words.map((word, index) => {
    const cleanWord = word.replace(/[.,]/g, '');
    const lower = cleanWord.toLowerCase();

    // Check if it's the last word or suffix
    const postdirectional = /^(n|s|e|w|ne|nw|se|sw|north|south|east|west|northeast|northwest|southeast|southwest)$/i.test(words[words.length - 1]);
    if (options.standardizeStreetSuffix && (index === words.length - 1 || (postdirectional && index === words.length - 2))) {
      if (STREET_SUFFIX_MAP[lower]) {
        return STREET_SUFFIX_MAP[lower];
      }
    }

    // Capitalization
    if (options.normalizeCapitalization) {
      // Check for ordinal like 1st, 2nd, 3rd, 4th
      if (/^\d+(st|nd|rd|th)$/i.test(cleanWord)) {
        return cleanWord.toLowerCase();
      }
      // Check if word is directional e.g. N, S, E, W, NW, SE
      const directions: Record<string, string> = { north:'N', south:'S', east:'E', west:'W', northeast:'NE', northwest:'NW', southeast:'SE', southwest:'SW', n:'N', s:'S', e:'E', w:'W', ne:'NE', nw:'NW', se:'SE', sw:'SW' };
      if (directions[lower] && (index === 1 && words.length > 3 || index === words.length - 1)) {
        return directions[lower];
      }
      return cleanWord.charAt(0).toUpperCase() + cleanWord.slice(1).toLowerCase();
    }

    return word;
  });

  line1 = formattedWords.filter(Boolean).join(' ');

  // Format line 2
  const normalizeUnits = (value: string) => {
    // Keep care-of names intact, including names that start with a unit abbreviation.
    const segments = value.split(/(\b(?:C\s*\/\s*O|Care\s+of)\s+[^,;]*)/i);
    const formatted = segments.map((segment, index) => {
      if (index % 2) return segment;
      for (const [key, standard] of Object.entries(UNIT_MAP)) {
        const pattern = new RegExp(`\\b${key}\\.?\\s*(?:[:,\\-]\\s*)?(?=[A-Za-z0-9])`, 'gi');
        segment = segment.replace(pattern, `${standard} `);
      }
      return segment;
    });
    return formatted.join('').replace(/\s+/g, ' ').trim();
  };
  if (line2 && options.formatUnitInfo) line2 = normalizeUnits(line2);
  if (detectedUnit) {
    // Reformatting an inline unit already on Line 2 must not append it again.
    for (const unit of detectedUnits) {
      const existing = ` ${normalizeUnits(line2).toUpperCase()} `;
      if (!existing.includes(` ${normalizeUnits(unit).toUpperCase()} `)) line2 = [line2, unit].filter(Boolean).join(' ');
    }
  }

  return {
    formattedAddress1: line1,
    formattedAddress2: line2
  };
}
