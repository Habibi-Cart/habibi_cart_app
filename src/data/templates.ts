import type { Template } from '../types';

/*
 * Mapping values are template expressions (see utils/templateExpressions):
 * `field`, `field|modifier`, `{field} / {field|modifier}` or `=fixed value`.
 * Modifiers match each bot's native value style, taken from real exports:
 * stateName/countryName (New Jersey, United States), stateCode/countryCode (NJ, US),
 * year2/year4 (29, 2029), unpad (8), lower (false), digits/dashed/spaced phones and cards.
 */

/** The app's own format and the default everywhere: the common "Raw CSV" profile layout. */
export const RAW_CSV_COLUMNS = [
  'Email Address', 'Profile Name', 'Only One Checkout', 'Name on Card', 'Card Type', 'Card Number',
  'Expiration Month', 'Expiration Year', 'CVV', 'Same Billing/Shipping',
  'Shipping Name', 'Shipping Phone', 'Shipping Address', 'Shipping Address 2', 'Shipping Address 3',
  'Shipping Post Code', 'Shipping City', 'Shipping State', 'Shipping Country',
  'Billing Name', 'Billing Phone', 'Billing Address', 'Billing Address 2', 'Billing Address 3',
  'Billing Post Code', 'Billing City', 'Billing State', 'Billing Country', 'Size (Optional)'
];
/** Columns of the 28-column standard used before 2.1, recognised when restoring older libraries. */
export const DEFAULT_28_COLUMNS = [
  'Profile Name', 'Email Address', 'Only One Checkout', 'Name on Card',
  'Card Type', 'Card Number', 'Expiration Month', 'Expiration Year', 'CVV',
  'Shipping Name', 'Shipping Phone', 'Shipping Address', 'Shipping Address 2',
  'Shipping Post Code', 'Shipping City', 'Shipping State', 'Shipping Country',
  'Billing Name', 'Billing Phone', 'Billing Address', 'Billing Address 2',
  'Billing Post Code', 'Billing City', 'Billing State', 'Billing Country',
  'Same Billing/Shipping', 'Account Email', 'Password'
];

const address = (prefix: 'shipping' | 'billing', columns: Record<string, string>) =>
  Object.fromEntries(Object.entries(columns).map(([column, field]) => [column, field.replace('$', prefix)]));

export const DEFAULT_TEMPLATE: Template = {
  // Keep the original ID so existing selections survive the rename.
  id: 'template-default-retail',
  name: 'Raw CSV',
  description: 'Habibi Cart default. The common Raw CSV profile layout most bots and profile tools accept.',
  isDefault: true,
  format: 'csv',
  columns: RAW_CSV_COLUMNS,
  mappings: {
    'Email Address': 'email', 'Profile Name': 'profileName', 'Only One Checkout': 'onlyOneCheckout|lower',
    'Name on Card': 'nameOnCard', 'Card Type': 'cardType', 'Card Number': 'cardNumber',
    'Expiration Month': 'expirationMonth', 'Expiration Year': 'expirationYear|year4', 'CVV': 'cvv',
    'Same Billing/Shipping': 'billingSameAsShipping|lower',
    ...address('shipping', { 'Shipping Name': '$Name', 'Shipping Phone': '$Phone|digits', 'Shipping Address': '$Address1', 'Shipping Address 2': '$Address2', 'Shipping Post Code': '$Zip', 'Shipping City': '$City', 'Shipping State': '$State|stateName', 'Shipping Country': '$Country|countryName' }),
    ...address('billing', { 'Billing Name': '$Name', 'Billing Phone': '$Phone|digits', 'Billing Address': '$Address1', 'Billing Address 2': '$Address2', 'Billing Post Code': '$Zip', 'Billing City': '$City', 'Billing State': '$State|stateName', 'Billing Country': '$Country|countryName' })
  }
};

// AYCD, Hidden AIO and Polar AIO share one JSON layout.
export const AYCD_BLANK_PROFILE = {
  name: '',
  notes: '',
  billingAddress: { name: '', email: '', phone: '', line1: '', line2: '', line3: '', postCode: '', city: '', country: '', state: '' },
  shippingAddress: { name: '', email: '', phone: '', line1: '', line2: '', line3: '', postCode: '', city: '', country: '', state: '' },
  paymentDetails: { nameOnCard: '', cardType: '', cardNumber: '', cardExpMonth: '', cardExpYear: '', cardCvv: '' },
  sameBillingAndShippingAddress: true,
  onlyCheckoutOnce: false,
  matchNameOnCardAndAddress: false
};
const aycdAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['name', `${prefix}Name`], ['email', 'email'], ['phone', `${prefix}Phone|digits`], ['line1', `${prefix}Address1`], ['line2', `${prefix}Address2`],
  ['postCode', `${prefix}Zip`], ['city', `${prefix}City`], ['country', `${prefix}Country|countryName`], ['state', `${prefix}State|stateName`]
].map(([key, field]) => [`${prefix}Address.${key}`, field]));
const aycdFamily = (id: string, name: string, description: string): Template => ({
  id, name, description, isDefault: true, format: 'json', jsonShape: AYCD_BLANK_PROFILE,
  // Shipping columns come first so its email (the profile's own) wins over the billing email on import.
  columns: Object.entries(AYCD_BLANK_PROFILE).sort(([a], [b]) => Number(b === 'shippingAddress') - Number(a === 'shippingAddress')).flatMap(([key, value]) => typeof value === 'object' ? Object.keys(value).map(field => `${key}.${field}`) : [key]),
  mappings: {
    name: 'profileName', ...aycdAddress('billing'), ...aycdAddress('shipping'),
    'paymentDetails.nameOnCard': 'nameOnCard', 'paymentDetails.cardType': 'cardType', 'paymentDetails.cardNumber': 'cardNumber',
    'paymentDetails.cardExpMonth': 'expirationMonth', 'paymentDetails.cardExpYear': 'expirationYear|year4', 'paymentDetails.cardCvv': 'cvv',
    sameBillingAndShippingAddress: 'billingSameAsShipping', onlyCheckoutOnce: 'onlyOneCheckout', matchNameOnCardAndAddress: 'matchCardNameToShipping'
  }
});
export const AYCD_TEMPLATE = aycdFamily('template-aycd', 'AYCD', 'AYCD JSON with billing, shipping and payment details.');
export const HIDDEN_AIO_TEMPLATE = aycdFamily('template-hidden-aio', 'Hidden AIO', 'Hidden AIO JSON (AYCD-style layout).');
export const POLAR_AIO_TEMPLATE = aycdFamily('template-polar-aio', 'Polar AIO', 'Polar AIO JSON (AYCD-style layout).');

export const HALO_COLUMNS = [
  'profile_name', 'shipping_first_name', 'shipping_last_name', 'shipping_address', 'shipping_address_2', 'shipping_country', 'shipping_city',
  'shipping_zip_code', 'shipping_state', 'shipping_phone_number', 'sameAsShipping', 'billing_first_name', 'billing_last_name', 'billing_address',
  'billing_address_2', 'billing_country', 'billing_city', 'billing_zip_code', 'billing_state', 'billing_phone_number', 'email', 'card_number',
  'cvv', 'expiry_month', 'expiry_year', 'profile_group_name'
];
const haloAddress = (prefix: 'shipping' | 'billing') => ({
  [`${prefix}_first_name`]: `${prefix}FirstName`, [`${prefix}_last_name`]: `${prefix}LastName`, [`${prefix}_address`]: `${prefix}Address1`,
  [`${prefix}_address_2`]: `${prefix}Address2`, [`${prefix}_country`]: `${prefix}Country|countryCode`, [`${prefix}_city`]: `${prefix}City`,
  [`${prefix}_zip_code`]: `${prefix}Zip`, [`${prefix}_state`]: `${prefix}State|stateCode`, [`${prefix}_phone_number`]: `${prefix}Phone|digits`
});
export const HALO_TEMPLATE: Template = {
  id: 'template-halo', name: 'Halo', description: 'Halo CSV with separate first and last names and a profile group column.', isDefault: true, format: 'csv',
  columns: HALO_COLUMNS,
  mappings: {
    profile_name: 'profileName', ...haloAddress('shipping'), sameAsShipping: 'billingSameAsShipping', ...haloAddress('billing'),
    email: 'email', card_number: 'cardNumber', cvv: 'cvv', expiry_month: 'expirationMonth', expiry_year: 'expirationYear|year2', profile_group_name: 'groupName'
  }
};

export const HAYHA_BLANK_PROFILE = {
  name: '',
  shipping: { firstName: '', lastName: '', email: '', phone: '', address: '', address2: '', country: '', state: { shortCode: '', name: '' }, city: '', zipCode: '' },
  cardInfo: { cardNumber: '', holder: '', expMonth: '', expYear: 0, cvv: '' },
  oneCheckout: false,
  sameAsBilling: false,
  billing: { firstName: '', lastName: '', email: '', phone: '', address: '', address2: '', country: '', state: { shortCode: '', name: '' }, city: '', zipCode: '' },
  groupId: '',
  id: ''
};
const hayhaAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['firstName', `${prefix}FirstName`], ['lastName', `${prefix}LastName`], ['email', 'email'], ['phone', `${prefix}Phone|digits`],
  ['address', `${prefix}Address1`], ['address2', `${prefix}Address2`], ['country', `${prefix}Country|countryName`],
  ['state.shortCode', `${prefix}State|stateCode`], ['state.name', `${prefix}State|stateName`], ['city', `${prefix}City`], ['zipCode', `${prefix}Zip`]
].map(([key, field]) => [`${prefix}.${key}`, field]));
export const HAYHA_TEMPLATE: Template = {
  id: 'template-hayha', name: 'Hayha', description: 'Hayha JSON. Exported profiles share one new Hayha group.', isDefault: true, format: 'json', jsonShape: HAYHA_BLANK_PROFILE,
  columns: [], // filled below from the shape
  mappings: {
    name: 'profileName', ...hayhaAddress('shipping'), ...hayhaAddress('billing'),
    'cardInfo.cardNumber': 'cardNumber', 'cardInfo.holder': 'nameOnCard', 'cardInfo.expMonth': 'expirationMonth', 'cardInfo.expYear': 'expirationYear|year4', 'cardInfo.cvv': 'cvv',
    oneCheckout: 'onlyOneCheckout', sameAsBilling: 'billingSameAsShipping', groupId: 'batchId', id: 'uuid'
  }
};

export const NSB_BLANK_PROFILE = {
  shipping: { firstname: '', lastname: '', country: '', city: '', address: '', address2: '', state: '', zip: '', phone: '' },
  billing: { firstname: '', lastname: '', country: '', city: '', address: '', address2: '', state: '', zip: '', phone: '' },
  name: '',
  cc: { number: '', expiry: '', cvc: '', name: '' },
  email: '',
  checkoutLimit: '0',
  billingSame: false,
  date: 0
};
const nsbAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['firstname', `${prefix}FirstName`], ['lastname', `${prefix}LastName`], ['country', `${prefix}Country|countryCode`], ['city', `${prefix}City`],
  ['address', `${prefix}Address1`], ['address2', `${prefix}Address2`], ['state', `${prefix}State|stateCode`], ['zip', `${prefix}Zip`], ['phone', `${prefix}Phone|digits`]
].map(([key, field]) => [`${prefix}.${key}`, field]));
export const NSB_TEMPLATE: Template = {
  id: 'template-nsb', name: 'NSB', description: 'Nike Shoe Bot JSON with a combined card expiry.', isDefault: true, format: 'json', jsonShape: NSB_BLANK_PROFILE,
  columns: [],
  mappings: {
    ...nsbAddress('shipping'), ...nsbAddress('billing'), name: 'profileName',
    'cc.number': 'cardNumber', 'cc.expiry': '{expirationMonth} / {expirationYear|year4}', 'cc.cvc': 'cvv', 'cc.name': 'nameOnCard',
    email: 'email', checkoutLimit: 'onlyOneCheckout|bool01', billingSame: 'billingSameAsShipping', date: 'timestamp'
  }
};

export const REFRACT_BLANK_PROFILE = {
  name: '',
  email: '',
  oneTimeUse: false,
  shipping: { firstName: '', lastName: '', address1: '', address2: '', city: '', province: '', postalCode: '', country: '', phone: '' },
  billing: { sameAsShipping: false, firstName: '', lastName: '', address1: '', address2: '', city: '', province: '', postalCode: '', country: '', phone: '' },
  payment: { name: '', num: '', year: '', month: '', cvv: '' },
  id: '',
  createdAt: 0,
  updatedAt: 0
};
const refractAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['firstName', `${prefix}FirstName`], ['lastName', `${prefix}LastName`], ['address1', `${prefix}Address1`], ['address2', `${prefix}Address2`],
  ['city', `${prefix}City`], ['province', `${prefix}State|stateName`], ['postalCode', `${prefix}Zip`], ['country', `${prefix}Country|countryName`], ['phone', `${prefix}Phone|digits`]
].map(([key, field]) => [`${prefix}.${key}`, field]));
export const REFRACT_TEMPLATE: Template = {
  id: 'template-refract', name: 'Refract', description: 'Refract JSON with full state and country names.', isDefault: true, format: 'json', jsonShape: REFRACT_BLANK_PROFILE,
  columns: [],
  mappings: {
    name: 'profileName', email: 'email', oneTimeUse: 'onlyOneCheckout', ...refractAddress('shipping'), 'billing.sameAsShipping': 'billingSameAsShipping', ...refractAddress('billing'),
    'payment.name': 'nameOnCard', 'payment.num': 'cardNumber', 'payment.year': 'expirationYear|year4', 'payment.month': 'expirationMonth', 'payment.cvv': 'cvv',
    id: 'prf-{uuid}', createdAt: 'timestamp', updatedAt: 'timestamp'
  }
};

export const SHIKARI_COLUMNS = [
  'profile_name', 'first_name', 'last_name', 'email', 'phone_num',
  'cc_number', 'cc_exp_month', 'cc_exp_year', 'cc_cvv',
  'shipping_street', 'shipping_street_2', 'shipping_city', 'shipping_state',
  'shipping_zip_code', 'shipping_country', 'billing_first_name', 'billing_last_name',
  'billing_street', 'billing_street_2', 'billing_city', 'billing_state',
  'billing_zip_code', 'billing_country'
];
export const SHIKARI_TEMPLATE: Template = {
  id: 'template-shikari',
  name: 'Shikari',
  description: 'Shikari CSV with separate first and last names.',
  isDefault: true,
  format: 'csv',
  columns: SHIKARI_COLUMNS,
  mappings: {
    profile_name: 'profileName', first_name: 'shippingFirstName', last_name: 'shippingLastName', email: 'email', phone_num: 'shippingPhone|digits',
    cc_number: 'cardNumber', cc_exp_month: 'expirationMonth|unpad', cc_exp_year: 'expirationYear|year4', cc_cvv: 'cvv',
    shipping_street: 'shippingAddress1', shipping_street_2: 'shippingAddress2', shipping_city: 'shippingCity', shipping_state: 'shippingState|stateCode',
    shipping_zip_code: 'shippingZip', shipping_country: 'shippingCountry|countryCode', billing_first_name: 'billingFirstName', billing_last_name: 'billingLastName',
    billing_street: 'billingAddress1', billing_street_2: 'billingAddress2', billing_city: 'billingCity', billing_state: 'billingState|stateCode',
    billing_zip_code: 'billingZip', billing_country: 'billingCountry|countryCode'
  }
};

export const STELLAR_BLANK_PROFILE = {
  profileName: '',
  email: '',
  phone: '',
  shipping: { firstName: '', lastName: '', country: '', address: '', address2: '', state: '', city: '', zipcode: '' },
  billingAsShipping: false,
  oneCheckoutPerProfile: false,
  billing: { firstName: '', lastName: '', country: '', address: '', address2: '', state: '', city: '', zipcode: '' },
  payment: { cardName: '', cardType: '', cardNumber: '', cardMonth: '', cardYear: '', cardCvv: '' }
};
const stellarAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['firstName', `${prefix}FirstName`], ['lastName', `${prefix}LastName`], ['country', `${prefix}Country|countryCode`], ['address', `${prefix}Address1`],
  ['address2', `${prefix}Address2`], ['state', `${prefix}State|stateCode`], ['city', `${prefix}City`], ['zipcode', `${prefix}Zip`]
].map(([key, field]) => [`${prefix}.${key}`, field]));
export const STELLAR_AIO_TEMPLATE: Template = {
  id: 'template-stellar-aio', name: 'Stellar AIO', description: 'Stellar AIO JSON with one contact phone.', isDefault: true, format: 'json', jsonShape: STELLAR_BLANK_PROFILE,
  columns: [],
  mappings: {
    profileName: 'profileName', email: 'email', phone: 'shippingPhone|digits', ...stellarAddress('shipping'), billingAsShipping: 'billingSameAsShipping',
    oneCheckoutPerProfile: 'onlyOneCheckout', ...stellarAddress('billing'),
    'payment.cardName': 'nameOnCard', 'payment.cardType': 'cardType', 'payment.cardNumber': 'cardNumber', 'payment.cardMonth': 'expirationMonth',
    'payment.cardYear': 'expirationYear|year2', 'payment.cardCvv': 'cvv'
  }
};

export const SWFT_COLUMNS = [
  'Profile Name', 'Shipping First Name', 'Shipping Last Name', 'Shipping Address 1', 'Shipping Address 2', 'Shipping State', 'Shipping City',
  'Shipping Zip Code', 'Billing Same as Ship', 'Billing First Name', 'Billing Last Name', 'Billing Address 1', 'Billing Address 2',
  'Billing State', 'Billing City', 'Billing Zip Code', 'Phone', 'Email', 'CC Number', 'CC Year', 'CC Month', 'CVV', 'CC Type'
];
const swftAddress = (prefix: 'shipping' | 'billing', label: 'Shipping' | 'Billing') => ({
  [`${label} First Name`]: `${prefix}FirstName`, [`${label} Last Name`]: `${prefix}LastName`, [`${label} Address 1`]: `${prefix}Address1`,
  [`${label} Address 2`]: `${prefix}Address2`, [`${label} State`]: `${prefix}State|stateCode`, [`${label} City`]: `${prefix}City`, [`${label} Zip Code`]: `${prefix}Zip`
});
const swftMappings = {
  'Profile Name': 'profileName', ...swftAddress('shipping', 'Shipping'), 'Billing Same as Ship': 'billingSameAsShipping', ...swftAddress('billing', 'Billing'),
  Phone: 'shippingPhone|digits', Email: 'email', 'CC Number': 'cardNumber', 'CC Year': 'expirationYear|year4', 'CC Month': 'expirationMonth', CVV: 'cvv', 'CC Type': 'cardType|upper'
};
export const SWFT_AIO_TEMPLATE: Template = { id: 'template-swft-aio', name: 'Swft AIO', description: 'Swft AIO desktop CSV.', isDefault: true, format: 'csv', columns: SWFT_COLUMNS, mappings: swftMappings };
export const SWFT_IOS_TEMPLATE: Template = { id: 'template-swft-ios', name: 'Swft iOS', description: 'Swft iOS CSV.', isDefault: true, format: 'csv', columns: SWFT_COLUMNS, mappings: swftMappings };

export const VALOR_BLANK_PROFILE = {
  name: '',
  email: '',
  phoneNumber: '',
  billingSameAsShipping: false,
  oneCheckout: false,
  quickTask: false,
  card: { holder: '', number: '', expiration: '', cvv: '', type: '' },
  shipping: { firstName: '', lastName: '', addressLine1: '', addressLine2: '', city: '', countryName: '', countryCode: '', state: '', zipCode: '' },
  billing: { firstName: '', lastName: '', addressLine1: '', addressLine2: '', city: '', countryName: '', countryCode: '', state: '', zipCode: '' },
  id: '',
  totalSpent: 0
};
const valorAddress = (prefix: 'shipping' | 'billing') => Object.fromEntries([
  ['firstName', `${prefix}FirstName`], ['lastName', `${prefix}LastName`], ['addressLine1', `${prefix}Address1`], ['addressLine2', `${prefix}Address2`],
  ['city', `${prefix}City`], ['countryName', `${prefix}Country|countryName`], ['countryCode', `${prefix}Country|countryCode`],
  ['state', `${prefix}State|stateName`], ['zipCode', `${prefix}Zip`]
].map(([key, field]) => [`${prefix}.${key}`, field]));
export const VALOR_TEMPLATE: Template = {
  id: 'template-valor', name: 'Valor', description: 'Valor JSON, keyed by profile ID.', isDefault: true, format: 'json', jsonShape: VALOR_BLANK_PROFILE,
  jsonRoot: 'keyed', jsonKey: 'id', columns: [],
  mappings: {
    name: 'profileName', email: 'email', phoneNumber: 'shippingPhone|dashed', billingSameAsShipping: 'billingSameAsShipping', oneCheckout: 'onlyOneCheckout',
    'card.holder': 'nameOnCard', 'card.number': 'cardNumber|spaced', 'card.expiration': '{expirationMonth}/{expirationYear|year2}', 'card.cvv': 'cvv', 'card.type': 'cardType|lower',
    ...valorAddress('shipping'), ...valorAddress('billing'), id: 'uuid'
  }
};

/** The same nesting with every value emptied: text '', numbers 0, true/false false. */
export function blankJsonShape(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, blankJsonShape(v)]));
  if (typeof value === 'boolean') return false;
  if (typeof value === 'number') return 0;
  return '';
}

/** Dot paths of every leaf in a JSON shape, in order. */
export function shapePaths(shape: unknown, prefix = ''): string[] {
  if (!shape || typeof shape !== 'object' || Array.isArray(shape)) return prefix ? [prefix] : [];
  return Object.entries(shape).flatMap(([key, value]) => shapePaths(value, prefix ? `${prefix}.${key}` : key));
}
for (const template of [HAYHA_TEMPLATE, NSB_TEMPLATE, REFRACT_TEMPLATE, STELLAR_AIO_TEMPLATE, VALOR_TEMPLATE]) template.columns = shapePaths(template.jsonShape);

/** Raw CSV first (the default), then bots alphabetically. */
export const STANDARD_TEMPLATES = [
  DEFAULT_TEMPLATE, AYCD_TEMPLATE, HALO_TEMPLATE, HAYHA_TEMPLATE, HIDDEN_AIO_TEMPLATE, NSB_TEMPLATE, POLAR_AIO_TEMPLATE,
  REFRACT_TEMPLATE, SHIKARI_TEMPLATE, STELLAR_AIO_TEMPLATE, SWFT_AIO_TEMPLATE, SWFT_IOS_TEMPLATE, VALOR_TEMPLATE
];

export function isStandardTemplate(id: string): boolean {
  return STANDARD_TEMPLATES.some(template => template.id === id);
}

// Run on hydration and restore so older libraries gain every standard.
export function reconcileTemplates(saved: Template[] = [], activeId?: string) {
  const templates = structuredClone(STANDARD_TEMPLATES);
  let activeTemplateId = activeId || DEFAULT_TEMPLATE.id;
  for (const template of saved) {
    const legacyStandard = JSON.stringify(template.columns) === JSON.stringify(DEFAULT_28_COLUMNS) && template.mappings['Card Number'] !== undefined && template.mappings['Profile Name'] === 'profileName';
    const standard = legacyStandard ? DEFAULT_TEMPLATE : STANDARD_TEMPLATES.find(candidate => candidate.id === template.id || (
      (candidate.format || 'csv') === (template.format || 'csv') &&
      JSON.stringify(candidate.columns) === JSON.stringify(template.columns) &&
      candidate.columns.every(column => candidate.mappings[column] === template.mappings[column])
    ));
    if (standard) {
      if (template.id === activeId) activeTemplateId = standard.id;
    } else {
      // A saved layout keeps only its structure, so no profile or card data can live in it.
      templates.push({ ...template, isDefault: false, ...(template.jsonShape !== undefined ? { jsonShape: blankJsonShape(template.jsonShape) } : {}) });
    }
  }
  if (!templates.some(template => template.id === activeTemplateId)) activeTemplateId = DEFAULT_TEMPLATE.id;
  return { templates, activeTemplateId };
}
