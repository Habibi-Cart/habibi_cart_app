export const orderDataColumns = [
  { id: 'order', label: 'Order', width: 180, min: 128, compactMin: 96 },
  { id: 'date', label: 'Date', width: 104, min: 64, compactMin: 46 },
  { id: 'retailer', label: 'Retailer', width: 120, min: 72, compactMin: 40 },
  { id: 'items', label: 'Items', width: 56, min: 40, compactMin: 34, numeric: true },
  { id: 'total', label: 'Total', width: 96, min: 72, compactMin: 58, numeric: true },
] as const;
export type OrderColumn = typeof orderDataColumns[number];
export type OrderColumnWidths = Partial<Record<OrderColumn['id'], number>>;
export type OrderColumnLayout = 'full' | 'details';
export type OrderColumnLayouts = Record<OrderColumnLayout, OrderColumnWidths>;
export function restoreOrderColumnLayouts(serialized: string | null): OrderColumnLayouts {
  const layouts: OrderColumnLayouts = { full: {}, details: {} };
  try {
    const record = JSON.parse(serialized ?? '{}');
    for (const mode of ['full', 'details'] as const) {
      const saved = record?.version === 3 ? record.layouts?.[mode] : record?.version === 2 && mode === 'full' ? record.widths : {};
      for (const column of orderDataColumns) {
        const value = saved?.[column.id];
        if (typeof value === 'number' && Number.isFinite(value)) layouts[mode][column.id] = Math.max(1, Math.min(4096, Math.round(value)));
      }
    }
  } catch { /* Invalid or older preferences use the normal table layout. */ }
  return layouts;
}
export const fixedOrderColumns = { selection: 30, status: 112, actions: 40 };
export const orderFixedWidth = Object.values(fixedOrderColumns).reduce((sum, width) => sum + width, 0);
const sum = (widths: OrderColumnWidths) => orderDataColumns.reduce((total, column) => total + (widths[column.id] ?? 0), 0);
export function orderColumnMinimums(viewport: number): Record<OrderColumn['id'], number> {
  const available = Math.max(orderDataColumns.length, Math.round(viewport) - orderFixedWidth);
  const compact = orderDataColumns.reduce((total, column) => total + column.compactMin, 0);
  const normal = orderDataColumns.reduce((total, column) => total + column.min, 0);
  const scale = Math.min(1, available / compact), blend = Math.max(0, Math.min(1, (available - compact) / (normal - compact + 80)));
  return Object.fromEntries(orderDataColumns.map(column => [column.id, Math.max(1, Math.floor((column.compactMin + (column.min - column.compactMin) * blend) * scale))])) as Record<OrderColumn['id'], number>;
}
/** Keep the table fitted, sharing a smaller viewport proportionally above each minimum. */
export function fitOrderColumns(saved: OrderColumnWidths, viewport: number): Record<OrderColumn['id'], number> {
  const available = Math.max(orderDataColumns.length, Math.round(viewport) - orderFixedWidth), minimums = orderColumnMinimums(viewport);
  const widths = Object.fromEntries(orderDataColumns.map(column => [column.id, Math.max(minimums[column.id], Math.round(saved[column.id] ?? column.width))])) as Record<OrderColumn['id'], number>;
  if (sum(widths) <= available) {
    widths.order += available - sum(widths);
    return widths;
  }
  const capacity = sum(widths) - sum(minimums), room = available - sum(minimums);
  const fractions = orderDataColumns.map(column => {
    const share = capacity ? room * (widths[column.id] - minimums[column.id]) / capacity : 0;
    widths[column.id] = minimums[column.id] + Math.floor(share);
    return { id: column.id, fraction: share - Math.floor(share) };
  }).sort((a, b) => b.fraction - a.fraction);
  const remainder = available - sum(widths);
  for (let i = 0; i < remainder; i++) widths[fractions[i % fractions.length].id]++;
  return widths;
}
/** A divider exchanges space with its adjacent column and stops at either minimum. */
export function resizeOrderColumn(base: OrderColumnWidths, viewport: number, id: OrderColumn['id'], delta: number): Record<OrderColumn['id'], number> {
  const widths = fitOrderColumns(base, viewport), minimums = orderColumnMinimums(viewport), index = orderDataColumns.findIndex(column => column.id === id);
  if (index < 0) return widths;
  const neighbor = orderDataColumns[index + 1] ?? orderDataColumns[index - 1];
  const change = Math.max(minimums[id] - widths[id], Math.min(widths[neighbor.id] - minimums[neighbor.id], Math.round(delta)));
  widths[id] += change; widths[neighbor.id] -= change;
  return widths;
}
