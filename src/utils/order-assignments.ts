import type { CardReference, Group, Profile } from '../types';
import type { OrderAssignment, OrderRecord } from '../types/orders';

export type OrderCard = Pick<CardReference, 'id' | 'nickname' | 'brand' | 'last4' | 'cardholderName'>;

/** Change only the order's payment snapshot; never copy vault credentials. */
export function withOrderCard(previous: OrderAssignment | undefined, card: OrderCard | null): OrderAssignment {
  const { cardId: _id, cardNickname: _nickname, cardBrand: _brand, cardLast4: _last4, cardholderName: _holder, ...details } = previous ?? { kind: 'manual' as const };
  return card ? { ...details, cardId: card.id, cardNickname: card.nickname, cardBrand: card.brand,
    cardLast4: card.last4, cardholderName: card.cardholderName } : details;
}
export function orderCardBrand(value?: string): CardReference['brand'] | undefined {
  switch (value?.toLowerCase().replace(/[^a-z]/g, '')) {
    case 'amex': case 'americanexpress': return 'Amex';
    case 'visa': return 'Visa';
    case 'mastercard': return 'Mastercard';
    case 'discover': return 'Discover';
    case 'other': return 'Other';
    default: return undefined;
  }
}

export function profileSnapshot(p: Profile, group: Pick<Group, 'id' | 'name'>, cards: Pick<CardReference, 'id' | 'last4' | 'cardholderName'>[] = []): OrderAssignment {
  const card = cards.find(card => card.id === p.cardId && (!p.cardNumberLast4 || card.last4 === p.cardNumberLast4));
  const address = (billing = false) => billing && !p.billingSameAsShipping
    ? [p.billingAddress1, p.billingAddress2, p.billingCity, p.billingState, p.billingZip, p.billingCountry].filter(Boolean).join(', ')
    : [p.shippingAddress1, p.shippingAddress2, p.shippingCity, p.shippingState, p.shippingZip, p.shippingCountry].filter(Boolean).join(', ');
  return { kind: 'profile', profileId: p.id, profileName: p.profileName, profileGroupId: group.id, profileGroupName: group.name,
    name: p.shippingName || [p.shippingFirstName, p.shippingLastName].filter(Boolean).join(' '), email: p.email?.trim(),
    phone: p.shippingPhone, shippingAddress: address(), billingAddress: address(true),
    shippingAddressType: p.shippingAddressType === 'house' || p.shippingAddressType === 'apartment' ? p.shippingAddressType : undefined,
    cardId: p.cardId, cardNickname: p.cardNickname, cardLast4: p.cardNumberLast4, cardBrand: orderCardBrand(p.cardType), cardholderName: card?.cardholderName };
}
export function planAssignments(orders: OrderRecord[], profiles: Profile[], group: Group | undefined, replace: boolean, cards: Pick<CardReference, 'id' | 'last4' | 'cardholderName'>[] = []) {
  return orders.map(order => {
    const email = order.originalRecipient?.trim().toLowerCase();
    const matches = group && email ? profiles.filter(p => p.groupId === group.id && p.email?.trim().toLowerCase() === email) : [];
    const reason = !group ? 'Choose a group' : order.assignment && !replace ? 'Already assigned — kept' : !email ? 'Original email is missing'
      : order.issues.some(i => /email and profile email disagree/i.test(i)) ? 'Source email identities disagree'
      : !matches.length ? 'No matching email in this group' : matches.length > 1 ? 'Multiple profiles share this email in this group' : undefined;
    return { order, reason, assignment: !reason && group ? profileSnapshot(matches[0], group, cards) : undefined };
  });
}
