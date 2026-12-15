import { CardReference, Profile, ProfileValidation, ValidationIssue } from '../types';
import { cardLookupMap, linkedCardIssues } from './cardConsistency';
import { billingIdentityIssues } from './profileIdentity';
import { shippingErrors } from './shippingValidation';
import { jigAddressIssues } from './propertyAddress';
import { hasConfirmedBareUnit, addressReviewIssues } from './manualAddressCorrection';
import { isValidNameComponent } from './nameControls';
import { warningIgnored } from './profileWarnings';
import { addressCardAssignmentIssues } from './addressCardAssignments';
import { cardExpiryWarning } from './cardForm';

import { US_STATES } from '../data/regions';
export { US_STATES } from '../data/regions';

const noCardsValidationCache = new WeakMap<Profile, { monthKey: string; result: ProfileValidation }>();
const withCardsValidationCache = new WeakMap<readonly CardReference[], WeakMap<Profile, { monthKey: string; result: ProfileValidation }>>();

export function validateProfile(
  profile: Profile,
  _allProfiles: Profile[] = [],
  cards?: readonly CardReference[]
): ProfileValidation {
  const now = new Date();
  const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
  if (cards === undefined) {
    const cached = noCardsValidationCache.get(profile);
    if (cached && cached.monthKey === monthKey) return cached.result;
  } else {
    const perCards = withCardsValidationCache.get(cards);
    const cached = perCards?.get(profile);
    if (cached && cached.monthKey === monthKey) return cached.result;
  }

  const issues: ValidationIssue[] = [];
  issues.push(...addressReviewIssues(profile).map(message=>({field:'shipping',message,severity:'error' as const})));
  issues.push(...addressCardAssignmentIssues(profile).map(message => ({ field: 'cardId', message, severity: 'error' as const })));
  issues.push(...billingIdentityIssues(profile));
  issues.push(...linkedCardIssues(profile, cards).map(message => ({ field: 'cardId', message, severity: 'error' as const })));
  for (const message of jigAddressIssues(profile)) issues.push({field:'shipping',message,severity:'error'});
  for (const message of shippingErrors({ address1: profile.shippingAddress1 || '', address2: profile.shippingAddress2 || '', city: profile.shippingCity || '', state: profile.shippingState || '', zip: profile.shippingZip || '', country: profile.shippingCountry || '', phone: profile.shippingPhone || '', addressType: profile.shippingAddressType || 'auto' }, { unitConfirmed: hasConfirmedBareUnit(profile) })) {
    if (!issues.some(issue => issue.message === message)) issues.push({ field: 'shipping', message, severity: 'error' });
  }

  // Profile Name check
  if (!profile.profileName || !profile.profileName.trim()) {
    issues.push({
      field: 'profileName',
      message: 'Profile Name is required.',
      severity: 'error'
    });
  }

  // Email check
  if (!profile.email || !profile.email.trim()) {
    issues.push({
      field: 'email',
      message: 'Email address is missing.',
      severity: 'error'
    });
  } else {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(profile.email.trim())) {
      issues.push({
        field: 'email',
        message: 'Invalid email address syntax.',
        severity: 'error'
      });
    }
  }

  // Shipping Name check
  for (const [field, label] of [['shippingFirstName', 'first'], ['shippingLastName', 'last']] as const) {
    if (!isValidNameComponent(profile[field] || '')) issues.push({ field, message: `Shipping ${label} name is required and must use letters and valid name punctuation.`, severity: 'error' });
  }
  const shippingName = profile.shippingName || `${profile.shippingFirstName} ${profile.shippingLastName}`.trim();
  if (!shippingName) {
    issues.push({
      field: 'shippingName',
      message: 'Shipping name (First/Last) is required.',
      severity: 'error'
    });
  }

  // Shipping Phone check
  if (!profile.shippingPhone || !profile.shippingPhone.trim()) {
    issues.push({
      field: 'shippingPhone',
      message: 'Shipping phone number is required.',
      severity: 'error'
    });
  } else {
    const digits = profile.shippingPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      issues.push({
        field: 'shippingPhone',
        message: 'Phone number must contain at least 10 digits.',
        severity: 'warning'
      });
    }
  }

  // Shipping Address check
  if (!profile.shippingAddress1 || !profile.shippingAddress1.trim()) {
    issues.push({
      field: 'shippingAddress1',
      message: 'Shipping street address is required.',
      severity: 'error'
    });
  }

  // Shipping City check
  if (!profile.shippingCity || !profile.shippingCity.trim()) {
    issues.push({
      field: 'shippingCity',
      message: 'Shipping city is required.',
      severity: 'error'
    });
  }

  // Shipping State check
  if (!profile.shippingState || !profile.shippingState.trim()) {
    issues.push({
      field: 'shippingState',
      message: 'Shipping state is required.',
      severity: 'error'
    });
  } else {
    const stateUpper = profile.shippingState.trim().toUpperCase();
    if (!US_STATES.includes(stateUpper) && stateUpper.length === 2) {
      issues.push({
        field: 'shippingState',
        message: `Unrecognized 2-letter state abbreviation '${stateUpper}'.`,
        severity: 'warning'
      });
    }
  }

  // Shipping Zip / Post Code
  if (!profile.shippingZip || !profile.shippingZip.trim()) {
    issues.push({
      field: 'shippingZip',
      message: 'Shipping postal code is required.',
      severity: 'error'
    });
  } else {
    const zipClean = profile.shippingZip.trim();
    if (!/^\d{5}(-\d{4})?$/.test(zipClean) && profile.shippingCountry === 'US') {
      issues.push({
        field: 'shippingZip',
        message: 'US ZIP code should be 5 digits (e.g. 10001 or 10001-1234).',
        severity: 'warning'
      });
    }
  }

  const information: ValidationIssue[] = profile.unverifiedFields?.length ? [{field:'verification',message:`Unverified generated details: ${profile.unverifiedFields.join(', ')}.`,severity:'warning'}] : [];

  // Payment check
  if (!profile.cardId && !profile.cardNumberLast4) {
    issues.push({
      field: 'cardId',
      message: 'No payment method or card reference assigned.',
      severity: 'warning'
    });
  } else {
    const linked = profile.cardId && cards ? cardLookupMap(cards).get(profile.cardId) : undefined;
    const expiryWarn = cardExpiryWarning(linked?.expirationMonth ?? profile.expirationMonth, linked?.expirationYear ?? profile.expirationYear, now);
    if (expiryWarn) {
      issues.push({
        field: 'expirationYear',
        message: expiryWarn,
        severity: 'warning'
      });
    }
  }

  // Ignored warnings stay listed separately so they can be restored; errors can never be ignored.
  const ignored = [...issues, ...information].filter(i => warningIgnored(profile,i));
  if (ignored.length) issues.splice(0, issues.length, ...issues.filter(i => !ignored.includes(i)));

  let status: 'valid' | 'warning' | 'error' = 'valid';
  if (issues.some(i => i.severity === 'error')) {
    status = 'error';
  } else if (issues.some(i => i.severity === 'warning')) {
    status = 'warning';
  }

  const result: ProfileValidation = {
    profileId: profile.id,
    status,
    issues,
    ...(information.length ? {information:information.filter(i=>!ignored.includes(i))} : {}),
    ...(ignored.length ? { ignored } : {})
  };
  if (cards === undefined) {
    noCardsValidationCache.set(profile, { monthKey, result });
  } else {
    let perCards = withCardsValidationCache.get(cards);
    if (!perCards) {
      perCards = new WeakMap();
      withCardsValidationCache.set(cards, perCards);
    }
    perCards.set(profile, { monthKey, result });
  }
  return result;
}
