import type { Profile, Group, CardReference, SavedAddress, SavedList } from '../types';

// Used only to recognize unchanged placeholders in older saved libraries.
// New installations never seed these records.
export const LEGACY_GROUPS: Group[] = [
  { id: 'group-target', name: 'Target Main', color: '#ef4444', description: 'Primary Target checkout profiles', createdAt: new Date().toISOString() },
  { id: 'group-walmart', name: 'Walmart', color: '#3b82f6', description: 'Walmart batch profiles', createdAt: new Date().toISOString() },
  { id: 'group-pokemon', name: 'Pokémon Center', color: '#eab308', description: 'Drop profiles for Pokémon Center', createdAt: new Date().toISOString() },
  { id: 'group-personal', name: 'Personal', color: '#10b981', description: 'Personal testing & friends profiles', createdAt: new Date().toISOString() }
];

export const LEGACY_CARDS: CardReference[] = [
  {
    id: 'card-chase-biz-1',
    nickname: 'Chase Ink Biz #1',
    cardholderName: 'John Smith',
    brand: 'Visa',
    last4: '4192',
    expirationMonth: '08',
    expirationYear: '2028',
    notes: 'Primary business card',
    createdAt: new Date().toISOString()
  },
  {
    id: 'card-amex-gold',
    nickname: 'Amex Business Gold',
    cardholderName: 'John Smith',
    brand: 'Amex',
    last4: '1004',
    expirationMonth: '11',
    expirationYear: '2027',
    notes: 'Secondary backup card',
    createdAt: new Date().toISOString()
  },
  {
    id: 'card-citi-double',
    nickname: 'Citi Double Cash',
    cardholderName: 'Jane Smith',
    brand: 'Mastercard',
    last4: '8831',
    expirationMonth: '04',
    expirationYear: '2029',
    notes: 'Cashback testing card',
    createdAt: new Date().toISOString()
  }
];

export const LEGACY_PROFILES: Profile[] = [
  {
    id: 'prof-1',
    profileName: 'TARGET-001',
    groupId: 'group-target',
    onlyOneCheckout: true,
    email: 'john.smith841@gmail.com',
    accountEmail: 'john.smith841@gmail.com',
    password: 'TargetPass2026!#',
    shippingFirstName: 'John',
    shippingLastName: 'Smith',
    shippingName: 'John Smith',
    shippingPhone: '(212) 555-0143',
    shippingAddress1: '350 5th Ave',
    shippingAddress2: 'Ste 1400',
    shippingCity: 'New York',
    shippingState: 'NY',
    shippingZip: '10118',
    shippingCountry: 'US',
    billingSameAsShipping: true,
    cardId: 'card-chase-biz-1',
    cardNickname: 'Chase Ink Biz #1',
    cardType: 'Visa',
    nameOnCard: 'John Smith',
    cardNumberLast4: '4192',
    expirationMonth: '08',
    expirationYear: '2028',
    cvvNote: 'REF-4192',
    createdAt: new Date(Date.now() - 3600000 * 24).toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'prof-2',
    profileName: 'TARGET-002',
    groupId: 'group-target',
    onlyOneCheckout: true,
    email: 'jsmith.deals99@gmail.com',
    accountEmail: 'jsmith.deals99@gmail.com',
    password: 'TargetPass2026!#',
    shippingFirstName: 'Jane',
    shippingLastName: 'Smith',
    shippingName: 'Jane Smith',
    shippingPhone: '(212) 555-0144',
    shippingAddress1: '350 5th Ave',
    shippingAddress2: 'Ste 1400',
    shippingCity: 'New York',
    shippingState: 'NY',
    shippingZip: '10118',
    shippingCountry: 'US',
    billingSameAsShipping: true,
    cardId: 'card-citi-double',
    cardNickname: 'Citi Double Cash',
    cardType: 'Mastercard',
    nameOnCard: 'Jane Smith',
    cardNumberLast4: '8831',
    expirationMonth: '04',
    expirationYear: '2029',
    cvvNote: 'REF-8831',
    createdAt: new Date(Date.now() - 3600000 * 20).toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'prof-3',
    profileName: 'WALMART-001',
    groupId: 'group-walmart',
    onlyOneCheckout: false,
    email: 'buyer.wm.east@outlook.com',
    accountEmail: 'buyer.wm.east@outlook.com',
    password: 'WMPassword882$',
    shippingFirstName: 'Michael',
    shippingLastName: 'Davis',
    shippingName: 'Michael Davis',
    shippingPhone: '(310) 555-0182',
    shippingAddress1: '10200 Santa Monica Blvd',
    shippingAddress2: 'Apt 4B',
    shippingCity: 'Los Angeles',
    shippingState: 'CA',
    shippingZip: '90067',
    shippingCountry: 'US',
    billingSameAsShipping: true,
    cardId: 'card-amex-gold',
    cardNickname: 'Amex Business Gold',
    cardType: 'Amex',
    nameOnCard: 'Michael Davis',
    cardNumberLast4: '1004',
    expirationMonth: '11',
    expirationYear: '2027',
    cvvNote: 'REF-1004',
    createdAt: new Date(Date.now() - 3600000 * 10).toISOString(),
    updatedAt: new Date().toISOString()
  }
];

export const LEGACY_SAVED_ADDRESSES: SavedAddress[] = [
  {
    id: 'addr-hq',
    label: 'Primary Office (NYC)',
    firstName: 'John',
    lastName: 'Smith',
    phone: '(212) 555-0143',
    address1: '350 5th Ave',
    address2: 'Ste 1400',
    city: 'New York',
    state: 'NY',
    zip: '10118',
    country: 'US'
  },
  {
    id: 'addr-la',
    label: 'West Coast Studio (LA)',
    firstName: 'Michael',
    lastName: 'Davis',
    phone: '(310) 555-0182',
    address1: '10200 Santa Monica Blvd',
    address2: 'Apt 4B',
    city: 'Los Angeles',
    state: 'CA',
    zip: '90067',
    country: 'US'
  }
];

export const LEGACY_SAVED_LISTS: SavedList[] = [
  {
    id: 'list-sample-emails',
    type: 'email',
    name: 'Sample Target Reshippers',
    items: [
      'target.alpha1@domain.com',
      'target.alpha2@domain.com',
      'target.alpha3@domain.com',
      'target.alpha4@domain.com',
      'target.alpha5@domain.com'
    ],
    createdAt: new Date().toISOString()
  }
];

