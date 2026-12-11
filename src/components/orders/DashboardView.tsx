import { BadgeCheck, Boxes, CalendarClock, CalendarDays, ChartNoAxesColumnIncreasing, ChevronRight, CircleX, Mail, MapPin, RefreshCw, Share2, ShoppingCart, Trophy, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useProfileStore } from '../../store/useProfileStore';
import type { OrderProgress, OrderWorkspace, RaffleKind, RaffleRecord } from '../../types/orders';
import { dashboardReport, localDay, presetRange, upcomingDeliveries, validRange, type DatePreset, type ReportRange } from '../../utils/order-reporting';
import { DashboardShareDialog } from './DashboardShareDialog';
import { ProductPhoto } from './ProductPhoto';
import { RaffleTrackerModal } from './RaffleTrackerModal';
import './dashboard.css';
import './dashboard-layout.css';

const periods: [DatePreset, string][] = [['last30', '30 days'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', '7 days'], ['last14', '14 days'], ['month', 'This month'], ['day', 'Choose a day'], ['custom', 'Custom range'], ['all', 'All saved history']];
const percent = (value: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
const deliveryDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const deliveryMonth = new Intl.DateTimeFormat(undefined, { month: 'short' });
const deliveryWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const raffleClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const RAFFLE_WINDOW_MS = 24 * 60 * 60 * 1000;

function formatRaffleAge(iso?: string, nowMs = Date.now()) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(0, Math.round((nowMs - ts) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 12) return `${diffHr}h ago`;
  return raffleClock.format(new Date(ts));
}
export type OpenDashboardOrders = (ids: string[], label: string) => void;

function DeliveryTracker({ workspace, onOpenOrder, onOpenTracker }: { workspace?: OrderWorkspace; onOpenOrder: (id: string) => void; onOpenTracker?: () => void }) {
  const today = localDay(new Date());
  const { rows, estimates, deliveredToday } = useMemo(() => upcomingDeliveries(workspace?.orders ?? []), [workspace?.orders, today]);
  const todayDone = deliveredToday.slice(0, 3);
  const remainingSlots = Math.max(0, 3 - todayDone.length);
  const dated = rows.slice(0, estimates.length && remainingSlots > 1 ? remainingSlots - 1 : remainingSlots);
  const reported = estimates.slice(0, Math.max(0, remainingSlots - dated.length));
  const deliveries = [
    ...todayDone.map(row => ({ ...row, estimate: undefined, deliveredToday: true as const })),
    ...dated.map(row => ({ ...row, estimate: undefined, deliveredToday: false as const })),
    ...reported.map(row => ({ ...row, day: undefined, deliveredToday: false as const }))
  ];
  return <section className="nd-bottom-card nd-panel nd-delivery-tracker" aria-label="Delivery tracker">
    <div className="nd-card-heading"><span className="nd-icon"><CalendarClock size={23} aria-hidden="true"/></span><h2>Delivery Tracker</h2>
      <button type="button" className="nd-card-link" aria-label="View all deliveries" disabled={!workspace || !onOpenTracker} onClick={onOpenTracker}>View all<ChevronRight size={16} aria-hidden="true"/></button>
    </div>
    <div className="nd-bottom-content">
      {deliveries.length ? <ul>{deliveries.map(({ order, tracking, carrier, day, estimate, deliveredToday: isDeliveredToday }) => {
        const date = day ? new Date(day + 'T12:00:00') : undefined;
        const eta = isDeliveredToday ? 'Delivered today' : date ? deliveryDate.format(date) : estimate!;
        const address = order.shippingAddress?.trim() || order.assignment?.shippingAddress?.trim();
        const metadata = isDeliveredToday
          ? [order.retailer, carrier].filter(Boolean).join(' · ')
          : [date && deliveryWeekday.format(date), order.retailer, carrier].filter(Boolean).join(' · ');
        return <li key={order.id + ':' + tracking + ':' + (isDeliveredToday ? 'done' : 'eta')}>
          <button type="button" className="nd-delivery-link" aria-label={`${order.orderNumber ? `Order #${order.orderNumber}` : 'Order details'}, ${isDeliveredToday ? 'Delivered today' : `Estimated ${eta}`} · ${order.retailer}${carrier ? ` · ${carrier}` : ''}`} onClick={() => onOpenOrder(order.id)}>
            <span className={`nd-delivery-date${isDeliveredToday ? ' nd-delivery-done' : date ? '' : ' nd-delivery-date-text'}`} aria-hidden="true">
              <span className="nd-delivery-month">{isDeliveredToday ? 'Done' : date ? deliveryMonth.format(date) : 'ETA'}</span>
              <span className="nd-delivery-day">{date ? date.getDate() : <CalendarDays size={21}/>}</span>
            </span>
            <span className="nd-delivery-copy">
              <span className="nd-delivery-topline">
                <strong title={order.orderNumber ? `#${order.orderNumber}` : 'Order details'}>{order.orderNumber ? `#${order.orderNumber}` : 'Order details'}</strong>
                <span className={`nd-delivery-meta${isDeliveredToday ? ' nd-delivery-meta-done' : ''}`} title={isDeliveredToday ? `Delivered today · ${metadata}` : metadata}>
                  {isDeliveredToday ? 'Delivered today' : metadata}
                </span>
              </span>
              <span className="nd-delivery-address" title={address || undefined}><MapPin size={13} aria-hidden="true"/><span>{isDeliveredToday ? [metadata, address].filter(Boolean).join(' · ') : (address || 'Address unavailable')}</span></span>
              {!date && <span className="nd-delivery-estimate" title={eta}>{eta}</span>}
            </span><ChevronRight size={17} aria-hidden="true"/>
          </button>
        </li>;
      })}</ul> : <p>{workspace ? 'No upcoming delivery dates recorded.' : 'Loading saved deliveries…'}</p>}
    </div>
  </section>;
}

const raffleKindLabel: Record<RaffleKind, string> = { won: 'Won', selected: 'Selected', invited: 'Invited' };

function RaffleTracker({
  workspace,
  scanning,
  onScan,
  onOpenRaffle,
  onOpenAll
}: {
  workspace?: OrderWorkspace;
  scanning: boolean;
  onScan: () => void;
  onOpenRaffle: (id: string) => void;
  onOpenAll: () => void;
}) {
  const nowMs = Date.now();
  const recentRaffles = useMemo(() => {
    const cutoff = nowMs - RAFFLE_WINDOW_MS;
    return (workspace?.raffles ?? []).filter(r => {
      const ts = r.receivedAt ? Date.parse(r.receivedAt) : NaN;
      return Number.isFinite(ts) && ts >= cutoff;
    });
  }, [workspace?.raffles, nowMs]);
  const top = recentRaffles.slice(0, 3);
  return <section className="nd-bottom-card nd-panel nd-raffle-tracker" aria-label="Raffle tracker">
    <div className="nd-card-heading">
      <span className="nd-icon"><Trophy size={23} aria-hidden="true"/></span>
      <h2>Raffle Tracker</h2>
      <span className="nd-raffle-window" title="Showing wins, selections, and invites from the past 24 hours">24h</span>
      <div className="nd-raffle-actions">
        <button
          type="button"
          className="nd-raffle-scan"
          aria-label={scanning ? 'Scanning connected emails for raffles' : 'Scan connected emails for raffles'}
          title={scanning ? 'Scanning connected emails…' : 'Scan connected emails for raffles'}
          disabled={!workspace || scanning}
          onClick={onScan}
        >
          <RefreshCw size={14} className={scanning ? 'animate-spin' : undefined} aria-hidden="true"/>
        </button>
        <button type="button" className="nd-card-link" aria-label="View all raffles" disabled={!workspace} onClick={onOpenAll}>
          View all<ChevronRight size={16} aria-hidden="true"/>
        </button>
      </div>
    </div>
    <div className="nd-bottom-content">
      {top.length ? <ul>{top.map(raffle => {
        const recipient = raffle.originalRecipient || raffle.accountEmail;
        const headline = raffle.product || raffle.subject;
        const when = formatRaffleAge(raffle.receivedAt, nowMs);
        return <li key={raffle.id}>
          <button
            type="button"
            className="nd-raffle-link"
            aria-label={`${raffleKindLabel[raffle.kind]} · ${raffle.retailer} · ${headline}`}
            onClick={() => onOpenRaffle(raffle.id)}
          >
            <span className="nd-raffle-copy">
              <span className="nd-raffle-top">
                <span className={`nd-raffle-pill nd-raffle-${raffle.kind}`}>{raffleKindLabel[raffle.kind]}</span>
                <span className="nd-raffle-retailer" title={raffle.retailer}>{raffle.retailer}</span>
                {when && <span className="nd-raffle-time">{when}</span>}
              </span>
              <strong className="nd-raffle-title" title={headline}>{headline}</strong>
              <span className="nd-delivery-address" title={recipient || undefined}>
                <Mail size={12} aria-hidden="true"/>
                <span>{recipient || raffle.matchedPhrase}</span>
              </span>
            </span>
            <ChevronRight size={16} aria-hidden="true"/>
          </button>
        </li>;
      })}</ul> : <p className="nd-raffle-empty">
        {!workspace
          ? 'Loading raffle wins…'
          : scanning
            ? 'Scanning connected emails for wins, selections & invites…'
            : 'No wins, selections, or invites in the past 24 hours.'}
      </p>}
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

export function DashboardView({
  workspace,
  error,
  available,
  range,
  onRangeChange,
  onOpenOrder,
  onOpenOrders,
  onOpenTracker,
  onOpenRaffleInbox,
  onWorkspaceUpdate
}: {
  workspace?: OrderWorkspace;
  error: string;
  available: boolean;
  range: ReportRange;
  onRangeChange: (range: ReportRange) => void;
  onOpenOrder: (id: string) => void;
  onOpenOrders?: OpenDashboardOrders;
  onOpenTracker?: () => void;
  onOpenRaffleInbox?: (raffle: RaffleRecord) => void;
  onWorkspaceUpdate?: (next: OrderWorkspace) => void;
}) {
  const api = window.desktopApp?.outlook;
  const night = useProfileStore(store => store.theme === 'dark');
  const warehouse = `/assets/dashboard/warehouse-${night ? 'night' : 'day'}-v2.png`;
  const orders = workspace?.orders ?? [];
  const [sharing, setSharing] = useState(false);
  const [raffleModalOpen, setRaffleModalOpen] = useState(false);
  const [selectedRaffleId, setSelectedRaffleId] = useState<string | undefined>(undefined);
  const [raffleProgress, setRaffleProgress] = useState<OrderProgress | null>(null);
  const raffleScanning = Boolean(raffleProgress?.running || workspace?.raffleScan?.running);

  useEffect(() => {
    if (!raffleScanning || !api?.ordersRafflesStatus) return;
    let alive = true;
    const poll = async () => {
      const status = await api.ordersRafflesStatus?.();
      if (!alive || !status?.value) return;
      setRaffleProgress(status.value);
      if (!status.value.running) {
        const refreshed = await api.ordersList();
        if (alive && refreshed.value) onWorkspaceUpdate?.(refreshed.value);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1200);
    return () => { alive = false; clearInterval(timer); };
  }, [raffleScanning, api, onWorkspaceUpdate]);

  async function startRaffleScan(days: 7 | 30 | 90 | 365 = 30) {
    if (!api?.ordersScanRaffles) return;
    const res = await api.ordersScanRaffles({ days });
    if (res.value) setRaffleProgress(res.value);
    else if (res.error) setRaffleProgress({ running: false, checked: 0, matched: 0, accounts: [], errors: [{ message: res.error }] });
  }

  async function cancelRaffleScan() {
    await api?.ordersCancelRaffles?.({ runId: raffleProgress?.runId });
  }

  async function toggleRaffleClaimed(id: string, claimed: boolean) {
    if (!api?.ordersUpdateRaffle) return;
    const res = await api.ordersUpdateRaffle({ id, claimed });
    if (res.error) throw new Error(res.error);
    if (res.value) onWorkspaceUpdate?.(res.value);
  }

  async function dismissRaffles(ids: string[]) {
    if (!api?.ordersDeleteRaffle) return;
    const res = await api.ordersDeleteRaffle({ ids });
    if (res.error) throw new Error(res.error);
    if (res.value) onWorkspaceUpdate?.(res.value);
  }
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
      <div className="nd-tracker-split">
        <DeliveryTracker workspace={workspace} onOpenOrder={onOpenOrder} onOpenTracker={onOpenTracker}/>
        <RaffleTracker
          workspace={workspace}
          scanning={raffleScanning}
          onScan={() => void startRaffleScan(30)}
          onOpenRaffle={id => { setSelectedRaffleId(id); setRaffleModalOpen(true); }}
          onOpenAll={() => { setSelectedRaffleId(undefined); setRaffleModalOpen(true); }}
        />
      </div>
    </div>
    {sharing && <DashboardShareDialog orders={orders} initialRange={range} theme={night ? 'dark' : 'light'} onClose={() => setSharing(false)}/>}
    {raffleModalOpen && (
      <RaffleTrackerModal
        raffles={workspace?.raffles ?? []}
        initialSelectedId={selectedRaffleId}
        lastScan={workspace?.raffleScan?.lastScan}
        scanProgress={raffleProgress}
        onStartScan={days => void startRaffleScan(days)}
        onCancelScan={() => void cancelRaffleScan()}
        onToggleClaimed={toggleRaffleClaimed}
        onDismiss={dismissRaffles}
        onOpenInbox={onOpenRaffleInbox}
        onClose={() => setRaffleModalOpen(false)}
      />
    )}
  </section>;
}
