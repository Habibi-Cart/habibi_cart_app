import type { CardReference, CoreIdentity, PaymentIdentity, Profile, ValidationIssue } from '../types';
import { normalizeCountry } from './regionNames';
import { captureCardReview } from './cardConsistency';
import { pendingAddressReview } from './addressReviewState';

const clean = (value = '') => value.trim().replace(/\s+/g, ' ');
const nameKey = (value = '') => clean(value).toLowerCase();
export const paymentFields = ['cardId', 'cardNickname', 'cardType', 'nameOnCard', 'cardNumberLast4', 'encryptedCardNumber', 'encryptedCardCvv', 'expirationMonth', 'expirationYear', 'cvvNote'] as const;

/** An address synchronization flag never replaces a supplied payer contact. */
export function billingContact(p: Profile) {
  const hasName = !!(p.billingName || p.billingFirstName || p.billingLastName);
  return {
    billingName: p.coreIdentity?.billingName ?? (p.billingName || [p.billingFirstName, p.billingLastName].filter(Boolean).join(' ') || (p.billingSameAsShipping ? p.shippingName || [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ') : '')),
    billingFirstName: p.coreIdentity?.firstName ?? (hasName ? p.billingFirstName || '' : p.billingSameAsShipping ? p.shippingFirstName : ''),
    billingLastName: p.coreIdentity?.lastName ?? (hasName ? p.billingLastName || '' : p.billingSameAsShipping ? p.shippingLastName : ''),
    billingPhone: p.coreIdentity?.phone ?? (p.billingPhone || (p.billingSameAsShipping ? p.shippingPhone : ''))
  };
}

/** Legacy/imported records retain supplied billing text; generated snapshots keep address synchronization. */
export function billingAddressValue(p: Profile, field: 'Address1' | 'Address2' | 'City' | 'State' | 'Zip' | 'Country'): string {
  const pending=pendingAddressReview(p);
  if(pending && p.billingSameAsShipping) return pending.billingAddress[({Address1:'address1',Address2:'address2',City:'city',State:'state',Zip:'zip',Country:'country'} as const)[field]];
  if (p.coreIdentity && p.billingSameAsShipping) return p[`shipping${field}`] || '';
  return p[`billing${field}`] || (p.billingSameAsShipping ? p[`shipping${field}`] || '' : '');
}

export function captureCoreIdentity(p: Profile): CoreIdentity {
  if (p.coreIdentity) {
    const cloned = structuredClone(p.coreIdentity);
    if (cloned.payment.encryptedCardNumber === '$profile') cloned.payment.encryptedCardNumber = p.encryptedCardNumber;
    if (cloned.payment.encryptedCardCvv === '$profile') cloned.payment.encryptedCardCvv = p.encryptedCardCvv;
    return cloned;
  }
  const billingName = clean(p.billingName || [p.billingFirstName, p.billingLastName].filter(Boolean).join(' ') || p.nameOnCard || [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' ') || p.shippingName);
  const [first = '', ...rest] = billingName.split(' ');
  const firstName = p.billingFirstName || (nameKey(billingName) === nameKey(p.shippingName) ? p.shippingFirstName : first);
  const lastName = p.billingLastName || (nameKey(billingName) === nameKey(p.shippingName) ? p.shippingLastName : rest.join(' '));
  const payment = Object.fromEntries(paymentFields.map(key => [key, p[key]])) as PaymentIdentity;
  return { firstName, lastName, billingName, phone: p.billingPhone || p.shippingPhone, email: p.email, payment: { ...payment, nameOnCard: p.nameOnCard || billingName } };
}

/** Synchronize legacy fields without letting a shipping recipient become the payer. */
export function preserveCoreIdentity(p: Profile, identity = captureCoreIdentity(p)): Profile {
  const primary = structuredClone(identity);
  return {
    ...p, ...Object.fromEntries(paymentFields.map(key => [key, primary.payment[key]])), coreIdentity: primary,
    billingFirstName: identity.firstName, billingLastName: identity.lastName,
    billingName: identity.billingName, billingPhone: identity.phone,
    matchCardNameToShipping: false,
    jiggedVariables: { shippingAddress1: p.shippingAddress1, shippingAddress2: p.shippingAddress2 || '', shippingZip: p.shippingZip, zipPlus4: p.shippingZip.match(/-([0-9]{4})$/)?.[1] }
  };
}

/** Profile billing fields carried by a saved card; the cardholder becomes the billing name. */
export function cardBillingFields(card: CardReference): Partial<Profile> {
  const b = card.billing;
  if (!b) return {};
  const billingName = clean(card.cardholderName);
  const [billingFirstName = '', ...rest] = billingName.split(' ');
  return {
    billingSameAsShipping: false, billingName, billingFirstName, billingLastName: rest.join(' '), ...(b.phone?.trim() ? { billingPhone: b.phone.trim() } : {}),
    billingAddress1: b.address1, billingAddress2: b.address2 || '', billingCity: b.city, billingState: b.state, billingZip: b.zip, billingCountry: b.country
  };
}

/**
 * The profile's own address as billing, under the cardholder's name, for a card used without saved
 * billing. The original address is used rather than a jigged variant, and the real phone is kept.
 */
export function shippingBillingFields(card: CardReference, p: Profile): Partial<Profile> {
  const billingName = clean(card.cardholderName);
  const [billingFirstName = '', ...rest] = billingName.split(' ');
  const original = p.baseAddress ?? { address1: p.shippingAddress1, address2: p.shippingAddress2 || '' };
  return {
    billingSameAsShipping: false, billingName, billingFirstName, billingLastName: rest.join(' '), billingPhone: p.billingPhone || p.shippingPhone,
    billingAddress1: original.address1, billingAddress2: original.address2, billingCity: p.shippingCity, billingState: p.shippingState, billingZip: p.shippingZip, billingCountry: p.shippingCountry || 'US'
  };
}

/**
 * Where a newly bound card's billing comes from: true loads billing saved with the card, 'or-shipping' does too
 * but falls back to the shipping address when the card has none, 'shipping' always uses the shipping address,
 * and false keeps the profile's billing as it is.
 */
export type CardBillingSource = boolean | 'or-shipping' | 'shipping';

/** Card assignment is an explicit identity operation, separate from address edits.
 *  Billing saved with the card is loaded too, unless the caller already supplied reviewed billing. */
export function bindPaymentCard(p: Profile, card?: CardReference, loadBilling: CardBillingSource = true): Profile {
  const identity = captureCoreIdentity(p);
  identity.payment = card ? {
    cardId: card.id, cardNickname: card.nickname, cardType: card.brand,
    nameOnCard: card.cardholderName, cardNumberLast4: card.last4,
    encryptedCardNumber: card.encryptedCardNumber, encryptedCardCvv: card.encryptedCardCvv,
    expirationMonth: card.expirationMonth, expirationYear: card.expirationYear, cvvNote: `REF-${card.last4}`
  } : {};
  const billing = !card || loadBilling === false ? {}
    : loadBilling === 'shipping' || (loadBilling === 'or-shipping' && !card.billing) ? shippingBillingFields(card, p)
    : cardBillingFields(card);
  if (billing.billingName) {
    identity.firstName = billing.billingFirstName!; identity.lastName = billing.billingLastName!;
    identity.billingName = billing.billingName;
    if (billing.billingPhone) identity.phone = billing.billingPhone;
  }
  return preserveCoreIdentity({ ...p, ...billing, addressCardAssignment: undefined, cardReview: card ? captureCardReview(card.id, card) : undefined }, identity);
}

/** Keep the card details on the profile without a Card Vault link (a card entered but not saved). */
export function unlinkVaultCard(p: Profile): Profile {
  const identity = captureCoreIdentity(p);
  identity.payment = { ...identity.payment, cardId: undefined };
  return preserveCoreIdentity({ ...p, cardReview: undefined }, identity);
}

export const permitsFallback = (p: Profile) => p.generationTier === 'fallback_overflow' && p.fallbackPermitted === true;

export function billingIdentityIssues(p: Profile): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ field, message, severity: 'error' });
  const name = p.coreIdentity ? p.billingName : billingContact(p).billingName;
  if (!clean(name) || !/^[\p{L}\p{M}\s.'’\-]+$/u.test(clean(name))) add('billingName', 'A valid primary billing name is required.');
  if (p.nameOnCard && nameKey(name) !== nameKey(p.nameOnCard)) add('billingName', 'Billing name must match the payment cardholder.');
  if (p.coreIdentity) {
    const core = p.coreIdentity;
    if (nameKey(core.billingName) !== nameKey([core.firstName, core.lastName].filter(Boolean).join(' '))) add('billingName', 'Primary billing name must match the primary first and last name.');
    if (nameKey(name) !== nameKey(core.billingName) || nameKey([p.billingFirstName, p.billingLastName].filter(Boolean).join(' ')) !== nameKey(core.billingName)) add('billingName', 'Billing identity differs from the primary user.');
    if ((p.billingPhone || '').replace(/\D/g, '') !== core.phone.replace(/\D/g, '') || core.phone.replace(/\D/g, '').length < 10) add('billingPhone', 'Billing must retain the real primary phone number.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(core.email)) add('email', 'A valid primary email is required.');
    if (core.catchAllDomain && core.email.split('@')[1]?.toLowerCase() !== core.catchAllDomain.toLowerCase()) add('email', 'Primary email must use the configured catch-all domain.');
    // The shipping phone may be jigged; the billing phone check above keeps the payer's real number.
    if (p.generationTier !== 'fallback_overflow' && p.email !== core.email) add('email', 'Base Jig profiles must retain the primary email.');
    if (paymentFields.some(key => core.payment[key] !== '$profile' && p[key] !== core.payment[key])) add('cardId', 'Payment tokens or cardholder differ from the primary payment identity.');
  }
  for (const field of ['Address1', 'City', 'State', 'Zip', 'Country'] as const) {
    const value = billingAddressValue(p, field);
    if (!value?.trim()) add(`billing${field}`, `Billing ${field === 'Address1' ? 'street address' : field.toLowerCase()} is required.`);
  }
  const country = billingAddressValue(p, 'Country');
  const zip = billingAddressValue(p, 'Zip');
  if (normalizeCountry(country || '') === 'US' && zip && !/^\d{5}(-\d{4})?$/.test(zip.trim())) add('billingZip', 'Billing US ZIP must contain five digits and an optional four-digit extension.');
  if (p.generationTier === 'fallback_overflow' && !p.fallbackPermitted) issues.push({ field: 'generationTier', message: 'Fallback overflow requires explicit permission in generation settings.', severity: 'error' });
  return issues;
}

export function assertBillingIdentity(p: Profile): void {
  const errors = billingIdentityIssues(p).filter(issue => issue.severity === 'error');
  if (p.generationError) errors.push({ field: 'generation', message: p.generationError, severity: 'error' });
  if (errors.length) throw new Error(`Profile "${p.profileName}": ${errors.map(issue => issue.message).join(' ')}`);
}
