import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OrderRecord } from '../src/types/orders';
import { canonicalOrderScope, matchesOrderFilter, orderActivityDate, orderActivityTime, orderListCounts } from '../src/utils/order-list-filter';
import { isConfirmedCheckout, reportRangeMatcher, reportSummary, uniqueOrders } from '../src/utils/order-reporting';

const fixture=(id:string,status:OrderRecord['status'],extra:Partial<OrderRecord>={}):OrderRecord=>({id,key:id,retailer:'Example',orderNumber:id,checkoutOutcome:'succeeded',status,partial:false,products:[],packages:[],issues:[],sources:[],needsReview:false,fingerprint:id,updatedAt:'2026-11-27T12:00:00Z',...extra});

test('Confirmed lists only active successful orders and the separately counted review holds',()=>{
  const ordered=fixture('a','ordered'),shipped=fixture('b','shipped'),delivered=fixture('c','delivered'),canceled=fixture('d','canceled'),declined=fixture('e','declined'),held=fixture('f','pending_review'),unconfirmed=fixture('g','ordered',{checkoutOutcome:'unknown'});
  const rows=[ordered,shipped,delivered,canceled,declined,held,unconfirmed];
  assert.deepEqual(rows.filter(o=>matchesOrderFilter(o,'confirmed')).map(o=>o.id),['a','b','c','f']);
  assert.deepEqual(rows.filter(o=>matchesOrderFilter(o,'canceled')).map(o=>o.id),['d']);
  assert.deepEqual(rows.filter(o=>matchesOrderFilter(o,'declined')).map(o=>o.id),['e']);
  assert.deepEqual(orderListCounts(rows),{confirmed:3,canceled:1,declined:1,pending_review:1});
  assert.equal(isConfirmedCheckout(canceled),true,'historical checkout reporting retains the original successful checkout');
});
test('a newer canceled record supersedes an earlier confirmation with the same order identity',()=>{
  const first=fixture('old','ordered',{key:'same'}),last=fixture('new','canceled',{key:'same',updatedAt:'2026-11-27T12:03:00Z'});
  const rows=uniqueOrders([first,last]);
  assert.deepEqual(rows.filter(o=>matchesOrderFilter(o,'confirmed')),[]);
  assert.deepEqual(rows.filter(o=>matchesOrderFilter(o,'canceled')).map(o=>o.id),['new']);
  assert.deepEqual(orderListCounts(rows),{confirmed:0,canceled:1,declined:0,pending_review:0});
  assert.deepEqual(canonicalOrderScope([first,last],['old']).map(o=>o.id),['new'],'a report scoped to the old record cannot resurrect it');
  assert.deepEqual(canonicalOrderScope([first,last],['missing']),[]);
});

test('Orders date ranges follow checkout dates for active orders and event dates for cancellations and declines',()=>{
  const today={preset:'custom' as const,from:'2026-11-27',to:'2026-11-27'};
  const placed=fixture('active','ordered',{checkoutAt:'2026-11-27'});
  const canceled=fixture('old-cancel','canceled',{orderedAt:'2026-10-01',checkoutAt:'2026-10-01',canceledAt:'2026-11-27'});
  const declined=fixture('old-decline','declined',{checkoutAt:'2026-10-01',declinedAt:'2026-11-27',checkoutOutcome:'declined'});
  const old=fixture('old','delivered',{checkoutAt:'2026-10-01'});
  const undated=fixture('undated-cancel','canceled',{orderedAt:'2026-11-27'});
  const rows=[placed,canceled,declined,old,undated];
  const matches=reportRangeMatcher(today);
  assert.deepEqual(orderListCounts(rows.filter(o=>matches(orderActivityDate(o)))),{confirmed:1,canceled:1,declined:1,pending_review:0});
  const report=reportSummary(rows,today);
  assert.equal(report.canceled.length,1);
  assert.equal(report.declines.length,1);
  assert.equal(orderActivityDate(undated),undefined,'an order date is not evidence of a cancellation date');
  assert.equal(orderActivityTime(undated),0);
  assert.ok(orderActivityTime(canceled)>orderActivityTime(old));
  assert.deepEqual(orderListCounts(rows),{confirmed:2,canceled:2,declined:1,pending_review:0});
});
