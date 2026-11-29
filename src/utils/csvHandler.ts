import { addressReviewIssues } from './manualAddressCorrection';
import Papa from 'papaparse';
import { Profile, Template } from '../types';
import { DEFAULT_TEMPLATE } from '../data/templates';
import { assertBillingIdentity, billingAddressValue, billingContact } from './profileIdentity';
import { assertUniqueGeneratedAddresses } from './propertyAddress';
import { evaluateExpression } from './templateExpressions';
export { DEFAULT_TEMPLATE, DEFAULT_28_COLUMNS, RAW_CSV_COLUMNS } from '../data/templates';

export interface ExportCardDetails { cardNumber: string; cvv: string }
/** Values a bot needs that are not part of the profile: IDs, timestamps and the group name. */
export interface ExportContext { uuid?: string; batchId?: string; timestamp?: string; groupName?: string }

/** Every value a template expression can read for this profile, keyed by field. */
export function profileExportValues(profile: Profile, card?: ExportCardDetails, context: ExportContext = {}): Record<string, string> {
  const pending=addressReviewIssues(profile);if(pending.length)throw new Error(pending.join(' '));
  const shippingName = profile.shippingName || `${profile.shippingFirstName} ${profile.shippingLastName}`.trim();
  const { billingName, billingFirstName, billingLastName, billingPhone } = billingContact(profile);
  const billingAddress1 = billingAddressValue(profile, 'Address1');
  const billingAddress2 = billingAddressValue(profile, 'Address2');
  const billingCity = billingAddressValue(profile, 'City');
  const billingState = billingAddressValue(profile, 'State');
  const billingZip = billingAddressValue(profile, 'Zip');
  const billingCountry = billingAddressValue(profile, 'Country');
  const sameBilling = profile.billingSameAsShipping && (!!profile.coreIdentity || [
    [billingName, shippingName], [billingPhone, profile.shippingPhone],
    [billingAddress1, profile.shippingAddress1], [billingAddress2, profile.shippingAddress2 || ''],
    [billingCity, profile.shippingCity], [billingState, profile.shippingState],
    [billingZip, profile.shippingZip], [billingCountry, profile.shippingCountry]
  ].every(([billing, shipping]) => billing === shipping));

  const valueMap: Record<string, string> = {
    profileName: profile.profileName,
    email: profile.email,
    onlyOneCheckout: profile.onlyOneCheckout ? 'TRUE' : 'FALSE',
    nameOnCard: profile.nameOnCard || shippingName,
    cardType: profile.cardType || 'Visa',
    cardNumber: card?.cardNumber || (profile.cardNumberLast4 ? `****${profile.cardNumberLast4}` : ''),
    cvv: card?.cvv || '',
    cardNumberLast4: profile.cardNumberLast4 || '',
    expirationMonth: profile.expirationMonth || '',
    expirationYear: profile.expirationYear || '',
    cvvNote: profile.cvvNote || '',
    shippingFirstName: profile.shippingFirstName || '',
    shippingLastName: profile.shippingLastName || '',
    shippingName: shippingName,
    shippingPhone: profile.shippingPhone,
    shippingAddress1: profile.shippingAddress1,
    shippingAddress2: profile.shippingAddress2 || '',
    shippingZip: profile.shippingZip,
    shippingCity: profile.shippingCity,
    shippingState: profile.shippingState,
    shippingCountry: profile.shippingCountry || 'US',
    billingFirstName,
    billingLastName,
    billingName: billingName,
    billingPhone: billingPhone,
    billingAddress1: billingAddress1,
    billingAddress2: billingAddress2,
    billingZip: billingZip,
    billingCity: billingCity,
    billingState: billingState,
    billingCountry: billingCountry,
    billingSameAsShipping: sameBilling ? 'TRUE' : 'FALSE',
    matchCardNameToShipping: profile.matchCardNameToShipping ? 'TRUE' : 'FALSE',
    accountEmail: profile.accountEmail || profile.email,
    password: profile.password || '',
    uuid: context.uuid ?? '',
    batchId: context.batchId ?? '',
    timestamp: context.timestamp ?? '',
    groupName: context.groupName ?? ''
  };
  return valueMap;
}

export function profileToRow(profile: Profile, template: Template = DEFAULT_TEMPLATE, card?: ExportCardDetails, context: ExportContext = {}): Record<string, string> {
  const values = profileExportValues(profile, card, context);
  const row: Record<string, string> = {};
  for (const col of template.columns) {
    // Existing stored templates used reference fields for full-detail columns.
    let expression = template.mappings[col] || '';
    if (col === 'Card Number' && expression === 'cardNumberLast4') expression = 'cardNumber';
    if (col === 'CVV' && expression === 'cvvNote') expression = 'cvv';
    row[col] = expression ? evaluateExpression(expression, values) : '';
  }
  return row;
}

export function exportProfilesToCsv(profiles: Profile[], template: Template = DEFAULT_TEMPLATE, cards?: ReadonlyMap<string, ExportCardDetails>, contexts?: ReadonlyMap<string, ExportContext>): string {
  assertUniqueGeneratedAddresses(profiles, [], { allowConfirmedManualDuplicates: true });
  profiles.forEach(assertBillingIdentity);
  const rows = profiles.map(p => profileToRow(p, template, cards?.get(p.id), contexts?.get(p.id)));
  return Papa.unparse(
    {
      fields: template.columns,
      data: rows
    },
    {
      quotes: true,
      header: true
    }
  );
}

/** `lenient` keeps rows with missing or extra cells (common in hand-edited files); the caller checks each row. */
export function parseCsvFile(csvContent: string, { lenient = false } = {}): { headers: string[]; rows: Record<string, string>[] } {
  const result = Papa.parse<Record<string, string>>(csvContent, {
    header: true,
    skipEmptyLines: true,
    transformHeader: h => h.trim()
  });

  const errors = lenient ? result.errors.filter(e => e.type !== 'FieldMismatch' && e.type !== 'Delimiter') : result.errors;
  if (errors.length) throw new Error(`CSV row ${errors[0].row === undefined ? '?' : errors[0].row + 1}: ${errors[0].message}`);
  const headers = result.meta.fields || [];
  return {
    headers,
    rows: result.data
  };
}
