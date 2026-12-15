import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { CardReference, Profile } from '../types';

const fingerprintCache = new WeakMap<CardReference, string>();
const cardMapCache = new WeakMap<readonly CardReference[], Map<string, CardReference>>();

export function cardLookupMap(cards: readonly CardReference[]): Map<string, CardReference> {
  let map = cardMapCache.get(cards);
  if (!map) {
    map = new Map(cards.map(card => [card.id, card]));
    cardMapCache.set(cards, map);
  }
  return map;
}

/** Only known display fields and existing encrypted tokens enter the hash. Never decrypt credentials. */
export function cardFingerprint(card: CardReference): string {
  const cached = fingerprintCache.get(card);
  if (cached !== undefined) return cached;
  const b = card.billing;
  const digest = bytesToHex(sha256(utf8ToBytes(JSON.stringify([
    'habibi-card-review-v1', card.id, card.nickname, card.brand, card.cardholderName, card.last4,
    card.expirationMonth, card.expirationYear, card.encryptedCardNumber || '', card.encryptedCardCvv || '',
    card.billingAddressRef || '', !!b, b?.phone || '', b?.address1 || '', b?.address2 || '', b?.city || '',
    b?.state || '', b?.zip || '', b?.country || '', !!card.isTest
  ]))));
  fingerprintCache.set(card, digest);
  return digest;
}

export const captureCardReview = (cardId: string, card?: CardReference): NonNullable<Profile['cardReview']> => ({ cardId, ...(card ? { fingerprint: cardFingerprint(card) } : {}) });
const name = (value = '') => value.trim().replace(/\s+/g, ' ').toLowerCase();
const month = (value = '') => value.trim().padStart(2, '0');
const year = (value = '') => /^\d{2}$/.test(value.trim()) ? `20${value.trim()}` : value.trim();

/** Legacy records need a complete matching payment snapshot; partial credentials are ambiguous. */
export function cardPaymentMatches(p: Profile, card: CardReference): boolean {
  return !!(p.cardType && p.nameOnCard && p.cardNumberLast4 && p.expirationMonth && p.expirationYear
    && card.brand && card.cardholderName && card.last4 && card.expirationMonth && card.expirationYear)
    && name(p.cardType) === name(card.brand) && name(p.nameOnCard) === name(card.cardholderName)
    && p.cardNumberLast4 === card.last4 && month(p.expirationMonth) === month(card.expirationMonth)
    && year(p.expirationYear) === year(card.expirationYear)
    && (p.encryptedCardNumber || '') === (card.encryptedCardNumber || '')
    && (p.encryptedCardCvv || '') === (card.encryptedCardCvv || '');
}

/** Omitted vault context permits profile-only validation; all save/export entry points supply it. */
export function linkedCardIssues(p: Profile, cards?: readonly CardReference[]): string[] {
  if (p.cardReview && p.cardReview.cardId !== p.cardId) return ['The reviewed payment reference was removed or changed. Explicitly select a card or confirm No card, then review before saving as Complete or exporting.'];
  if (!p.cardId || cards === undefined) return [];
  const card = cardLookupMap(cards).get(p.cardId);
  if (!card) return ['A linked Card Vault card is missing or removed. Select another card or explicitly choose No card and review.'];
  if (p.cardReview && p.cardReview.fingerprint !== cardFingerprint(card)) return ['The linked Card Vault card changed after review. Refresh the card and review its payment and billing details before saving as Complete or exporting.'];
  if (!cardPaymentMatches(p, card)) return ['Linked card payment details differ or are incomplete. Review and explicitly reselect the card, or choose No card, before saving as Complete or exporting.'];
  return [];
}

/** Opening a fresh Preview reviews only a matching snapshot, never silently loads live credentials. */
export function reviewLinkedCard(p: Profile, cards: readonly CardReference[]): Profile {
  if (!p.cardId) return p;
  const card = cardLookupMap(cards).get(p.cardId);
  if (!card) return { ...p, cardReview: p.cardReview ?? captureCardReview(p.cardId) };
  return cardPaymentMatches(p, card) ? { ...p, cardReview: captureCardReview(card.id, card) } : p;
}
