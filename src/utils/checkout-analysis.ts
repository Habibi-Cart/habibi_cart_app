import { US_STATES } from '../data/regions';
import type { CardReference } from '../types';
import type { OrderRecord } from '../types/orders';
import { orderCardBrand } from './order-assignments';
import { checkout, cohortDate, uniqueOrders } from './order-reporting';
import { parseUsAddress } from './uspsAddressParser';

export const checkoutSampleSize = 5;
export type CheckoutSide = 'successful' | 'failed';
type Outcome = 'successful' | 'canceled' | 'declined' | 'unresolved';
type VaultCard = Pick<CardReference, 'id' | 'brand' | 'last4'>;
const clean = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const contradictory = new Set([
  'Conflicting order status updates', 'Discord and email report different order statuses', 'Discord email and profile email disagree',
]);

function outcome(order: OrderRecord): Outcome {
  if (order.status === 'pending_review' || order.issues.some(issue => contradictory.has(issue))) return 'unresolved';
  const checkoutOutcome = checkout(order);
  if (order.status === 'canceled') return 'canceled';
  if (order.status === 'declined' || checkoutOutcome === 'declined') return 'declined';
  return !order.attempt && checkoutOutcome === 'succeeded' ? 'successful' : 'unresolved';
}

export function checkoutPools(orders: OrderRecord[]) {
  const sorted = uniqueOrders(orders).sort((a, b) => (cohortDate(b) ?? '').localeCompare(cohortDate(a) ?? '') || a.id.localeCompare(b.id));
  const pools = { successful: [] as OrderRecord[], failed: [] as OrderRecord[], unresolved: 0 };
  for (const order of sorted) {
    const group = outcome(order);
    if (group === 'unresolved') pools.unresolved++;
    else pools[group === 'successful' ? 'successful' : 'failed'].push(order);
  }
  return pools;
}

export function randomCheckouts(orders: readonly OrderRecord[], random = Math.random) {
  if (orders.length < checkoutSampleSize) return [];
  const candidates = [...orders];
  for (let index = 0; index < checkoutSampleSize; index++) {
    const pick = index + Math.floor(random() * (candidates.length - index));
    [candidates[index], candidates[pick]] = [candidates[pick], candidates[index]];
  }
  return candidates.slice(0, checkoutSampleSize);
}

export function checkoutFailure(order: OrderRecord) {
  const kind = outcome(order);
  if (kind !== 'canceled' && kind !== 'declined') return;
  const reasons = order.sources.filter(source => source.kind === kind && !source.partial && source.reportedReason?.trim())
    .sort((a, b) => (b.occurredAt ?? b.receivedAt ?? '').localeCompare(a.occurredAt ?? a.receivedAt ?? ''));
  const emailReason = reasons.find(source => source.type !== 'discord')?.reportedReason?.trim();
  const discordReason = reasons.find(source => source.type === 'discord')?.reportedReason?.trim();
  const reason = emailReason || discordReason || (kind === 'declined' ? 'Payment declined' : 'Reason unknown');
  const source = emailReason ? 'Email' : discordReason ? 'Discord' : undefined;
  return { kind, reason, source, alternate: emailReason && discordReason && clean(emailReason) !== clean(discordReason) ? discordReason : undefined };
}

export function checkoutShipping(order: OrderRecord) {
  return order.assignment?.shippingAddress?.trim() || order.shippingAddress?.trim() || '';
}

const unitTypes = new Set(['APT', 'STE', 'UNIT', '#']);
function addressEvidence(value?: string) {
  const raw = value?.trim();
  if (!raw) return;
  const literal = clean(raw.replace(/[,\r\n]+/g, ' ').replace(/([a-z])\.(?=\s|$)/gi, '$1'));
  const [address1, ...tail] = raw.split(/[,\r\n]+/).map(line => line.trim()).filter(Boolean);
  if (!/^\d/.test(address1 ?? '')) return { literal };
  if (/^(?:us|usa|united states(?: of america)?)$/i.test(tail.at(-1) ?? '')) tail.pop();
  if (!tail.length && /\b[a-z]{2}\s+\d{5}(?:-\d{4})?$/i.test(address1)) return { literal };
  const rest = tail.join(', ');
  const postal = rest.match(/(?:^|[,\s])([a-z]{2})[,\s]+(\d{5}(?:-\d{4})?)$/i);
  const state = postal?.[1].toUpperCase() ?? '';
  const location = postal && US_STATES.includes(state) ? rest.slice(0, postal.index).split(',').map(part => part.trim()).filter(Boolean) : [];
  const city = location.pop();
  const parsed = parseUsAddress({ address1, address2: city ? location.join(' ') : rest });
  if (parsed.status !== 'parsed') return { literal };
  const unit = parsed.secondary.find(part => unitTypes.has(part.type) && part.identifier);
  const { primaryNumber, predirectional, name, suffix, postdirectional } = parsed.street;
  const street = JSON.stringify([
    ...[primaryNumber, predirectional, name, suffix, postdirectional].map(part => clean(part?.value ?? '')),
    parsed.secondary.map(part => [part.type, clean(part.identifier?.value ?? '')]).sort(),
  ]);
  const key = city && postal ? JSON.stringify([street, clean(city), state, postal[2]]) : undefined;
  return { literal, key, street, unitPresent: !!unit, unitLabel: unit?.raw };
}

function addressesMatch(shipping: ReturnType<typeof addressEvidence>, billing: ReturnType<typeof addressEvidence>) {
  if (!shipping?.street || !billing?.street) return;
  if (shipping.street !== billing.street) return false;
  if (shipping.key && billing.key) return shipping.key === billing.key;
  if (shipping.literal === billing.literal) return true;
}

function cardDetails(order: OrderRecord, vault: Map<string, VaultCard>) {
  const assignment = order.assignment;
  const savedLast4 = /^\d{4}$/.test(assignment?.cardLast4 ?? '') ? assignment?.cardLast4 : undefined;
  const card = assignment?.cardId ? vault.get(assignment.cardId) : undefined;
  const matchingCard = savedLast4 && card && savedLast4 === card.last4 ? card : undefined;
  const brand = orderCardBrand(assignment?.cardBrand) ?? orderCardBrand(matchingCard?.brand);
  const label = brand || savedLast4 ? [brand || 'Assigned card', savedLast4 && '•••• ' + savedLast4].filter(Boolean).join(' ')
    : assignment?.cardId || assignment?.cardNickname ? 'Card reference on file' : 'Card not assigned';
  return { id: assignment?.cardId, brand, last4: savedLast4, label };
}

function repeated(values: (string | undefined)[]) {
  const counts = new Map<string, number>();
  for (const key of values) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return values.map(key => key ? counts.get(key)! > 1 : undefined);
}

function countTrait(values: (boolean | undefined)[]) {
  return { count: values.filter(value => value === true).length, known: values.filter(value => value !== undefined).length };
}

export function compareCheckouts(successful: OrderRecord[], failed: OrderRecord[], cards: readonly VaultCard[] = []) {
  const orders = [...successful, ...failed];
  if (successful.length !== checkoutSampleSize || failed.length !== checkoutSampleSize ||
    new Set(orders.map(order => order.id)).size !== orders.length || uniqueOrders(orders).length !== orders.length ||
    successful.some(order => outcome(order) !== 'successful') || failed.some(order => !checkoutFailure(order))) return;

  const vault = new Map(cards.map(card => [card.id, card]));
  const details = orders.map(order => {
    const shipping = addressEvidence(checkoutShipping(order));
    const billing = addressEvidence(order.assignment?.billingAddress);
    return { order, shipping, billing, match: addressesMatch(shipping, billing), card: cardDetails(order, vault), failure: checkoutFailure(order) };
  });
  const last4ById = new Map<string, Set<string>>();
  for (const { card } of details) {
    if (!card.id || !card.last4) continue;
    const last4 = last4ById.get(card.id) ?? new Set<string>();
    last4.add(card.last4); last4ById.set(card.id, last4);
  }
  const repeatedCards = repeated(details.map(({ card }) => {
    if (!card.id) return;
    const known = last4ById.get(card.id);
    if (!card.last4 && known && known.size > 1) return;
    return JSON.stringify([card.id, card.last4 ?? known?.values().next().value]);
  }));
  const brands = [...new Set(details.flatMap(({ card }) => card.brand ? [card.brand] : []))].sort();
  const traits = [
    { label: 'Shipping and billing match', area: 'addresses', review: 'Review the saved shipping and billing details on mismatched profiles.', values: details.map(detail => detail.match) },
    { label: 'Shipping unit present', area: 'addresses', review: 'Check the unit identifiers in the saved shipping addresses.', values: details.map(detail => detail.shipping?.unitPresent) },
    { label: 'Profile marked house', area: 'profiles', review: 'Check the address types saved with the profiles in this sample.', values: details.map(({ order }) => {
      const type = order.assignment?.shippingAddressType;
      return type === 'house' ? true : type === 'apartment' ? false : undefined;
    }) },
    { label: 'Repeated shipping address', area: 'addresses', review: 'Review which checkouts share the same saved shipping address.', values: repeated(details.map(detail => detail.shipping?.key)) },
    { label: 'Repeated billing address', area: 'addresses', review: 'Review which checkouts share the same saved billing address.', values: repeated(details.map(detail => detail.billing?.key)) },
    { label: 'Repeated profile', area: 'profiles', review: 'Review the orders linked to the same saved profile.', values: repeated(orders.map(order => order.assignment?.profileId)) },
    { label: 'Repeated card reference', area: 'cards', review: 'Review the checkouts that share an assigned card reference.', values: repeatedCards },
    ...brands.map(brand => ({ label: brand + ' card reference', area: 'cards', review: 'Check the payment records for the assigned cards.', values: details.map(detail => detail.card.brand ? detail.card.brand === brand : undefined) })),
  ].map(({ values, ...trait }) => ({
    ...trait, successful: countTrait(values.slice(0, checkoutSampleSize)), failed: countTrait(values.slice(checkoutSampleSize)),
  }));
  const findings = traits.filter(trait => trait.successful.known >= 4 && trait.failed.known >= 4)
    .map(trait => ({ ...trait, gap: Math.abs(trait.successful.count / trait.successful.known - trait.failed.count / trait.failed.known) }))
    .filter(trait => trait.gap >= 0.4 - Number.EPSILON).sort((a, b) => b.gap - a.gap ||
      b.successful.known + b.failed.known - a.successful.known - a.failed.known)
    .filter((trait, index, ranked) => ranked.findIndex(other => other.area === trait.area) === index).slice(0, 2);

  const reasons = new Map<string, { label: string; count: number }>();
  for (const { failure } of details) {
    if (!failure) continue;
    const key = clean(failure.reason);
    const entry = reasons.get(key) ?? { label: failure.reason, count: 0 };
    entry.count++; reasons.set(key, entry);
  }
  return { details, traits, findings, reasons: [...reasons.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)) };
}
