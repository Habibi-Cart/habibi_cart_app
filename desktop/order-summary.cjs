function orderParcels(order) {
  const manual = order.manualDetails?.packages ?? [];
  const parcels = [...manual.map(parcel => {
    const source = order.packages?.find(p => p.tracking === parcel.tracking);
    return { ...source, ...parcel, expectedDelivery: parcel.expectedDelivery || source?.expectedDelivery };
  }), ...(order.packages ?? []).filter(p => !manual.some(m => m.tracking === p.tracking))];
  const events = (order.events ?? []).filter(event => event.source?.type !== 'discord' && !event.unconfirmed)
    .sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? ''));
  return parcels.map(parcel => {
    const update = order.trackingUpdates?.[parcel.carrier + ':' + parcel.tracking];
    const matched = events.filter(event => event.packages?.some(p => p.tracking === parcel.tracking));
    const parcelEmails = parcels.length === 1
      ? events.filter(event => matched.includes(event) || (!event.packages?.length && !event.partial))
      : matched;
    const email = parcelEmails.findLast(event => event.fulfillmentStatus);
    const delivered = parcelEmails.find(event => event.fulfillmentStatus === 'delivered' && event.kind === 'delivered');
    const estimateEmail = matched.findLast(event => event.packages.some(p => p.tracking === parcel.tracking && p.expectedDelivery));
    const quotedEstimate = estimateEmail?.packages.find(p => p.tracking === parcel.tracking && p.expectedDelivery)?.expectedDelivery;
    const arrival = email?.fulfillmentStatus === 'out_for_delivery' &&
      email.source?.subject?.match(/\b(?:arrives|arriving)\s+(today|tomorrow)\b/i)?.[1];
    const useArrival = arrival && email.occurredAt && (!estimateEmail || email.occurredAt > estimateEmail.occurredAt);
    const manualParcel = manual.find(p => p.tracking === parcel.tracking);
    const manualEstimate = manualParcel?.expectedDelivery;
    const manuallyDeliveredAt = manualParcel?.deliveredAt || order.manualDetails?.deliveredAt;
    const addressEmail = matched.findLast(event => event.shippingAddress);
    const names = matched.findLast(event => event.packages.length === 1 && ['shipped', 'delivered'].includes(event.kind) && event.products?.length)?.products.map(product => product.name);
    return { ...parcel, ...update, expectedDelivery: manualEstimate || update?.expectedDelivery || (useArrival ? arrival : quotedEstimate) || parcel.expectedDelivery,
      estimateAt: manualEstimate ? manualParcel.estimateAt || order.manualDetails.updatedAt : update?.expectedDelivery ? update.lastChecked : useArrival ? email.occurredAt : estimateEmail?.occurredAt,
      deliveredAt: update?.deliveredAt || delivered?.occurredAt || manuallyDeliveredAt,
      deliveredDateSource: update?.deliveredAt ? 'actual' : delivered?.occurredAt ? 'email' : manuallyDeliveredAt ? 'manual' : undefined,
      ...(addressEmail && { shippingAddress: addressEmail.shippingAddress, recipientName: addressEmail.recipientName }),
      ...(names?.length && { productNames: [...new Set(names)] }),
      ...(manualEstimate && { expectedDeliverySource: 'manual' }),
      ...(!manualEstimate && update?.expectedDelivery && { expectedDeliverySource: 'carrier' }),
      ...(parcel.status && { status: parcel.status, statusSource: 'manual' }),
      ...(!parcel.status && update?.status && { statusSource: 'carrier' }),
      ...(!parcel.status && !update?.status && email && { status: email.fulfillmentStatus, statusSource: 'email' }),
      ...(!parcel.status && update?.status !== 'delivered' && delivered && { status: 'delivered', statusSource: 'email' }),
      ...(order.manualDetails?.shippingStatus === 'delivered' && { status: 'delivered', statusSource: 'manual' }) };
  });
}
function shippingSummary(order) {
  const { manualDetails } = order;
  const status = order.status === 'pending_review' && order.manualConfirmation ? 'ordered' : order.status;
  if (!order.attempt && (status === 'ordered' || status === 'shipped')) {
    if (manualDetails?.shippingStatus === 'delivered') return { status: 'delivered', shippingStatusSource: 'manual' };
    const parcels = orderParcels(order);
    const source = parcels.some(p => p.statusSource === 'manual') ? 'manual' : parcels.some(p => p.statusSource === 'carrier') ? 'carrier' : 'email';
    if (parcels.length && parcels.every(p => p.status === 'delivered')) return { status: 'delivered', shippingStatusSource: source };
    if (parcels.some(p => p.status && p.status !== 'pre_transit')) return { status: 'shipped', shippingStatusSource: source };
    if (status === 'ordered') {
      if (manualDetails?.shippingStatus === 'shipped') return { status: 'shipped', shippingStatusSource: 'manual' };
      if (manualDetails?.packages?.length) return { status: 'shipped', shippingStatusSource: 'tracking' };
    }
  }
  return { status };
}

// Checkout history comes from source evidence. Manual shipping only affects the current status.
function orderSummary(order) {
  const events = [...(order.events ?? [])].sort((a, b) => (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '') || a.id.localeCompare(b.id));
  const whole = events.filter(e => !e.partial && !e.unconfirmed);
  const purchased = whole.filter(e => e.kind === 'ordered');
  const fulfilled = whole.filter(e => (e.kind === 'shipped' || e.kind === 'delivered') && e.source?.type !== 'discord');
  const confirmed = purchased.length ? purchased : fulfilled;
  const first = kind => whole.find(e => e.kind === kind)?.occurredAt;
  const last = kind => whole.filter(e => e.kind === kind).at(-1)?.occurredAt;
  const actionableIssues = (order.issues ?? []).filter(issue =>
    (!order.attempt || !/Declined checkout attempt|Discord notification only|Order confirmation with a total has not been found/i.test(issue)) &&
    (!order.manualDetails?.amount || !/Order total was not found|Order confirmation with a total has not been found|Currency is not explicit/i.test(issue)));
  const reviewPriority = actionableIssues.some(i => /conflict|disagree|multiple|ambiguous|not reconcile|partial|uncertain|unconfirmed|not a confirmed/i.test(i)) ? 'conflict' : actionableIssues.length ? 'missing' : 'none';
  return {
    ...shippingSummary(order),
    checkoutOutcome: confirmed.length || order.manualConfirmation ? 'succeeded' : order.attempt || whole.some(e => e.kind === 'declined') ? 'declined' : whole.some(e => e.kind === 'pending_review') ? 'pending_review' : 'unknown',
    checkoutEvidence: confirmed.some(e => e.source?.type !== 'discord') ? 'email' : confirmed.length ? 'discord' : order.manualConfirmation ? 'manual' : undefined,
    checkoutAt: confirmed.find(e => e.purchaseAt)?.purchaseAt ?? confirmed[0]?.occurredAt ?? order.manualConfirmation?.checkoutAt ?? first('declined') ?? first('pending_review'),
    checkoutDateBasis: confirmed.find(e => e.purchaseAt)?.dateBasis ?? confirmed[0]?.dateBasis ?? 'first-observed',
    canceledAt: last('canceled'), declinedAt: last('declined'), refundedAt: last('refunded'),
    deliveryReportedAt: whole.find(event => event.kind === 'delivered' && event.source?.type !== 'discord' && event.occurredAt)?.occurredAt,
    firstSeenAt: events.map(e => e.source.receivedAt || e.occurredAt).filter(Boolean).sort()[0], reviewPriority, actionableIssues,
    needsReview: actionableIssues.length > 0 && order.reviewedVersion !== order.fingerprint
  };
}
module.exports = { orderSummary, orderParcels };
