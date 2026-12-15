import type { CardBilling, CardReference } from '../types';
import { shippingErrors, type ShippingFields } from './shippingValidation';
import { formatAddress } from './addressFormatter';
import { formatPhoneInput, normalizePhone } from './phoneNumbers';

export type CardDraft = Omit<CardReference, 'id' | 'createdAt'>;
export interface CardFormValues {
  nickname: string;
  cardholderName: string;
  brand: CardReference['brand'];
  cardNumber: string;
  cvv: string;
  expirationMonth: string;
  expirationYear: string;
  notes: string;
  addBilling: boolean;
  billing: ShippingFields;
}

export const emptyCardBilling: ShippingFields = { address1: '', address2: '', city: '', state: '', zip: '', country: 'US', phone: '', addressType: 'auto' };
export const billingFields = (b?: CardBilling): ShippingFields => b ? { ...emptyCardBilling, ...b, address2: b.address2 || '', phone: b.phone || '' } : emptyCardBilling;

/** Validate a full payment card number with the Luhn check (12-19 digits). */
export function isValidCardNumber(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum > 0 && sum % 10 === 0;
}

export function defaultExpiryYear(now = new Date()): string {
  return String(now.getFullYear() + 2);
}

/** Dynamic expiration year list starting at the current year, preserving an existing year if outside the range. */
export function expiryYearOptions(includeYear?: string, now = new Date(), span = 15): string[] {
  const currentYear = now.getFullYear();
  const years = Array.from({ length: span }, (_, i) => String(currentYear + i));
  const cleaned = includeYear?.trim() || '';
  if (cleaned && !years.includes(cleaned)) {
    const numeric = /^\d{2}$/.test(cleaned) ? 2000 + Number(cleaned) : /^\d{4}$/.test(cleaned) ? Number(cleaned) : NaN;
    if (Number.isFinite(numeric)) {
      const inserted = [...years, cleaned].sort((a, b) => {
        const na = /^\d{2}$/.test(a) ? 2000 + Number(a) : Number(a);
        const nb = /^\d{2}$/.test(b) ? 2000 + Number(b) : Number(b);
        return na - nb;
      });
      return inserted;
    }
  }
  return years;
}

/** Returns true when a card's expiration month/year is strictly before the current calendar month. */
export function isCardExpired(expirationMonth?: string, expirationYear?: string, now = new Date()): boolean {
  const monthText = expirationMonth?.trim() || '';
  const yearText = expirationYear?.trim() || '';
  if (!/^\d{1,2}$/.test(monthText)) return false;
  const month = Number(monthText);
  if (month < 1 || month > 12) return false;
  let year: number;
  if (/^\d{4}$/.test(yearText)) year = Number(yearText);
  else if (/^\d{2}$/.test(yearText)) year = 2000 + Number(yearText);
  else return false;
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  return year < currentYear || (year === currentYear && month < currentMonth);
}

export function cardExpiryWarning(expirationMonth?: string, expirationYear?: string, now = new Date()): string | undefined {
  if (!isCardExpired(expirationMonth, expirationYear, now)) return undefined;
  const mm = expirationMonth!.trim().padStart(2, '0');
  const rawY = expirationYear!.trim();
  const yyyy = /^\d{2}$/.test(rawY) ? `20${rawY}` : rawY;
  return `Card expired (${mm}/${yyyy}). Update the expiration date before checkout.`;
}

export const emptyCardForm = (): CardFormValues => ({ nickname: '', cardholderName: '', brand: 'Visa', cardNumber: '', cvv: '', expirationMonth: '08', expirationYear: defaultExpiryYear(), notes: '', addBilling: false, billing: emptyCardBilling });

/** Validate a card form and encrypt its full number and CVV. Throws a user-facing message. */
export async function buildCardFromForm(values: CardFormValues, existing?: CardReference | null): Promise<CardDraft> {
  const digits = values.cardNumber.replace(/\D/g, '');
  if (!digits && !existing?.last4) throw new Error('Enter a full card number or the last 4 digits.');
  if (digits && digits.length !== 4 && (digits.length < 12 || digits.length > 19)) throw new Error('Enter a full card number (12-19 digits), or exactly 4 digits as a reference.');
  if (digits.length > 4 && !isValidCardNumber(digits)) throw new Error('Enter a valid full card number.');
  if (values.cvv && !/^\d{3,4}$/.test(values.cvv)) throw new Error('CVV must have 3 or 4 digits.');
  let billing: CardBilling | undefined;
  if (values.addBilling) {
    if (!/^(?=.*\p{L})[\p{L}\p{M} .'’-]+$/u.test(values.cardholderName.trim())) throw new Error('Enter the cardholder name. It is used as the billing name.');
    const errors = shippingErrors(values.billing, { phoneOptional: true }).map(e => e.replace(/Shipping/g, 'Billing'));
    if (errors.length) throw new Error(errors[0]);
    const b = values.billing, a = formatAddress(b.address1, b.address2), country = b.country.trim().toUpperCase();
    billing = {
      address1: a.formattedAddress1, address2: a.formattedAddress2, city: b.city.trim(), state: b.state.trim().toUpperCase(),
      zip: b.zip.trim(), country, ...(b.phone.trim() ? { phone: formatPhoneInput(normalizePhone(b.phone, country), country) } : {})
    };
  }

  let encryptedCardNumber = existing?.encryptedCardNumber;
  let encryptedCardCvv = existing?.encryptedCardCvv;
  if (digits.length > 4) {
    if (!window.desktopApp) throw new Error('Full card numbers require the desktop app. Save the last 4 digits as a reference in the browser.');
    const encrypted = await window.desktopApp.encryptCardNumber(digits);
    if (!encrypted.value) throw new Error(encrypted.error || 'Could not encrypt the card number.');
    encryptedCardNumber = encrypted.value;
  } else if (digits.length === 4) encryptedCardNumber = undefined;
  if (values.cvv) {
    if (!window.desktopApp) throw new Error('Saving a CVV requires the desktop app.');
    const encrypted = await window.desktopApp.encryptCardCvv(values.cvv);
    if (!encrypted.value) throw new Error(encrypted.error || 'Could not encrypt the CVV.');
    encryptedCardCvv = encrypted.value;
  }
  const last4 = digits ? digits.slice(-4) : existing!.last4;
  return {
    nickname: values.nickname.trim() || `${values.brand} •••• ${last4}`,
    cardholderName: values.cardholderName.trim(),
    brand: values.brand,
    last4,
    encryptedCardNumber,
    encryptedCardCvv,
    expirationMonth: values.expirationMonth,
    expirationYear: values.expirationYear,
    billing,
    notes: values.notes.trim()
  };
}

export type CardDuplicateMatch = { card: CardReference; exact: boolean };
type MatchCardNumbersFn = (payload: { number: string; candidates: string[] }) => Promise<{ value?: Array<'same' | 'different' | 'unavailable'>; error?: string }>;

/** Detect whether a manual card draft duplicates an existing Card Vault card. */
export async function findDuplicateVaultCard(
  draft: Pick<CardDraft, 'last4' | 'brand' | 'expirationMonth' | 'expirationYear' | 'encryptedCardNumber'>,
  cards: readonly CardReference[],
  editingCardId?: string,
  compare: MatchCardNumbersFn | undefined = typeof window === 'undefined' ? undefined : window.desktopApp?.matchCardNumbers
): Promise<CardDuplicateMatch | null> {
  const candidates = cards.filter(c => c.id !== editingCardId && c.last4 === draft.last4);
  if (!candidates.length) return null;
  const fullCandidates = draft.encryptedCardNumber && compare
    ? candidates.filter(c => !!c.encryptedCardNumber)
    : [];
  const checkedEncrypted = new Set<string>();
  for (let i = 0; i < fullCandidates.length; i += 128) {
    const batch = fullCandidates.slice(i, i + 128);
    try {
      const { value } = await compare!({
        number: draft.encryptedCardNumber!,
        candidates: batch.map(c => c.encryptedCardNumber!)
      });
      if (value?.length === batch.length) {
        for (let j = 0; j < batch.length; j++) {
          if (value[j] === 'same') return { card: batch[j], exact: true };
          if (value[j] === 'different') checkedEncrypted.add(batch[j].id);
        }
      }
    } catch {
      // Ignore comparison errors and fall back to metadata heuristic below.
    }
  }
  const metadataMatch = candidates.find(
    c =>
      !checkedEncrypted.has(c.id) &&
      c.brand === draft.brand &&
      c.expirationMonth === draft.expirationMonth &&
      c.expirationYear === draft.expirationYear
  );
  return metadataMatch ? { card: metadataMatch, exact: false } : null;
}
