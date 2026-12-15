import { parseUsAddress } from './uspsAddressParser';
import { formatAddress } from './addressFormatter';
import { normalizePhone } from './phoneNumbers';
import { US_STATES } from '../data/regions';
import { isBareUnitIdentifier, parsePropertyAddress } from './propertyAddress';

export interface ShippingFields { address1: string; address2: string; city: string; state: string; zip: string; country: string; phone: string; addressType: 'auto' | 'house' | 'apartment' }
/** Validate complete delivery details separately from extracting the actual apartment identifier. */
export function validSecondaryAddress(line: string, unitConfirmed = false): boolean {
  if (!line.trim()) return true;
  if (unitConfirmed && isBareUnitIdentifier(line)) return true;
  const label = '(?:Apt|Apartment|Unit|#|Ste|Suite|Lvl|Level|Fl|Floor|Bldg|Building|Rm|Room|Dept|Department)';
  const standalone = '(?:Front|Frnt|Rear|Side|Upper|Uppr|Lower|Lowr|Basement|Bsmt|Lobby|Lbby|Penthouse|Ph)\\.?(?=[\\s,;]|$)';
  const unit = `${label}\\.?\\s*(?:[:,-]\\s*)?[a-z0-9][a-z0-9\\/-]*(?=[\\s,;]|$)`;
  const careOf = `(?:C\\s*/\\s*O|Care\\s+of)\\s+[\\p{L}\\p{M}][\\p{L}\\p{M}\\s.'’\\-]*?(?=$|[,;]|\\s+${label}\\.?\\s*[a-z0-9])`;
  const token = new RegExp(`^(?:${unit}|${standalone}|${careOf})`, 'iu');
  let rest = line.trim();
  while (rest) {
    const match = rest.match(token);
    if (!match) return false;
    rest = rest.slice(match[0].length).replace(/^[\s,;]+/, '');
  }
  return true;
}
export function detectAddressType(address1: string, address2 = ''): 'house' | 'apartment' {
  return parsePropertyAddress(address1, address2).type;
}
export function shippingErrors(value: ShippingFields, { phoneOptional = false, unitConfirmed = false } = {}): string[] {
  const errors: string[] = [];
  for (const key of ['address1', 'city', 'state', 'zip', 'country'] as const) if (!value[key].trim()) errors.push(`Shipping ${key === 'address1' ? 'street address' : key === 'zip' ? 'postal code' : key} is required.`);
  const formatted = formatAddress(value.address1, value.address2);
  const parsed = parseUsAddress(value);
  const recognized = parsed.status === 'parsed' && parsed.secondary.length > 0;
  const unit = formatted.formattedAddress2;
  if (!recognized && !validSecondaryAddress(unit, unitConfirmed)) errors.push('Enter a secondary address, such as Apt 4B, Building B, Apt 100, or C/O Jane Doe. Bare unit identifiers require explicit confirmation.');
  const apartments = [...unit.matchAll(/(?:Apt\.?|Apartment|Unit|Ste\.?|Suite|#)\s*([a-z0-9][a-z0-9\/-]*)/gi)].map(m => m[1].toUpperCase());
  if (new Set(apartments).size > 1) errors.push('The address contains conflicting unit identifiers. Keep the actual unit only.');
  if (/\b(?:apt|apartment|unit|suite|ste|floor|fl|room|rm)\.?\s*$/i.test(formatted.formattedAddress1)) errors.push('The secondary address label needs its actual unit identifier.');
  if (value.addressType === 'apartment' && !unit && !recognized) errors.push('Apartment mode needs your existing apartment identifier on either address line.');
  if (value.country.toUpperCase() === 'US' && value.zip && !/^\d{5}(-\d{4})?$/.test(value.zip.trim())) errors.push('Shipping US ZIP must contain five digits and an optional four-digit extension.');
  if (value.country.toUpperCase() === 'US' && value.state && !US_STATES.includes(value.state.trim().toUpperCase())) errors.push('Use a valid US state or territory abbreviation.');
  if (value.country && !/^[a-z]{2}$/i.test(value.country.trim())) errors.push('Use a two-letter country code.');
  if (!(phoneOptional && !value.phone.trim())) try { normalizePhone(value.phone, value.country); } catch (error) { errors.push((error as Error).message); }
  return errors;
}
