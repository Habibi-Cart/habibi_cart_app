import type { OrderMoney, OrderProduct, OrderRecord } from '../types/orders';
import { checkout, cohortDate, comparableProductName, dashboardProducts, inRange, presetRange, sumMoney, uniqueOrders, usableAmount, validRange, type ReportRange } from './order-reporting';

export const shareItemLimit = 6;
export const sharePageCount = (data: DashboardShareData) => Math.max(1, Math.ceil(data.items.length / shareItemLimit));
export const sharePage = (data: DashboardShareData) => Math.min(sharePageCount(data) - 1, Math.max(0, Math.trunc(data.page || 0)));
export const sharePageItems = (data: DashboardShareData) => data.items.slice(sharePage(data) * shareItemLimit, (sharePage(data) + 1) * shareItemLimit);
export interface DashboardShareItem {
  name: string; retailer: string; quantity: number; unknownQuantity: boolean; photo?: string;
  unitPrice?: { cents: number; currency: string }; variedPrices?: boolean; priceDisplay?: string;
}

export interface DashboardShareData {
  page?: number;
  period: string;
  retailer: string;
  totalOrders: number;
  successful: number;
  failed: number;
  successRate?: number;
  spend: { currency: string; cents: number }[];
  missingAmounts: number;
  quantity: number;
  quantityIncomplete: boolean;
  items: DashboardShareItem[];
}

// Unknown retailer strings can come directly from an imported notification.
const publicRetailers = new Set([
  'Academy Sports', 'Academy Sports + Outdoors', 'Amazon', 'Best Buy', 'Costco', 'Costco Wholesale',
  'GameStop', "Lowe's", 'Menards', 'Nike', 'Pokémon Center', "Sam's Club", 'Target', 'Walmart',
]);
const retailerLabel = (name: string, fallback: string) => publicRetailers.has(name) ? name : fallback;
const shareDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const shareMoney = (value: { currency: string; cents: number }) => new Intl.NumberFormat('en-US', { style: 'currency', currency: value.currency, currencyDisplay: 'symbol' }).format(value.cents / 100);
export const shareItemPrice = (item: DashboardShareItem) => item.priceDisplay || (item.unitPrice ? shareMoney(item.unitPrice) + ' each' : '—');
export const shareRoundedMoney = (value: { currency: string; cents: number }) => new Intl.NumberFormat('en-US', { style: 'currency', currency: value.currency, currencyDisplay: 'symbol', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(Math.round(value.cents / 100));
export const shareDisplayName = (value: string) => value.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);

function sharePeriod(range: ReportRange) {
  if (range.preset === 'all') return 'All saved history';
  if (!validRange(range)) return 'Invalid date range';
  const start = shareDate.format(new Date(range.from + 'T00:00:00Z'));
  if (range.from === range.to) return start;
  return start + ' – ' + shareDate.format(new Date(range.to + 'T00:00:00Z'));
}

function shareItemName(name: string) {
  const text = name.normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\b(?:https?:\/\/|www\.|mailto:)\S+/gi, '[link omitted]')
    .replace(/[\p{L}\p{N}._+%'~-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[email omitted]')
    .replace(/(?<!\d)\+\d[\d ().-]{6,20}\d(?!\d)|(?<!\d)(?:1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?!\d)/g, '[phone omitted]')
    .replace(/\b(?:contact|e-?mail|phone|ship to|(?:shipping|billing|delivery) address|profile|tracking (?:id|number)|order (?:id|number))\s*:\s*[^;|]+/gi, '[details omitted]')
    .replace(/\b(?:order|tracking)\s*(?:#|no\.?|number|id)\s*[:#-]?\s*[a-z0-9][a-z0-9-]{3,}/gi, '[order omitted]')
    .replace(/\b1Z[A-Z0-9]{16}\b/gi, '[tracking omitted]')
    .replace(/(?<!\d)9[2-5]\d{18,21}(?!\d)/g, '[tracking omitted]')
    .replace(/\s+/g, ' ').trim();
  return text || 'Unnamed item';
}

export function dashboardShareData(orders: OrderRecord[], range: ReportRange, retailer: string): DashboardShareData {
  const scoped = retailer ? orders.filter(order => order.retailer === retailer) : orders;
  // Each record belongs to one outcome, scoped by its checkout/first-observed day.
  // A later cancellation cannot move the original checkout to a new recap day.
  const outcomes = uniqueOrders(scoped).filter(order => inRange(cohortDate(order) || order.declinedAt || order.canceledAt, range));
  const successful = outcomes.filter(order => checkout(order) === 'succeeded' && ['ordered', 'shipped', 'delivered'].includes(order.status));
  const failed = outcomes.filter(order => order.status === 'canceled' || order.status === 'declined');
  const totalOrders = successful.length + failed.length;
  const amounts = successful.map(usableAmount);
  const { rows, missingProducts } = dashboardProducts(successful, presetRange('all'));
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const validMoney = (value?: OrderMoney): value is OrderMoney & { currency: string } => !!value && Number.isSafeInteger(value.cents) && value.cents >= 0 && /^[A-Z]{3}$/.test(value.currency ?? '');
  function unitPrice(product: OrderProduct): (OrderMoney & { currency: string }) | undefined {
    if (validMoney(product.unitPrice)) return product.unitPrice;
    if (validMoney(product.lineTotal) && Number.isSafeInteger(product.quantity) && product.quantity! > 0 && product.lineTotal.cents % product.quantity! === 0) return { ...product.lineTotal, cents: product.lineTotal.cents / product.quantity! };
  }
  const items = rows.map(row => ({
    name: shareItemName(row.name),
    retailer: retailerLabel(row.retailer, 'Other retailer'),
    quantity: row.quantity,
    unknownQuantity: row.unknownLines > 0,
    ...(row.photo && { photo: row.photo }),
    ...(() => {
      const matches = successful.filter(order => row.orderIds.includes(order.id)).flatMap(order => order.products.filter(product => row.sku ? (product.sku ? normalize(product.sku) === normalize(row.sku) : comparableProductName(product.name) === comparableProductName(row.name)) : !product.sku && comparableProductName(product.name) === comparableProductName(row.name)).map(product => ({ order, product })));
      const manualEach = matches.flatMap(({ order, product }) => {
        const saved = order.manualDetails?.itemPrices?.find(item => item.identity === product.photoIdentity)?.amount;
        const price = validMoney(saved) ? saved : product.priceSource === 'manual' ? unitPrice(product) : undefined;
        return validMoney(price) ? [price] : [];
      });
      // Prefer a manual unit price, then a known purchase unit price. Only fall
      // back to the unchanged order total when no unit price is available.
      const sourceEach = matches.map(({ product }) => unitPrice(product)).filter(validMoney);
      const manualTotals = matches.map(({ order }) => order.manualDetails?.amount).filter(validMoney);
      const totals = manualTotals.length ? manualTotals : matches.map(({ order }) => usableAmount(order)).filter(validMoney);
      const perOrder = manualEach.length === 0 && sourceEach.length === 0;
      const prices = manualEach.length ? manualEach : sourceEach.length ? sourceEach : totals;
      const known = new Map(prices.filter(validMoney).map(price => [price.currency + ':' + price.cents, price]));
      const grouped = new Map<string, number[]>();
      for (const price of known.values()) grouped.set(price.currency, [...(grouped.get(price.currency) || []), price.cents]);
      const priceDisplay = [...grouped].map(([currency, cents]) => {
        const low = Math.min(...cents), high = Math.max(...cents);
        return shareMoney({ currency, cents: low }) + (high !== low ? '–' + shareMoney({ currency, cents: high }) : '') + (perOrder ? ' / order' : ' each');
      }).join(' · ');
      if (known.size > 1) return { variedPrices: true, priceDisplay };
      return known.size === 1 ? { ...(!perOrder && { unitPrice: [...known.values()][0] }), ...(perOrder && { priceDisplay }) } : {};
    })(),
  }));
  return {
    period: sharePeriod(range),
    retailer: retailer ? retailerLabel(retailer, 'Selected retailer') : 'All retailers',
    totalOrders, successful: successful.length, failed: failed.length,
    successRate: totalOrders ? successful.length / totalOrders : undefined,
    spend: sumMoney(amounts),
    missingAmounts: amounts.filter(amount => !amount).length,
    quantity: items.reduce((sum, item) => sum + item.quantity, 0),
    quantityIncomplete: missingProducts > 0 || items.some(item => item.unknownQuantity),
    items,
  };
}
