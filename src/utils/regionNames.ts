import { US_STATES } from '../data/regions';

const COUNTRIES: Record<string, string> = {
  unitedstates: 'US', unitedstatesofamerica: 'US', usa: 'US', us: 'US', america: 'US', canada: 'CA', can: 'CA', unitedkingdom: 'GB', uk: 'GB', greatbritain: 'GB',
  england: 'GB', australia: 'AU', aus: 'AU', germany: 'DE', france: 'FR', ireland: 'IE', mexico: 'MX', netherlands: 'NL', spain: 'ES', italy: 'IT', japan: 'JP', newzealand: 'NZ'
};
export function normalizeCountry(value: string): string {
  const key = value.toLowerCase().replace(/[^a-z]/g, '');
  return COUNTRIES[key] || value.trim().toUpperCase();
}
const STATE_NAMES: Record<string, string> = Object.fromEntries(Object.entries({
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA',
  Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD',
  Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC',
  'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
  'District of Columbia': 'DC', 'Washington DC': 'DC', 'Puerto Rico': 'PR', 'Virgin Islands': 'VI', Guam: 'GU'
}).map(([name, code]) => [name.toLowerCase().replace(/[^a-z]/g, ''), code]));
/** US state names become two-letter codes; other values are kept. */
export function normalizeState(value: string, country: string): string {
  const trimmed = value.trim();
  if (country !== 'US') return trimmed;
  if (US_STATES.includes(trimmed.toUpperCase())) return trimmed.toUpperCase();
  return STATE_NAMES[trimmed.toLowerCase().replace(/[^a-z]/g, '')] || trimmed;
}

const COUNTRY_NAMES: Record<string, string> = { US: 'United States', CA: 'Canada', GB: 'United Kingdom', AU: 'Australia', DE: 'Germany', FR: 'France', IE: 'Ireland', MX: 'Mexico', NL: 'Netherlands', ES: 'Spain', IT: 'Italy', JP: 'Japan', NZ: 'New Zealand' };
const CODE_STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  DC: 'District of Columbia', PR: 'Puerto Rico', VI: 'Virgin Islands', GU: 'Guam'
};
/** US → United States; unknown values are kept. */
export const countryName = (value: string) => COUNTRY_NAMES[normalizeCountry(value)] || value;
/** NJ → New Jersey; unknown values are kept. */
export const stateName = (value: string) => CODE_STATE_NAMES[value.trim().toUpperCase()] || value;
