import type { Profile } from '../types';
import { addressReviewIssues } from './manualAddressCorrection';

/** A saved Complete flag cannot advertise an unresolved address review as Active. */
export function profileNeedsAddressReview(profile: Profile): boolean {
  return addressReviewIssues(profile).length > 0;
}
export function isIncompleteProfile(profile: Profile): boolean {
  return profile.status === 'incomplete' || profileNeedsAddressReview(profile);
}
