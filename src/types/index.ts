import type { ParsedUsAddress, AddressReviewSnapshot, OriginalUsAddress } from './address';
export type { ParsedUsAddress } from './address';

export type DuplicateField = 'name' | 'email' | 'phone' | 'address';
export type AdditionalAddressTechnique = 'prefix' | 'joinedSpacing' | 'spelling' | 'digits' | 'punctuation';
export interface AddressJigOptions {
  addressType?: 'house' | 'apartment';
  allowSyntheticDescriptors?: boolean;
  maxFloors?: 1 | 2 | 3;
  descriptorFamilies?: Array<'floor' | 'position' | 'suite' | 'room' | 'level' | 'building'>;
  additionalMode?: 'off' | 'fallback' | 'mixed';
  /** Only verified extensions supplied by the user; never invent delivery-point ZIPs. */
  zipPlus4Extensions?: string[];
  additionalTechniques?: AdditionalAddressTechnique[];
  addUnitToLine2?: boolean;
  addUnitToLine1?: boolean;
  varySuffix?: boolean;
  varySpacing?: boolean;
  varyCase?: boolean;
  varyDirectionals?: boolean;
  addRandomPrefix?: boolean;
  addHashJig?: boolean;
  unitType?: 'floor' | 'suite' | 'apt' | 'unit' | 'mixed';
}
export type GenerationTier = 'base_jig' | 'fallback_overflow';
export type FallbackMode = 'disabled' | 'overflow' | 'forced';
export type PaymentIdentity = Pick<Profile, 'cardId' | 'cardNickname' | 'cardType' | 'nameOnCard' | 'cardNumberLast4' | 'encryptedCardNumber' | 'encryptedCardCvv' | 'expirationMonth' | 'expirationYear' | 'cvvNote'>;
/** The real owner and payment identity. Shipping variations never overwrite this. */
export interface CoreIdentity {
  firstName: string;
  lastName: string;
  billingName: string;
  phone: string;
  email: string;
  catchAllDomain?: string;
  payment: PaymentIdentity;
}
export interface JiggedVariables {
  shippingAddress1: string;
  shippingAddress2: string;
  shippingZip: string;
  zipPlus4?: string;
}
export interface ProfileNote { id:string; text:string; createdAt:string; updatedAt:string }
export interface Profile {
  /** Optional profile-owned notes; absent on older libraries/backups. */
  notes?: ProfileNote[];
  /** Non-sensitive fingerprints invalidate ignored warnings when their input changes. */
  ignoredWarningContext?: Record<string, string>;
  /** Address-only state; explicit resolutions survive failed writes and editor retries. */
  addressReview?: {
    version: 1;
    state: 'pending' | 'confirmed' | 'cancelled';
    approved: AddressReviewSnapshot;
    provenance: AddressReviewProvenance;
    billingAddress: OriginalUsAddress;
    billingSameAsShipping: boolean;
  };
  /** Optional parser snapshot; no active workflow populates or consumes it yet. */
  shippingAddressMetadata?: ParsedUsAddress;
  // Canonical identity and variable snapshots for generated profiles. Flat fields below
  // remain compatible with existing libraries and third-party export templates.
  coreIdentity?: CoreIdentity;
  jiggedVariables?: JiggedVariables;
  generationTier?: GenerationTier;
  generationIndex?: number;
  generationError?: string;
  fallbackPermitted?: boolean;
  fallbackReason?: 'forced' | 'smart_exhausted';
  smartVariationLimit?: number;
  id: string;
  profileName: string;
  matchProfileNameToEmail?: boolean;
  /** The profile name follows the shipping first and last name. */
  matchProfileNameToFullName?: boolean;
  /** Warning messages the user chose to ignore; matching warnings no longer flag the profile. */
  ignoredWarnings?: string[];
  shippingAddressType?: 'house' | 'apartment';
  status?: 'complete' | 'incomplete';
  incompleteReasons?: string[];
  unverifiedFields?: Array<'email' | 'phone' | 'address'>;
  allowSyntheticDescriptors?: boolean;
  syntheticAddressDescriptor?: boolean;
  addressJigOptions?: AddressJigOptions;
  baseAddress?: { address1: string; address2: string };
  /** Explicitly confirmed manual delivery correction; retains provenance without editing the saved source. */
  addressManualCorrection?: {
    address1: string; address2: string; unitIdentifier?: string;
    previousAddress1: string; previousAddress2: string; detachedSourceAddressId?: string;
    locality?: Pick<AddressReviewSnapshot, 'city' | 'state' | 'zip' | 'country'>;
    previousLocality?: Pick<AddressReviewSnapshot, 'city' | 'state' | 'zip' | 'country'>;
    /** Reviewed source addresses, including accepted edits awaiting persistence retry. */
    reviewedFrom?: AddressReviewSnapshot[];
  };
  addressJigDescription?: string;
  addressJigTier?: 'street' | 'secondary' | 'additional';
  /** Property-based generation enforces exact address uniqueness through review and export. */
  addressVarianceRequired?: boolean;
  /** Explicit draft reuse; validated against the original source and permitted formats. */
  addressRepresentation?: { version: 1; key: string; reused: boolean };
  addressJigMode?: 'standard' | 'advanced';
  addressJigBand?: number;
  addressJigSlot?: string;
  addressJigSourceKey?: string;
  addressJigPropertyType?: 'house' | 'apartment';
  addressJigUnitId?: string;
  addressAdvancedConfirmed?: boolean;
  lockedFields?: DuplicateField[];
  uniqueFields?: DuplicateField[];
  keepGeneratedResult?: boolean;
  /** Wizard drafts use strict conflict checks; legacy/imported records remain compatible. */
  creationFlow?: 'unified';
  creationMethod?: 'random' | 'custom';
  paymentPurpose?: 'test' | 'real';
  syntheticFields?: Array<'name' | 'email' | 'phone' | 'address'>;
  /** Created without an email or card because there were not enough; Incomplete until filled in. */
  waitingFor?: Array<'email' | 'card'>;
  /** Order in which waiting profiles are filled: the first jig of every address, then the second, and so on. */
  fillOrder?: number;
  /** The Saved Library address this profile was jigged from. */
  sourceAddressId?: string;
  /** Reviewed address-specific assignment; explicit manual card selection exits this mode. */
  addressCardAssignment?: { sourceAddressId?: string; cardId?: string; allowReuse: boolean; localityFingerprint?: string; reason?: 'missing-source' | 'missing-assignment' | 'missing-card' | 'reuse' };
  groupId: string;
  onlyOneCheckout: boolean;

  // Contact
  email: string;
  accountEmail?: string;
  password?: string;

  // Shipping
  shippingFirstName: string;
  shippingLastName: string;
  shippingName: string; // Combined or manual override
  shippingPhone: string;
  shippingAddress1: string;
  shippingAddress2?: string;
  shippingCity: string;
  shippingState: string;
  shippingZip: string;
  shippingCountry: string;

  // Billing
  billingSameAsShipping: boolean;
  billingFirstName?: string;
  billingLastName?: string;
  billingName?: string;
  billingPhone?: string;
  billingAddress1?: string;
  billingAddress2?: string;
  billingCity?: string;
  billingState?: string;
  billingZip?: string;
  billingCountry?: string;

  // Payment Reference
  cardId?: string; // Linked card from vault
  /** Non-sensitive proof of the linked card contents explicitly assigned/reviewed for this profile. */
  cardReview?: { cardId: string; fingerprint?: string };
  cardNickname?: string;
  cardType?: string; // Visa, Mastercard, Amex, Discover
  nameOnCard?: string;
  matchCardNameToShipping?: boolean;
  cardNumberLast4?: string;
  encryptedCardCvv?: string; // Encrypted with the desktop OS key; never store plaintext CVV.
  encryptedCardNumber?: string;
  expirationMonth?: string;
  expirationYear?: string;
  cvvNote?: string; // Placeholder reference (not full CVV)

  createdAt: string;
  updatedAt: string;
}

export interface CardReference {
  id: string;
  nickname: string;
  cardholderName: string;
  brand: 'Visa' | 'Mastercard' | 'Amex' | 'Discover' | 'Other';
  last4: string;
  encryptedCardCvv?: string; // Encrypted with the desktop OS key; never store plaintext CVV.
  encryptedCardNumber?: string; // Encrypted with the desktop OS key; never store plaintext PAN.
  expirationMonth: string; // e.g. "08"
  expirationYear: string;  // e.g. "2028" or "28"
  billingAddressRef?: string;
  /** Billing address saved with the card; the cardholder name is the billing name. */
  billing?: CardBilling;
  notes?: string;
  createdAt: string;
  isTest?: boolean;
}

export interface CardBilling {
  phone?: string;
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

export interface Group {
  id: string;
  name: string;
  color: string;
  description?: string;
  createdAt: string;
}

export interface SavedAddress {
  /** Optional parser snapshot; legacy records require no migration. */
  addressMetadata?: ParsedUsAddress;
  /** Optional Card Vault reference. Reuse is never implied by an assignment. */
  cardAssignment?: { cardIds?: string[]; /** Legacy single-card mapping. */ cardId?: string; allowReuse: boolean };
  id: string;
  label: string;
  firstName: string;
  lastName: string;
  phone: string;
  address1: string;
  address2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  addressJigOptions?: AddressJigOptions;
}

export interface SavedList {
  id: string;
  type: 'email' | 'phone' | 'name';
  name: string;
  items: string[];
  createdAt: string;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  format?: 'csv' | 'json';
  /** CSV headers, or JSON dot paths such as shipping.state.name. */
  columns: string[];
  /** Column → template expression: a profile field, `field|modifier`, `{field}/{field}` or `=fixed`. */
  mappings: Record<string, string>;
  /** JSON only: a blank record giving each field's nesting and native type (text, number, true/false). */
  jsonShape?: unknown;
  /** JSON only: 'keyed' writes one object keyed by the `jsonKey` field instead of a list. */
  jsonRoot?: 'array' | 'keyed';
  jsonKey?: string;
}

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ProfileValidation {
  profileId: string;
  status: 'valid' | 'warning' | 'error';
  issues: ValidationIssue[];
  /** Warnings the user ignored on this profile; they no longer affect the status. */
  ignored?: ValidationIssue[];
  /** Provenance information is not a validation failure or readiness warning. */
  information?: ValidationIssue[];
}

/** No payer/contact/card data is included in an address review. */
export type AddressReviewProvenance = Pick<Profile, "addressRepresentation" | "baseAddress" | 'sourceAddressId' | 'addressManualCorrection' | 'addressJigMode' | 'addressJigBand' | 'addressJigSlot' | 'addressJigSourceKey' | 'addressJigPropertyType' | 'addressJigUnitId' | 'addressAdvancedConfirmed' | 'addressJigTier' | 'addressJigDescription' | 'addressVarianceRequired' | 'shippingAddressType' | 'addressJigOptions' | 'syntheticAddressDescriptor' | 'syntheticFields' | 'unverifiedFields' | 'lockedFields'>;
