import { US_STATES } from '../data/regions';
import type { CardReference } from '../types';
import type { OrderRecord } from '../types/orders';
import { orderCardBrand } from './order-assignments';
import { checkout, cohortDate, uniqueOrders } from './order-reporting';
import { parseUsAddress } from './uspsAddressParser';

export const checkoutSampleSize = 5;
export type CheckoutSide = 'successful' | 'failed';
export type FailureScope = 'all' | 'declined' | 'canceled';
export type ConfidenceLevel = 'high' | 'moderate' | 'low';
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
  const pools = {
    successful: [] as OrderRecord[],
    failed: [] as OrderRecord[],
    declined: [] as OrderRecord[],
    canceled: [] as OrderRecord[],
    unresolved: 0
  };
  for (const order of sorted) {
    const group = outcome(order);
    if (group === 'unresolved') pools.unresolved++;
    else if (group === 'successful') pools.successful.push(order);
    else {
      pools.failed.push(order);
      if (group === 'declined') pools.declined.push(order);
      else pools.canceled.push(order);
    }
  }
  return pools;
}

export function randomCheckouts(orders: readonly OrderRecord[], random = Math.random, count = checkoutSampleSize) {
  const target = Math.min(Math.max(1, count), orders.length);
  if (!orders.length) return [];
  const candidates = [...orders];
  for (let index = 0; index < target; index++) {
    const pick = index + Math.floor(random() * (candidates.length - index));
    [candidates[index], candidates[pick]] = [candidates[pick], candidates[index]];
  }
  return candidates.slice(0, target);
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

function countTrait(values: (boolean | undefined)[]) {
  return { count: values.filter(value => value === true).length, known: values.filter(value => value !== undefined).length };
}

const logFactCache = [0, 0];
function logFactorial(n: number): number {
  for (let i = logFactCache.length; i <= n; i++) {
    logFactCache[i] = logFactCache[i - 1] + Math.log(i);
  }
  return logFactCache[n];
}

function hypergeometricP(a: number, b: number, c: number, d: number): number {
  const n = a + b + c + d;
  return Math.exp(
    logFactorial(a + b) + logFactorial(c + d) + logFactorial(a + c) + logFactorial(b + d)
    - logFactorial(n) - logFactorial(a) - logFactorial(b) - logFactorial(c) - logFactorial(d)
  );
}

/** Exact two-sided Fisher's exact p-value for a 2x2 contingency table [[sTrue, sFalse], [fTrue, fFalse]]. */
export function fisherExactP(sTrue: number, sFalse: number, fTrue: number, fFalse: number): number {
  const row1 = sTrue + sFalse;
  const row2 = fTrue + fFalse;
  const col1 = sTrue + fTrue;
  const total = row1 + row2;
  if (row1 === 0 || row2 === 0 || col1 === 0 || col1 === total) return 1;
  const observed = hypergeometricP(sTrue, sFalse, fTrue, fFalse);
  const minA = Math.max(0, col1 - row2);
  const maxA = Math.min(row1, col1);
  let p = 0;
  for (let a = minA; a <= maxA; a++) {
    const b = row1 - a;
    const c = col1 - a;
    const d = row2 - c;
    const prob = hypergeometricP(a, b, c, d);
    if (prob <= observed + 1e-12) p += prob;
  }
  return Math.min(1, Math.max(0, p));
}

function confidenceOf(pValue: number, sKnown: number, fKnown: number): { level: ConfidenceLevel; label: string } {
  const total = sKnown + fKnown;
  if (pValue < 0.05 && sKnown >= 3 && fKnown >= 3) {
    return { level: 'high', label: `Significant (p=${pValue < 0.001 ? '<0.001' : pValue.toFixed(3)})` };
  }
  if (pValue < 0.15 && total >= 6) {
    return { level: 'moderate', label: `Moderate signal (p=${pValue.toFixed(2)}, n=${total})` };
  }
  return { level: 'low', label: `Small sample (p=${pValue.toFixed(2)}, n=${total})` };
}

function cardIdentityKey(card: ReturnType<typeof cardDetails>, last4ById: Map<string, Set<string>>) {
  if (!card.id) return undefined;
  const known = last4ById.get(card.id);
  if (!card.last4 && known && known.size > 1) return undefined;
  return JSON.stringify([card.id, card.last4 ?? known?.values().next().value]);
}

function buildDirectionalReview(
  id: string,
  higherInFailed: boolean,
  brandName?: string
): string {
  switch (id) {
    case 'match':
      return higherInFailed
        ? 'Failed checkouts had matching shipping/billing more often — check whether reused matching addresses or strict AVS pairs are getting flagged.'
        : 'Successful checkouts had matching shipping/billing more often — review mismatched shipping and billing details on failed profiles.';
    case 'unit':
      return higherInFailed
        ? 'Failed checkouts included shipping unit identifiers more often — test cleaner Line 2 unit tokens or omit unnecessary units on houses.'
        : 'Successful checkouts included shipping unit identifiers more often — check whether bare street addresses without unit variation are colliding.';
    case 'house':
      return higherInFailed
        ? 'Profiles marked house failed more often — review your house-profile address formatting and jigging variation.'
        : 'Profiles marked house succeeded more often — check apartment profiles and unit formatting on failed checkouts.';
    case 'rep_ship':
      return higherInFailed
        ? 'Repeated shipping addresses appeared more often in failed checkouts — spread checkouts across distinct addresses or stronger address variations.'
        : 'Repeated shipping addresses appeared more often in successful checkouts — address reuse does not look like the main failure driver in this sample.';
    case 'rep_bill':
      return higherInFailed
        ? 'Repeated billing addresses appeared more often in failed checkouts — check whether billing-address limits are triggering declines or cancels.'
        : 'Repeated billing addresses appeared more often in successful checkouts — billing address reuse is not elevated among failures here.';
    case 'rep_profile':
      return higherInFailed
        ? 'Reused profiles appeared more often in failed checkouts — avoid submitting the same profile multiple times per drop.'
        : 'Reused profiles appeared more often in successful checkouts — profile reuse is not elevated among failures here.';
    case 'rep_card':
      return higherInFailed
        ? 'Shared card references appeared more often in failed checkouts — rotate cards or check issuer velocity/merchant limits.'
        : 'Shared card references appeared more often in successful checkouts — card reuse is not elevated among failures here.';
    default:
      return higherInFailed
        ? `${brandName || 'This'} card references failed more often — check issuer declines, AVS rules, or card limits for ${brandName || 'these cards'}.`
        : `${brandName || 'This'} card references succeeded more often — compare issuer approval behavior against the other card brands used in failures.`;
  }
}

export function compareCheckouts(
  successful: OrderRecord[],
  failed: OrderRecord[],
  cards: readonly VaultCard[] = [],
  options?: { cohortPool?: readonly OrderRecord[] }
) {
  const orders = [...successful, ...failed];
  if (!successful.length || !failed.length ||
    new Set(orders.map(order => order.id)).size !== orders.length || uniqueOrders(orders).length !== orders.length ||
    successful.some(order => outcome(order) !== 'successful') || failed.some(order => !checkoutFailure(order))) return;

  const vault = new Map(cards.map(card => [card.id, card]));
  const details = orders.map(order => {
    const shipping = addressEvidence(checkoutShipping(order));
    const billing = addressEvidence(order.assignment?.billingAddress);
    return { order, shipping, billing, match: addressesMatch(shipping, billing), card: cardDetails(order, vault), failure: checkoutFailure(order) };
  });

  // Compute repetition counts across the full filtered cohort when provided (otherwise across the compared orders).
  const poolOrders = options?.cohortPool?.length ? uniqueOrders([...options.cohortPool, ...orders]) : orders;
  const poolDetails = poolOrders.map(order => ({
    order,
    shipping: addressEvidence(checkoutShipping(order)),
    billing: addressEvidence(order.assignment?.billingAddress),
    card: cardDetails(order, vault)
  }));

  const last4ById = new Map<string, Set<string>>();
  for (const { card } of poolDetails) {
    if (!card.id || !card.last4) continue;
    const last4 = last4ById.get(card.id) ?? new Set<string>();
    last4.add(card.last4);
    last4ById.set(card.id, last4);
  }

  const countInPool = (keys: (string | undefined)[]) => {
    const counts = new Map<string, number>();
    for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  };
  const shipCounts = countInPool(poolDetails.map(d => d.shipping?.key));
  const billCounts = countInPool(poolDetails.map(d => d.billing?.key));
  const profileCounts = countInPool(poolDetails.map(d => d.order.assignment?.profileId));
  const cardCounts = countInPool(poolDetails.map(d => cardIdentityKey(d.card, last4ById)));

  const isRepeated = (key: string | undefined, counts: Map<string, number>) =>
    key ? (counts.get(key) ?? 0) > 1 : undefined;

  const brands = [...new Set(details.flatMap(({ card }) => card.brand ? [card.brand] : []))].sort();
  const split = successful.length;

  const rawTraits: { id: string; brandName?: string; label: string; area: string; values: (boolean | undefined)[] }[] = [
    { id: 'match', label: 'Shipping and billing match', area: 'addresses', values: details.map(detail => detail.match) },
    { id: 'unit', label: 'Shipping unit present', area: 'addresses', values: details.map(detail => detail.shipping?.unitPresent) },
    { id: 'house', label: 'Profile marked house', area: 'profiles', values: details.map(({ order }) => {
      const type = order.assignment?.shippingAddressType;
      return type === 'house' ? true : type === 'apartment' ? false : undefined;
    }) },
    { id: 'rep_ship', label: 'Repeated shipping address', area: 'addresses', values: details.map(detail => isRepeated(detail.shipping?.key, shipCounts)) },
    { id: 'rep_bill', label: 'Repeated billing address', area: 'addresses', values: details.map(detail => isRepeated(detail.billing?.key, billCounts)) },
    { id: 'rep_profile', label: 'Repeated profile', area: 'profiles', values: details.map(({ order }) => isRepeated(order.assignment?.profileId, profileCounts)) },
    { id: 'rep_card', label: 'Repeated card reference', area: 'cards', values: details.map(detail => isRepeated(cardIdentityKey(detail.card, last4ById), cardCounts)) },
    ...brands.map(brand => ({
      id: `brand:${brand}`,
      brandName: brand,
      label: brand + ' card reference',
      area: 'cards',
      values: details.map(detail => detail.card.brand ? detail.card.brand === brand : undefined)
    })),
  ];

  const traits = rawTraits.map(({ id, brandName, values, ...trait }) => {
    const s = countTrait(values.slice(0, split));
    const f = countTrait(values.slice(split));
    const sRate = s.known ? s.count / s.known : 0;
    const fRate = f.known ? f.count / f.known : 0;
    const delta = fRate - sRate;
    const gap = s.known && f.known ? Math.abs(delta) : 0;
    const pValue = fisherExactP(s.count, s.known - s.count, f.count, f.known - f.count);
    const confidence = confidenceOf(pValue, s.known, f.known);
    const higherInFailed = delta >= 0;
    return {
      ...trait,
      successful: s,
      failed: f,
      gap,
      delta,
      pValue,
      confidence,
      direction: higherInFailed ? 'higher_in_failed' as const : 'higher_in_successful' as const,
      review: buildDirectionalReview(id, higherInFailed, brandName)
    };
  });

  const findings = traits
    .filter(trait => trait.successful.known >= 1 && trait.failed.known >= 1 && (trait.gap >= 0.3 - Number.EPSILON || trait.pValue < 0.05))
    .sort((a, b) => {
      // Rank high-confidence significant signals first, then largest rate gap, then largest known sample.
      const sigDiff = Number(b.confidence.level === 'high') - Number(a.confidence.level === 'high');
      if (sigDiff !== 0) return sigDiff;
      return b.gap - a.gap || a.pValue - b.pValue || (b.successful.known + b.failed.known) - (a.successful.known + a.failed.known);
    })
    .filter((trait, index, ranked) => ranked.findIndex(other => other.area === trait.area) === index)
    .slice(0, 3);

  const reasons = new Map<string, { label: string; count: number; kind: 'canceled' | 'declined' }>();
  for (const { failure } of details) {
    if (!failure) continue;
    const key = failure.kind + ':' + clean(failure.reason);
    const entry = reasons.get(key) ?? { label: failure.reason, count: 0, kind: failure.kind };
    entry.count++;
    reasons.set(key, entry);
  }

  return {
    details,
    traits,
    findings,
    sampleSize: {
      successful: successful.length,
      failed: failed.length,
      total: orders.length,
      cohortSize: poolOrders.length
    },
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  };
}
