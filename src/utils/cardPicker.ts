import type { CardReference } from '../types';

export interface CardPickerFilter { query: string; usage: 'all' | 'unused' | 'used'; }

export function cardMatchesSearch(card: CardReference, query: string): boolean {
  const text = `${card.nickname} ${card.cardholderName} ${card.brand} ${card.last4}`.toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word));
}

/** Filtering never changes selections or the order in which cards will be assigned. */
export function filterPickerCards(cards: readonly CardReference[], filter: CardPickerFilter, used: ReadonlySet<string>): CardReference[] {
  return cards.filter(card => cardMatchesSearch(card, filter.query) &&
    (filter.usage === 'all' || (filter.usage === 'used' ? used.has(card.id) : !used.has(card.id))));
}
