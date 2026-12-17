import type { OrderMoney, OrderRecord, OrderWorkspace } from '../types/orders';
export type DatePreset = 'all' | 'today' | 'yesterday' | 'day' | 'last7' | 'last14' | 'last30' | 'month' | 'custom';
export interface ReportRange { preset: DatePreset; from: string; to: string }
export const localDay = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
export function presetRange(preset: DatePreset, now = new Date()): ReportRange {
  const start = new Date(now), end = new Date(now);
  if (preset === 'yesterday') { start.setDate(start.getDate() - 1); end.setDate(end.getDate() - 1); }
  if (preset === 'last7') start.setDate(start.getDate() - 6);
  if (preset === 'last14') start.setDate(start.getDate() - 13);
  if (preset === 'last30') start.setDate(start.getDate() - 29);
  if (preset === 'month') start.setDate(1);
  return { preset, from: localDay(start), to: localDay(end) };
}
export function currentReportRange(range: ReportRange, now = new Date()): ReportRange {
  if (range.preset === 'all' || range.preset === 'day' || range.preset === 'custom') return range;
  const next = presetRange(range.preset, now);
  return next.from === range.from && next.to === range.to ? range : next;
}
const VALID_DATE_PRESETS = new Set<DatePreset>(['all', 'today', 'yesterday', 'day', 'last7', 'last14', 'last30', 'month', 'custom']);

export function parseSavedReportRange(raw: string | null | undefined, fallback: DatePreset = 'last30', now = new Date()): ReportRange {
  if (!raw) return presetRange(fallback, now);
  try {
    const parsed = JSON.parse(raw) as Partial<ReportRange> | null;
    if (!parsed || typeof parsed.preset !== 'string' || !VALID_DATE_PRESETS.has(parsed.preset as DatePreset)) {
      return presetRange(fallback, now);
    }
    const preset = parsed.preset as DatePreset;
    if (preset === 'day' || preset === 'custom') {
      const candidate: ReportRange = {
        preset,
        from: typeof parsed.from === 'string' ? parsed.from : '',
        to: typeof parsed.to === 'string' ? parsed.to : ''
      };
      return validRange(candidate) ? candidate : presetRange(fallback, now);
    }
    return presetRange(preset, now);
  } catch {
    return presetRange(fallback, now);
  }
}

export function readSavedReportRange(storageKey: string, fallback: DatePreset = 'last30', now = new Date()): ReportRange {
  try {
    return parseSavedReportRange(localStorage.getItem(storageKey), fallback, now);
  } catch {
    return presetRange(fallback, now);
  }
}

export function saveReportRange(storageKey: string, range: ReportRange): void {
  if (!validRange(range)) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify({ preset: range.preset, from: range.from, to: range.to }));
  } catch {
    // ignore storage errors
  }
}

export function validRange(range: ReportRange) {
  const validDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && localDay(new Date(`${s}T12:00:00`)) === s;
  return range.preset === 'all' || validDay(range.from) && validDay(range.to) && range.from <= range.to;
}
export function inRange(value: string | undefined, range: ReportRange) {
  return dateMatchesRange(value, range, validRange(range));
}
function dateMatchesRange(value: string | undefined, range: ReportRange, valid: boolean) {
  if (!value || !Number.isFinite(Date.parse(value)) || !valid) return false;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : localDay(new Date(value));
  return range.preset === 'all' || day >= range.from && day <= range.to;
}
/** Validate the bounds once for a report/filter pass rather than once per order and date. */
export function reportRangeMatcher(range: ReportRange) {
  const valid = validRange(range);
  return (value: string | undefined) => dateMatchesRange(value, range, valid);
}
export const cohortDate = (o: OrderRecord) => o.checkoutAt || o.orderedAt || o.firstSeenAt || o.sources.map(s => s.receivedAt).filter((s): s is string => !!s).sort()[0];
export function uniqueOrders(orders: OrderRecord[]) {
  const map = new Map<string, OrderRecord>();
  for (const order of orders) { const key = order.key || order.id, old = map.get(key); if (!old || (order.updatedAt ?? '') >= (old.updatedAt ?? '')) map.set(key, order); }
  return [...map.values()];
}
export function usableAmount(o: OrderRecord): OrderMoney | undefined {
  if (!o.manualDetails?.amount && o.issues.some(i => /conflicting order totals|different order totals|currency is not explicit|not reconcile/i.test(i))) return undefined;
  const amount = o.manualDetails?.amount ?? o.amount;
  return amount && Number.isSafeInteger(amount.cents) && amount.cents >= 0 && /^[A-Z]{3}$/.test(amount.currency ?? '') ? amount : undefined;
}
export function sumMoney(values: (OrderMoney | undefined)[]) {
  const totals: Record<string, number> = {};
  for (const m of values) if (m?.currency && Number.isSafeInteger(m.cents) && m.cents >= 0) totals[m.currency] = (totals[m.currency] ?? 0) + m.cents;
  return Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)).map(([currency, cents]) => ({ currency, cents }));
}
export function orderCategory(o: OrderRecord) {
  if (!o.products.length) return 'Unclassified';
  const categories = new Set(o.products.map(p => /pok[eé]mon/i.test(p.name) ? 'Pokémon' : /trading card|\btcg\b/i.test(p.name) ? 'Other trading cards' : 'Other / unclassified'));
  return categories.size === 1 ? [...categories][0] : 'Mixed products';
}
export function checkout(o: OrderRecord) {
  return o.checkoutOutcome ?? (o.orderedAt ? 'succeeded' : o.attempt || o.status === 'declined' ? 'declined' : o.status === 'pending_review' ? 'pending_review' : 'unknown');
}
export function isConfirmedCheckout(order: OrderRecord) {
  return !order.attempt && order.status !== 'pending_review' && checkout(order) === 'succeeded';
}
export function isActiveConfirmedCheckout(order: OrderRecord) {
  return ['ordered','shipped','delivered'].includes(order.status) && isConfirmedCheckout(order);
}
export function reportSummary(orders: OrderRecord[], range: ReportRange) {
  const matchesRange = reportRangeMatcher(range);
  const all = uniqueOrders(orders), cohort = all.filter(o => matchesRange(cohortDate(o)));
  const placed = cohort.filter(isConfirmedCheckout);
  const canceled = all.filter(o => matchesRange(o.canceledAt));
  const canceledIds = new Set(canceled.map(o => o.id));
  const declines = all.filter(o => !canceledIds.has(o.id) && o.status !== 'canceled' && matchesRange(o.declinedAt || (checkout(o) === 'declined' ? cohortDate(o) : undefined)));
  const refunds = all.filter(o => matchesRange(o.refundedAt) && o.refund && !o.issues.some(i => /multiple refund/i.test(i)));
  const activePlaced = placed.filter(o => !['canceled', 'declined'].includes(o.status));
  return { all, cohort, placed, canceled, declines, refunds,
    totals: sumMoney(placed.map(usableAmount)),
    canceledAmounts: sumMoney(placed.filter(o => o.status === 'canceled').map(usableAmount)),
    refundAmounts: sumMoney(refunds.map(o => o.refund)),
    missingAmounts: placed.filter(o => !usableAmount(o)).length,
    manualAmounts: placed.filter(o => !!o.manualDetails?.amount).length,
    pending: cohort.filter(o => o.status === 'pending_review' || checkout(o) === 'pending_review'),
    conflicts: cohort.filter(o => o.reviewPriority === 'conflict'),
    missing: cohort.filter(o => o.reviewPriority === 'missing'),
    activePlaced,
    stickRate: placed.length ? activePlaced.length / placed.length : undefined,
    emailPlaced: placed.filter(o => o.checkoutEvidence === 'email')
  };
}
export type FinanceDimension = 'card' | 'person' | 'retailer' | 'category';
export function stickRateTrend(orders: OrderRecord[], range: ReportRange) {
  return stickRateTrendForPlaced(reportSummary(orders, range).placed);
}
function stickRateTrendForPlaced(placedOrders: OrderRecord[]) {
  const days = new Map<string, { placed: number; kept: number }>();
  for (const order of placedOrders) {
    const date = cohortDate(order)!;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDay(new Date(date));
    const entry = days.get(day) ?? { placed: 0, kept: 0 };
    entry.placed++;
    if (!['canceled', 'declined'].includes(order.status)) entry.kept++;
    days.set(day, entry);
  }
  let placed = 0, kept = 0;
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => {
    placed += count.placed; kept += count.kept;
    return { day, placed, kept, rate: kept / placed };
  });
}
export function dashboardProgress(orders: OrderRecord[], range: ReportRange) {
  return dashboardProgressForPlaced(reportSummary(orders, range).placed);
}
function dashboardProgressForPlaced(placed: OrderRecord[]) {
  const definitions = [{ id: 'confirmed', label: 'Awaiting shipment', status: 'ordered' }, { id: 'shipped', label: 'Shipped', status: 'shipped' },
    { id: 'delivered', label: 'Delivered', status: 'delivered' }, { id: 'canceled', label: 'Canceled', status: 'canceled' }, { id: 'other', label: 'Other outcomes', status: 'other' }];
  const known = new Set(['ordered', 'shipped', 'delivered', 'canceled']);
  return { total: placed.length, segments: definitions.map(d => ({ id: d.id, label: d.label, count: placed.filter(o => d.status === 'other' ? !known.has(o.status) : o.status === d.status).length })) };
}
export function scanSummary(workspace: OrderWorkspace) {
  let scanned = 0, failed = 0, incomplete = 0;
  let lastScan: number | undefined;
  for (const source of workspace.scanCoverage ?? []) {
    const timestamp = Date.parse(source.lastScan ?? '');
    if (Number.isFinite(timestamp) && (lastScan === undefined || timestamp > lastScan)) lastScan = timestamp;
    if (source.error || !source.connected) failed++;
    else if (source.more || !Number.isFinite(timestamp)) incomplete++;
    else scanned++;
  }
  return { scanned, failed, incomplete, lastScan };
}
export function orderParcels(order: OrderRecord) {
  const manual = order.manualDetails?.packages ?? [];
  return [
    ...manual.map(parcel => {
      const current = order.packages.find(p => p.tracking === parcel.tracking);
      const manuallyDeliveredAt = parcel.deliveredAt ?? order.manualDetails?.deliveredAt;
      return { ...current, ...parcel, status: parcel.status ?? current?.status,
        statusSource: parcel.status ? 'manual' as const : current?.statusSource,
        ...(order.manualDetails?.shippingStatus === 'delivered' && { status: 'delivered' as const, statusSource: 'manual' as const }),
        deliveredAt: current?.deliveredAt ?? manuallyDeliveredAt,
        deliveredDateSource: current?.deliveredAt ? current.deliveredDateSource : manuallyDeliveredAt ? 'manual' as const : undefined,
        expectedDelivery: parcel.expectedDelivery || current?.expectedDelivery,
        estimateAt: parcel.expectedDelivery ? parcel.estimateAt ?? order.manualDetails?.updatedAt : current?.estimateAt,
        manual: true };
    }),
    ...order.packages.filter(parcel => !manual.some(edit => edit.tracking === parcel.tracking))
      .map(parcel => ({ ...parcel, manual: false })),
  ];
}
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function deliveryDay(value: string | undefined, reference: string | undefined) {
  const text = value?.trim().replace(/^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?),?\s+/i, '');
  if (!text) return;
  // ISO timestamp with explicit time + timezone offset/Z -> convert accurately to local calendar day.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const ts = Date.parse(text.replace(' ', 'T'));
    if (Number.isFinite(ts)) return localDay(new Date(ts));
  }
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}.*)?$/);
  const numeric = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  const named = text.match(/^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i);
  const month = iso ? Number(iso[2]) - 1 : numeric ? Number(numeric[1]) - 1 : months.indexOf(named?.[1].slice(0, 3).toLowerCase() ?? '');
  const day = Number(iso?.[3] ?? numeric?.[2] ?? named?.[2]);
  const year = iso?.[1] ?? numeric?.[3] ?? named?.[3];
  const refTrimmed = reference?.trim() ?? '';
  const anchor = new Date(/^\d{4}-\d{2}-\d{2}$/.test(refTrimmed) ? refTrimmed + 'T12:00:00' : refTrimmed);
  if (month < 0 || month > 11 || !Number.isInteger(day) || (!year && !Number.isFinite(anchor.getTime()))) return;
  // Handle year-boundary rollover cleanly for yearless dates (Nov/Dec -> Jan/Feb = +1 year; Jan -> Nov/Dec = -1 year).
  const monthDiff = year ? 0 : month - anchor.getMonth();
  const yearAdjust = monthDiff <= -6 ? 1 : monthDiff >= 7 ? -1 : 0;
  const fullYear = year ? Number(year) : anchor.getFullYear() + yearAdjust;
  const date = new Date(fullYear, month, day, 12);
  if (date.getMonth() === month && date.getDate() === day) return localDay(date);
}
function deliveredLocalDay(value?: string) {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) return localDay(new Date(ts));
  return deliveryDay(trimmed, undefined);
}

export function upcomingDeliveries(orders: OrderRecord[], now = new Date()) {
  const today = localDay(now);
  type Delivery = { order: OrderRecord; tracking: string; carrier?: string };
  const rows: (Delivery & { day: string })[] = [];
  const estimates: (Delivery & { estimate: string })[] = [];
  const deliveredToday: (Delivery & { day: string; deliveredToday: true })[] = [];
  let missing = 0, past = 0;
  for (const order of uniqueOrders(orders)) {
    if (order.status === 'canceled' || order.status === 'declined' || order.status === 'pending_review') continue;
    const parcels = orderParcels(order);
    const deliveredEmailDay = deliveredLocalDay(
      order.deliveryReportedAt ||
      order.sources.filter(source => source.kind === 'delivered').map(source => source.occurredAt || source.receivedAt || '').sort().at(-1)
    );
    const manualDeliveredDay = order.manualDetails?.shippingStatus === 'delivered'
      ? deliveredLocalDay(order.manualDetails?.deliveredAt || order.manualDetails?.updatedAt)
      : undefined;
    const orderDeliveredDay = deliveredEmailDay || manualDeliveredDay;

    if (order.status === 'delivered') {
      let matchedParcel = false;
      for (const parcel of parcels) {
        const pDay = deliveredLocalDay(parcel.deliveredAt) || orderDeliveredDay;
        if (pDay === today) {
          deliveredToday.push({ order, tracking: parcel.tracking, carrier: parcel.carrier, day: today, deliveredToday: true });
          matchedParcel = true;
        }
      }
      if (!matchedParcel && orderDeliveredDay === today) {
        const first = parcels[0];
        deliveredToday.push({ order, tracking: first?.tracking ?? '', carrier: first?.carrier, day: today, deliveredToday: true });
      }
      continue;
    }

    if (order.status !== 'ordered' && order.status !== 'shipped') continue;
    if (!parcels.length && order.status === 'shipped') missing++;
    const latestShipping = order.sources.filter(source => source.kind === 'shipped').map(source => source.receivedAt ?? '').sort().at(-1);
    for (const parcel of parcels) {
      const reference = parcel.manual ? order.manualDetails?.updatedAt : latestShipping || order.updatedAt || cohortDate(order);
      if (parcel.status === 'delivered') {
        const pDay = deliveredLocalDay(parcel.deliveredAt) ||
          (parcel.statusSource === 'manual' ? manualDeliveredDay : undefined) ||
          orderDeliveredDay;
        if (pDay === today) {
          deliveredToday.push({ order, tracking: parcel.tracking, carrier: parcel.carrier, day: today, deliveredToday: true });
        }
        continue;
      }
      const estimate = parcel.expectedDelivery?.trim();
      const day = deliveryDay(estimate, reference);
      const entry = { order, tracking: parcel.tracking, carrier: parcel.carrier };
      if (!day && estimate) estimates.push({ ...entry, estimate });
      else if (!day) missing++;
      else if (day < today) past++;
      else rows.push({ ...entry, day });
    }
  }
  rows.sort((a, b) => a.day.localeCompare(b.day) || a.order.retailer.localeCompare(b.order.retailer));
  estimates.sort((a, b) => (b.order.updatedAt ?? '').localeCompare(a.order.updatedAt ?? ''));
  deliveredToday.sort((a, b) => (b.order.deliveryReportedAt ?? b.order.updatedAt ?? '').localeCompare(a.order.deliveryReportedAt ?? a.order.updatedAt ?? ''));
  return { rows, estimates, deliveredToday, missing, past };
}
const PRODUCT_STOPWORDS = new Set(['a', 'an', 'and', 'for', 'of', 'the', 'with']);
export function comparableProductName(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/trading card game/g, 'tcg')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function productTokens(value: string) {
  return new Set(
    comparableProductName(value)
      .split(' ')
      .filter(token => token && !PRODUCT_STOPWORDS.has(token))
  );
}
function sameTokenSet(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false;
  for (const token of a) if (!b.has(token)) return false;
  return true;
}
export function sameRetailerProduct(a: { name: string; sku?: string }, b: { name: string; sku?: string }) {
  const skuA = (a.sku ?? '').trim().toLowerCase();
  const skuB = (b.sku ?? '').trim().toLowerCase();
  if (skuA && skuB) return skuA === skuB;
  const compA = comparableProductName(a.name);
  const compB = comparableProductName(b.name);
  if (!compA || !compB) return false;
  if (compA === compB) return true;
  const fullA = productTokens(a.name);
  const fullB = productTokens(b.name);
  if (fullA.size >= 3 && sameTokenSet(fullA, fullB)) return true;
  const baseA = productTokens(a.name.replace(/\([^)]*\)/g, ' '));
  const baseB = productTokens(b.name.replace(/\([^)]*\)/g, ' '));
  if (fullA.size >= 4 && sameTokenSet(fullA, baseB)) return true;
  if (fullB.size >= 4 && sameTokenSet(fullB, baseA)) return true;
  return false;
}
export function dashboardProducts(orders: OrderRecord[], range: ReportRange) {
  return dashboardProductsForActive(reportSummary(orders, range).activePlaced);
}
function dashboardProductsForActive(active: OrderRecord[]) {
  type ProductGroup = { key: string; retailerKey: string; comparableName: string; name: string; retailer: string; sku?: string; photo?: string; quantity: number; unknownLines: number; partialOrders: Set<string>; orderIds: Set<string> };
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const groups = new Map<string, ProductGroup>();
  for (const order of active) for (const product of order.products) {
    const name = product.name.trim();
    if (!name) continue;
    const retailerKey = normalize(order.retailer);
    const comparableName = comparableProductName(name) || normalize(name);
    const key = JSON.stringify([retailerKey, product.sku ? `sku:${normalize(product.sku)}` : `name:${comparableName}`]);
    const row = groups.get(key) ?? { key, retailerKey, comparableName, name, retailer: order.retailer, sku: product.sku, photo: product.photo, quantity: 0, unknownLines: 0, partialOrders: new Set<string>(), orderIds: new Set<string>() };
    if (/[^\x00-\x7f]/.test(name) && !/[^\x00-\x7f]/.test(row.name)) row.name = name;
    row.photo ||= product.photo;
    const ambiguous = order.issues.some(i => /different product quantities|conflicting purchased product quantities|ambiguous.*product/i.test(i));
    if (!ambiguous && Number.isSafeInteger(product.quantity) && product.quantity! > 0) row.quantity += product.quantity!;
    else row.unknownLines++;
    if (order.partial) row.partialOrders.add(order.id);
    row.orderIds.add(order.id); groups.set(key, row);
  }
  const mergeRowInto = (target: ProductGroup, row: ProductGroup, key: string) => {
    if (target.comparableName === row.comparableName && /[^\x00-\x7f]/.test(row.name) && !/[^\x00-\x7f]/.test(target.name)) {
      target.name = row.name;
    }
    target.photo ||= row.photo;
    target.quantity += row.quantity;
    target.unknownLines += row.unknownLines;
    for (const id of row.partialOrders) target.partialOrders.add(id);
    for (const id of row.orderIds) target.orderIds.add(id);
    groups.delete(key);
  };
  const skuRows = [...groups.values()].filter(row => !!row.sku);
  for (const [key, row] of [...groups.entries()]) {
    if (row.sku) continue;
    const matches = skuRows.filter(candidate => candidate.retailerKey === row.retailerKey && sameRetailerProduct(candidate, row));
    if (matches.length !== 1) continue;
    mergeRowInto(matches[0], row, key);
  }
  for (const [key, row] of [...groups.entries()]) {
    if (row.sku || !groups.has(key)) continue;
    const matches = [...groups.values()].filter(candidate =>
      candidate.key !== key && !candidate.sku && candidate.retailerKey === row.retailerKey && sameRetailerProduct(candidate, row)
    );
    if (matches.length !== 1) continue;
    const target = matches[0];
    // Prefer the shorter canonical base title when merging two SKU-less variants, or higher quantity on tie.
    if (row.quantity > target.quantity || (row.quantity === target.quantity && row.name.length < target.name.length)) {
      mergeRowInto(row, target, target.key);
    } else {
      mergeRowInto(target, row, key);
    }
  }
  return { activeOrders: active.length, missingProducts: active.filter(o => !o.products.some(p => p.name.trim())).length,
    rows: [...groups.values()].map(({ retailerKey: _rk, comparableName: _cn, ...r }) => ({ ...r, partialOrders: r.partialOrders.size, orderIds: [...r.orderIds] }))
      .sort((a, b) => b.quantity - a.quantity || b.orderIds.length - a.orderIds.length || a.retailer.localeCompare(b.retailer) || a.name.localeCompare(b.name)) };
}
export function financeGroup(o: OrderRecord, dimension: FinanceDimension): { key: string; label: string } {
  const a = o.assignment;
  if (dimension === 'retailer') return { key: o.retailer.toLowerCase(), label: o.retailer };
  if (dimension === 'category') return { key: orderCategory(o), label: orderCategory(o) };
  if (dimension === 'card') {
    const label = `${a?.cardNickname || 'Card reference'}${a?.cardLast4 ? ` · •••• ${a.cardLast4}` : ''}`;
    return a?.cardId ? { key: `card:${a.cardId}`, label } : a?.cardLast4 || a?.cardNickname
      ? { key: `ref:${a.profileGroupId}:${a.cardNickname}:${a.cardLast4}`, label: `${label} · unlinked reference` }
      : { key: 'unassigned', label: 'Unassigned card' };
  }
  return a?.profileId ? { key: `profile:${a.profileId}`, label: `${a.profileName || a.name || 'Profile'} · ${a.profileGroupName || a.email || 'Group not recorded'}` }
    : o.purchaser || o.recipientName ? { key: `person:${o.purchaser || o.recipientName}:${o.originalRecipient}`, label: `${o.purchaser || o.recipientName} · ${o.originalRecipient || 'Email unknown'}` }
    : a?.name ? { key: `manual:${a.name}:${a.email}`, label: `${a.name} · ${a.email || 'Manual assignment'}` } : { key: 'unassigned', label: 'Unassigned person' };
}
export function financeRows(orders: OrderRecord[], range: ReportRange, dimension: FinanceDimension) {
  const placed = reportSummary(orders, range).placed;
  const groups = new Map<string, { key: string; label: string; orders: OrderRecord[] }>();
  for (const o of placed) { const g = financeGroup(o, dimension), row = groups.get(g.key) ?? { ...g, orders: [] }; row.orders.push(o); groups.set(g.key, row); }
  return [...groups.values()].map(g => ({ ...g, totals: sumMoney(g.orders.map(usableAmount)), canceledAmounts: sumMoney(g.orders.filter(o => o.status === 'canceled').map(usableAmount)), missing: g.orders.filter(o => !usableAmount(o)).length })).sort((a, b) => b.orders.length - a.orders.length || a.label.localeCompare(b.label));
}

/** Dashboard cards share one checkout cohort and total calculation. */
export function dashboardReport(orders: OrderRecord[], range: ReportRange) {
  const summary = reportSummary(orders, range);
  return { summary, products: dashboardProductsForActive(summary.activePlaced), progress: dashboardProgressForPlaced(summary.placed), trend: stickRateTrendForPlaced(summary.placed) };
}
