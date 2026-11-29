import { BadgeCheck, Boxes, CalendarClock, CalendarDays, ChartNoAxesColumnIncreasing, ChevronRight, CircleX, MapPin, Share2, ShoppingCart, type LucideIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useProfileStore } from '../../store/useProfileStore';
import type { OrderWorkspace } from '../../types/orders';
import { dashboardReport, localDay, presetRange, upcomingDeliveries, validRange, type DatePreset, type ReportRange } from '../../utils/order-reporting';
import { DashboardShareDialog } from './DashboardShareDialog';
import { ProductPhoto } from './ProductPhoto';
import './dashboard.css';
import './dashboard-layout.css';

const periods: [DatePreset, string][] = [['last30', '30 days'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', '7 days'], ['last14', '14 days'], ['month', 'This month'], ['day', 'Choose a day'], ['custom', 'Custom range'], ['all', 'All saved history']];
const percent = (value: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
const deliveryDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const deliveryMonth = new Intl.DateTimeFormat(undefined, { month: 'short' });
const deliveryWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
export type OpenDashboardOrders = (ids: string[], label: string) => void;

function DeliveryTracker({ workspace, onOpenOrder, onOpenTracker }: { workspace?: OrderWorkspace; onOpenOrder: (id: string) => void; onOpenTracker?: () => void }) {
  const today = localDay(new Date());
  const { rows, estimates } = useMemo(() => upcomingDeliveries(workspace?.orders ?? []), [workspace?.orders, today]);
  const dated = rows.slice(0, estimates.length ? 2 : 3);
  const reported = estimates.slice(0, 3 - dated.length);
  const deliveries = [...dated.map(row => ({ ...row, estimate: undefined })), ...reported.map(row => ({ ...row, day: undefined }))];
  return <section className="nd-bottom-card nd-panel nd-delivery-tracker" aria-label="Delivery tracker">
    <div className="nd-card-heading"><span className="nd-icon"><CalendarClock size={23} aria-hidden="true"/></span><h2>Delivery Tracker</h2>
      <button type="button" className="nd-card-link" aria-label="View all deliveries" disabled={!workspace || !onOpenTracker} onClick={onOpenTracker}>View all<ChevronRight size={16} aria-hidden="true"/></button>
    </div>
    <div className="nd-bottom-content">
      {deliveries.length ? <ul>{deliveries.map(({ order, tracking, carrier, day, estimate }) => {
        const date = day ? new Date(day + 'T12:00:00') : undefined;
        const eta = date ? deliveryDate.format(date) : estimate!;
        const address = order.shippingAddress?.trim() || order.assignment?.shippingAddress?.trim();
        const metadata = [date && deliveryWeekday.format(date), order.retailer, carrier].filter(Boolean).join(' · ');
        return <li key={order.id + ':' + tracking}>
          <button type="button" className="nd-delivery-link" aria-label={`${order.orderNumber ? `Order #${order.orderNumber}` : 'Order details'}, Estimated ${eta} · ${order.retailer}${carrier ? ` · ${carrier}` : ''}`} onClick={() => onOpenOrder(order.id)}>
            <span className={`nd-delivery-date${date ? '' : ' nd-delivery-date-text'}`} aria-hidden="true"><span className="nd-delivery-month">{date ? deliveryMonth.format(date) : 'ETA'}</span><span className="nd-delivery-day">{date ? date.getDate() : <CalendarDays size={21}/>}</span></span>
            <span className="nd-delivery-copy"><span className="nd-delivery-topline"><strong title={order.orderNumber ? `#${order.orderNumber}` : 'Order details'}>{order.orderNumber ? `#${order.orderNumber}` : 'Order details'}</strong><span className="nd-delivery-meta" title={metadata}>{metadata}</span></span>
              <span className="nd-delivery-address" title={address || undefined}><MapPin size={13} aria-hidden="true"/><span>{address || 'Address unavailable'}</span></span>
              {!date && <span className="nd-delivery-estimate" title={eta}>{eta}</span>}
            </span><ChevronRight size={17} aria-hidden="true"/>
          </button>
        </li>;
      })}</ul> : <p>{workspace ? 'No upcoming delivery dates recorded.' : 'Loading saved deliveries…'}</p>}
    </div>
  </section>;
}

function Stat({ title, value, icon: Icon, tone, caption, note }: { title: string; value?: number; icon: LucideIcon; tone: string; caption: string; note: string }) {
  return <article className={`nd-stat nd-panel nd-${tone}`} aria-label={title}><span className="nd-icon"><Icon size={23} strokeWidth={1.8} aria-hidden="true"/></span>
    <div className="nd-stat-content"><h2>{title}</h2><strong className="nd-stat-value">{value === undefined ? '—' : value.toLocaleString()}</strong><p className="nd-stat-caption" title={note}>{caption}</p><p className="sr-only">{note}</p></div></article>;
}

function StickRate({ summary, loaded }: { summary: ReturnType<typeof dashboardReport>['summary']; loaded: boolean }) {
  const retained = summary.activePlaced.length;
  const lost = summary.placed.length - retained;
  const lostLabel = summary.placed.some(order => order.status === 'declined') ? 'not retained' : 'canceled';
  return <article className="nd-stat nd-panel nd-retained" aria-label="Stick rate"><span className="nd-icon"><BadgeCheck size={23} aria-hidden="true"/></span>
    <div className="nd-stat-content"><h2>Stick Rate</h2><div className="nd-stick-summary"><strong className="nd-stat-value">{loaded && summary.stickRate !== undefined ? percent(summary.stickRate) : '—'}</strong><span>retained</span></div>
      <div className="nd-stick-track" role="img" aria-label={summary.placed.length ? `${retained} retained and ${lost} ${lostLabel} out of ${summary.placed.length} checkouts` : 'No checkouts in this period'}>
        {retained > 0 && <span className="nd-stick-active" style={{ flexGrow: retained }}/>} {lost > 0 && <span className="nd-stick-lost" style={{ flexGrow: lost }}/>}
      </div>
      <div className="nd-stick-labels"><span><b>{loaded ? retained.toLocaleString() : '—'}</b> active</span><span><b>{loaded ? lost.toLocaleString() : '—'}</b> {lostLabel}</span></div>
    </div>
  </article>;
}

function PeriodControl({ range, onChange }: { range: ReportRange; onChange: (range: ReportRange) => void }) {
  return <div className="nd-period"><label><CalendarDays size={16} aria-hidden="true"/><span className="sr-only">Reporting period</span><select aria-label="Report date range" value={range.preset} onChange={event => {
    const preset = event.target.value as DatePreset;
    onChange(preset === 'custom' ? { ...range, preset } : preset === 'day' ? { ...range, preset, to: range.from } : presetRange(preset));
  }}>{periods.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {(range.preset === 'day' || range.preset === 'custom') && <div className="nd-date-popover"><div className="nd-custom-dates"><label>{range.preset === 'day' ? 'Day' : 'From'}<input type="date" aria-label="Report start date" value={range.from} onChange={event => onChange({ ...range, from: event.target.value, to: range.preset === 'day' ? event.target.value : range.to })}/></label>{range.preset === 'custom' && <label>To<input type="date" aria-label="Report end date" value={range.to} onChange={event => onChange({ ...range, to: event.target.value })}/></label>}</div>
      {!validRange(range) && <p role="alert">Choose a valid start and end date.</p>}
    </div>}
  </div>;
}

export function DashboardView({ workspace, error, available, range, onRangeChange, onOpenOrder, onOpenOrders, onOpenTracker }: { workspace?: OrderWorkspace; error: string; available: boolean; range: ReportRange; onRangeChange: (range: ReportRange) => void; onOpenOrder: (id: string) => void; onOpenOrders?: OpenDashboardOrders; onOpenTracker?: () => void }) {
  const night = useProfileStore(store => store.theme === 'dark');
  const warehouse = `/assets/dashboard/warehouse-${night ? 'night' : 'day'}-v2.png`;
  const orders = workspace?.orders ?? [];
  const [sharing, setSharing] = useState(false);
  const { summary, products, progress } = useMemo(() => dashboardReport(orders, range), [orders, range]);
  const active = summary.activePlaced.length;
  const stages = progress.segments.filter(segment => ['confirmed', 'shipped', 'delivered'].includes(segment.id));
  const other = active - stages.reduce((total, segment) => total + segment.count, 0);
  if (other > 0) stages.push({ id: 'other', label: 'Other outcomes', count: other });
  const columns = stages.map(stage => `minmax(180px, ${Math.max(stage.count, 1)}fr)`).join(' ');
  return <section className="neon-dashboard" aria-label="Dashboard workspace"><h1 className="sr-only">Dashboard</h1>
    <div className="nd-hero">
      <div className="nd-hero-stage" aria-hidden="true"><div className="nd-hero-frame"><img src={warehouse} alt="" className="nd-hero-art" draggable={false}/></div></div>
      <div className="nd-hero-tools"><div className="nd-hero-toolbar"><PeriodControl range={range} onChange={onRangeChange}/><button type="button" className="nd-share-trigger" aria-label="Share dashboard" title="Share dashboard" disabled={!workspace} onClick={() => setSharing(true)}><Share2 size={19} aria-hidden="true"/></button></div></div>
    </div>
    {!available && <p role="alert" className="nd-alert">Open the desktop app to view saved order reports.</p>}
    {error && <p role="alert" className="nd-alert">{error} Displayed results are the last saved snapshot.</p>}
    <div className="nd-stats" aria-label="Dashboard summary">
      <Stat title="Confirmed Orders" value={workspace ? summary.placed.length : undefined} icon={ShoppingCart} tone="confirmed" caption="Successful checkouts" note="Placed in selected dates"/>
      <Stat title="Cancellations Reported" value={workspace ? summary.canceled.length : undefined} icon={CircleX} tone="canceled" caption={`${summary.declines.length} card ${summary.declines.length === 1 ? 'decline' : 'declines'} · separate count`} note="By cancellation date"/>
      <StickRate summary={summary} loaded={!!workspace}/>
    </div>
    <section className="nd-progress nd-panel" aria-label="Order progress">
      <div className="nd-section-heading"><span className="nd-icon"><ChartNoAxesColumnIncreasing size={23} aria-hidden="true"/></span><h2>Order Progress</h2><p className="nd-progress-total"><span>{workspace ? active.toLocaleString() : '—'} active</span>of {workspace ? progress.total.toLocaleString() : '—'} checkouts</p></div>
      <div className="nd-progress-track" role="img" aria-label={active ? `${active} retained checkouts: ${stages.map(stage => `${stage.count} ${stage.label.toLowerCase()}`).join(', ')}` : 'No retained checkouts in this period'}>{stages.filter(stage => stage.count > 0).map(stage => <span key={stage.id} className={`nd-segment nd-${stage.id}`} style={{ flexGrow: stage.count }}/>)}</div>
      <ul className="nd-progress-legend" style={{ gridTemplateColumns: columns }} aria-label="Checkout progress counts">{stages.map(stage => <li key={stage.id} className={`nd-${stage.id}`}><strong>{workspace ? stage.count.toLocaleString() : '—'}</strong><span>{stage.label}</span></li>)}</ul>
      {!active && <p className="nd-muted nd-progress-note">{workspace ? 'No active checkouts in these dates.' : 'Loading saved orders…'}</p>}
    </section>
    <div className="nd-bottom-row">
      <section className="nd-bottom-card nd-panel nd-products" aria-label="Most ordered products">
        <div className="nd-card-heading"><span className="nd-icon"><Boxes size={23} aria-hidden="true"/></span><h2>Most Ordered</h2><button type="button" className="nd-card-link" aria-label="View all orders" disabled={!workspace || !onOpenOrders} onClick={() => onOpenOrders?.(summary.activePlaced.map(order => order.id), 'Dashboard active orders')}>View all<ChevronRight size={16} aria-hidden="true"/></button></div>
        <div className="nd-bottom-content">{products.rows.length ? <ol>{products.rows.slice(0, 3).map((product, index) => <li key={product.key}>
          <span className="nd-product-rank" aria-label={`Rank ${index + 1}`}><span>{index + 1}</span></span><ProductPhoto src={product.photo} name={product.name}/>
          <div className="nd-product-copy"><span title={product.name}>{product.name}</span><small className="nd-muted" title={product.unknownLines ? 'Quantity needs review' : product.partialOrders ? 'Partial update' : undefined}>{product.retailer}</small></div>
          <strong className="nd-product-quantity">{product.quantity > 0 ? `${product.quantity.toLocaleString()}${product.unknownLines ? '+' : ''}×` : '?×'}</strong>
        </li>)}</ol> : <p className="nd-muted">{workspace ? products.activeOrders ? 'Product details not found yet.' : 'No active checkouts in these dates.' : 'Loading products…'}</p>}</div>
      </section>
      <DeliveryTracker workspace={workspace} onOpenOrder={onOpenOrder} onOpenTracker={onOpenTracker}/>
    </div>
    {sharing && <DashboardShareDialog orders={orders} initialRange={range} theme={night ? 'dark' : 'light'} onClose={() => setSharing(false)}/>}
  </section>;
}
