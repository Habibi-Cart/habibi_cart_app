import { STATE_AREA_CODES } from '../data/areaCodes';
import { normalizeCountry } from './regionNames';

const phonePattern = /^([+\d\s().-]+?)(?:\s*(?:ext\.?|x)\s*(\d+))?$/i;

/** Comparison only. Ambiguous national numbers stay scoped to their country; extensions remain distinct. */
export function phoneComparisonKey(value: string, country = 'US'): string {
  const region = normalizeCountry(country) || 'US';
  try {
    // Explicit international prefixes define the country even on a foreign shipping address.
    const normalized = normalizePhone(value, value.trim().startsWith('+') ? 'international' : region);
    return normalized.startsWith('+') ? normalized : `+1${normalized}`;
  } catch {
    return value.trim() ? JSON.stringify([region, value.trim().toLowerCase().replace(/\s+/g, ' ')]) : '';
  }
}

/** North American numbers retain every actual digit; international numbers need an explicit country code. */
export function normalizePhone(value: string, country = 'US'): string {
  const trimmed = value.trim();
  const match = trimmed.match(phonePattern);
  if (!match) throw new Error('Enter a valid phone number.');
  let digits = match[1].replace(/\D/g, '');
  if (['US', 'CA'].includes(country.toUpperCase())) {
    if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits) || /^[2-9]11/.test(digits)) throw new Error('Enter a valid 10-digit phone with a valid area code and exchange.');
    return `${digits}${match[2] ? ` ext ${match[2]}` : ''}`;
  }
  if (!trimmed.startsWith('+') || !/^[1-9]\d{7,14}$/.test(digits)) throw new Error('Include the international country code, starting with +.');
  return `+${digits}${match[2] ? ` ext ${match[2]}` : ''}`;
}

/** Format partial NANP input without discarding digits, extensions or international numbers. */
export function formatPhoneInput(value: string, country = 'US'): string {
  if (!['US', 'CA'].includes(country.toUpperCase())) return value;
  const match = value.match(/^([+\d\s().-]*?)(\s*(?:ext\.?|x)\s*\d*)?$/i);
  if (!match) return value;
  let digits = match[1].replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length > 10 || (value.trim().startsWith('+') && !value.trim().startsWith('+1'))) return value;
  const formatted = digits.length <= 3 ? (digits ? `(${digits}` : '') : digits.length <= 6 ? `(${digits.slice(0, 3)}) ${digits.slice(3)}` : `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return formatted + (match[2] || '');
}

/** Reserved NANP fictional range 555-0100 through 555-0199. */
export function syntheticPhone(index: number, area = '202'): string {
  if (!Number.isInteger(index) || index < 0 || index >= 100 || !/^[2-9]\d{2}$/.test(area)) throw new Error('The fictional phone range is exhausted.');
  return `${area}555${String(100 + index).padStart(4, '0')}`;
}

/** An area code from the state, or 202 when the state is unknown. */
export function areaCodeForState(state: string, random = Math.random): string {
  const codes = STATE_AREA_CODES[state.trim().toUpperCase()];
  return codes ? codes[Math.min(codes.length - 1, Math.floor(random() * codes.length))] : '202';
}

/** The ten national digits, excluding a leading +1 or an extension. */
export function northAmericanPhoneDigits(phone: string): string | undefined {
  const main = phone.trim().match(phonePattern)?.[1];
  if (!main) return undefined;
  const digits = main.replace(/\D/g, '');
  const hasCountryCode = digits.length === 11 && digits.startsWith('1');
  if (main.startsWith('+') && !hasCountryCode) return undefined;
  const national = hasCountryCode ? digits.slice(1) : digits;
  return /^[2-9]\d{9}$/.test(national) && !/^[2-9]11/.test(national) ? national : undefined;
}

/** The area code of a 10-digit North American number, if it has a valid one. */
export function phoneAreaCode(phone: string): string | undefined {
  return northAmericanPhoneDigits(phone)?.slice(0, 3);
}

/** A random valid number in the area code: the exchange is never N11 or 555. Returns 10 digits. */
export function randomPhoneInArea(area: string, random = Math.random, avoid: ReadonlySet<string> = new Set()): string {
  if (!/^[2-9]\d{2}$/.test(area) || /^[2-9]11$/.test(area)) throw new Error('A valid 3-digit area code is needed to jig a phone number.');
  for (let attempt = 0; attempt < 200; attempt++) {
    const exchange = `${2 + Math.floor(random() * 8)}${Math.floor(random() * 10)}${Math.floor(random() * 10)}`;
    if (exchange === '555' || /^\d11$/.test(exchange)) continue;
    const number = `${area}${exchange}${String(Math.floor(random() * 10000)).padStart(4, '0')}`;
    if (!avoid.has(number)) return number;
  }
  throw new Error('No unused phone number was found for this area code.');
}

/** Keep the area code and randomize the other seven digits, formatted like the input country. */
export function jigPhoneKeepingArea(phone: string, country = 'US', random = Math.random, avoid: ReadonlySet<string> = new Set()): string {
  const digits = northAmericanPhoneDigits(phone);
  if (!digits) throw new Error('Enter a 10-digit phone number first; its area code is kept.');
  return formatPhoneInput(randomPhoneInArea(digits.slice(0, 3), random, new Set([...avoid, digits])), country);
}
