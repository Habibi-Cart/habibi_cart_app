import type { Profile } from '../types';

interface TemplateField {
  key: keyof Profile | 'cardNumber' | 'cvv';
  label: string;
  aliases?: string[];
}

export const TEMPLATE_FIELDS: TemplateField[] = [
  { key: 'profileName', label: 'Profile Name' },
  { key: 'email', label: 'Email Address' },
  { key: 'onlyOneCheckout', label: 'Only One Checkout (Boolean)' },
  { key: 'nameOnCard', label: 'Name on Card' },
  { key: 'cardType', label: 'Card Type (Visa/MC/Amex)' },
  { key: 'cardNumber', label: 'Card Number', aliases: ['cc_number'] },
  { key: 'cardNumberLast4', label: 'Last 4 (reference only)' },
  { key: 'expirationMonth', label: 'Expiration Month (MM)', aliases: ['cc_exp_month'] },
  { key: 'expirationYear', label: 'Expiration Year (YY or YYYY)', aliases: ['cc_exp_year'] },
  { key: 'cvv', label: 'CVV', aliases: ['cc_cvv'] },
  { key: 'cvvNote', label: 'CVV Note / Reference' },
  { key: 'shippingFirstName', label: 'Shipping First Name', aliases: ['first_name'] },
  { key: 'shippingLastName', label: 'Shipping Last Name', aliases: ['last_name'] },
  { key: 'shippingName', label: 'Shipping Name' },
  { key: 'shippingPhone', label: 'Shipping Phone', aliases: ['phone_num'] },
  { key: 'shippingAddress1', label: 'Shipping Address 1', aliases: ['Shipping Address', 'shipping_street'] },
  { key: 'shippingAddress2', label: 'Shipping Address 2', aliases: ['shipping_street_2'] },
  { key: 'shippingZip', label: 'Shipping Postal Code / ZIP', aliases: ['Shipping Post Code', 'shipping_zip_code'] },
  { key: 'shippingCity', label: 'Shipping City' },
  { key: 'shippingState', label: 'Shipping State' },
  { key: 'shippingCountry', label: 'Shipping Country' },
  { key: 'billingFirstName', label: 'Billing First Name' },
  { key: 'billingLastName', label: 'Billing Last Name' },
  { key: 'billingName', label: 'Billing Name' },
  { key: 'billingPhone', label: 'Billing Phone' },
  { key: 'billingAddress1', label: 'Billing Address 1', aliases: ['Billing Address', 'billing_street'] },
  { key: 'billingAddress2', label: 'Billing Address 2', aliases: ['billing_street_2'] },
  { key: 'billingZip', label: 'Billing Postal Code / ZIP', aliases: ['Billing Post Code', 'billing_zip_code'] },
  { key: 'billingCity', label: 'Billing City' },
  { key: 'billingState', label: 'Billing State' },
  { key: 'billingCountry', label: 'Billing Country' },
  { key: 'billingSameAsShipping', label: 'Same Billing/Shipping (Boolean)', aliases: ['Same Billing/Shipping'] },
  { key: 'accountEmail', label: 'Account Email' },
  { key: 'password', label: 'Password' }
];

const normalizeHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

export function inferTemplateMappings(headers: readonly string[]): Record<string, string> {
  const mappings: Record<string, string> = {};
  for (const header of headers) {
    const normalized = normalizeHeader(header);
    const matches = TEMPLATE_FIELDS.filter(field =>
      [field.key, field.label, ...(field.aliases || [])].some(name => normalizeHeader(name) === normalized)
    );
    if (matches.length === 1) mappings[header] = matches[0].key;
  }
  return mappings;
}
