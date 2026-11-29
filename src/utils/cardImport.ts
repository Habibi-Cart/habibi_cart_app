import type { CardBilling, CardReference } from '../types';
import { parseCsvFile } from './csvHandler';
import { buildCardFromForm, emptyCardBilling, type CardDraft, type CardFormValues } from './cardForm';

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Columns of the Card Vault CSV template, with other header spellings that are accepted too. */
export const CARD_CSV_COLUMNS = {
  'Nickname': ['name', 'label', 'cardname'], 'Cardholder Name': ['cardholder', 'nameoncard', 'holder'], 'Card Type': ['brand', 'type', 'cardbrand'],
  'Card Number': ['number', 'cardno', 'pan'], 'Exp Month': ['expirationmonth', 'month', 'mm', 'expiration', 'expiry', 'exp', 'expdate', 'expirationdate'], 'Exp Year': ['expyear', 'expirationyear', 'year', 'yy', 'yyyy'],
  'CVV': ['cvc', 'securitycode', 'cvv2'], 'Billing Address 1': ['billingaddress', 'billingstreet', 'billingline1'], 'Billing Address 2': ['billingline2', 'billingapt', 'billingunit'],
  'Billing City': [], 'Billing State': ['billingprovince', 'billingregion'], 'Billing ZIP': ['billingzipcode', 'billingpostalcode', 'billingpostcode'],
  'Billing Country': [], 'Billing Phone': [], 'Notes': ['note']
} as const;
type CardColumn = keyof typeof CARD_CSV_COLUMNS;

export const cardCsvTemplate = () => `${Object.keys(CARD_CSV_COLUMNS).join(',')}\r\n`;

/** The brand as written, or recognized from the card number when the column is empty. */
function cardBrand(value: string, digits: string): CardReference['brand'] {
  const v = headerKey(value);
  if (v) return v.startsWith('visa') ? 'Visa' : ['mastercard', 'mc', 'master'].includes(v) ? 'Mastercard' : ['amex', 'americanexpress'].includes(v) ? 'Amex' : v.startsWith('discover') ? 'Discover' : 'Other';
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^(6011|65|64[4-9])/.test(digits)) return 'Discover';
  return digits.length > 4 ? 'Other' : 'Visa';
}

/** Rows of a Card Vault CSV as card form values; an "08/28" expiry in either column is understood. */
export function cardFormsFromCsv(text: string): { forms: Array<{ row: number; values: CardFormValues; brandProvided: boolean }>; errors: string[] } {
  const { headers, rows } = parseCsvFile(text, { lenient: true });
  const columns = Object.fromEntries((Object.keys(CARD_CSV_COLUMNS) as CardColumn[]).map(column => [column, headers.find(h => [headerKey(column), ...CARD_CSV_COLUMNS[column]].includes(headerKey(h)))])) as Record<CardColumn, string | undefined>;
  if (!columns['Card Number']) return { forms: [], errors: ['The file needs a Card Number column. Download the template to see the layout.'] };
  const forms: Array<{ row: number; values: CardFormValues; brandProvided: boolean }> = [];
  rows.forEach((row, i) => {
    const get = (column: CardColumn) => (columns[column] ? row[columns[column]!] ?? '' : '').trim();
    if ((Object.keys(CARD_CSV_COLUMNS) as CardColumn[]).every(column => !get(column))) return;
    const digits = get('Card Number').replace(/\D/g, '');
    // A single expiry such as 08/28 or 08/2028 may be in the month (or Expiration) column.
    const combined = get('Exp Month').match(/^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/);
    const month = (combined ? combined[1] : get('Exp Month')).replace(/\D/g, '');
    const yearValue = (combined ? combined[2] : get('Exp Year')).replace(/\D/g, '');
    const billing = { ...emptyCardBilling, address1: get('Billing Address 1'), address2: get('Billing Address 2'), city: get('Billing City'), state: get('Billing State'), zip: get('Billing ZIP'), country: get('Billing Country') || 'US', phone: get('Billing Phone') };
    forms.push({ row: i + 2, brandProvided: !!get('Card Type'), values: {
      nickname: get('Nickname'), cardholderName: get('Cardholder Name'), brand: cardBrand(get('Card Type'), digits), cardNumber: digits, cvv: get('CVV'),
      expirationMonth: month ? month.padStart(2, '0') : '', expirationYear: yearValue.length === 2 ? `20${yearValue}` : yearValue,
      notes: get('Notes'), addBilling: [billing.address1, billing.city, billing.state, billing.zip].some(Boolean), billing
    } });
  });
  return { forms, errors: [] };
}

const detailNames = {
  expirationMonth: 'expiration', expirationYear: 'expiration', nickname: 'nickname',
  cardholderName: 'cardholder', brand: 'card type', billing: 'billing address', notes: 'notes'
} as const;
type Detail = keyof typeof detailNames;
type ImportDetails = Partial<Pick<CardDraft, Detail>>;
export type CardImportEntry = { row: number; card: CardDraft; details: ImportDetails };
type MatchCandidate = { card: CardReference } | CardImportEntry;
type CardMatch = 'same' | 'different' | 'unavailable';
type CompareNumbers = (input: { number: string; candidates: string[] }) => Promise<{ value?: CardMatch[]; error?: string }>;
export type CardImportChoice = 'skip' | 'separate' | 'update';
export type CardImportReview = {
  entry: CardImportEntry;
  status: 'ready' | 'duplicate' | 'review';
  reason?: string;
  matches?: string[];
  update?: { id: string; changes: Partial<CardDraft> };
};

/** Parse and encrypt each row through the same validation path as Add Card. */
export async function readCardImport(text: string): Promise<{ items: CardImportEntry[]; errors: string[] }> {
  const { forms, errors } = cardFormsFromCsv(text);
  const items: CardImportEntry[] = [];
  for (const { row, values, brandProvided } of forms) {
    if (!/^(0[1-9]|1[0-2])$/.test(values.expirationMonth) || !/^\d{4}$/.test(values.expirationYear)) { errors.push(`Row ${row}: add the expiry month (01–12) and year (e.g. 2028).`); continue; }
    try {
      const card = await buildCardFromForm(values);
      const details = {
        expirationMonth: card.expirationMonth,
        expirationYear: card.expirationYear,
        ...(values.nickname && { nickname: card.nickname }),
        ...(values.cardholderName && { cardholderName: card.cardholderName }),
        ...(brandProvided && { brand: card.brand }),
        ...(card.billing && { billing: card.billing }),
        ...(values.notes && { notes: card.notes })
      };
      items.push({ row, card, details });
    } catch (e) { errors.push(`Row ${row}: ${e instanceof Error ? e.message : 'the card could not be read.'}`); }
  }
  return { items, errors };
}

export function maskedCard(card: CardDraft): string {
  const expiry = card.expirationMonth && card.expirationYear ? ` · ${card.expirationMonth}/${card.expirationYear.slice(-2)}` : '';
  return `${card.nickname} · ${card.brand} •••• ${card.last4}${expiry}`;
}

const textKey = (text?: string) => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const monthKey = (month = '') => month ? month.padStart(2, '0') : '';
const yearKey = (year = '') => /^\d{2}$/.test(year) ? `20${year}` : year;

function billingKey(billing?: CardBilling): string {
  if (!billing) return '';
  return JSON.stringify([billing.address1, billing.address2, billing.city, billing.state, billing.zip, billing.country, billing.phone].map(textKey));
}

function differentDetails(card: CardDraft, details: ImportDetails): string[] {
  const labels = new Set<string>();
  for (const field of Object.keys(details) as Detail[]) {
    const same = field === 'billing' ? billingKey(card.billing) === billingKey(details.billing)
      : field === 'expirationMonth' ? monthKey(card.expirationMonth) === monthKey(details.expirationMonth)
      : field === 'expirationYear' ? yearKey(card.expirationYear) === yearKey(details.expirationYear)
      : textKey(card[field]) === textKey(details[field]);
    if (!same) labels.add(detailNames[field]);
  }
  return [...labels];
}

const describeMatch = (candidate: MatchCandidate) =>
  `${'row' in candidate ? `Row ${candidate.row}` : 'Saved card'} · ${maskedCard(candidate.card)}`;

async function compareCandidates(card: CardDraft, candidates: MatchCandidate[], compare?: CompareNumbers) {
  const matches = new Map<MatchCandidate, CardMatch>();
  const number = card.encryptedCardNumber;
  if (!number || !compare) return matches;
  const fullNumbers = candidates.filter(candidate => candidate.card.encryptedCardNumber);
  for (let i = 0; i < fullNumbers.length; i += 128) {
    const batch = fullNumbers.slice(i, i + 128);
    try {
      const { value } = await compare({ number, candidates: batch.map(candidate => candidate.card.encryptedCardNumber!) });
      if (value?.length === batch.length) batch.forEach((candidate, index) => matches.set(candidate, value[index]));
    } catch {
      // An unreadable number is a review candidate, never proof of a duplicate.
    }
  }
  return matches;
}

/** Last four digits shortlist candidates. Only the desktop comparison can establish equality. */
export async function reviewCardImport(
  entries: readonly CardImportEntry[],
  saved: readonly CardReference[],
  compare = typeof window === 'undefined' ? undefined : window.desktopApp?.matchCardNumbers
): Promise<CardImportReview[]> {
  const byLastFour = new Map<string, MatchCandidate[]>();
  const remember = (candidate: MatchCandidate) => {
    const key = candidate.card.last4;
    const list = byLastFour.get(key);
    if (list) list.push(candidate);
    else byLastFour.set(key, [candidate]);
  };
  saved.forEach(card => remember({ card }));
  const review: CardImportReview[] = [];
  for (const entry of entries) {
    const { card, details } = entry;
    const candidates = byLastFour.get(card.last4) ?? [];
    const matches = await compareCandidates(card, candidates, compare);
    const exact = candidates.filter(candidate => matches.get(candidate) === 'same');
    const duplicate = exact.find(candidate => !differentDetails(candidate.card, details).length);
    if (duplicate) {
      const reason = 'row' in duplicate
        ? `Repeated row. Use the import choice for row ${duplicate.row}.`
        : 'Same full number and matching details.';
      review.push({ entry, status: 'duplicate', reason, matches: [describeMatch(duplicate)] });
      continue;
    }
    if (exact.length) {
      const changed = new Set(exact.flatMap(candidate => differentDetails(candidate.card, details)));
      const savedMatches = exact.flatMap(candidate => 'row' in candidate ? [] : [candidate.card]);
      const update = savedMatches.length === 1 ? {
        id: savedMatches[0].id,
        changes: { ...details, ...(card.encryptedCardCvv && { encryptedCardCvv: card.encryptedCardCvv }) }
      } : undefined;
      review.push({ entry, status: 'review', reason: `Same full number with different ${[...changed].join(', ')}.`, matches: exact.map(describeMatch), update });
    } else {
      const possible = candidates.filter(candidate => matches.get(candidate) !== 'different');
      review.push(possible.length
        ? { entry, status: 'review', reason: 'Possible match. A full number could not be compared.', matches: possible.map(describeMatch) }
        : { entry, status: 'ready' });
    }
    remember(entry);
  }
  return review;
}
