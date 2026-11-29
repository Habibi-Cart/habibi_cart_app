import type { OrderRecord } from '../types/orders';
import { cohortDate, isActiveConfirmedCheckout, uniqueOrders } from './order-reporting';
import { awaitingShipment } from './order-deliveries';

export type OrderFilter=OrderRecord['status']|'confirmed'|'all'|'awaiting';

// Outcome tabs report the date of that outcome, not the last scan or update.
// In particular, an old purchase canceled today belongs in today's Canceled tab.
export function orderActivityDate(order: OrderRecord): string | undefined {
  if (order.status === 'canceled') return order.canceledAt;
  if (order.status === 'declined') return order.declinedAt || cohortDate(order);
  return cohortDate(order);
}

export function orderActivityTime(order: OrderRecord): number {
  const day = orderActivityDate(order);
  const stamp = Date.parse(day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day + 'T12:00:00' : day ?? '');
  return Number.isFinite(stamp) ? stamp : 0;
}

// Resolve duplicate records before applying a report's saved order IDs.
// Otherwise a scoped link could resurrect an outdated confirmation.
export function canonicalOrderScope(orders: OrderRecord[], ids?: readonly string[]) {
  const canonical = uniqueOrders(orders);
  if (!ids) return canonical;
  const requested = new Set(ids);
  const keys = new Set(orders.filter(order => requested.has(order.id)).map(order => order.key || order.id));
  return canonical.filter(order => keys.has(order.key || order.id));
}

export function matchesOrderFilter(order:OrderRecord,filter:OrderFilter):boolean {
  if(filter==='awaiting')return awaitingShipment(order);
  if(filter==='confirmed')return isActiveConfirmedCheckout(order)||order.status==='pending_review';
  return filter==='all'||order.status===filter;
}
export function orderListCounts(orders:readonly OrderRecord[]){
  const counts={confirmed:0,canceled:0,declined:0,pending_review:0};
  for(const order of orders){
    if(isActiveConfirmedCheckout(order))counts.confirmed++;
    else if(order.status==='canceled'||order.status==='declined'||order.status==='pending_review')counts[order.status]++;
  }
  return counts;
}
