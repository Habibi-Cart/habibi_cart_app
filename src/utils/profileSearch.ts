import type { Profile } from '../types';
import { billingAddressValue } from './profileIdentity';

export const PROFILE_SEARCH_FIELDS = [
  { value: 'all', label: 'All fields', placeholder: 'Search profiles…' },
  { value: 'name', label: 'Name', placeholder: 'Search profile, shipping or billing name…' },
  { value: 'email', label: 'Email', placeholder: 'Search email…' },
  { value: 'shipping', label: 'Shipping address', placeholder: 'Search street, unit, city or ZIP…' },
  { value: 'billing', label: 'Billing address', placeholder: 'Search billing street, city or ZIP…' },
  { value: 'card', label: 'Card', placeholder: 'Search card name, cardholder or last four…' },
  { value: 'phone', label: 'Phone', placeholder: 'Search shipping or billing phone…' },
] as const;
export type ProfileSearchField = typeof PROFILE_SEARCH_FIELDS[number]['value'];

const normalized = (value = '') => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export function profileMatchesSearch(profile: Profile, query: string, field: ProfileSearchField = 'all'): boolean {
  const terms = normalized(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const fields = {
    name: [profile.profileName, profile.shippingName, profile.shippingFirstName, profile.shippingLastName, profile.billingName, profile.billingFirstName, profile.billingLastName],
    email: [profile.email, profile.accountEmail],
    shipping: [profile.shippingAddress1, profile.shippingAddress2, profile.shippingCity, profile.shippingState, profile.shippingZip, profile.shippingCountry],
    billing: (['Address1', 'Address2', 'City', 'State', 'Zip', 'Country'] as const).map(key => billingAddressValue(profile, key)),
    card: [profile.cardNickname, profile.nameOnCard, profile.cardType, profile.cardNumberLast4],
    phone: [profile.shippingPhone, profile.billingPhone],
  };
  const text = normalized((field === 'all' ? Object.values(fields).flat() : fields[field]).filter(Boolean).join(' '));
  return terms.every(term => text.includes(term));
}
