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
export const emptyCardForm = (): CardFormValues => ({ nickname: '', cardholderName: '', brand: 'Visa', cardNumber: '', cvv: '', expirationMonth: '08', expirationYear: '2028', notes: '', addBilling: false, billing: emptyCardBilling });

/** Validate a card form and encrypt its full number and CVV. Throws a user-facing message. */
export async function buildCardFromForm(values: CardFormValues, existing?: CardReference | null): Promise<CardDraft> {
  const digits = values.cardNumber.replace(/\D/g, '');
  if (!digits && !existing?.last4) throw new Error('Enter a full card number or the last 4 digits.');
  if (digits && digits.length !== 4 && (digits.length < 12 || digits.length > 19)) throw new Error('Enter a full card number (12-19 digits), or exactly 4 digits as a reference.');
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
