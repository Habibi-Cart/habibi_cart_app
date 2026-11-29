import type { CardReference, Profile } from '../types';
import type { OrderRecord } from '../types/orders';
import { orderCardBrand } from './order-assignments';
import { cohortDate, localDay, reportSummary, usableAmount, type ReportRange } from './order-reporting';

const networks = ['Amex', 'Visa', 'Mastercard', 'Discover', 'Other', 'Unknown type', 'Unassigned'] as const;
export type SpendingNetwork = typeof networks[number];
export type SpendingMode = 'approved' | 'declined';
type VaultCard = Pick<CardReference, 'id' | 'nickname' | 'last4' | 'brand'> & { cardholderName?: string };
type ProfileCard = Pick<Profile, 'id' | 'cardId' | 'cardNickname' | 'cardNumberLast4' | 'cardType'>;

interface AssignedCard {
  key: string;
  label: string;
  network: SpendingNetwork;
  cardholder: string;
}
interface CardActivity extends AssignedCard {
  approved: OrderRecord[];
  declined: OrderRecord[];
}
interface NetworkActivity {
  network: SpendingNetwork;
  cards: CardActivity[];
}

function assignedCard(order: OrderRecord, vault: Map<string, VaultCard>, profiles: Map<string, ProfileCard>): AssignedCard {
  const a = order.assignment;
  if (!a?.cardId && !a?.cardLast4 && !a?.cardNickname) {
    return { key: 'unassigned', label: 'No assigned card', network: 'Unassigned', cardholder: 'Unassigned' };
  }
  const recordedLast4 = /^\d{4}$/.test(a.cardLast4 ?? '') ? a.cardLast4 : undefined;
  const card = a.cardId ? vault.get(a.cardId) : undefined;
  const matchingVaultCard = card && (!recordedLast4 || recordedLast4 === card.last4) ? card : undefined;
  const profile = a.profileId && !a.cardId ? profiles.get(a.profileId) : undefined;
  const matchingProfileCard = profile && !profile.cardId && recordedLast4 && recordedLast4 === profile.cardNumberLast4 &&
    (!a.cardNickname || !profile.cardNickname || a.cardNickname === profile.cardNickname) ? profile : undefined;
  const network = orderCardBrand(a.cardBrand) ?? orderCardBrand(matchingVaultCard?.brand) ?? orderCardBrand(matchingProfileCard?.cardType) ?? 'Unknown type';
  const last4 = recordedLast4 ?? (/^\d{4}$/.test(matchingVaultCard?.last4 ?? '') ? matchingVaultCard?.last4 : undefined);
  const nickname = a.cardNickname || matchingVaultCard?.nickname || 'Card reference';
  const label = last4 ? nickname + ' · •••• ' + last4 : nickname;
  const cardholder = (a.cardholderName?.trim() || matchingVaultCard?.cardholderName?.trim() || 'Unknown cardholder').replace(/\s+/g, ' ');

  if (a.cardId) return { key: JSON.stringify(['card', a.cardId, last4, cardholder.toLocaleLowerCase()]), label, network, cardholder };
  if (a.profileId && last4) return { key: JSON.stringify(['profile', a.profileId, last4, a.cardNickname ?? '', cardholder.toLocaleLowerCase()]), label, network, cardholder };
  return { key: 'order:' + order.id, label: label + ' · unlinked', network, cardholder };
}

export function spendingReport(orders: OrderRecord[], range: ReportRange, cards: VaultCard[], profiles: ProfileCard[]) {
  const { activePlaced, declines } = reportSummary(orders, range);
  const vault = new Map(cards.map(card => [card.id, card]));
  const profileMap = new Map(profiles.map(profile => [profile.id, profile]));
  const grouped = new Map<SpendingNetwork, Map<string, CardActivity>>();
  const amounts = activePlaced.map(order => ({ order, amount: usableAmount(order) }));
  const currencies = [...new Set(amounts.flatMap(({ amount }) => amount?.currency ? [amount.currency] : []))].sort();
  function add(order: OrderRecord, mode: SpendingMode) {
    const identity = assignedCard(order, vault, profileMap);
    const group = grouped.get(identity.network) ?? new Map<string, CardActivity>();
    grouped.set(identity.network, group);
    const card = group.get(identity.key) ?? { ...identity, approved: [], declined: [] };
    group.set(identity.key, card);
    card[mode].push(order);
  }
  activePlaced.forEach(order => add(order, 'approved'));
  declines.forEach(order => add(order, 'declined'));
  const groups: NetworkActivity[] = networks.flatMap(network => {
    const group = grouped.get(network);
    return group ? [{ network, cards: [...group.values()] }] : [];
  });
  const holders = new Map<string, { key: string; name: string; cards: CardActivity[] }>();
  for (const group of groups) for (const card of group.cards) {
    const key = card.cardholder.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    const holder = holders.get(key) ?? { key, name: card.cardholder, cards: [] };
    holder.cards.push({ ...card, key: JSON.stringify([card.network, card.key]) }); holders.set(key, holder);
  }
  return {
    declines: declines.length, currencies, groups, amounts,
    holders: [...holders.values()].sort((a, b) => Number(['unassigned', 'unknown cardholder'].includes(a.key)) - Number(['unassigned', 'unknown cardholder'].includes(b.key)) || a.name.localeCompare(b.name)),
    missingAmounts: amounts.filter(({ amount }) => !amount).length,
  };
}

export function approvedCardActivity(card: CardActivity, currency: string) {
  const amounts = card.approved.map(order => ({ order, amount: usableAmount(order) }));
  const matching = amounts.filter(({ amount }) => !amount || amount.currency === currency);
  const known = matching.flatMap(({ amount }) => amount ? [amount.cents] : []);
  return {
    orders: matching.map(({ order }) => order),
    cents: known.reduce((sum, amount) => sum + amount, 0),
    hasAmount: known.length > 0,
    missing: matching.length - known.length,
  };
}

const millisecondsPerDay = 86_400_000;
const utcDayIndex = (day: string) => Date.parse(day + 'T00:00:00Z') / millisecondsPerDay;
const dayAt = (index: number) => new Date(index * millisecondsPerDay).toISOString().slice(0, 10);
function orderDay(order: OrderRecord) {
  const date = cohortDate(order);
  if (!date) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDay(new Date(date));
}

export function spendingCurrency(report: ReturnType<typeof spendingReport>, range: ReportRange, currency: string) {
  const known = report.amounts.flatMap(({ order, amount }) =>
    amount?.currency === currency ? [{ order, cents: amount.cents }] : []);
  const retailers = new Map<string, number>();
  const byDay = new Map<string, number>();
  let highest: typeof known[number] | undefined;
  let total = 0;
  for (const entry of known) {
    const { order, cents } = entry;
    total += cents;
    retailers.set(order.retailer, (retailers.get(order.retailer) ?? 0) + cents);
    const day = orderDay(order);
    if (day) byDay.set(day, (byDay.get(day) ?? 0) + cents);
    if (!highest || highest.cents < cents) highest = entry;
  }
  const days = [...byDay.keys()].sort();
  const points: { from: string; to: string; cents: number }[] = [];
  if (days.length) {
    const start = utcDayIndex(range.preset === 'all' ? days[0] : range.from);
    const end = utcDayIndex(range.preset === 'all' ? days.at(-1)! : range.to);
    const bucketSize = Math.max(1, Math.ceil((end - start + 1) / 60));
    for (let first = start; first <= end; first += bucketSize) {
      const last = Math.min(end, first + bucketSize - 1);
      points.push({ from: dayAt(first), to: dayAt(last), cents: 0 });
    }
    for (const [day, cents] of byDay) {
      const point = points[Math.floor((utcDayIndex(day) - start) / bucketSize)];
      if (point) point.cents += cents;
    }
  }
  const topRetailers = [...retailers].map(([retailer, cents]) => ({ retailer, cents }))
    .sort((a, b) => b.cents - a.cents || a.retailer.localeCompare(b.retailer)).slice(0, 3);
  return { count: known.length, total, highest, topRetailers, points };
}
