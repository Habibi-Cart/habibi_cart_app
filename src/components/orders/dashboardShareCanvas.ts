import { shareDisplayName, shareItemLimit, sharePage, sharePageCount, sharePageItems, shareRoundedMoney, type DashboardShareData, type DashboardShareItem } from '../../utils/dashboard-share';
import { retailerIcon } from '../../utils/retailer-icons';

const width = 1263, height = 800, scale = 2, inset = 32, contentWidth = width - inset * 2;
const font = '"Habibi Recap", "Segoe UI", Arial, sans-serif';
const number = new Intl.NumberFormat('en-US');
const percentage = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const themes = {
  light: { background: '#ffffff', text: '#211b34', muted: '#665e79', border: '#e6dcfb', soft: '#f5efff', accent: '#6422c7', featured: '#f8f4ff', date: '#f4f1f8', name: '#211b34', gold: '#fff3c2', goldBorder: '#ecd27d', goldText: '#805708' },
  dark: { background: '#151928', text: '#f3f0fb', muted: '#b4aecb', border: '#39364f', soft: '#25203a', accent: '#bd98ff', featured: '#211d33', date: '#24283b', name: '#292037', gold: '#43371e', goldBorder: '#71603b', goldText: '#ffdc78' },
};
type Palette = typeof themes.light;
type Icon = 'box' | 'calendar' | 'store' | 'cart' | 'cross' | 'check' | 'coins' | 'crown';
type Media = { photo?: HTMLImageElement; retailer?: HTMLImageElement };
const count = (value: number) => number.format(Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0);
const itemCount = (data: DashboardShareData) => count(data.quantity) + (data.quantityIncomplete ? '+' : '');
const itemTitle = (item: DashboardShareItem) => item.name.replace(/^pok[ée]mon trading card game\s*:\s*/i, 'Pokémon TCG: ');
const itemQuantity = (item: DashboardShareItem) => item.quantity ? count(item.quantity) + (item.unknownQuantity ? '+' : '') + '×' : item.unknownQuantity ? '?×' : '0×';
// Every preview, page, saved PNG and clipboard image uses these same dimensions.
export const recapImageSize = (_data: DashboardShareData) => ({ width: width * scale, height: height * scale });

let fontReady: Promise<void> | undefined;
function prepareFont() {
  return fontReady ??= (async () => {
    try {
      const face = new FontFace('Habibi Recap', 'url("/assets/fonts/lexend-latin.woff2")', { weight: '400 700' });
      await face.load(); document.fonts.add(face);
    } catch { /* A system font keeps sharing usable if the local font cannot load. */ }
  })();
}
async function loadImage(src: string): Promise<HTMLImageElement | undefined> {
  const image = new Image(); image.src = src;
  try { await image.decode(); return image; } catch { return undefined; }
}
function panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string, border?: string, radius = 18) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, radius); ctx.fillStyle = fill; ctx.fill();
  if (border) { ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke(); }
}
function safeText(value: string) { return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim(); }
function textWidth(ctx: CanvasRenderingContext2D, value: string, size: number, weight = 500) {
  ctx.font = `${weight} ${size}px ${font}`; return ctx.measureText(safeText(value)).width;
}
function ellipsis(ctx: CanvasRenderingContext2D, value: string, maxWidth: number) {
  const text = safeText(value), chars = Array.from(text).slice(0, 240);
  let result = chars.join('') + (chars.length < Array.from(text).length ? '…' : '');
  while (chars.length && ctx.measureText(result).width > maxWidth) { chars.pop(); result = chars.join('') + '…'; }
  return result;
}
function label(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, color: string, size: number, weight: number, maxWidth: number) {
  ctx.font = `${weight} ${size}px ${font}`; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillStyle = color;
  ctx.fillText(ellipsis(ctx, value, Math.max(0, maxWidth)), x, y);
}
function fitLabel(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, color: string, size: number, minimum: number, weight: number, maxWidth: number) {
  while (size > minimum && textWidth(ctx, value, size, weight) > maxWidth) size--;
  label(ctx, value, x, y, color, size, weight, maxWidth);
}
function centered(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, color: string, size: number, weight: number, maxWidth: number) {
  ctx.save(); ctx.font = `${weight} ${size}px ${font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = color;
  const text = ellipsis(ctx, value, maxWidth), metrics = ctx.measureText(text);
  // Center the visible glyph, including rank digits, instead of its font line box.
  ctx.fillText(text, x, y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2); ctx.restore();
}
function lines(ctx: CanvasRenderingContext2D, value: string, size: number, weight: number, maxWidth: number, limit: number) {
  ctx.font = `${weight} ${size}px ${font}`;
  const words = safeText(value).split(' '), output: string[] = [];
  while (words.length && output.length < limit) {
    let line = words.shift()!;
    if (output.length === limit - 1) line += words.length ? ' ' + words.splice(0).join(' ') : '';
    else while (words.length && ctx.measureText(line + ' ' + words[0]).width <= maxWidth) line += ' ' + words.shift();
    output.push(ellipsis(ctx, line, maxWidth));
  }
  return output;
}
function contain(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const factor = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const iw = image.naturalWidth * factor, ih = image.naturalHeight * factor;
  ctx.drawImage(image, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
// Match the existing Lucide icons, including the shopping cart, database and crown.
function icon(ctx: CanvasRenderingContext2D, kind: Icon, x: number, y: number, color: string, size = 24) {
  ctx.save(); ctx.translate(x, y); ctx.scale(size / 24, size / 24); ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
  if (kind === 'box') { ctx.moveTo(12, 2); ctx.lineTo(22, 7); ctx.lineTo(22, 17); ctx.lineTo(12, 22); ctx.lineTo(2, 17); ctx.lineTo(2, 7); ctx.closePath(); ctx.moveTo(2, 7); ctx.lineTo(12, 12); ctx.lineTo(22, 7); ctx.moveTo(12, 12); ctx.lineTo(12, 22); ctx.moveTo(7, 4.5); ctx.lineTo(17, 9.5); }
  if (kind === 'calendar') { ctx.roundRect(2, 5, 20, 17, 3); ctx.moveTo(2, 10); ctx.lineTo(22, 10); ctx.moveTo(7, 2); ctx.lineTo(7, 7); ctx.moveTo(17, 2); ctx.lineTo(17, 7); }
  if (kind === 'store') { ctx.moveTo(3, 10); ctx.lineTo(5, 3); ctx.lineTo(19, 3); ctx.lineTo(21, 10); ctx.moveTo(5, 13); ctx.lineTo(5, 21); ctx.lineTo(19, 21); ctx.lineTo(19, 13); ctx.moveTo(10, 21); ctx.lineTo(10, 15); ctx.lineTo(14, 15); ctx.lineTo(14, 21); ctx.moveTo(3, 10); ctx.bezierCurveTo(3, 14, 8, 14, 8, 10); ctx.bezierCurveTo(8, 14, 13, 14, 13, 10); ctx.bezierCurveTo(13, 14, 17, 14, 17, 10); ctx.bezierCurveTo(17, 14, 21, 14, 21, 10); }
  if (kind === 'cart') { ctx.stroke(new Path2D('M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12')); ctx.moveTo(9, 21); ctx.arc(8, 21, 1, 0, Math.PI * 2); ctx.moveTo(20, 21); ctx.arc(19, 21, 1, 0, Math.PI * 2); }
  if (kind === 'cross') { ctx.moveTo(6, 6); ctx.lineTo(18, 18); ctx.moveTo(18, 6); ctx.lineTo(6, 18); }
  if (kind === 'check') { ctx.moveTo(5, 12); ctx.lineTo(9, 16); ctx.lineTo(19, 6); }
  if (kind === 'coins') { ctx.ellipse(12, 5, 9, 3, 0, 0, Math.PI * 2); ctx.stroke(new Path2D('M3 5V19A9 3 0 0 0 21 19V5 M3 12A9 3 0 0 0 21 12')); }
  if (kind === 'crown') ctx.stroke(new Path2D('M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z M5 21h14'));
  ctx.stroke(); ctx.restore();
}
function capsule(ctx: CanvasRenderingContext2D, value: string, x: number, y: number, w: number, h: number, fill: string, color: string, size = 14, weight = 500, border?: string) {
  panel(ctx, x, y, w, h, fill, border, h / 2); centered(ctx, value, x + w / 2, y + h / 2, color, size, weight, w - 18);
}
function drawHeader(ctx: CanvasRenderingContext2D, p: Palette, data: DashboardShareData, brand: HTMLImageElement, name: string) {
  contain(ctx, brand, inset, 28, 52, 52);
  ctx.save(); ctx.letterSpacing = '1.2px'; label(ctx, 'HABIBI CART', 98, 32, p.accent, 12, 500, 280); ctx.restore();
  label(ctx, 'Checkout Recap', 98, 50, p.text, 27, 650, 390);
  const orders = count(data.totalOrders) + ' orders', orderWidth = Math.max(94, textWidth(ctx, orders, 14, 500) + 30);
  const nameWidth = name ? Math.min(245, Math.max(132, textWidth(ctx, name, 13, 650) + 52)) : 0;
  const dateWidth = Math.min(260, Math.max(184, textWidth(ctx, data.period, 14) + 54));
  let x = width - inset - dateWidth - orderWidth - 10 - (name ? nameWidth + 10 : 0);
  panel(ctx, x, 37, dateWidth, 34, p.date, undefined, 22); icon(ctx, 'calendar', x + 14, 46, p.muted, 16);
  fitLabel(ctx, data.period, x + 38, 45, p.muted, 14, 11, 450, dateWidth - 53);
  x += dateWidth + 10; capsule(ctx, orders, x, 37, orderWidth, 34, p.soft, p.accent);
  if (name) {
    x += orderWidth + 10; panel(ctx, x, 37, nameWidth, 34, p.name, undefined, 22);
    panel(ctx, x + 6, 42, 24, 24, '#ffdc78', undefined, 12); icon(ctx, 'crown', x + 11, 47, '#6422c7', 14);
    fitLabel(ctx, name, x + 39, 46, '#ffffff', 13, 11, 650, nameWidth - 51);
  }
}
function progressBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, ratio: number, fill: string, track: string) {
  panel(ctx, x, y, w, 8, track, undefined, 8);
  if (ratio > 0) panel(ctx, x, y, Math.max(1, w * Math.min(1, ratio)), 8, fill, undefined, 8);
}
function successBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, ratio: number) {
  const kept = Math.min(1, Math.max(0, ratio)), gap = kept > 0 && kept < 1 ? 3 : 0;
  const left = (w - gap) * kept, right = w - gap - left;
  if (left) panel(ctx, x, y, left, 8, '#0b9165', undefined, 8);
  if (right) {
    const rx = x + left + gap;
    ctx.save(); ctx.beginPath(); ctx.roundRect(rx, y, right, 8, 8); ctx.clip();
    ctx.fillStyle = '#f7a9bb'; ctx.fillRect(rx, y, right, 8); ctx.strokeStyle = '#e63861'; ctx.lineWidth = 5;
    for (let offset = -8; offset < right + 8; offset += 10) { ctx.beginPath(); ctx.moveTo(rx + offset, y + 10); ctx.lineTo(rx + offset + 12, y - 2); ctx.stroke(); }
    ctx.restore();
  }
}
function drawMetrics(ctx: CanvasRenderingContext2D, data: DashboardShareData, night: boolean, hideSpend = false) {
  const cardWidth = (contentWidth - 42) / 4, top = 330, cardHeight = 137;
  const colors = night ? [
    ['#182e2b', '#285448', '#83e5c3', '#56ddb3', '#0b9165'], ['#32202d', '#5a3044', '#ff9bb4', '#ff91a9', '#df3159'],
    ['#282139', '#493460', '#c6a4ff', '#bd98ff', '#8136e9'], ['#1b293f', '#344b6f', '#a3c9ff', '#8bbcff', '#2073ca'],
  ] : [
    ['#f1faf7', '#ccefe0', '#0a5d44', '#09815d', '#0b9165'], ['#fcf3f6', '#f8d0dc', '#991735', '#c51f49', '#df3159'],
    ['#f8f4ff', '#e5d8ff', '#6422c7', '#6422c7', '#8136e9'], ['#f1f6ff', '#d3e4fc', '#164477', '#1d65b8', '#2073ca'],
  ];
  const rate = data.successRate === undefined || !Number.isFinite(data.successRate) ? undefined : Math.min(1, Math.max(0, data.successRate));
  const metrics: { name: string; values: string[]; icon: Icon }[] = [
    { name: 'Successful checkouts', values: [count(data.successful)], icon: 'cart' },
    { name: 'Failed orders', values: [count(data.failed)], icon: 'cross' },
    { name: 'Success rate', values: [rate === undefined ? '—' : percentage.format(rate)], icon: 'check' },
    hideSpend
      ? { name: 'Items ordered', values: [itemCount(data)], icon: 'box' }
      : { name: 'Total spent', values: data.spend.length ? data.spend.map(shareRoundedMoney) : ['—'], icon: 'coins' },
  ];
  metrics.forEach((metric, i) => {
    const x = inset + i * (cardWidth + 14), [fill, border, valueColor, tone, iconFill] = colors[i];
    panel(ctx, x, top, cardWidth, cardHeight, fill, border, 18);
    panel(ctx, x + 18, top + 14, 28, 28, iconFill, undefined, 9); icon(ctx, metric.icon, x + 23.5, top + 19.5, '#ffffff', 17);
    label(ctx, metric.name, x + 56, top + 20, tone, 14, 500, cardWidth - 70);
    if (metric.values.length === 1) fitLabel(ctx, metric.values[0], x + 18, top + 50, valueColor, 43, 20, 650, cardWidth - 36);
    else {
      // Preserve separate currencies; a recap never silently converts money.
      const columns = Math.ceil(metric.values.length / 3), cell = (cardWidth - 36) / columns;
      metric.values.forEach((value, index) => fitLabel(ctx, value, x + 18 + Math.floor(index / 3) * cell, top + 52 + index % 3 * 19, valueColor, 19, 10, 600, cell - 5));
    }
    const footerY = top + 111;
    if (i < 2) {
      const footer = 'of ' + count(data.totalOrders) + ' orders', footerWidth = textWidth(ctx, footer, 12, 500);
      progressBar(ctx, x + 18, footerY, Math.max(16, cardWidth - 46 - footerWidth), data.totalOrders ? (i === 0 ? data.successful : data.failed) / data.totalOrders : 0, iconFill, i === 0 ? '#d3eee3' : '#f7d5df');
      label(ctx, footer, x + cardWidth - 18 - footerWidth, footerY - 5, tone, 12, 500, footerWidth + 1);
    } else if (i === 2) {
      const footer = count(data.successful) + ' / ' + count(data.totalOrders), footerWidth = textWidth(ctx, footer, 12, 500);
      const barWidth = Math.max(16, cardWidth - 46 - footerWidth);
      if (data.totalOrders) successBar(ctx, x + 18, footerY, barWidth, rate ?? 0);
      else panel(ctx, x + 18, footerY, barWidth, 8, night ? '#493460' : '#e5d8ff', undefined, 8);
      label(ctx, footer, x + cardWidth - 18 - footerWidth, footerY - 5, tone, 12, 500, footerWidth + 1);
    } else label(ctx, hideSpend ? 'Spend hidden' : itemCount(data) + ' Items', x + 18, footerY - 5, tone, 12, 500, cardWidth - 36);
  });
}
function drawRetailer(ctx: CanvasRenderingContext2D, item: DashboardShareItem, image: HTMLImageElement | undefined, p: Palette, x: number, y: number, available: number, size = 15, logoSize = 28) {
  if (image) contain(ctx, image, x, y, logoSize, logoSize);
  else icon(ctx, 'store', x + 3, y + 3, p.muted, logoSize - 6);
  fitLabel(ctx, item.retailer, x + logoSize + 9, y + (logoSize - size) / 2 - 1, p.text, size, 11, 500, available - logoSize - 9);
}
function rankBadge(ctx: CanvasRenderingContext2D, rank: number, p: Palette, x: number, y: number) {
  if (rank === 1) {
    panel(ctx, x, y, 113, 28, p.gold, p.goldBorder, 20); icon(ctx, 'crown', x + 10, y + 6, p.goldText, 16);
    centered(ctx, 'Top item', x + 67, y + 14, p.goldText, 12, 600, 76);
  } else capsule(ctx, '#' + count(rank), x, y, 49, 28, p.soft, p.accent, 12, 600);
}
function drawProductCard(ctx: CanvasRenderingContext2D, item: DashboardShareItem, media: Media, rank: number, p: Palette, x: number, y: number, w: number, h: number, columns: number) {
  panel(ctx, x, y, w, h, p.featured, p.border, 18);
  const photoWidth = columns === 1 && w > 700 ? 220 : columns === 2 ? 160 : columns === 3 ? 106 : 150;
  const px = x + 16, py = y + 16, ph = h - 32;
  panel(ctx, px, py, photoWidth, ph, '#ffffff', p.border, 14);
  if (media.photo) contain(ctx, media.photo, px + 10, py + 11, photoWidth - 20, ph - 22);
  else icon(ctx, 'box', px + (photoWidth - 44) / 2, py + (ph - 44) / 2, '#9486a6', 44);
  const qty = itemQuantity(item), qtyWidth = Math.max(70, Math.min(photoWidth + 12, textWidth(ctx, qty, 20, 650) + 26));
  ctx.save(); ctx.shadowColor = '#38245726'; ctx.shadowBlur = 8 * scale; ctx.shadowOffsetY = 3;
  panel(ctx, px + photoWidth - qtyWidth + 7, py + ph - 30, qtyWidth, 40, '#6422c7', '#ffffff', 28); ctx.restore();
  centered(ctx, qty, px + photoWidth - qtyWidth / 2 + 7, py + ph - 10, '#ffffff', 20, 650, qtyWidth - 18);
  const copyX = px + photoWidth + 16, copyWidth = x + w - 16 - copyX;
  const titleSize = columns === 1 && w > 700 ? 25 : columns === 2 ? 18 : columns === 3 ? 15 : 16;
  const titleLines = lines(ctx, itemTitle(item), titleSize, 600, copyWidth, columns === 3 ? 5 : 4);
  const lineHeight = titleSize + 5, retailerHeight = columns === 3 ? 24 : 30;
  const copyHeight = 28 + 12 + titleLines.length * lineHeight + 12 + retailerHeight;
  const copyY = y + (h - copyHeight) / 2;
  rankBadge(ctx, rank, p, copyX, copyY);
  titleLines.forEach((line, index) => label(ctx, line, copyX, copyY + 40 + index * lineHeight, p.text, titleSize, 600, copyWidth));
  drawRetailer(ctx, item, media.retailer, p, copyX, copyY + copyHeight - retailerHeight, copyWidth, columns === 3 ? 12 : 15, retailerHeight);
}
function drawRankedRow(ctx: CanvasRenderingContext2D, item: DashboardShareItem, media: Media, rank: number, p: Palette, x: number, y: number, w: number, h: number) {
  ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x + w, y + h); ctx.strokeStyle = p.border; ctx.lineWidth = 1; ctx.stroke();
  panel(ctx, x, y + (h - 24) / 2, 24, 24, p.soft, undefined, 12); centered(ctx, count(rank), x + 12, y + h / 2, p.accent, 11, 600, 20);
  const photoX = x + 36, photoY = y + (h - 36) / 2;
  panel(ctx, photoX, photoY, 36, 36, '#ffffff', p.border, 9);
  if (media.photo) contain(ctx, media.photo, photoX + 3, photoY + 3, 30, 30);
  else icon(ctx, 'box', photoX + 8, photoY + 8, p.muted, 20);
  const qty = itemQuantity(item), qtyWidth = Math.max(64, Math.min(104, textWidth(ctx, qty, 15, 600) + 22));
  const qtyX = x + w - qtyWidth, retailerWidth = Math.min(137, Math.max(82, textWidth(ctx, item.retailer, 12) + 27)), retailerX = qtyX - 12 - retailerWidth;
  const titleX = photoX + 48, titleWidth = retailerX - titleX - 12;
  const title = lines(ctx, itemTitle(item), 14, 500, titleWidth, 2);
  title.forEach((line, index) => label(ctx, line, titleX, y + (h - title.length * 18) / 2 + index * 18, p.text, 14, 500, titleWidth));
  if (media.retailer) contain(ctx, media.retailer, retailerX, y + (h - 18) / 2, 18, 18);
  else icon(ctx, 'store', retailerX, y + (h - 18) / 2, p.muted, 18);
  label(ctx, item.retailer, retailerX + 25, y + (h - 16) / 2 - 1, p.muted, 12, 400, retailerWidth - 25);
  capsule(ctx, qty, qtyX, y + (h - 26) / 2, qtyWidth, 26, p.soft, p.accent, 15, 600);
}
function drawItems(ctx: CanvasRenderingContext2D, p: Palette, data: DashboardShareData, media: Media[], night: boolean) {
  panel(ctx, inset, 485, 34, 34, night ? '#202c45' : '#ecf4ff', undefined, 11); icon(ctx, 'box', inset + 6, 491, night ? '#80b4ff' : '#1c75cf', 22);
  label(ctx, 'Items ordered', inset + 44, 489, p.text, 20, 600, 420);
  const total = itemCount(data) + ' Total Items', totalWidth = textWidth(ctx, total, 14, 500) + 26;
  capsule(ctx, total, width - inset - totalWidth, 488, totalWidth, 30, p.soft, p.accent);
  if (sharePageCount(data) > 1) {
    const page = 'Page ' + (sharePage(data) + 1) + ' of ' + sharePageCount(data), pageWidth = textWidth(ctx, page, 12);
    label(ctx, page, width - inset - totalWidth - pageWidth - 14, 496, p.muted, 12, 450, pageWidth + 1);
  }
  const items = sharePageItems(data), top = 529, itemHeight = 244, firstRank = sharePage(data) * shareItemLimit + 1;
  if (!items.length) {
    panel(ctx, inset, top, contentWidth, itemHeight, p.featured, p.border, 18);
    centered(ctx, 'No item details recorded for this selection.', width / 2, top + itemHeight / 2, p.muted, 20, 450, contentWidth - 64); return;
  }
  if (items.length <= 3) {
    const gap = 16, cardWidth = (contentWidth - gap * (items.length - 1)) / items.length;
    items.forEach((item, index) => drawProductCard(ctx, item, media[index], firstRank + index, p, inset + index * (cardWidth + gap), top, cardWidth, itemHeight, items.length));
  } else {
    const featuredWidth = 480, gap = 20, listX = inset + featuredWidth + gap, listWidth = contentWidth - featuredWidth - gap;
    drawProductCard(ctx, items[0], media[0], firstRank, p, inset, top, featuredWidth, itemHeight, 0);
    items.slice(1).forEach((item, index) => drawRankedRow(ctx, item, media[index + 1], firstRank + index + 1, p, listX, top + index * itemHeight / (items.length - 1), listWidth, itemHeight / (items.length - 1)));
  }
}

/** A single sanitized PNG supplies the preview, file download and clipboard. */
export async function createDashboardSharePng(data: DashboardShareData, theme: 'light' | 'dark', displayName?: string, options?: { hideSpend?: boolean }): Promise<Blob> {
  const dimensions = recapImageSize(data), canvas = document.createElement('canvas'); canvas.width = dimensions.width; canvas.height = dimensions.height;
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('The dashboard share image could not be prepared.');
  const p = themes[theme], night = theme === 'dark', items = sharePageItems(data);
  const [warehouse, brand, photos, retailers] = await Promise.all([
    loadImage('/assets/dashboard/warehouse-' + (night ? 'night' : 'day') + '-v2.png'), loadImage('/assets/dashboard-icon.png'),
    Promise.all(items.map(item => item.photo?.startsWith('data:image/') ? loadImage(item.photo) : undefined)),
    Promise.all(items.map(item => { const src = retailerIcon(item.retailer); return src ? loadImage(src) : undefined; })), prepareFont(),
  ]);
  if (!warehouse || !brand) throw new Error('The Habibi Cart artwork could not be loaded. Reopen the share dashboard to try again.');
  ctx.scale(scale, scale); ctx.imageSmoothingQuality = 'high'; ctx.fillStyle = p.background; ctx.fillRect(0, 0, width, height);
  panel(ctx, .5, .5, width - 1, height - 1, p.background, p.border, 28);
  drawHeader(ctx, p, data, brand, shareDisplayName(displayName ?? ''));
  ctx.save(); ctx.beginPath(); ctx.roundRect(inset, 99, contentWidth, 213, 20); ctx.clip();
  // Both original masters hold the warehouse scene in their middle half.
  const sourceHeight = Math.min(warehouse.naturalHeight / 2, warehouse.naturalWidth * 213 / contentWidth);
  const sourceWidth = Math.min(warehouse.naturalWidth, warehouse.naturalHeight / 2 * contentWidth / 213);
  ctx.drawImage(warehouse, (warehouse.naturalWidth - sourceWidth) / 2, (warehouse.naturalHeight - sourceHeight) / 2, sourceWidth, sourceHeight, inset, 99, contentWidth, 213);
  ctx.restore(); ctx.beginPath(); ctx.roundRect(inset, 99, contentWidth, 213, 20); ctx.strokeStyle = p.border; ctx.lineWidth = 1; ctx.stroke();
  drawMetrics(ctx, data, night, options?.hideSpend === true); drawItems(ctx, p, data, items.map((_item, index) => ({ photo: photos[index], retailer: retailers[index] })), night);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode the dashboard share image.')), 'image/png'));
}
