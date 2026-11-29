import assert from 'node:assert/strict';
import test from 'node:test';
import type { OrderRecord, OrderWorkspace } from '../src/types/orders';
import { reuseOrderData } from '../src/utils/order-data';
import { dashboardReport, dashboardProducts, dashboardProgress, inRange, presetRange, reportRangeMatcher, reportSummary, stickRateTrend, type ReportRange } from '../src/utils/order-reporting';

const order = (id: string, changes: Partial<OrderRecord> = {}): OrderRecord => ({ id, key: id, retailer: 'Target', orderNumber: id, status: 'ordered', checkoutOutcome: 'succeeded', checkoutEvidence: 'email', checkoutAt: '2026-11-06T12:00:00Z', orderedAt: '2026-11-06T12:00:00Z', partial: false, amount: { cents: 7999, currency: 'USD' }, products: [{ name: 'Pokémon fixture', quantity: 2 }], packages: [], issues: [], needsReview: false, fingerprint: id, sources: [], ...changes });
const workspace = (): OrderWorkspace => ({ orders: [order('a'), order('b')], settings: { accountIds: ['fixture'], days: 30, automatic: true }, checkpoints: { fixture: { lastScan: '2026-11-06T12:00:00Z' } } });
test('an identical polling response retains every report input identity', () => {
  const previous = workspace(), response = structuredClone(previous);
  assert.equal(reuseOrderData(previous, response), previous);
  assert.deepEqual(response, previous);
  assert.equal(reuseOrderData(undefined, response), response);
});
test('workspace metadata changes update immediately without replacing unchanged orders', () => {
  const previous = workspace(), response = structuredClone(previous);
  response.checkpoints.fixture.more = true;
  const next = reuseOrderData(previous, response);
  assert.notEqual(next, previous); assert.equal(next.orders, previous.orders); assert.equal(next.settings, previous.settings);
  assert.deepEqual(next, response); assert.equal(previous.checkpoints.fixture.more, undefined);
});
test('nested assignment, image, tracking and manual price edits are detected without relying on fingerprints', () => {
  for (const change of [
    (p: OrderRecord) => { p.assignment = { kind: 'manual', name: 'Fictional person', cardNickname: 'New card' }; },
    (p: OrderRecord) => { p.products[0].photo = 'https://example.test/new.png'; },
    (p: OrderRecord) => { p.manualDetails = { amount: { cents: 10000, currency: 'USD' }, packages: [], revision: 'new', updatedAt: 'now' }; },
    (p: OrderRecord) => { p.packages = [{ tracking: 'synthetic-tracking', carrier: 'USPS', status: 'in_transit' }]; }
  ]) {
    const previous = workspace(), response = structuredClone(previous); change(response.orders[0]);
    const next = reuseOrderData(previous, response);
    assert.notEqual(next.orders, previous.orders); assert.notEqual(next.orders[0], previous.orders[0]); assert.equal(next.orders[1], previous.orders[1]);
    assert.deepEqual(next, response); assert.equal(next.orders[0].fingerprint, previous.orders[0].fingerprint);
  }
});
test('reordered, deleted and newly added records retain the complete response', () => {
  const previous = workspace();
  for (const rows of [[order('b'), order('a')], [order('a')], [order('a'), order('b'), order('c')]]) {
    const response = { ...structuredClone(previous), orders: rows };
    assert.deepEqual(reuseOrderData(previous, response), response);
  }
  assert.deepEqual(reuseOrderData({ a: undefined }, { b: undefined }), { b: undefined });
  assert.deepEqual(reuseOrderData({ a: 1, b: 2 }, { a: 1 }), { a: 1 });
});
test('batched report date matching retains boundary, date-only, invalid and all-history behavior', () => {
  const ranges: ReportRange[] = [presetRange('all'), { preset: 'custom', from: '2026-11-01', to: '2026-11-08' }, { preset: 'custom', from: '2026-11-10', to: '2026-11-01' }, { preset: 'custom', from: 'invalid', to: '2026-11-08' }];
  for (const range of ranges) { const match = reportRangeMatcher(range); for (const value of [undefined, '', 'not-a-date', '2026-10-31', '2026-11-01', '2026-11-08T23:00:00-05:00', '2026-11-09']) assert.equal(match(value), inRange(value, range)); }
});
test('one shared dashboard report matches the individual cards and keeps financial/order inputs unchanged', () => {
  const rows = [order('a'), order('b', { status: 'shipped' }), order('c', { status: 'delivered' }), order('d', { status: 'canceled', canceledAt: '2026-11-07T12:00:00Z' }), order('e', { checkoutOutcome: 'declined', status: 'declined', declinedAt: '2026-11-07T12:00:00Z' })];
  for (const range of [presetRange('all'), { preset: 'custom' as const, from: '2026-11-01', to: '2026-11-08' }]) {
    const before = structuredClone(rows), result = dashboardReport(rows, range);
    assert.deepEqual(result.summary, reportSummary(rows, range)); assert.deepEqual(result.products, dashboardProducts(rows, range));
    assert.deepEqual(result.progress, dashboardProgress(rows, range)); assert.deepEqual(result.trend, stickRateTrend(rows, range)); assert.deepEqual(rows, before);
  }
});
