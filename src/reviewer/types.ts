export const REVIEW_FIELDS = {
  profileName: 'Profile Name',
  firstName: 'First Name',
  lastName: 'Last Name',
  fullName: 'Shipping Name',
  email: 'Email Address',
  phone: 'Phone Number',
  address1: 'Shipping Address',
  address2: 'Shipping Address 2',
  city: 'City',
  state: 'State',
  zip: 'ZIP Code',
  country: 'Country',
  billingName: 'Billing Name',
  billingPhone: 'Billing Phone',
  billingAddress1: 'Billing Address',
  billingAddress2: 'Billing Address 2',
  billingCity: 'Billing City',
  billingState: 'Billing State',
  billingZip: 'Billing ZIP',
  billingCountry: 'Billing Country',
  sameBilling: 'Same Billing/Shipping',
  card: 'Payment Card',
  cardholderName: 'Cardholder Name',
  cardType: 'Card Type',
  expirationMonth: 'Card Expiration Month',
  expirationYear: 'Card Expiration Year',
  billingFirstName: 'Billing First Name',
  billingLastName: 'Billing Last Name',
  cvv: 'CVV'
} as const;
export type Field = keyof typeof REVIEW_FIELDS;
export type Mapping = Partial<Record<Field, string>>;
export type Values = Record<string, unknown>;
export interface ReviewIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
  manual: boolean;
  deduction?: number;
  kind?: 'mapping' | 'empty' | 'malformed' | 'formatting';
}
export interface Fix {
  field: string;
  original: string;
  proposed: string;
  reason: string;
  confidence: 'High' | 'Possible';
  automatic: boolean;
  approvalRequired: boolean;
}
export interface HistoryItem {
  id: string;
  recordId: string;
  field: string;
  original: string;
  updated: string;
  reason: string;
  timestamp: string;
  automatic: boolean;
}
export type DuplicateClassification = 'Exact Duplicate' | 'Possible Duplicate' | 'Intentional Shared Information' | 'Reviewed / Ignore Warning';
export interface ExportCheck { ready: boolean; records: number; blockers: string[]; }
export interface ReviewRow {
  id: string;
  sourceId: string;
  source: string;
  template: string;
  classification?: DuplicateClassification;
  row: number;
  values: Partial<Record<Field, string>>;
  original: Partial<Record<Field, string>>;
  status: 'Good' | 'Needs Review' | 'Duplicate' | 'Invalid' | 'Fixed';
  score: number;
  scorePending?: boolean;
  fieldStates?: Partial<Record<Field, 'valid' | 'malformed' | 'empty' | 'absent' | 'unresolved'>>;
  issues: ReviewIssue[];
  fixes: Fix[];
  changed: number;
  duplicateFields: Field[];
  confidence:
    'Exact Match' | 'High Confidence Match' | 'Possible Match' | 'No Match';
  groupId: string;
  duplicateCount: number;
  reviewed: boolean;
  removed: boolean;
}
export interface SourceInfo {
  id: string;
  name: string;
  format: string;
  template?: string;
  required?: Field[];
  columns: string[];
  mapping: Mapping;
  mappingConfirmed?: boolean;
  count: number;
  warnings: string[];
}
export interface ReviewSummary {
  total: number;
  valid: number;
  review: number;
  exact: number;
  potential: number;
  errors: number;
  fixed: number;
  ready: number;
  removed: number;
  changes: number;
}
export interface ReviewRules {
  required: Field[];
  errorPenalty: number;
  warningPenalty: number;
  duplicatePenalty: number;
  normalizeNames: boolean;
}
export const DEFAULT_RULES: ReviewRules = {
  required: [
    'profileName',
    'email',
    'phone',
    'address1',
    'city',
    'state',
    'zip'
  ],
  errorPenalty: 20,
  warningPenalty: 5,
  duplicatePenalty: 0,
  normalizeNames: false
};
export interface Query {
  search?: string;
  filter?: string;
  sort?: string;
  descending?: boolean;
  page?: number;
  size?: number;
  groupId?: string;
  duplicateField?: Field;
  sourceId?: string;
  ids?: string[];
}
export interface QueryResult {
  rows: ReviewRow[];
  count: number;
  ids: string[];
}
export interface SessionInfo {
  sources: SourceInfo[];
  summary: ReviewSummary;
  history: HistoryItem[];
  rules: ReviewRules;
}
export interface Progress {
  phase: string;
  done: number;
  total: number;
  issues?: number;
  fixes?: number;
}
export type ProgressCallback = (progress: Progress) => void;
