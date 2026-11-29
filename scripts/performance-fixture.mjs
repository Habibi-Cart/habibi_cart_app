// Deterministic, fictional references only; never reads the desktop library.
export const benchmarkGroup = { id: 'benchmark', name: 'Benchmark', color: '#6366f1', createdAt: 'original' };
export const benchmarkCard = { id: 'fictional-card', nickname: 'Fictional reference', brand: 'Visa', cardholderName: 'Jane Doe', last4: '0000', expirationMonth: '12', expirationYear: '2030', createdAt: 'original' };
export function benchmarkProfiles(quantity) {
  return Array.from({ length: quantity }, (_, i) => {
    const p = { id: `bench-${i}`, profileName: `Benchmark ${String(i).padStart(5, '0')}`, groupId: benchmarkGroup.id, email: `fictional${i}@example.invalid`, onlyOneCheckout: true,
      shippingFirstName: 'John', shippingLastName: 'Smith', shippingName: 'John Smith', shippingPhone: '8455550100', shippingAddress1: `${100 + i} Main Street`, shippingAddress2: 'Apt 100', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US', shippingAddressType: 'apartment',
      billingSameAsShipping: false, billingFirstName: 'Jane', billingLastName: 'Doe', billingName: 'Jane Doe', billingPhone: '8455550199', billingAddress1: '500 Billing Road', billingAddress2: 'Suite 007', billingCity: 'Troy', billingState: 'NY', billingZip: '12180', billingCountry: 'US',
      cardId: benchmarkCard.id, cardNickname: benchmarkCard.nickname, cardType: benchmarkCard.brand, nameOnCard: benchmarkCard.cardholderName, cardNumberLast4: benchmarkCard.last4, expirationMonth: benchmarkCard.expirationMonth, expirationYear: benchmarkCard.expirationYear,
      baseAddress: { address1: `${100 + i} Main Street`, address2: 'Apt 100' }, uniqueFields: [], status: 'complete', createdAt: 'original', updatedAt: 'original' };
    if (i % 3 !== 2) p.coreIdentity = { firstName: 'Jane', lastName: 'Doe', billingName: 'Jane Doe', phone: p.billingPhone, email: p.email, payment: Object.fromEntries(['cardId', 'cardNickname', 'cardType', 'nameOnCard', 'cardNumberLast4', 'expirationMonth', 'expirationYear'].map(key => [key, p[key]])) };
    if (i % 3 === 0) p.creationFlow = 'unified';
    return p;
  });
}
