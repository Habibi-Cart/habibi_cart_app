import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import type { OrderRecord } from '../src/types/orders';
import { checkout, cohortDate, dashboardProducts, dashboardProgress, deliveryDay, financeRows, inRange, isActiveConfirmedCheckout, isConfirmedCheckout, orderCategory, parseSavedReportRange, presetRange, reportSummary, sameRetailerProduct, scanSummary, stickRateTrend, upcomingDeliveries, usableAmount, validRange } from '../src/utils/order-reporting';
import type { OrderSource, OrderWorkspace } from '../src/types/orders';
import { checkoutFailure, checkoutPools, compareCheckouts, fisherExactP, randomCheckouts } from '../src/utils/checkout-analysis';
import { approvedCardActivity, spendingCurrency, spendingReport } from '../src/utils/spending-report';
import { profileSnapshot, withOrderCard } from '../src/utils/order-assignments';
import { linkedOrderIds, orderEmailVisit, resolveOrderInbox } from '../src/utils/order-email';
import { orderSourceLabel, orderStatusLabel } from '../src/utils/order-status';
import { awaitingShipment, deliveryCalendar, deliveryMonth, monthDays, orderDeliveryHint, parcelDeliveryDisplay, shippingRecipient } from '../src/utils/order-deliveries';
import type { Profile } from '../src/types';
import { dashboardShareData, shareDisplayName, shareMoney, shareRoundedMoney, shareItemPrice } from '../src/utils/dashboard-share';

test('shared totals use currency symbols and retain distinct symbols for multiple currencies',()=>{
  assert.equal(shareMoney({currency:'USD',cents:494504}),'$4,945.04');
  assert.equal(shareMoney({currency:'GBP',cents:1234}),'£12.34');
  assert.equal(shareMoney({currency:'EUR',cents:1234}),'€12.34');
  assert.equal(shareMoney({currency:'CAD',cents:1234}),'CA$12.34');
});
const require = createRequire(import.meta.url), { orderSummary } = require('../desktop/order-summary.cjs');
const day = new Date(2026, 10, 6, 12).toISOString(), range = { preset: 'custom' as const, from: '2026-11-01', to: '2026-11-08' };
function order(id: string, extra: Partial<OrderRecord> = {}): OrderRecord {
  return { id, key: id, retailer: 'Target', orderNumber: id, status: 'ordered', partial: false, checkoutOutcome: 'succeeded', checkoutEvidence: 'email', checkoutAt: day, orderedAt: day,
    amount: { cents: 10000, currency: 'USD' }, products: [], packages: [], issues: [], needsReview: false, fingerprint: id, sources: [], ...extra };
}

test('assigning a vault card preserves profile and recipient snapshots, with no vault credentials', () => {
  const previous = { kind: 'profile' as const, profileId: 'profile1', profileName: 'Buyer', email: 'buyer@example.test', name: 'Recipient', shippingAddress: '1 Test St', billingAddress: '2 Test St', cardId: 'old', cardLast4: '1111', cardNickname: 'Old', cardholderName: 'Old holder' };
  const card = { id: 'new', nickname: 'Personal Visa', brand: 'Visa' as const, last4: '1234', cardholderName: 'New holder', encryptedCardNumber: 'encrypted-test-number', encryptedCardCvv: 'encrypted-test-cvv', expirationMonth: '12' };
  const changed = withOrderCard(previous, card);
  assert.deepEqual(changed, { ...previous, cardId: 'new', cardNickname: 'Personal Visa', cardBrand: 'Visa', cardLast4: '1234', cardholderName: 'New holder' });
  assert.equal('encryptedCardNumber' in changed, false);
  assert.equal('encryptedCardCvv' in changed, false);
  assert.equal('expirationMonth' in changed, false);
  assert.equal(previous.cardId, 'old');
  const { cardId, cardLast4, cardNickname, cardholderName, ...contact } = previous;
  assert.deepEqual(withOrderCard(changed, null), contact);
});

test('a card can be assigned independently of a profile', () => {
  const card = { id: 'card', nickname: 'Test', brand: 'Amex' as const, last4: '8806', cardholderName: 'Buyer' };
  assert.deepEqual(withOrderCard(undefined, card), { kind: 'manual', cardId: 'card', cardNickname: 'Test', cardBrand: 'Amex', cardLast4: '8806', cardholderName: 'Buyer' });
  const manual = { kind: 'manual' as const, name: 'Manual recipient', email: 'manual@example.test' };
  assert.equal(withOrderCard(manual, card).email, manual.email);
});

const mailAccounts = [{ id: 'direct', email: 'Buyer@Example.test', connected: true }, { id: 'catchall', email: 'inbox@example.test', connected: true }];
const emailSource: OrderSource = { id: 'source', accountId: 'catchall', accountEmail: 'inbox@example.test', messageId: 'message', subject: 'Order confirmation', from: 'orders@example.test', text: '', kind: 'ordered', partial: false };
test('recipient inbox matching is case insensitive and takes priority over the receiving catch-all and assigned profile', () => {
  const visit = orderEmailVisit(order('email', { originalRecipient: ' BUYER@example.test ', assignment: { kind: 'manual', email: 'other@example.test' }, sources: [emailSource] }), 'one');
  assert.equal(visit.recipient, 'BUYER@example.test');
  assert.deepEqual(resolveOrderInbox(visit, mailAccounts), { accountId: 'direct', receiving: false });
});
test('recipient aliases use the receiving email inbox, including restored account IDs', () => {
  const visit = orderEmailVisit(order('alias', { originalRecipient: 'alias@example.test', sources: [emailSource] }), 'two');
  assert.deepEqual(resolveOrderInbox(visit, mailAccounts), { accountId: 'catchall', receiving: true });
  assert.deepEqual(resolveOrderInbox(visit, [{ ...mailAccounts[1], id: 'restored' }]), { accountId: 'restored', receiving: true });
});
test('mailbox routing ignores Discord sources and refuses unknown or ambiguous receiving inboxes', () => {
  const discordSource = { ...emailSource, type: 'discord' as const, accountId: 'direct' };
  const visit = orderEmailVisit(order('discord', { originalRecipient: 'missing@example.test', sources: [discordSource] }), 'three');
  assert.deepEqual(visit.sourceAccountIds, []);
  assert.equal(resolveOrderInbox(visit, mailAccounts), undefined);
  const ambiguous = { ...visit, sourceAccountIds: ['direct', 'catchall'] };
  assert.equal(resolveOrderInbox(ambiguous, mailAccounts), undefined);
});
test('a missing original recipient uses the assigned address and never evidence for a different recipient', () => {
  const visit = orderEmailVisit(order('assigned', { assignment: { kind: 'manual', email: 'buyer@example.test' }, sources: [{ ...emailSource, originalRecipient: 'someone-else@example.test' }] }), 'four');
  assert.equal(visit.recipient, 'buyer@example.test');
  assert.deepEqual(visit.sourceAccountIds, []);
  assert.deepEqual(resolveOrderInbox(visit, mailAccounts), { accountId: 'direct', receiving: false });
});

test('order badges show the current unfinished shipment stage without changing order categories', () => {
  const shipped = order('tracked', { status: 'shipped', shippingStatusSource: 'carrier',
    packages: [{ carrier: 'USPS', tracking: 'parcel-one', status: 'in_transit' }] });
  assert.equal(orderStatusLabel(shipped), 'In transit');
  assert.equal(shipped.status, 'shipped');
  assert.equal(orderStatusLabel({ ...shipped, packages: [{ ...shipped.packages[0], status: 'out_for_delivery' }] }), 'Out for delivery');
  assert.equal(orderStatusLabel({ ...shipped, packages: [{ ...shipped.packages[0], status: 'exception' }] }), 'Delivery issue');
  assert.equal(orderStatusLabel({ ...shipped, packages: [] }), 'Shipped');
  assert.equal(orderStatusLabel({ ...shipped, status: 'canceled' }), 'Canceled');
  assert.equal(orderStatusLabel({ ...shipped, status: 'delivered', shippingStatusSource: 'manual' }), 'Delivered');
  assert.equal(orderStatusLabel({ ...shipped, packages: [
    { tracking: 'completed', status: 'delivered' }, { tracking: 'active', status: 'out_for_delivery' }
  ] }), 'Out for delivery');
  assert.equal(orderStatusLabel({ ...shipped, packages: [
    { tracking: 'one', status: 'in_transit' }, { tracking: 'two', status: 'out_for_delivery' }
  ] }), 'In transit', 'One parcel nearing delivery cannot advance the other parcel');
  assert.equal(orderStatusLabel({ ...shipped, manualDetails: { packages: [{ carrier: 'USPS', tracking: 'parcel-one', status: 'shipped' }] } }),
    'Shipped', 'A manual package status remains in control');
});
test('Dashboard sharing counts each retained or failed outcome once and summarizes retained spend and items', () => {
  const earlier = '2026-10-20', later = '2026-11-09';
  const shipped = order('shipped', { status: 'shipped', shippingStatusSource: 'tracking',
    amount: { cents: 5000, currency: 'EUR' }, manualDetails: { amount: { cents: 4500, currency: 'EUR' }, packages: [] },
    issues: ['Conflicting order totals'], products: [{ name: 'Main set', sku: 'sku-set', quantity: 3 }] });
  const values = [
    order('awaiting', { products: [{ name: 'Main set', sku: 'sku-set', quantity: 2 }] }),
    order('canceled-later', { status: 'canceled', canceledAt: later, products: [{ name: 'Canceled set', quantity: 12 }] }),
    shipped, { ...shipped }, order('delivered', { status: 'delivered', shippingStatusSource: 'manual',
      issues: ['Conflicting purchased product quantities', 'Conflicting order totals'],
      products: [{ name: 'Ambiguous set', quantity: 7 }] }),
    order('earlier-canceled', { checkoutAt: earlier, orderedAt: earlier, status: 'canceled', canceledAt: day }),
    order('cancellation-only', { orderedAt: undefined, checkoutOutcome: 'unknown', status: 'canceled', canceledAt: day }),
    order('declined', { orderedAt: undefined, attempt: true, checkoutOutcome: 'declined', status: 'declined', declinedAt: day }),
    order('review-hold', { status: 'pending_review' }),
  ];
  const data = dashboardShareData(values, range, '');
  assert.deepEqual(data, {
    period: data.period, retailer: 'All retailers', totalOrders: 6, successful: 3, failed: 3, successRate: .5,
    spend: [{ currency: 'EUR', cents: 4500 }, { currency: 'USD', cents: 10000 }],
    missingAmounts: 1, quantity: 5, quantityIncomplete: true,
    items: [
      { name: 'Main set', retailer: 'Target', quantity: 5, unknownQuantity: false, priceDisplay: '€45.00 / order' },
      { name: 'Ambiguous set', retailer: 'Target', quantity: 0, unknownQuantity: true },
    ],
  });
});
test('Dashboard sharing filters retailers and keeps imported contact details and private fields out', () => {
  const target = order('PRIVATE-ORDER-ID', {
    originalRecipient: 'buyer@example.test', shippingAddress: '500 Private Street',
    assignment: { kind: 'profile', profileName: 'Private profile', cardLast4: '8777' },
    products: [{ name: 'Dragon\u0000\tCard Set buyer@\u200Bexample.test | Shipping address: 500 Private Street | +1 (202) 555-0149 | https://example.test/private', sku: 'PRIVATE-SKU', quantity: 2 }],
    packages: [{ tracking: 'PRIVATE-TRACKING', expectedDelivery: 'Private delivery' }],
    amount: { cents: 12345, currency: 'USD' },
  });
  const privateRetailer = 'Imported label buyer@example.test';
  const values = [target, order('walmart', { retailer: 'Walmart' }),
    order('custom', { retailer: privateRetailer, products: [{ name: 'Custom item', quantity: 1 }] })];
  const data = dashboardShareData(values, range, 'Target');
  assert.equal(data.retailer, 'Target');
  assert.equal(data.successful, 1);
  assert.equal(dashboardShareData(values, range, '').successful, 3);
  assert.equal(data.items[0].quantity, 2);
  assert.match(data.items[0].name, /^Dragon Card Set /);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|Private|buyer@example\.test|555-0149|example\.test\/private|8777|\\u0000|\\t/);
  const unknown = dashboardShareData(values, range, privateRetailer);
  assert.equal(unknown.successful, 1);
  assert.equal(unknown.retailer, 'Selected retailer');
  assert.equal(unknown.items[0].retailer, 'Other retailer');
  assert.doesNotMatch(JSON.stringify(unknown), /buyer@example\.test/);
});
test('Dashboard sharing labels the selected date or range and handles invalid dates and empty results', () => {
  const date = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const selectedDay = { preset: 'day' as const, from: '2026-11-06', to: '2026-11-06' };
  assert.equal(dashboardShareData([order('today')], selectedDay, '').period, date.format(new Date('2026-11-06T00:00:00Z')));
  assert.equal(dashboardShareData([], range, '').period, date.format(new Date('2026-11-01T00:00:00Z')) + ' – ' + date.format(new Date('2026-11-08T00:00:00Z')));
  assert.equal(dashboardShareData([], presetRange('all'), '').period, 'All saved history');
  const invalid = dashboardShareData([order('present')], { ...range, from: '2026-11-30' }, '');
  const empty = dashboardShareData([], range, '');
  assert.equal(invalid.period, 'Invalid date range');
  assert.deepEqual(invalid, { ...empty, period: invalid.period });
  assert.equal(empty.totalOrders, 0);
  assert.equal(empty.successful, 0);
  assert.equal(empty.failed, 0);
  assert.equal(empty.successRate, undefined);
  assert.deepEqual(empty.spend, []);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.quantity, 0);
  assert.equal(empty.quantityIncomplete, false);
  const missing = dashboardShareData([order('missing-products', { amount: undefined })], range, '');
  assert.equal(missing.missingAmounts, 1);
  assert.equal(missing.quantityIncomplete, true);
});
test('local date ranges include the end day, handle DST calendar arithmetic and reject invalid custom dates', () => {
  assert.deepEqual(presetRange('last7', new Date(2026, 10, 2, 12)), { preset: 'last7', from: '2026-10-27', to: '2026-11-02' });
  assert.equal(inRange(new Date(2026, 10, 8, 23, 59).toISOString(), range), true);
  assert.equal(inRange(new Date(2026, 10, 9, 0, 0).toISOString(), range), false);
  assert.equal(validRange({ ...range, from: '2026-11-31' }), false);
  assert.equal(validRange({ ...range, from: '2026-11-09' }), false);
  assert.equal(inRange(undefined, range), false);
});
test('checkout success survives a later cancellation; partial updates and owner requests are not full cancellations', () => {
  const event = (id: string, kind: string, occurredAt: string, extra = {}) => ({ id, kind, occurredAt, source: {}, ...extra });
  const value = { fingerprint: 'v', issues: ['Partial order update — check affected items'], events: [event('1', 'ordered', '2026-11-01T12:00:00Z'), event('2', 'canceled', '2026-11-02T12:00:00Z', { partial: true }), event('3', 'canceled', '2026-11-03T12:00:00Z', { unconfirmed: true })] };
  assert.equal(orderSummary(value).checkoutOutcome, 'succeeded'); assert.equal(orderSummary(value).canceledAt, undefined);
  value.events.push(event('4', 'canceled', '2026-11-04T12:00:00Z'));
  assert.equal(orderSummary(value).checkoutOutcome, 'succeeded'); assert.equal(orderSummary(value).canceledAt, '2026-11-04T12:00:00Z');
  assert.equal(orderSummary({ ...value, events: [event('1', 'ordered', day, { source: { type: 'discord' } })] }).checkoutEvidence, 'discord');
});
test('expected missing order IDs on declines are information; real identity conflicts remain actionable', () => {
  const value = { attempt: true, fingerprint: 'v', issues: ['Declined checkout attempt — no retailer order ID was issued', 'Discord notification only — retailer email has not been found', 'Order confirmation with a total has not been found'], events: [] };
  assert.equal(orderSummary(value).needsReview, false); assert.equal(orderSummary(value).reviewPriority, 'none');
  value.issues.push('Discord email and profile email disagree');
  assert.equal(orderSummary(value).reviewPriority, 'conflict'); assert.equal(orderSummary(value).needsReview, true);
});
test('manual totals resolve missing-price prompts without hiding conflicting original totals', () => {
  const value = { fingerprint: 'v', issues: ['Order total was not found'], events: [], manualDetails: { amount: { cents: 100, currency: 'USD' } } };
  assert.equal(orderSummary(value).needsReview, false);
  value.issues.push('Conflicting order totals'); assert.equal(orderSummary(value).reviewPriority, 'conflict');
});
test('active confirmed checkouts exclude canceled orders while reporting still counts them as placed', () => {
  const canceled = order('canceled', { status: 'canceled' });
  const active = order('active');
  assert.equal(isActiveConfirmedCheckout(canceled), false);
  assert.equal(isActiveConfirmedCheckout(active), true);
  assert.equal(isConfirmedCheckout(canceled), true);
  assert.deepEqual(reportSummary([canceled], range).placed, [canceled]);
});
test('finance deduplicates orders, separates currencies/cancellations/refunds and excludes declines, holds and unresolved amounts', () => {
  const a = order('a', { status: 'canceled', canceledAt: day });
  const b = order('b', { amount: { cents: 20000, currency: 'USD' }, manualDetails: { amount: { cents: 21000, currency: 'USD' }, packages: [] } });
  const values = [a, b, { ...b }, order('decline', { attempt: true, checkoutOutcome: 'declined', status: 'declined', declinedAt: day }),
    order('conflict', { amount: { cents: 30000, currency: 'USD' }, issues: ['Conflicting order totals'], needsReview: false }),
    order('eur', { amount: { cents: 4500, currency: 'EUR' } }), order('hold', { checkoutOutcome: 'pending_review', status: 'pending_review' }),
    order('bot', { amount: undefined, checkoutEvidence: 'discord', reportedTotal: { cents: 5000, currency: 'USD' } }),
    order('old-refund', { checkoutAt: '2026-10-20T12:00:00Z', orderedAt: '2026-10-20T12:00:00Z', refundedAt: day, refund: { cents: 1000, currency: 'USD' } })];
  const report = reportSummary(values, range);
  assert.equal(report.placed.length, 5); assert.equal(report.declines.length, 1); assert.equal(report.pending.length, 1);
  assert.deepEqual(report.totals, [{ cents: 4500, currency: 'EUR' }, { cents: 31000, currency: 'USD' }]);
  assert.deepEqual(report.canceledAmounts, [{ cents: 10000, currency: 'USD' }]); assert.deepEqual(report.refundAmounts, [{ cents: 1000, currency: 'USD' }]);
  assert.equal(report.missingAmounts, 2); assert.equal(report.manualAmounts, 1);
  assert.equal(usableAmount(values[4]), undefined); // Review acknowledgement alone cannot resolve money conflict.
});
test('refund notices with uncertain currency or multiple conflicting notices are not treated as known refunds', () => {
  const values = [order('one', { refundedAt: day, refund: { cents: 500 } }), order('two', { refundedAt: day, refund: { cents: 500, currency: 'USD' }, issues: ['Multiple refund notices — amounts need review'] })];
  assert.deepEqual(reportSummary(values, range).refundAmounts, []);
});
test('a review hold after an initial successful checkout remains pending and outside Finance sums', () => {
  const report = reportSummary([order('held', { checkoutOutcome: 'succeeded', status: 'pending_review' })], range);
  assert.equal(report.pending.length, 1); assert.equal(report.placed.length, 0); assert.deepEqual(report.totals, []);
});
test('Finance groups unknown cards explicitly and mixed-product orders without guessing category allocations', () => {
  const a = order('a', { products: [{ name: 'Pokémon cards' }], assignment: { kind: 'profile', cardId: 'card-one', cardNickname: 'My card', cardLast4: '1234', profileId: 'profile-one', profileName: 'Bob', profileGroupName: 'Group one' } });
  const b = order('b', { products: [{ name: 'Pokémon cards' }, { name: 'Hammer' }] });
  assert.equal(orderCategory(a), 'Pokémon'); assert.equal(orderCategory(b), 'Mixed products');
  assert.ok(financeRows([a, b], range, 'card').some(r => r.label === 'Unassigned card'));
  assert.equal(financeRows([a, { ...a, id: 'c', key: 'c', assignment: { ...a.assignment!, profileId: 'profile-two', profileGroupName: 'Group two' } }], range, 'card').length, 1);
  assert.equal(financeRows([a, { ...a, id: 'c', key: 'c', assignment: { ...a.assignment!, profileId: 'profile-two', profileGroupName: 'Group two' } }], range, 'person').length, 2);
});
test('Spending separates approved totals, decline counts, and currencies while keeping the checkout day', () => {
  const visa = { kind: 'profile' as const, cardId: 'visa', cardLast4: '4321', cardNickname: 'Visa card' };
  const amex = { kind: 'profile' as const, cardId: 'amex', cardLast4: '4321', cardBrand: 'Amex' as const };
  const records = [
    order('a', { assignment: visa, checkoutAt: '2026-11-02', updatedAt: day }),
    order('b', { assignment: visa, checkoutAt: '2026-11-03', amount: { cents: 20000, currency: 'EUR' } }),
    order('manual', { assignment: amex, retailer: 'Menards', checkoutAt: '2026-11-02',
      manualDetails: { amount: { cents: 22500, currency: 'USD' }, packages: [] } }),
    order('canceled', { assignment: amex, status: 'canceled', canceledAt: day }),
    order('declined', { assignment: amex, status: 'declined', checkoutOutcome: 'declined', declinedAt: day }),
    order('pending', { assignment: visa, status: 'pending_review' }),
    order('missing', { assignment: visa, amount: undefined }),
  ];
  const report = spendingReport([...records, records[0]], range, [{ id: 'visa', nickname: 'Visa card', last4: '4321', brand: 'Visa' }], []);
  assert.deepEqual(report.currencies, ['EUR', 'USD']);
  assert.equal(report.declines, 1);
  assert.equal(report.missingAmounts, 1);
  const usd = spendingCurrency(report, range, 'USD');
  assert.equal(usd.total, 32500);
  assert.equal(usd.highest?.order.id, 'manual');
  assert.deepEqual(usd.topRetailers.map(row => [row.retailer, row.cents]), [['Menards', 22500], ['Target', 10000]]);
  assert.equal(usd.points.find(point => point.from === '2026-11-02')?.cents, 32500);
  assert.equal(usd.points.find(point => point.from === '2026-11-06')?.cents, 0);
  assert.equal(spendingCurrency(report, range, 'EUR').total, 20000);
  const visaCard = report.groups.find(row => row.network === 'Visa')!.cards[0];
  assert.deepEqual(approvedCardActivity(visaCard, 'USD').orders.map(o => o.id), ['a', 'missing']);
  assert.deepEqual(report.groups.find(row => row.network === 'Amex')!.cards[0].declined.map(o => o.id), ['declined']);
});
test('Spending does not merge cards by last four or relabel a historical card after replacement', () => {
  const records = [
    order('old', { assignment: { kind: 'profile', cardId: 'vault', cardLast4: '1000', cardBrand: 'Amex' } }),
    order('new', { assignment: { kind: 'profile', cardId: 'vault', cardLast4: '2000' } }),
    order('legacy-mismatch', { assignment: { kind: 'profile', cardId: 'vault', cardLast4: '9000' } }),
    order('manual-a', { assignment: { kind: 'manual', cardNickname: 'Shared label', cardLast4: '2000' } }),
    order('manual-b', { assignment: { kind: 'manual', cardNickname: 'Shared label', cardLast4: '2000' } }),
    order('no-card'),
  ];
  const report = spendingReport(records, range, [{ id: 'vault', nickname: 'Replaced card', last4: '2000', brand: 'Visa' }], []);
  assert.deepEqual(report.groups.map(row => [row.network, row.cards.length]), [['Amex', 1], ['Visa', 1], ['Unknown type', 3], ['Unassigned', 1]]);
  assert.equal(report.groups.find(row => row.network === 'Amex')?.cards[0].label, 'Card reference · •••• 1000');
});

test('Spending groups a cardholder across brands while keeping individual cards and outcomes separate', () => {
  const assignment = (cardId: string, cardBrand: 'Amex' | 'Visa', cardholderName?: string) =>
    ({ kind: 'profile' as const, cardId, cardBrand, cardLast4: '1234', cardholderName });
  const report = spendingReport([
    order('amex', { assignment: assignment('a', 'Amex', '  Alex   Example ') }),
    order('visa', { assignment: assignment('v', 'Visa') }),
    order('decline', { assignment: assignment('a', 'Amex', 'Alex Example'), status: 'declined', checkoutOutcome: 'declined', declinedAt: day }),
    order('canceled', { assignment: assignment('a', 'Amex', 'Alex Example'), status: 'canceled' }),
    order('other', { assignment: assignment('other', 'Visa', 'Blair Example') }),
    order('unassigned'),
  ], range, [{ id: 'v', nickname: 'Visa', last4: '1234', brand: 'Visa', cardholderName: 'alex example' }], []);
  assert.deepEqual(report.holders.map(holder => holder.name), ['Alex Example', 'Blair Example', 'Unassigned']);
  const alex = report.holders[0];
  assert.equal(alex.cards.length, 2);
  assert.deepEqual(alex.cards.map(card => [card.network, card.approved.length, card.declined.length]), [['Amex', 1, 1], ['Visa', 1, 0]]);
  assert.equal(alex.cards.reduce((sum, card) => sum + approvedCardActivity(card, 'USD').cents, 0), 20000);
  assert.equal(new Set(alex.cards.map(card => card.key)).size, 2, 'Equal last four do not combine different cards');
});

test('Cardholder history survives vault edits and new profile assignments capture the current holder', () => {
  const card = { id: 'card', nickname: 'Updated', last4: '1234', brand: 'Visa' as const, cardholderName: 'New Holder' };
  const snapshot = profileSnapshot({ id: 'profile', cardId: 'card', cardNumberLast4: '1234' } as Profile, { id: 'group', name: 'Group' }, [card]);
  assert.equal(snapshot.cardholderName, 'New Holder');
  assert.equal(profileSnapshot({ id: 'profile', cardId: 'card', cardNumberLast4: '9999' } as Profile, { id: 'group', name: 'Group' }, [card]).cardholderName, undefined);
  const report = spendingReport([
    order('old', { assignment: { kind: 'profile', cardId: 'card', cardLast4: '1234', cardholderName: 'Old Holder' } }),
    order('legacy', { assignment: { kind: 'profile', cardId: 'card', cardLast4: '9999' } }),
    order('new', { assignment: snapshot }),
  ], range, [card], []);
  assert.deepEqual(report.holders.map(holder => holder.name), ['New Holder', 'Old Holder', 'Unknown cardholder']);
});
test('Analyzer groups completed, canceled and declined outcomes once and draws five distinct records from the eligible list', () => {
  const active = Array.from({ length: 7 }, (_, i) => order('active-' + i));
  const canceled = order('canceled', { status: 'canceled', checkoutOutcome: 'succeeded' });
  const decline = order('decline', { status: 'declined', attempt: true, checkoutOutcome: 'declined' });
  const held = order('held', { status: 'pending_review', checkoutOutcome: 'declined' });
  const conflicting = order('conflicting', { issues: ['Discord and email report different order statuses'] });
  const partial = order('partial', { partial: true, issues: ['Partial order update — check affected items'] });
  const pools = checkoutPools([...active, canceled, { ...canceled }, decline, held, conflicting, partial]);
  assert.equal(pools.successful.length, 8);
  assert.deepEqual(pools.failed.map(order => order.id), ['canceled', 'decline']);
  assert.equal(pools.unresolved, 2);
  const ids = pools.successful.map(order => order.id);
  const chosen = randomCheckouts(pools.successful, () => .999).map(order => order.id);
  assert.deepEqual(chosen, [ids[7], ids[0], ids[1], ids[2], ids[3]]);
  assert.equal(new Set(chosen).size, 5);
  assert.deepEqual(pools.successful.map(order => order.id), ids);
  assert.deepEqual(pools.declined.map(order => order.id), ['decline']);
  assert.deepEqual(pools.canceled.map(order => order.id), ['canceled']);
  // Small samples (< 5) are allowed: randomCheckouts draws all available records, and compareCheckouts reports sampleSize.
  assert.equal(randomCheckouts(pools.failed).length, 2);
  const smallComparison = compareCheckouts(pools.successful.slice(0, 5), pools.failed);
  assert.ok(smallComparison);
  assert.deepEqual(smallComparison.sampleSize, { successful: 5, failed: 2, total: 7, cohortSize: 7 });
  assert.equal(compareCheckouts([], pools.failed), undefined);
  assert.equal(compareCheckouts(Array(5).fill(active[0]), Array(5).fill(canceled)), undefined);
});

test('Analyzer compares saved address components and counts only reliable profile and card references', () => {
  const address = (number: number, unit = '') => number + ' Main St, ' + (unit ? unit + ', ' : '') + 'Brookfield, MA, 01506, US';
  const active = Array.from({ length: 5 }, (_, i) => order('success-' + i, { assignment: {
    kind: 'profile', profileId: 'profile-' + i, profileName: 'Same name', shippingAddressType: 'house',
    shippingAddress: address(i + 1), billingAddress: address(i === 4 ? 55 : i + 1).replace('St,', 'Street,'),
    cardId: 'card-' + i, cardBrand: 'Visa', cardLast4: '1234',
  } }));
  const failed = Array.from({ length: 5 }, (_, i) => order('failed-' + i, { status: 'canceled', assignment: {
    kind: 'profile', profileId: 'failed-profile-' + i, profileName: 'Same name', shippingAddressType: 'apartment',
    shippingAddress: i === 0 ? '1 MAIN STREET, Brookfield MA 01506' : address(i + 1, 'APT ' + i),
    billingAddress: address(i + 1),
    cardId: 'other-' + i, cardBrand: 'Amex', cardLast4: '1234',
  } }));
  failed[0].assignment!.profileId = 'profile-0';
  failed[0].assignment!.cardId = 'card-0';
  failed[0].assignment!.cardBrand = undefined; // Legacy assignment can resolve against a matching saved reference.
  const result = compareCheckouts(active, failed, [{ id: 'card-0', brand: 'Visa', last4: '1234' }])!;
  const row = (label: string) => {
    const { successful, failed } = result.traits.find(trait => trait.label === label)!;
    return [successful, failed];
  };
  assert.deepEqual(row('Shipping and billing match'), [{ count: 4, known: 5 }, { count: 1, known: 5 }]);
  assert.deepEqual(row('Shipping unit present'), [{ count: 0, known: 5 }, { count: 4, known: 5 }]);
  assert.deepEqual(row('Repeated shipping address'), [{ count: 1, known: 5 }, { count: 1, known: 5 }]);
  assert.deepEqual(row('Repeated billing address'), [{ count: 4, known: 5 }, { count: 4, known: 5 }]);
  assert.deepEqual(row('Repeated profile'), [{ count: 1, known: 5 }, { count: 1, known: 5 }]);
  assert.deepEqual(row('Repeated card reference'), [{ count: 1, known: 5 }, { count: 1, known: 5 }]);
  assert.equal(result.details[5].card.label, 'Visa •••• 1234');
  assert.equal(result.details[6].shipping?.unitLabel, 'APT 1');
  assert.equal(result.findings[0].label, 'Profile marked house');
  assert.equal(result.findings[1].label, 'Shipping unit present');
});

test('Analyzer leaves incomplete fields unknown and keeps source reasons distinct from findings', () => {
  const source = (id: string, extra: Partial<OrderSource> = {}): OrderSource => ({
    id, kind: 'canceled', partial: false, receivedAt: day, accountId: 'a', accountEmail: '', messageId: id,
    from: '', subject: '', text: '', ...extra,
  });
  const canceled = order('canceled', { status: 'canceled', sources: [
    source('email', { reportedReason: 'Quantity limit' }),
    source('partial', { reportedReason: 'Partial notice', partial: true, occurredAt: '2026-11-07' }),
    source('discord', { type: 'discord', reportedReason: 'Item demand' }),
  ] });
  assert.deepEqual(checkoutFailure(canceled), { kind: 'canceled', reason: 'Quantity limit', source: 'Email', alternate: 'Item demand' });
  const success = Array.from({ length: 5 }, (_, index) => order('s' + index, { assignment: {
    kind: 'manual', shippingAddress: '7 Pine Rd, Apt', billingAddress: '7 Pine Rd', cardLast4: '7777',
  } }));
  const failure = [canceled, order('c2', { status: 'canceled' }), order('c3', { status: 'canceled' }),
    order('d1', { status: 'declined', checkoutOutcome: 'declined' }), order('d2', { status: 'declined', checkoutOutcome: 'declined' })];
  const result = compareCheckouts(success, failure)!;
  assert.equal(result.findings.length, 0);
  assert.ok(result.traits.every(row => !row.successful.known && !row.failed.known));
  assert.deepEqual(result.reasons, [
    { label: 'Payment declined', count: 2, kind: 'declined' }, { label: 'Reason unknown', count: 2, kind: 'canceled' }, { label: 'Quantity limit', count: 1, kind: 'canceled' },
  ]);
});

test('Analyzer computes Fisher exact confidence, directional advice, and cohort-scoped repeat flags', () => {
  // Exact 2x2 Fisher test sanity checks:
  assert.equal(fisherExactP(0, 0, 0, 0), 1);
  assert.ok(fisherExactP(10, 0, 0, 10) < 0.001, '10/10 vs 0/10 is highly significant');
  assert.ok(fisherExactP(1, 1, 0, 2) > 0.4, 'Small 2 vs 2 sample is not statistically significant');

  // Cohort-scoped repetition: 100 Oak Rd appears once in sample but twice in cohortPool.
  const addr1 = '100 Oak Rd, Austin, TX, 78701, US';
  const addr2 = '200 Pine Ave, Austin, TX, 78701, US';
  const s1 = order('s1', { assignment: { kind: 'profile', profileId: 'p1', shippingAddress: addr1, billingAddress: addr1, shippingAddressType: 'house' } });
  const s2 = order('s2', { assignment: { kind: 'profile', profileId: 'p2', shippingAddress: addr2, billingAddress: addr2, shippingAddressType: 'house' } });
  const extraSameAddr = order('s3', { assignment: { kind: 'profile', profileId: 'p3', shippingAddress: addr1, billingAddress: addr1, shippingAddressType: 'house' } });
  const f1 = order('f1', { status: 'declined', checkoutOutcome: 'declined', assignment: { kind: 'profile', profileId: 'p4', shippingAddress: '300 Elm St, Austin, TX, 78701, US', billingAddress: '400 Cedar Ln, Austin, TX, 78701, US', shippingAddressType: 'apartment' } });
  const result = compareCheckouts([s1, s2], [f1], [], { cohortPool: [s1, s2, extraSameAddr, f1] })!;
  const repShip = result.traits.find(t => t.label === 'Repeated shipping address')!;
  assert.equal(repShip.successful.count, 1, 's1 is marked repeated because s3 shares its address in the cohortPool');
  assert.equal(repShip.failed.count, 0);
  assert.deepEqual(result.sampleSize, { successful: 2, failed: 1, total: 3, cohortSize: 4 });
  // Directional advice: Shipping and billing match is higher in successful (2/2 vs 0/1) -> should recommend keeping match rather than warning against it.
  const matchTrait = result.traits.find(t => t.label === 'Shipping and billing match')!;
  assert.equal(matchTrait.direction, 'higher_in_successful');
  assert.match(matchTrait.review, /Successful checkouts had matching shipping\/billing more often/i);
  assert.equal(matchTrait.confidence.level, 'low');
});

test('deliveryDay handles UTC timestamps and Nov->Feb / Jan->Nov year rollovers, and reportSummary never double-counts cancels as declines', () => {
  // General +/-6 month year rollover for undated month-day estimates:
  assert.equal(deliveryDay('Feb 5', '2026-11-28T12:00:00Z'), '2027-02-05');
  assert.equal(deliveryDay('Nov 29', '2027-01-03T12:00:00Z'), '2026-11-29');
  // ISO timestamp converts to local calendar day (verify matches local Date components):
  const utcStamp = '2026-12-01T02:00:00Z';
  const expectedLocal = new Date(utcStamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  assert.equal(
    deliveryDay(utcStamp, '2026-11-28T12:00:00Z'),
    `${expectedLocal.getFullYear()}-${pad(expectedLocal.getMonth() + 1)}-${pad(expectedLocal.getDate())}`,
  );
  // Canceled order with stale declinedAt/attempt must not be counted in both canceled and declines:
  const mixed = order('canceled-after-decline', { status: 'canceled', checkoutOutcome: 'declined', attempt: true, canceledAt: day, declinedAt: day });
  const summary = reportSummary([mixed], range);
  assert.equal(summary.canceled.length, 1);
  assert.equal(summary.declines.length, 0);
});
test('a later source update does not move a purchase into another checkout day', () => {
  const o = order('a', { updatedAt: '2026-12-01T12:00:00Z' }); assert.equal(cohortDate(o), day);
  assert.equal(checkout({ ...o, checkoutOutcome: undefined }), 'succeeded');
});

test('date-only retailer purchase dates keep their calendar day instead of shifting to the preceding local day', () => {
  const oneDay = { preset: 'day' as const, from: '2026-11-01', to: '2026-11-01' };
  assert.equal(inRange('2026-11-01', oneDay), true);
  assert.equal(inRange('2026-11-02', oneDay), false);
  const placed = reportSummary([order('day-only', { checkoutAt: '2026-11-01', checkoutDateBasis: 'purchase' })], oneDay);
  assert.equal(placed.placed.length, 1); assert.deepEqual(placed.totals, [{ cents: 10000, currency: 'USD' }]);
});

test('stick rate uses successful checkouts from the selected dates and their latest outcomes, not cancellation notice counts', () => {
  const today = { preset: 'day' as const, from: '2026-11-06', to: '2026-11-06' };
  const records = [order('kept'), order('canceled-before', { status: 'canceled', checkoutAt: '2026-11-05', canceledAt: day }),
    order('declined', { status: 'declined', attempt: true, checkoutOutcome: 'declined', declinedAt: day }),
    order('hold', { status: 'pending_review', checkoutOutcome: 'pending_review' })];
  const oneDay = reportSummary(records, today);
  assert.equal(oneDay.placed.length, 1); assert.equal(oneDay.canceled.length, 1); assert.equal(oneDay.stickRate, 1);
  assert.equal(reportSummary(records, presetRange('all')).stickRate, 0.5);
  assert.equal(reportSummary([], today).stickRate, undefined);
  const ten = Array.from({ length: 10 }, (_, i) => order(`checkout-${i}`, { status: i < 2 ? 'canceled' : 'ordered' }));
  assert.equal(reportSummary(ten, today).stickRate, 0.8);
});

test('dashboard products rank ordered units by product and retailer, deduplicate orders and exclude failed or out-of-range checkouts', () => {
  const a = order('etb-one', { products: [{ name: 'Elite Trainer Box', quantity: 12 }] });
  const records = [a, { ...a }, order('etb-two', { products: [{ name: 'Elite Trainer Box', quantity: 8 }] }),
    order('boosters', { products: [{ name: 'Booster Box', quantity: 10 }] }),
    order('shoes', { retailer: 'Nike', products: [{ name: 'Sneakers', quantity: 5 }] }),
    order('cancel', { status: 'canceled', products: [{ name: 'Elite Trainer Box', quantity: 100 }] }),
    order('decline', { status: 'declined', attempt: true, checkoutOutcome: 'declined', products: [{ name: 'Elite Trainer Box', quantity: 100 }] }),
    order('hold', { status: 'pending_review', products: [{ name: 'Elite Trainer Box', quantity: 100 }] }),
    order('old', { checkoutAt: '2020-01-01', products: [{ name: 'Elite Trainer Box', quantity: 100 }] })];
  const result = dashboardProducts(records, range);
  assert.equal(result.activeOrders, 4); assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows.map(r => [r.name, r.retailer, r.quantity]), [['Elite Trainer Box', 'Target', 20], ['Booster Box', 'Target', 10], ['Sneakers', 'Nike', 5]]);
  assert.deepEqual(result.rows[0].orderIds, ['etb-one', 'etb-two']);
});

test('dashboard products keep SKUs/sites distinct and disclose unknown/conflicting quantities and partial updates', () => {
  const records = [order('known', { products: [{ name: 'ETB', sku: 'ONE', quantity: 20 }, { name: 'ETB', sku: 'TWO', quantity: 10 }] }),
    order('other-site', { retailer: 'Menards', products: [{ name: 'ETB', sku: 'ONE', quantity: 5 }] }),
    order('unknown', { products: [{ name: 'Missing quantity' }] }),
    order('conflict', { products: [{ name: 'Conflicting quantity', quantity: 50 }], issues: ['Discord and email report different product quantities'] }),
    order('partial', { partial: true, products: [{ name: 'Partial', quantity: 4, updates: [{ kind: 'canceled', quantity: 1, partial: true, sourceId: 'notice' }] }] }),
    order('no-products')];
  const result = dashboardProducts(records, range);
  assert.equal(result.rows.filter(r => r.name === 'ETB').length, 3);
  assert.equal(result.rows.find(r => r.name === 'Missing quantity')!.unknownLines, 1);
  assert.equal(result.rows.find(r => r.name === 'Conflicting quantity')!.quantity, 0);
  assert.equal(result.rows.find(r => r.name === 'Partial')!.quantity, 4);
  assert.equal(result.rows.find(r => r.name === 'Partial')!.partialOrders, 1);
  assert.equal(result.missingProducts, 1);
});

test('dashboard progress counts each checkout once by current status without adding shipment stages together', () => {
  const records = [order('confirmed'), order('shipped', { status: 'shipped' }), order('delivered', { status: 'delivered' }),
    order('canceled', { status: 'canceled' }), order('declined-after', { status: 'declined' }),
    order('failed-attempt', { status: 'declined', attempt: true, checkoutOutcome: 'declined' }), order('hold', { status: 'pending_review' })];
  const result = dashboardProgress([...records, records[0]], range);
  assert.equal(result.total, 5);
  assert.deepEqual(result.segments.map(s => s.count), [1, 1, 1, 1, 1]);
  assert.equal(result.segments.reduce((total, s) => total + s.count, 0), result.total);
  assert.equal(dashboardProgress([], range).total, 0);
});

test('Orders scan summary separates completed, failed and incomplete sources and reports the latest completed scan', () => {
  const base: OrderWorkspace = { orders: [], settings: { accountIds: [], days: 30, automatic: false }, checkpoints: {} };
  const source = { id: 'a', label: 'Demo', type: 'email' as const, connected: true, days: 30, more: false, lastScan: '2026-11-08T11:59:00Z' };
  assert.deepEqual(scanSummary(base), { scanned: 0, failed: 0, incomplete: 0, lastScan: undefined });
  assert.deepEqual(scanSummary({ ...base, scanCoverage: [
    source, { ...source, id: 'b', lastScan: '2026-11-08T09:00:00Z' },
    { ...source, id: 'c', error: 'Token rejected', lastScan: undefined, more: true },
    { ...source, id: 'd', more: true }, { ...source, id: 'e', lastScan: 'invalid' },
  ] }), { scanned: 2, failed: 1, incomplete: 2, lastScan: Date.parse(source.lastScan) });
});

test('delivery tracker sorts dated ETAs, retains estimate text and separates past and missing dates', () => {
  const parcel = (tracking: string, expectedDelivery?: string) => ({ tracking, expectedDelivery, carrier: 'UPS' as const });
  const orders = [
    order('shipped', { status: 'shipped', updatedAt: '2026-12-30T14:00:00Z',
      packages: [parcel('a', 'Jan 2'), parcel('b', '2026-12-25'), parcel('c', 'Next week'), parcel('d', 'Feb 30')] }),
    order('ordered', { packages: [parcel('override', '2027-01-04'), parcel('other', '2027-01-03')],
      manualDetails: { packages: [parcel('override', 'Thursday, December 31, 2026')] } }),
    order('delivered', { status: 'delivered', packages: [parcel('ignore', '2027-01-02')] }),
    order('canceled', { status: 'canceled', packages: [parcel('ignore', '2027-01-02')] }),
    order('no-tracking', { status: 'shipped' }),
    order('not-yet-shipped'),
  ];
  const upcoming = upcomingDeliveries(orders, new Date(2026, 11, 31, 12));
  assert.deepEqual(upcoming.rows.map(row => [row.tracking, row.day]), [['override', '2026-12-31'], ['a', '2027-01-02'], ['other', '2027-01-03']]);
  assert.deepEqual(upcoming.estimates.map(row => [row.tracking, row.estimate]), [['c', 'Next week'], ['d', 'Feb 30']]);
  assert.equal(upcoming.missing, 1);
  assert.equal(upcoming.past, 1);
});

test('delivery navigation excludes completed parcels and keeps manual tracking overrides', () => {
  const shipped = order('pending', { status: 'shipped', packages: [{ tracking: 'pending-package', carrier: 'UPS' }] });
  const values = [shipped, { ...shipped },
    order('done', { status: 'shipped', packages: [{ tracking: 'done', status: 'delivered' }] }),
    order('manual', { manualDetails: { packages: [{ tracking: 'manual', carrier: 'FedEx' }] } }),
    order('cancel', { status: 'canceled', packages: [{ tracking: 'ignore' }] }),
    order('without-shipment')];
  assert.equal(deliveryCalendar(values).awaiting, 2);
  assert.deepEqual(values.filter(awaitingShipment).map(order => order.id), ['pending', 'pending', 'manual']);
  assert.equal(deliveryCalendar(values).days.size, 0);
});


test('the monthly tracker groups split shipments, keeping only moving parcels in the undated list', () => {
  const packages: OrderRecord['packages'] = [
    { tracking: 'label', status: 'pre_transit' },
    { tracking: 'waiting-one' }, { tracking: 'waiting-two' },
    { tracking: 'moving', status: 'shipped', expectedDelivery: 'Tomorrow', estimateAt: day },
    { tracking: 'arriving', status: 'out_for_delivery', expectedDelivery: 'November 7, 2026' },
    { tracking: 'unknown', status: 'in_transit', expectedDelivery: '3–5 business days' },
    { tracking: 'actual', status: 'delivered', expectedDelivery: '2026-11-07', deliveredAt: '2026-11-08' },
    { tracking: 'legacy-delivered', status: 'delivered', expectedDelivery: '2026-11-09' },
    { tracking: 'issue', status: 'exception' },
    { tracking: '  ', status: 'in_transit', expectedDelivery: '2026-11-07' },
  ];
  const split = order('split', { status: 'shipped', packages });
  const calendar = deliveryCalendar([split, order('canceled', { status: 'canceled', packages }), order('no-tracking')]);
  assert.deepEqual(calendar.undated.map(entry => entry.parcel?.tracking), ['unknown']);
  assert.equal(calendar.awaiting, 1, 'Multiple waiting parcels still lead to one order row');
  assert.deepEqual(calendar.days.get('2026-11-07')?.counts, { in_transit: 1, out_for_delivery: 1, delivered: 0 });
  assert.deepEqual(calendar.days.get('2026-11-08')?.parcels.map(entry => entry.parcel?.tracking), ['actual']);
  assert.equal(calendar.expectedByMonth.get('2026-11'), 2);
  assert.equal(calendar.days.has('2026-11-09'), false);
  assert.equal(awaitingShipment(order('label', { packages: [packages[0]] })), false);
  assert.equal(awaitingShipment(order('manual', { status: 'shipped', packages: [packages[1]], manualDetails: { shippingStatus: 'shipped', packages: [] } })), false);
});

test('the tracker recovers older delivery confirmations and counts all completed orders', () => {
  const legacyCarrier = order('legacy-carrier', { status: 'delivered', packages: [{
    tracking: 'legacy', status: 'delivered', statusSource: 'carrier', lastChecked: '2026-11-10T12:00:00Z',
    expectedDelivery: '2026-11-07',
  }] });
  const carrierDated = order('actual-date', { status: 'delivered', packages: [{
    tracking: 'dated', status: 'delivered', statusSource: 'carrier', lastChecked: '2026-11-10T12:00:00Z',
    deliveredAt: '2026-11-08',
  }] });
  const archivedManual = order('archived-manual', { status: 'delivered', manualDetails: {
    shippingStatus: 'delivered', updatedAt: '2026-11-09T12:00:00Z', packages: [],
  } });
  const deliveryNotice = order('delivery-notice', {
    status: 'delivered', deliveryReportedAt: '2026-11-11T12:00:00Z',
    packages: [{ tracking: 'one', status: 'in_transit' }, { tracking: 'two' }],
  });
  const needsDate = order('no-evidence-date', { status: 'delivered', updatedAt: '2026-11-12T12:00:00Z' });
  const calendar = deliveryCalendar([needsDate, archivedManual, legacyCarrier, carrierDated, deliveryNotice,
    { ...legacyCarrier }, order('canceled-with-tracking', { status: 'canceled', packages: legacyCarrier.packages })]);
  assert.equal(calendar.deliveredOrders, 5);
  assert.equal(calendar.days.has('2026-11-07'), false, 'An old ETA cannot become the delivered date.');
  assert.equal(calendar.days.get('2026-11-08')?.parcels[0].dateSource, 'actual');
  assert.equal(calendar.days.get('2026-11-09')?.parcels[0].dateSource, 'manual_save');
  assert.equal(calendar.days.get('2026-11-09')?.parcels[0].parcel, undefined);
  assert.equal(calendar.days.get('2026-11-10')?.parcels[0].dateSource, 'carrier_check');
  assert.equal(calendar.days.get('2026-11-11')?.counts.delivered, 1, 'A whole-order notice gives one calendar entry when the shipments have no usable dates.');
  assert.equal(calendar.days.get('2026-11-11')?.parcels[0].dateSource, 'email');
  assert.equal(calendar.days.has('2026-11-12'), false);
  assert.deepEqual(calendar.undated, []);
});

test('calendar handles leap months and crossing years, and delivery cards keep the parcel shipping name', () => {
  const february = monthDays(deliveryMonth('2024-01-31', 1));
  assert.equal(february.filter(date => date.getMonth() === 1).length, 29);
  assert.equal(february[0].getDay(), 0);
  assert.equal(february.at(-1)?.getDay(), 6);
  assert.equal(deliveryMonth('2026-12-31', 1).getFullYear(), 2027);
  assert.deepEqual(presetRange('last14', new Date(2026, 10, 21, 12)), { preset: 'last14', from: '2026-11-08', to: '2026-11-21' });
  assert.deepEqual(shippingRecipient(order('name', { recipientName: 'Main Buyer', shippingAddress: '123 Main Street' }),
    { tracking: 'test', shippingAddress: 'Avery Brooks, 2 Sample Drive, Wayne, NJ 07470' }), {
    name: 'Avery Brooks', address: '2 Sample Drive, Wayne, NJ 07470',
  });
});

test('stick-rate chart uses cumulative saved checkout outcomes, with duplicates, holds and declines excluded', () => {
  const first = order('first', { checkoutAt: '2026-11-02', orderedAt: '2026-11-02' });
  const laterCancel = order('late-cancel', { checkoutAt: '2026-11-04', status: 'canceled', canceledAt: '2026-11-10' });
  const values = [laterCancel, first, { ...first },
    order('second', { checkoutAt: '2026-11-04', status: 'delivered' }),
    order('earlier', { checkoutAt: '2026-10-01' }),
    order('decline', { checkoutOutcome: 'declined', status: 'declined', attempt: true }),
    order('hold', { status: 'pending_review' }),
    order('undated', { checkoutAt: undefined, orderedAt: undefined }),
  ];
  const trend = stickRateTrend(values, range);
  assert.deepEqual(trend, [
    { day: '2026-11-02', placed: 1, kept: 1, rate: 1 },
    { day: '2026-11-04', placed: 3, kept: 2, rate: 2 / 3 },
  ]);
  assert.equal(trend.at(-1)?.rate, reportSummary(values, range).stickRate);
  assert.deepEqual(stickRateTrend(values, { preset: 'day', from: '2026-11-04', to: '2026-11-04' }),
    [{ day: '2026-11-04', placed: 2, kept: 1, rate: .5 }]);
  assert.deepEqual(stickRateTrend(values, { preset: 'day', from: '2026-12-01', to: '2026-12-01' }), []);
});


test('share outcomes deduplicate records, filter retailers, and stay on the original checkout day', () => {
  const first = order('one', { checkoutAt: '2026-11-02', orderedAt: '2026-11-02' });
  const values = [first, { ...first },
    order('later-cancel', { checkoutAt: '2026-11-04', status: 'canceled', canceledAt: '2026-11-12' }),
    order('kept', { checkoutAt: '2026-11-04', status: 'shipped' }),
    order('other-retailer', { retailer: 'Menards', checkoutAt: '2026-11-04' }),
    order('earlier-cancel', { checkoutAt: '2026-10-01', status: 'canceled', canceledAt: '2026-11-04' }),
    order('decline', { status: 'declined', attempt: true, checkoutOutcome: 'declined' }),
  ];
  const data = dashboardShareData(values, range, 'Target');
  assert.equal(data.successful, 2);
  assert.equal(data.failed, 2);
  assert.equal(data.totalOrders, 4);
  assert.equal(data.successRate, .5);
  assert.equal(dashboardShareData(values, { preset: 'day', from: '2026-11-12', to: '2026-11-12' }, '').totalOrders, 0);
});

test('share recap uses actual unit prices, descending quantities and ceiling totals without mutating stored orders', () => {
  const specs = [
    { name: 'Pokémon Trading Card Game: Unova Heavy Hitters Premium Collection', qty: 4, cents: 7999 },
    { name: 'Pokémon Trading Card Game: 30th Celebration Tin 4pk (Sylveon or Greninja) · Styles May Vary', qty: 6, cents: 2499 },
    { name: 'Pokémon Trading Card Game: 30th Celebration Binder Collection', qty: 12, cents: 3999 },
  ];
  const values = specs.flatMap((spec, i) => Array.from({ length: spec.qty }, (_, j) => order(`recap-${i}-${j}`, {
    amount: { cents: spec.cents, currency: 'USD' }, products: [{ name: spec.name, sku: `sku-${i}`, quantity: 1, unitPrice: { cents: spec.cents, currency: 'USD' } }],
  })));
  values.push(...Array.from({ length: 9 }, (_, i) => order(`failed-${i}`, { status: i < 4 ? 'canceled' : 'declined', checkoutOutcome: i < 4 ? 'succeeded' : 'declined' })));
  const original = JSON.stringify(values), data = dashboardShareData(values, range, '');
  assert.equal(data.totalOrders, 31); assert.equal(data.successful, 22); assert.equal(data.failed, 9);
  assert.equal(data.successRate, 22 / 31); assert.equal(data.quantity, 22);
  assert.deepEqual(data.spend, [{ currency: 'USD', cents: 94978 }]);
  assert.equal(shareRoundedMoney(data.spend[0]), '$950');
  assert.deepEqual(data.items.map(item => [item.quantity, item.unitPrice?.cents]), [[12, 3999], [6, 2499], [4, 7999]]);
  assert.equal(JSON.stringify(values), original);
  assert.equal(shareRoundedMoney({ currency: 'USD', cents: 142469 }), '$1,425');
  assert.equal(shareRoundedMoney({ currency: 'USD', cents: 10000 }), '$100');
  assert.equal(shareRoundedMoney({ currency: 'EUR', cents: 1 }), '€0');
  assert.equal(shareRoundedMoney({ currency: 'CAD', cents: 1234 }), 'CA$12');
  assert.equal(shareRoundedMoney({ currency: 'CAD', cents: 1250 }), 'CA$13');
  assert.equal(shareDisplayName('  KING\u200bHABIBI\n  Test  '), 'KINGHABIBI Test');
  // Broadened PII stripping: inline Order # / UPS / USPS tracking tokens are removed without mangling SKUs.
  const stripped = dashboardShareData([
    order('o-pii', {
      products: [{ name: 'Collector Box Order #987654321 1Z999AA10123456784 9400115901047177598206', quantity: 1 }],
    })
  ], range, '');
  assert.doesNotMatch(stripped.items[0].name, /987654321|1Z999AA10123456784|9400115901047177598206/);
  assert.match(stripped.items[0].name, /^Collector Box /);
});

test('recap does not invent unit prices from order totals or mix conflicting currencies and prices', () => {
  const product = (name: string, extra = {}) => ({ name, sku: name, quantity: 2, ...extra });
  const values = [order('prices', { products: [
    product('derived', { lineTotal: { currency: 'USD', cents: 4998 } }),
    product('indivisible', { lineTotal: { currency: 'USD', cents: 4999 } }),
    product('unknown'), product('varies', { unitPrice: { currency: 'USD', cents: 100 } }),
    product('currencies', { unitPrice: { currency: 'USD', cents: 100 } }),
    product('incomplete', { unitPrice: { currency: 'USD', cents: 100 } }),
  ] }), order('more-prices', { products: [
    product('varies', { unitPrice: { currency: 'USD', cents: 101 } }),
    product('currencies', { unitPrice: { currency: 'EUR', cents: 100 } }), product('incomplete'),
  ] })];
  const items = new Map(dashboardShareData(values, range, '').items.map(item => [item.name, item]));
  assert.deepEqual(items.get('derived')?.unitPrice, { currency: 'USD', cents: 2499 });
  for (const name of ['indivisible', 'unknown', 'varies', 'currencies']) assert.equal(items.get(name)?.unitPrice, undefined, name);
  assert.deepEqual(items.get('incomplete')?.unitPrice, { currency: 'USD', cents: 100 });
  assert.equal(items.get('varies')?.variedPrices, true);
  assert.equal(items.get('currencies')?.variedPrices, true);
});

test('recap prioritizes manual unit price, then source unit price, then the order total without recorded/unavailable labels', () => {
  const product = (name: string, cents = 5999, quantity = 1) => ({ name, sku: name, photoIdentity: name, quantity, unitPrice: { cents, currency: 'USD' }, priceSource: 'email' as const });
  const values = [
    order('manual-total', { products: [product('Trainer box')], manualDetails: { amount: { cents: 6396, currency: 'USD' }, packages: [] } }),
    order('receipt-copy', { products: [product('Trainer box')] }),
    order('explicit-item', { products: [product('Item override')], manualDetails: { amount: { cents: 7000, currency: 'USD' }, itemPrices: [{ identity: 'Item override', amount: { cents: 4999, currency: 'USD' } }], packages: [] } }),
    order('pair-total', { products: [product('Two-pack purchase', 1999, 2)], manualDetails: { amount: { cents: 4798, currency: 'USD' }, packages: [] } }),
    order('fallback-total', { products: [{ name: 'No unit price', quantity: 2 }], manualDetails: { amount: { cents: 4798, currency: 'USD' }, packages: [] } }),
    order('source-total', { products: [{ name: 'Receipt total only', quantity: 2 }], amount: { cents: 3250, currency: 'USD' } }),
    order('zero-entry', { products: [{ name: 'Free item', quantity: 1 }], manualDetails: { amount: { cents: 0, currency: 'USD' }, packages: [] } }),
    order('missing-price', { products: [{ name: 'Unknown item', quantity: 1 }], amount: undefined }),
    order('mixed-basket', { products: [{ name: 'Basket item A', quantity: 1 }, { name: 'Basket item B', quantity: 1 }], manualDetails: { amount: { cents: 10000, currency: 'USD' }, packages: [] } }),
  ];
  const original = JSON.stringify(values), data = dashboardShareData(values, range, '');
  const prices = new Map(data.items.map(item => [item.name, shareItemPrice(item)]));
  assert.equal(prices.get('Trainer box'), '$59.99 each', 'A known unit price wins over a manual order total');
  assert.equal(prices.get('Item override'), '$49.99 each');
  assert.equal(prices.get('Two-pack purchase'), '$19.99 each');
  assert.equal(prices.get('No unit price'), '$47.98 / order', 'The fallback keeps the entered total unchanged');
  assert.equal(prices.get('Receipt total only'), '$32.50 / order');
  assert.equal(prices.get('Free item'), '$0.00 / order');
  assert.equal(prices.get('Unknown item'), '—');
  assert.equal(prices.get('Basket item A'), '$100.00 / order', 'A basket total stays labelled per order, never per item');
  assert.ok([...prices.values()].every(label => !/recorded|unavailable/i.test(label)));
  assert.equal(JSON.stringify(values), original, 'Sharing never rewrites the user\'s entries');
});


test('order detail provenance describes the actual outcome without confusing a cancellation or review hold for a confirmation', () => {
  const source: OrderSource = { id:'s1',accountId:'a1',accountEmail:'test@example.test',messageId:'m1',subject:'Sample cancellation',from:'shop@example.test',text:'Canceled',kind:'canceled',partial:false };
  assert.equal(orderSourceLabel(order('c',{status:'canceled',coverage:'matched',sources:[source]})), 'Cancellation reported via Email');
  assert.equal(orderSourceLabel(order('d',{status:'declined',coverage:'discord_only',sources:[{...source,type:'discord',kind:'declined'}]})), 'Decline reported via Discord');
  assert.equal(orderSourceLabel(order('h',{status:'pending_review',coverage:'discord_only',sources:[]})), 'Review hold recorded');
  assert.equal(orderSourceLabel(order('o',{status:'ordered',coverage:'matched'})), 'Confirmed via Email + Discord');
  assert.equal(orderSourceLabel(order('m',{status:'ordered',checkoutEvidence:'manual'})), 'Manually confirmed');
  assert.equal(orderSourceLabel(order('unknown',{status:'ordered',checkoutOutcome:'unknown',checkoutEvidence:undefined,coverage:'email_only'})), 'Order confirmation not recorded');
  assert.equal(orderSourceLabel(order('unknown-with-source',{status:'shipped',checkoutOutcome:'unknown',checkoutEvidence:undefined,sources:[{...source,kind:'shipped'}]})), 'Order reported via Email');
});

test('shipping hints use recorded estimates and dates, not stale future estimates for finished orders',()=>{
  const parcel={tracking:'TEST-PARCEL',status:'in_transit' as const,expectedDelivery:'Arriving tomorrow',estimateAt:'2026-11-27'};
  const active=order('relative',{status:'shipped',packages:[parcel]});
  const display=parcelDeliveryDisplay(active,parcel)!;
  assert.equal(display.day,'2026-11-28');
  assert.equal(display.label,'Estimated delivery');
  assert.equal(orderDeliveryHint(active),'Expected '+display.value);
  assert.ok(deliveryCalendar([active]).days.has(display.day!));
  const ambiguous={...parcel,expectedDelivery:'By end of day',estimateAt:undefined};
  assert.equal(parcelDeliveryDisplay(active,ambiguous)?.value,'By end of day');
  assert.equal(orderDeliveryHint({...active,packages:[ambiguous]}),'Estimate: By end of day');
  assert.equal(orderDeliveryHint({...active,status:'canceled'}),undefined);
  assert.equal(parcelDeliveryDisplay({...active,status:'canceled'},parcel),undefined);
  const finished={...parcel,status:'delivered' as const,deliveredAt:'2026-11-26'};
  const delivered={...active,status:'delivered' as const,packages:[finished]};
  const deliveredTiming=parcelDeliveryDisplay(delivered,finished)!;
  assert.equal(deliveredTiming.day,'2026-11-26');
  assert.equal(deliveredTiming.label,'Delivered');
  assert.equal(orderDeliveryHint(delivered),'Delivered '+deliveredTiming.value);
  const checked={...finished,deliveredAt:undefined,statusSource:'carrier' as const,lastChecked:'2026-11-27'};
  assert.equal(parcelDeliveryDisplay(delivered,checked)?.label,'Delivery reported');
  assert.equal(shippingRecipient({...active,assignment:{kind:'manual',name:'Original recipient',shippingAddress:'1 Sample Road'}},{tracking:'t',shippingAddress:'2 Sample Road'}).name,undefined);
});


test('email to order links require an exact saved mailbox and message identity', () => {
  const source: OrderSource = { id:'s1',accountId:'a1',accountEmail:'test@example.test',messageId:'m1',subject:'Sample order',from:'shop@example.test',text:'Order',kind:'ordered',partial:false };
  const linked=order('a',{sources:[source]});
  assert.deepEqual(linkedOrderIds([linked,order('b',{sources:[{...source,accountId:'a2'}]}),order('c',{sources:[{...source,type:'discord'}]})],'a1','m1'),['a']);
  assert.deepEqual(linkedOrderIds([linked],'a2','m1'),[]);
  assert.deepEqual(linkedOrderIds([linked],'a1','unknown'),[]);
  assert.deepEqual(linkedOrderIds([linked,order('same',{sources:[source]})],'a1','m1'),['a','same']);
  const earlier={...linked,updatedAt:'2026-11-27T12:00:00Z'};
  const latest={...earlier,id:'canonical',status:'canceled' as const,updatedAt:'2026-11-27T12:05:00Z'};
  assert.deepEqual(linkedOrderIds([earlier,latest],'a1','m1'),['canonical'],'duplicate saved records resolve to their current canonical order');
});

test('saved dashboard date range restores relative presets freshly and keeps valid custom ranges', () => {
  const dec5 = new Date('2026-12-05T15:00:00Z');
  const restored7 = parseSavedReportRange(JSON.stringify({ preset: 'last7', from: '2026-11-28', to: '2026-12-04' }), 'last30', dec5);
  assert.deepEqual(restored7, presetRange('last7', dec5));
  const restoredCustom = parseSavedReportRange(JSON.stringify({ preset: 'custom', from: '2026-11-01', to: '2026-11-15' }), 'last30', dec5);
  assert.deepEqual(restoredCustom, { preset: 'custom', from: '2026-11-01', to: '2026-11-15' });
  const restoredInvalid = parseSavedReportRange('{"preset":"custom","from":"2026-12-10","to":"2026-12-01"}', 'last30', dec5);
  assert.deepEqual(restoredInvalid, presetRange('last30', dec5));
  const restoredCorrupt = parseSavedReportRange('not-json', 'last30', dec5);
  assert.deepEqual(restoredCorrupt, presetRange('last30', dec5));
});

test('dashboard products merge accented SKU rows with unaccented no-SKU Discord rows on the same retailer while keeping distinct SKUs separate', () => {
  const records = [
    order('pkc-1', {
      retailer: 'Pokémon Center',
      products: [{ name: 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)', sku: '10-10740-108', quantity: 3, photo: 'data:image/png;base64,AAA' }]
    }),
    order('pkc-2', {
      retailer: 'Pokémon Center',
      products: [{ name: 'Pokemon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)', quantity: 3 }]
    }),
  ];
  const result = dashboardProducts(records, range);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].name, 'Pokémon TCG: Mega Evolution-Flowing Fists Booster Bundle (6 Packs)');
  assert.equal(result.rows[0].sku, '10-10740-108');
  assert.equal(result.rows[0].quantity, 6);
  assert.equal(result.rows[0].photo, 'data:image/png;base64,AAA');
  assert.deepEqual(result.rows[0].orderIds, ['pkc-1', 'pkc-2']);
});

test('dashboard products unify reordered parenthetical Costco titles across email and Discord orders while keeping Day/Night and distinct items separate', () => {
  assert.equal(
    sameRetailerProduct(
      { name: 'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration', sku: '2007498' },
      { name: 'Pokemon TCG: 30th Celebration Figure Collection, 2-pack (Mew & Mewtwo Bundle)' }
    ),
    true
  );
  assert.equal(
    sameRetailerProduct(
      { name: 'Pokemon TCG: 30th Celebration Mini Tin – Pikachu (Night)' },
      { name: 'Pokemon TCG: 30th Celebration Mini Tin – Pikachu (Day)' }
    ),
    false
  );
  assert.equal(
    sameRetailerProduct(
      { name: 'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration', sku: '2007498' },
      { name: 'Pokémon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack', sku: '2007497' }
    ),
    false
  );

  const figureEmailOrders = Array.from({ length: 7 }, (_, i) =>
    order(`costco-fig-${i + 1}`, {
      retailer: 'Costco',
      products: [{
        name: 'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration',
        sku: '2007498',
        quantity: 1,
        photo: 'data:image/jpeg;base64,FIG'
      }]
    })
  );
  const figureDiscordPendingEmail = order('costco-fig-8', {
    retailer: 'Costco',
    checkoutEvidence: 'discord',
    products: [{
      name: 'Pokemon TCG: 30th Celebration Figure Collection, 2-pack (Mew & Mewtwo Bundle)',
      quantity: 1
    }]
  });
  const etbOrders = Array.from({ length: 6 }, (_, i) =>
    order(`costco-etb-${i + 1}`, {
      retailer: 'Costco',
      products: [{
        name: 'Pokémon TCG: 30th Celebration Elite Trainer Box and Booster Bundle, 2-pack',
        sku: '2007497',
        quantity: 1
      }]
    })
  );

  const result = dashboardProducts([...figureEmailOrders, figureDiscordPendingEmail, ...etbOrders], range);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].name, 'Pokemon TCG: 2-Pack Figure Collection - 30th Celebration');
  assert.equal(result.rows[0].sku, '2007498');
  assert.equal(result.rows[0].quantity, 8);
  assert.equal(result.rows[0].photo, 'data:image/jpeg;base64,FIG');
  assert.equal(result.rows[0].orderIds.length, 8);
  assert.equal(result.rows[1].sku, '2007497');
  assert.equal(result.rows[1].quantity, 6);
});
