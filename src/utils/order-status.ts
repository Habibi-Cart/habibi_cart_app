import type { OrderRecord, ParcelStatus } from '../types/orders';
import { isConfirmedCheckout, orderParcels } from './order-reporting';

export const parcelStatusLabels: Record<ParcelStatus, string> = {
  pre_transit: 'Awaiting pickup', shipped: 'Shipped', in_transit: 'In transit',
  out_for_delivery: 'Out for delivery', delivered: 'Delivered', exception: 'Delivery issue',
};
export const orderStatusLabels: Record<OrderRecord['status'], string> = {
  ordered: 'Ordered', shipped: 'Shipped', delivered: 'Delivered', canceled: 'Canceled',
  declined: 'Declined', pending_review: 'Review hold',
};

// Shipped remains the category; the badge describes the unfinished shipment stage.
export function orderStatusLabel(order: OrderRecord): string {
  if (order.status !== 'shipped') return orderStatusLabels[order.status];
  const parcels = orderParcels(order);
  if (parcels.some(parcel => parcel.status === 'exception')) return parcelStatusLabels.exception;
  const remaining = parcels.filter(parcel => parcel.status !== 'delivered');
  if (!remaining.length || remaining.some(parcel => !parcel.status)) return orderStatusLabels.shipped;
  const stages: ParcelStatus[] = ['pre_transit', 'shipped', 'in_transit', 'out_for_delivery'];
  const stage = stages.find(stage => remaining.some(parcel => parcel.status === stage));
  return stage ? parcelStatusLabels[stage] : orderStatusLabels.shipped;
}

// The state and provenance are separate: an email record is not necessarily an order confirmation.
export function orderSourceLabel(order: OrderRecord): string {
  const sources = order.sources ?? [];
  const eventPattern = order.status === 'canceled' ? /cancel/i : order.status === 'declined' ? /declin|fail/i : order.status === 'pending_review' ? /review|hold/i : undefined;
  const matching = eventPattern ? sources.filter(source => eventPattern.test(source.kind)) : sources;
  const email = matching.some(source => source.type !== 'discord');
  const discord = matching.some(source => source.type === 'discord');
  const actor = email && discord ? 'Email + Discord' : email ? 'Email' : discord ? 'Discord' : undefined;
  if (order.status === 'canceled') return actor ? `Cancellation reported via ${actor}` : 'Cancellation recorded';
  if (order.status === 'declined') return actor ? `Decline reported via ${actor}` : 'Decline recorded';
  if (order.status === 'pending_review') return actor ? `Review hold reported via ${actor}` : 'Review hold recorded';
  if (order.coverage === 'conflict') return 'Sources disagree';
  if (!isConfirmedCheckout(order)) return actor ? `Order reported via ${actor}` : 'Order confirmation not recorded';
  if (order.checkoutEvidence === 'manual') return 'Manually confirmed';
  if (order.coverage === 'matched') return 'Confirmed via Email + Discord';
  if (order.checkoutEvidence === 'discord' || order.coverage === 'discord_only') return 'Confirmed via Discord';
  if (order.checkoutEvidence === 'email' || order.coverage === 'email_only') return 'Confirmed via Email';
  return actor ? `Order reported via ${actor}` : 'Source not recorded';
}
