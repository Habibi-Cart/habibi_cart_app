import type { OrderParcel, OrderRecord } from '../types/orders';
import { deliveryDay, localDay, orderParcels, uniqueOrders } from './order-reporting';

export type DeliveryStage = 'in_transit' | 'out_for_delivery' | 'delivered';
type DeliveryDateSource = NonNullable<OrderParcel['deliveredDateSource']> | 'carrier_check' | 'manual_save';
type Delivery = { order: OrderRecord; parcel?: OrderParcel; stage: DeliveryStage; dateSource?: DeliveryDateSource };
type RecordedDelivery = { day: string; source: DeliveryDateSource };
type DayDeliveries = { parcels: Delivery[]; counts: Record<DeliveryStage, number> };

const activeShipmentOrders = new Set<OrderRecord['status']>(['ordered', 'shipped']);
function hasWaitingParcel(order: OrderRecord, parcels: OrderParcel[]) {
  return activeShipmentOrders.has(order.status) && order.manualDetails?.shippingStatus !== 'shipped' &&
    parcels.some(parcel => parcel.tracking.trim() && !parcel.status);
}
export function awaitingShipment(order: OrderRecord) {
  return hasWaitingParcel(order, orderParcels(order));
}

export function dateForDay(day: string) {
  return new Date(day + 'T12:00:00');
}

function savedDeliveryDay(parcel: OrderParcel, fallbackReference?: string) {
  const estimate = parcel.expectedDelivery?.trim();
  const reference = parcel.estimateAt || fallbackReference;
  const relative = estimate?.match(/^(?:arriving\s+)?(today|tomorrow)(?:\s+by\b.*)?$/i);
  if (relative && reference) {
    const date = reference.length === 10 ? dateForDay(reference) : new Date(reference);
    if (Number.isFinite(date.getTime())) {
      if (relative[1].toLowerCase() === 'tomorrow') date.setDate(date.getDate() + 1);
      return localDay(date);
    }
  }
  return deliveryDay(estimate, reference);
}

function shippingReference(order: OrderRecord) {
  return order.sources.reduce<string | undefined>((latest, source) => {
    const date = source.occurredAt || source.receivedAt;
    return source.kind === 'shipped' && date && (!latest || date > latest) ? date : latest;
  }, undefined);
}

function recordedDay(value: string | undefined, source: DeliveryDateSource): RecordedDelivery | undefined {
  const day = deliveryDay(value, undefined);
  if (!day) return;
  if (!value || !/[T ]\d{2}:\d{2}/.test(value)) return { day, source };
  const timestamp = new Date(value.includes(' ') && !value.includes('T') ? value.replace(' ', 'T') : value);
  if (Number.isFinite(timestamp.getTime())) return { day: localDay(timestamp), source };
  return { day, source };
}

function manualDeliveryDay(order: OrderRecord) {
  return recordedDay(order.manualDetails?.deliveredAt, 'manual') ||
    recordedDay(order.manualDetails?.updatedAt, 'manual_save');
}

function parcelDeliveryDay(order: OrderRecord, parcel: OrderParcel) {
  const saved = recordedDay(parcel.deliveredAt, parcel.deliveredDateSource ?? 'actual');
  if (saved) return saved;
  if (parcel.statusSource === 'carrier') return recordedDay(parcel.lastChecked, 'carrier_check');
  if (parcel.statusSource === 'manual') return manualDeliveryDay(order);
}

function reportedDeliveryDay(order: OrderRecord) {
  return recordedDay(order.deliveryReportedAt, 'email') ||
    (order.manualDetails?.shippingStatus === 'delivered' ? manualDeliveryDay(order) : undefined);
}

const deliveryDisplayDate = (day: string) => dateForDay(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function deliveredDisplay(recorded?: RecordedDelivery) {
  const label = recorded?.source === 'email' || recorded?.source === 'carrier_check' ? 'Delivery reported'
    : recorded?.source === 'manual_save' ? 'Marked delivered' : 'Delivered';
  return { label, value: recorded ? deliveryDisplayDate(recorded.day) : 'Date not recorded', day: recorded?.day };
}

// Use the same saved reference dates as the calendar. Relative/ambiguous
// estimates must not quietly become today's date or render as "Invalid Date".
export function parcelDeliveryDisplay(order: OrderRecord, parcel: OrderParcel) {
  if (order.status === 'canceled' || order.status === 'declined') return undefined;
  if (order.status === 'delivered' || parcel.status === 'delivered') {
    const recorded = parcelDeliveryDay(order, parcel) ?? (order.status === 'delivered' ? reportedDeliveryDay(order) : undefined);
    return deliveredDisplay(recorded);
  }
  const day = savedDeliveryDay(parcel, shippingReference(order));
  const estimate = parcel.expectedDelivery?.trim();
  return { label: 'Estimated delivery', value: day ? deliveryDisplayDate(day) : estimate?.slice(0, 100) || 'Not recorded', day };
}

export function orderDeliveryHint(order: OrderRecord) {
  if (order.status === 'canceled' || order.status === 'declined' || order.status === 'pending_review') return undefined;
  const parcels = orderParcels(order);
  if (order.status === 'delivered') {
    const recorded = parcels.length === 1 ? parcelDeliveryDisplay(order, parcels[0]) : undefined;
    const orderDate = deliveredDisplay(reportedDeliveryDay(order));
    return recorded?.day ? recorded.label + ' ' + recorded.value
      : orderDate.day ? orderDate.label + ' ' + orderDate.value : 'Delivered';
  }
  if (!parcels.length) return undefined;
  const unfinished = parcels.filter(parcel => parcel.status !== 'delivered');
  const estimates = unfinished.map(parcel => parcelDeliveryDisplay(order, parcel)).filter((display): display is NonNullable<typeof display> => !!display);
  const dated = estimates.filter(display => display.day).sort((a, b) => a.day!.localeCompare(b.day!));
  const estimate = dated[0] ?? estimates.find(display => display.value !== 'Not recorded');
  const summary = estimate?.day ? (parcels.length > 1 ? 'Next expected ' : 'Expected ') + estimate.value
    : estimate?.value ? 'Estimate: ' + estimate.value : undefined;
  return [summary, parcels.length > 1 ? parcels.length + ' packages' : undefined].filter(Boolean).join(' · ') || undefined;
}

export function deliveryCalendar(orders: OrderRecord[]) {
  const days = new Map<string, DayDeliveries>();
  const expectedByMonth = new Map<string, number>();
  const undated: Delivery[] = [];
  let awaiting = 0, deliveredOrders = 0;

  function addDelivery(day: string, entry: Delivery) {
    let bucket = days.get(day);
    if (!bucket) {
      bucket = { parcels: [], counts: { in_transit: 0, out_for_delivery: 0, delivered: 0 } };
      days.set(day, bucket);
    }
    bucket.parcels.push(entry);
    bucket.counts[entry.stage]++;
    if (entry.stage !== 'delivered') {
      const month = day.slice(0, 7);
      expectedByMonth.set(month, (expectedByMonth.get(month) ?? 0) + 1);
    }
  }
  for (const order of uniqueOrders(orders)) {
    if (!activeShipmentOrders.has(order.status) && order.status !== 'delivered') continue;
    const reference = shippingReference(order);
    const parcels = orderParcels(order).filter(parcel => parcel.tracking.trim());
    if (hasWaitingParcel(order, parcels)) awaiting++;
    const delivered = order.status === 'delivered';
    const orderDelivery = delivered ? reportedDeliveryDay(order) : undefined;
    if (delivered) deliveredOrders++;
    let hasDatedParcel = false;
    for (const parcel of parcels) {
      const status = parcel.status;
      if (status !== 'shipped' && status !== 'in_transit' && status !== 'out_for_delivery' && status !== 'delivered') continue;
      const stage = status === 'shipped' ? 'in_transit' : status;
      if (delivered && stage !== 'delivered') continue;
      if (stage === 'delivered') {
        const date = parcelDeliveryDay(order, parcel) ?? orderDelivery;
        if (date) {
          addDelivery(date.day, { order, parcel, stage, dateSource: date.source });
          hasDatedParcel = true;
        }
      } else {
        const day = savedDeliveryDay(parcel, reference);
        const entry = { order, parcel, stage };
        if (day) addDelivery(day, entry);
        else undated.push(entry);
      }
    }
    if (!hasDatedParcel && orderDelivery) {
      const parcel = parcels.length === 1 ? parcels[0] : undefined;
      addDelivery(orderDelivery.day, { order, parcel, stage: 'delivered', dateSource: orderDelivery.source });
    }
  }
  return { days, expectedByMonth, undated, awaiting, deliveredOrders };
}

export function deliveryMonth(day: string, offset = 0) {
  const date = dateForDay(day);
  return new Date(date.getFullYear(), date.getMonth() + offset, 1, 12);
}

export function monthDays(first: Date) {
  const year = first.getFullYear(), month = first.getMonth();
  const leading = first.getDay();
  const length = new Date(year, month + 1, 0, 12).getDate();
  return Array.from({ length: Math.ceil((leading + length) / 7) * 7 }, (_, index) =>
    new Date(year, month, index - leading + 1, 12));
}

export function shippingRecipient(order: OrderRecord, parcel?: OrderParcel) {
  const address = (parcel?.shippingAddress || order.shippingAddress || order.assignment?.shippingAddress)?.trim();
  const firstLine = address?.match(/^([^,\n]+)[,\n]/)?.[1].trim();
  // Some shipping notices put the recipient's name on the first line of the address.
  const addressName = firstLine && /^\p{L}[\p{L}.'’ -]+\s+\p{L}[\p{L}.'’-]*$/u.test(firstLine) &&
    !/\b(?:street|road|avenue|lane|drive|court|boulevard|parkway|highway|st|rd|ave|ln|dr|ct|blvd|pkwy|hwy|way|place|terrace)\.?$/i.test(firstLine)
    ? firstLine : undefined;
  const savedName = parcel?.recipientName || (!parcel?.shippingAddress || parcel.shippingAddress === order.shippingAddress ? order.recipientName : undefined);
  // An order-level assignment cannot establish the recipient of a parcel
  // explicitly addressed somewhere else.
  const assignedName = !parcel?.shippingAddress || parcel.shippingAddress === order.assignment?.shippingAddress ? order.assignment?.name : undefined;
  const name = savedName || addressName || assignedName;
  const street = name && firstLine?.toLowerCase() === name.toLowerCase()
    ? address!.slice(address!.indexOf(firstLine) + firstLine.length).replace(/^[,\s]+/, '') : address;
  return { name, address: street?.replace(/\s*\n\s*/g, ', ') };
}
