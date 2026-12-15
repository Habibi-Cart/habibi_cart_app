import type { CardReference, Profile, SavedAddress } from '../types';
import { billingIdentityIssues, bindPaymentCard } from './profileIdentity';
import { linkedCardIssues } from './cardConsistency';
import { mergeProfileUpdates } from './profileUpdates';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const localityFingerprint = (p: Profile) => bytesToHex(sha256(utf8ToBytes(JSON.stringify([p.shippingCity, p.shippingState, p.shippingZip, p.shippingCountry].map(v => (v || '').trim().toUpperCase())))));

/** Keep selection order, including unavailable references that still need review. */
export function savedAddressCardIds(assignment: SavedAddress['cardAssignment']): string[] {
  return [...new Set(assignment?.cardIds ?? (assignment?.cardId ? [assignment.cardId] : []))];
}

/** Count payment slots before generating; a card's nickname is never interpreted as a quantity. */
export function addressCardCoverage(assignment: SavedAddress['cardAssignment'], sourceAddressId: string, count: number, cards: readonly CardReference[], library: readonly Profile[] = [], targetIds: readonly string[] = []) {
  const selected = savedAddressCardIds(assignment);
  const excluded = new Set(targetIds);
  const reserved = new Set(library.filter(p => p.sourceAddressId === sourceAddressId && !excluded.has(p.id) && p.cardId).map(p => p.cardId!));
  const available = assignment?.allowReuse ? selected : selected.filter(id => !reserved.has(id));
  const vault = new Set(cards.map(c => c.id));
  const assigned: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = available[assignment?.allowReuse ? i % available.length : i];
    if (vault.has(id)) assigned.push(id);
  }
  return { selected: selected.length, assigned: assigned.length, waiting: Math.max(0, count - assigned.length), distinctCards: new Set(assigned).size, alreadyUsed: assignment?.allowReuse ? 0 : selected.filter(id => reserved.has(id)).length };
}

/** Detailed breakdown of selected, eligible, and per-profile card assignment order for UI clarity. */
export function addressCardPlanDetails(
  assignment: SavedAddress['cardAssignment'],
  sourceAddressId: string,
  count: number,
  cards: readonly CardReference[],
  library: readonly Profile[] = [],
  targetIds: readonly string[] = []
) {
  const coverage = addressCardCoverage(assignment, sourceAddressId, count, cards, library, targetIds);
  const selectedIds = savedAddressCardIds(assignment);
  const excluded = new Set(targetIds);
  const reserved = new Set(library.filter(p => p.sourceAddressId === sourceAddressId && !excluded.has(p.id) && p.cardId).map(p => p.cardId!));
  const available = assignment?.allowReuse ? selectedIds : selectedIds.filter(id => !reserved.has(id));
  const cardById = new Map(cards.map(c => [c.id, c]));
  const eligible = available.filter(id => cardById.has(id)).length;
  const seenInAddress = new Set<string>();
  const slots: Array<{ slot: number; cardId?: string; card?: CardReference; reused: boolean; missing: boolean }> = [];
  for (let i = 0; i < count; i++) {
    const id = available.length ? available[assignment?.allowReuse ? i % available.length : i] : undefined;
    const card = id ? cardById.get(id) : undefined;
    const reused = !!card && seenInAddress.has(card.id);
    if (card) seenInAddress.add(card.id);
    slots.push({ slot: i + 1, cardId: id, card, reused, missing: !!id && !card });
  }
  return {
    ...coverage,
    eligible,
    reusedSlots: slots.filter(s => s.reused).length,
    slots
  };
}

/** Explicit address-card binding loads only the card's own billing, with no shipping fallback. */
export function bindAddressCard(p: Profile, card: CardReference): Profile {
  const bound = bindPaymentCard(p, card);
  const [first = '', ...rest] = card.cardholderName.trim().split(/\s+/);
  const b = card.billing;
  return mergeProfileUpdates(bound, {
    billingSameAsShipping: false, billingName: card.cardholderName.trim(), billingFirstName: first, billingLastName: rest.join(' '), billingPhone: b?.phone || '',
    billingAddress1: b?.address1 || '', billingAddress2: b?.address2 || '', billingCity: b?.city || '', billingState: b?.state || '', billingZip: b?.zip || '', billingCountry: b?.country || ''
  });
}

/** No credential values appear in errors. The saved mapping is a default, never an automatic live rewrite. */
export function addressCardAssignmentIssues(p: Profile): string[] {
  const a = p.addressCardAssignment;
  if (!a) return [];
  if (a.reason === 'missing-source' || !a.sourceAddressId || p.sourceAddressId !== a.sourceAddressId || (a.localityFingerprint && a.localityFingerprint !== localityFingerprint(p))) return ['The address-specific card association is missing or was invalidated by an address correction. Explicitly choose a manual card or reapply an address assignment and review.'];
  if (a.reason === 'reuse') return ['Address-specific card reuse is not permitted for this address. Enable reuse and reapply, or explicitly assign a card manually.'];
  if (!a.cardId) return ['This saved address has no assigned card. Configure its address-specific card or explicitly assign a card manually.'];
  if (a.reason === 'missing-card' || a.cardId !== p.cardId) return ['The address-specific assigned card is missing or unresolved. Review the assignment; no replacement card will be selected automatically.'];
  if (!/^\d{4}$/.test(p.cardNumberLast4 || '') || !/^(0?[1-9]|1[0-2])$/.test(p.expirationMonth || '') || !/^(\d{2}|\d{4})$/.test(p.expirationYear || '')) return ['The address-specific card has invalid payment reference details. Correct it in Card Vault and refresh for review.'];
  return [];
}

/** Assign in target order; without reuse, existing uses of the same address/card reserve the slot. */
export function planAddressCardAssignments(targets: readonly Profile[], addresses: readonly SavedAddress[], cards: readonly CardReference[], library: readonly Profile[] = []): Profile[] {
  const ids = new Set(targets.map(p => p.id));
  const reserved = library.filter(p => !ids.has(p.id));
  const positions = new Map<string, number>();
  const attempted = new Map<string, Set<string>>();
  return targets.map(p => {
    const address = addresses.find(a => a.id === p.sourceAddressId);
    const assignment = address?.cardAssignment;
    const cardIds = savedAddressCardIds(assignment);
    const source = p.sourceAddressId || '';
    const position = positions.get(source) ?? 0;
    positions.set(source, position + 1);
    const tried = attempted.get(source) ?? new Set<string>();
    attempted.set(source, tried);
    const availableId = assignment?.allowReuse ? cardIds[position % cardIds.length]
      : cardIds.find(id => !tried.has(id) && !reserved.some(other => other.sourceAddressId === source && other.cardId === id));
    const cardId = availableId ?? cardIds[0];
    const card = cards.find(c => c.id === cardId);
    const sameLocality = address && localityFingerprint(p) === localityFingerprint({ ...p, shippingCity: address.city, shippingState: address.state, shippingZip: address.zip, shippingCountry: address.country });
    if (sameLocality && availableId) tried.add(availableId);
    const reason = !sameLocality ? 'missing-source' : !cardIds.length ? 'missing-assignment' : !availableId ? 'reuse' : !card ? 'missing-card' : undefined;
    const next: Profile = { ...(reason ? p : bindAddressCard(p, card!)), addressCardAssignment: { sourceAddressId: p.sourceAddressId, cardId, allowReuse: assignment?.allowReuse === true, localityFingerprint: localityFingerprint(p), ...(reason ? { reason } : {}) } };
    reserved.push(next);
    const errors = [...addressCardAssignmentIssues(next), ...billingIdentityIssues(next).filter(i => i.severity === 'error').map(i => i.message), ...linkedCardIssues(next, cards)];
    return {
      ...next, ...(errors.length ? { status: 'incomplete' as const, incompleteReasons: [...new Set([...(next.incompleteReasons ?? []), ...errors])] } : {}),
      waitingFor: reason ? [...new Set([...(next.waitingFor ?? []), 'card' as const])] : next.waitingFor?.filter(field => field !== 'card')
    };
  });
}

/** Recheck newly applied non-reusable assignments against the destination group at commit. */
export function addressCardReuseIssues(p: Profile, peers: readonly Profile[], before?: Profile): string[] {
  const a = p.addressCardAssignment;
  if (!a || a.allowReuse || !p.cardId || a.reason || (before?.status !== 'incomplete' && before?.cardId === p.cardId && JSON.stringify(before.addressCardAssignment) === JSON.stringify(a))) return [];
  return peers.some(other => other.id !== p.id && (!p.groupId || !other.groupId || other.groupId === p.groupId) && other.sourceAddressId === a.sourceAddressId && other.cardId === p.cardId)
    ? ['Address-specific card reuse was not permitted and this address/card is already in use in this group. Reapply with explicit reuse or choose a manual assignment.'] : [];
}
