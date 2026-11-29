/** Parsing metadata only: no automatic attachment, migration, formatting, or delivery verification. */
export interface UsAddressInput {
  address1: string;
  address2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}
export type OriginalUsAddress = Required<UsAddressInput>;
/** Address-only evidence for an explicit manual review; never payment/contact credentials. */
export interface AddressReviewSnapshot {
  address1: string; address2: string; city: string; state: string; zip: string; country: string;
  sourceAddressId?: string;
}
export interface AddressSourceSpan {
  field: 'address1' | 'address2';
  /** UTF-16 offsets into the exact original field, end exclusive. */
  start: number;
  end: number;
}
export interface AddressTextComponent {
  raw: string;
  value: string;
  source: AddressSourceSpan;
  /** Confidence in syntax only, never evidence that a property/delivery point exists. */
  confidence: 'syntactic' | 'ambiguous';
  evidence: 'input-text';
}
export type PrimaryNumberKind = 'simple' | 'hyphenated' | 'fractional' | 'alphanumeric' | 'grid' | 'unresolved';
export type SecondaryDesignator = 'APT' | 'BSMT' | 'BLDG' | 'DEPT' | 'FL' | 'FRNT' | 'HNGR' | 'KEY' | 'LBBY' | 'LOT' | 'LOWR' | 'OFC' | 'PH' | 'PIER' | 'REAR' | 'RM' | 'SIDE' | 'SLIP' | 'SPC' | 'STOP' | 'STE' | 'TRLR' | 'UNIT' | 'UPPR' | '#';
export interface UsSecondaryComponent {
  type: SecondaryDesignator;
  designator: AddressTextComponent;
  identifier?: AddressTextComponent;
  requiresIdentifier: boolean;
  raw: string;
  source: AddressSourceSpan;
}
export interface AddressParseDiagnostic {
  code: string;
  kind: 'info' | 'ambiguity' | 'unresolved' | 'unsupported';
  message: string;
  source?: AddressSourceSpan;
  alternatives?: string[];
}
export interface UnresolvedAddressText {
  raw: string;
  source: AddressSourceSpan;
  reason: string;
}
export interface ParsedUsAddress {
  schemaVersion: 1;
  parserVersion: string;
  vocabularyEdition: 'USPS Publication 28, October 2024';
  original: OriginalUsAddress;
  status: 'parsed' | 'ambiguous' | 'unresolved' | 'unsupported';
  verification: 'not-verified';
  street: {
    primaryNumber?: AddressTextComponent & { kind: PrimaryNumberKind };
    predirectional?: AddressTextComponent;
    name?: AddressTextComponent;
    suffix?: AddressTextComponent;
    postdirectional?: AddressTextComponent;
  };
  buildingIdentifier?: AddressTextComponent;
  floorIdentifier?: AddressTextComponent;
  secondary: UsSecondaryComponent[];
  unresolved: UnresolvedAddressText[];
  diagnostics: AddressParseDiagnostic[];
  formatting: {
    lineLayout: 'none' | 'inline' | 'separate' | 'mixed';
    normalizationApplied: false;
  };
}
