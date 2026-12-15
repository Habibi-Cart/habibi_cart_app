import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, CalendarX, ChevronLeft, ChevronRight, PackageCheck, Route, Truck } from 'lucide-react';
import type { OrderRecord } from '../../types/orders';
import { localDay } from '../../utils/order-reporting';
import { dateForDay, deliveryCalendar, deliveryMonth, monthDays, shippingRecipient, type DeliveryStage } from '../../utils/order-deliveries';
import './delivery-tracker.css';

const status = {
  in_transit: { label: 'In transit', Icon: Truck },
  out_for_delivery: { label: 'Out for delivery', Icon: Route },
  delivered: { label: 'Delivered', Icon: PackageCheck },
};
const legend: DeliveryStage[] = ['in_transit', 'out_for_delivery', 'delivered'];
const byPriority: DeliveryStage[] = ['out_for_delivery', 'in_transit', 'delivered'];
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const monthShort = new Intl.DateTimeFormat('en-US', { month: 'short' });
const accessibleDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'full' });
const deliveryDateLabels = {
  actual: '',
  email: 'Delivery email received',
  manual: 'Marked delivered',
  carrier_check: 'Carrier confirmed delivery',
  manual_save: 'Saved as delivered',
};
const pageSize = 4;
type DeliverySelection = { day: string; undated?: boolean };
type Delivery = ReturnType<typeof deliveryCalendar>['undated'][number];

function ParcelCard({ delivery, onOpenOrder }: { delivery: Delivery; onOpenOrder: (order: OrderRecord) => void }) {
  const { order, parcel, stage, dateSource } = delivery;
  const recipient = shippingRecipient(order, parcel);
  const name = recipient.name || 'Recipient unavailable';
  const names = parcel?.productNames?.length ? parcel.productNames : [...new Set(order.products.map(product => product.name))];
  const dateLabel = dateSource && deliveryDateLabels[dateSource];
  const products = names.join(' · ');
  return <article className="ord-parcel-card" data-stage={stage}>
    <div className="ord-parcel-heading">
      <button type="button" title="View order details" aria-label={name + ', view ' + order.retailer + ' order ' + order.orderNumber}
        onClick={() => onOpenOrder(order)}>{name}</button>
      <span className="ord-parcel-status" data-stage={stage}>{status[stage].label}</span>
    </div>
    <p className="ord-parcel-address">{recipient.address || 'Shipping address unavailable'}</p>
    <div className="ord-parcel-trackline">{parcel ? <p className="ord-parcel-tracking"><strong>{parcel.carrier && parcel.carrier !== 'Other' ? parcel.carrier : 'Tracking'}:</strong> <span>{parcel.tracking}</span></p>
      : <p className="ord-parcel-date-source">{order.packages.length ? 'Tracking in order details' : 'Tracking number unavailable'}</p>}<span className="ord-parcel-retailer" title={order.retailer}>{order.retailer}</span></div>
    {dateLabel && <p className="ord-parcel-date-source">{dateLabel}</p>}
    {!!products && <p className="ord-parcel-product">{products}</p>}
    <button type="button" className="ord-button ord-parcel-open" onClick={()=>onOpenOrder(order)}>View order<ChevronRight size={14}/></button>
  </article>;
}

export function OrderDeliveryTracker({ orders, loaded, selection, onSelect, onAwaiting, onDelivered, onOpenOrder }: {
  orders: OrderRecord[]; loaded: boolean; selection: DeliverySelection; onSelect: (selection: DeliverySelection) => void;
  onAwaiting: () => void; onDelivered: () => void; onOpenOrder: (order: OrderRecord) => void;
}) {
  const today = localDay(new Date());
  const { day, undated } = selection;
  const month = useMemo(() => deliveryMonth(day), [day]);
  const monthKey = localDay(month).slice(0, 7);
  const dates = useMemo(() => monthDays(month), [month]);
  const data = useMemo(() => deliveryCalendar(orders), [orders]);
  const selected = dateForDay(day);
  const monthCounts=useMemo(()=>{const counts={in_transit:0,out_for_delivery:0,delivered:0};for(const [key,bucket] of data.days){if(key.startsWith(monthKey+'-'))for(const stage of legend)counts[stage]+=bucket.counts[stage]||0;}return counts;},[data,monthKey]);
  const parcels = (undated ? data.undated : data.days.get(day)?.parcels) ?? [];
  const countUnit = parcels.some(entry => !entry.parcel) ? 'delivery' : 'package';
  const countLabel = parcels.length.toLocaleString() + ' ' +
    (parcels.length === 1 ? countUnit : countUnit === 'delivery' ? 'deliveries' : 'packages');
  const groups = byPriority.map(stage => ({ stage, rows: parcels.filter(parcel => parcel.stage === stage) }));
  const pageCount = Math.max(1, Math.ceil(parcels.length / pageSize));
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, pageCount);
  const first = (currentPage - 1) * pageSize;
  const numbered = groups.flatMap(group => group.rows);
  const visible = numbered.slice(first, first + pageSize);
  const panelScroll = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => { setPage(old => Math.min(old, pageCount)); }, [pageCount]);
  useEffect(() => { if (panelScroll.current) panelScroll.current.scrollTop = 0; }, [day, undated, currentPage]);
  function show(next: DeliverySelection) {
    setPage(1);
    onSelect(next);
  }
  function changeMonth(offset: number) {
    const next = deliveryMonth(day, offset);
    show({ day: localDay(next).slice(0, 7) === today.slice(0, 7) ? today : localDay(next) });
  }
  function navigateDays(event: KeyboardEvent<HTMLDivElement>) {
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const date = dateForDay(day);
    date.setDate(date.getDate() + offset);
    const key = localDay(date);
    show({ day: key });
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>('[data-day="' + key + '"]')?.focus());
  }
  return <div className="ord-tracker" aria-label="Delivery Tracker">
    <section className="ord-calendar" aria-label="Delivery calendar">
      <header className="ord-calendar-header">
        <div aria-live="polite"><h2>{monthName.format(month)}</h2><p>{(data.expectedByMonth.get(monthKey) ?? 0).toLocaleString()} expected in {monthShort.format(month)}</p></div>
        <div className="ord-month-navigation">
          <button type="button" className="ord-icon-button" aria-label="Previous month" onClick={() => changeMonth(-1)}><ChevronLeft size={18}/></button>
          <button type="button" className="ord-icon-button" aria-label="Next month" onClick={() => changeMonth(1)}><ChevronRight size={18}/></button>
        </div>
      </header>
      <div className="ord-calendar-summary" aria-label={`${monthName.format(month)} delivery counts`}>{legend.map(stage=>{const {Icon,label}=status[stage];return <div key={stage} data-stage={stage} title={`${label} packages dated in ${monthName.format(month)}`}><strong><Icon size={17}/>{monthCounts[stage].toLocaleString()}</strong><span>{label} ({monthShort.format(month)})</span></div>})}</div>
      <div className="ord-calendar-body">
        <div className="ord-calendar-week" aria-hidden="true">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(name => <span key={name}>{name}</span>)}</div>
        <div className="ord-month-grid" ref={grid} onKeyDown={navigateDays}>
          {dates.map(date => {
            const key = localDay(date), bucket = data.days.get(key);
            const counts = bucket ? legend.filter(stage => bucket.counts[stage]).map(stage => {
              const count = bucket.counts[stage];
              const includesConfirmation = stage === 'delivered' &&
                bucket.parcels.some(entry => entry.stage === 'delivered' && entry.dateSource !== 'actual');
              return { stage, count, label: status[stage].label + ' ' + count + (includesConfirmation ? ' (includes confirmation dates)' : '') };
            }) : [];
            return <button type="button" key={key} className="ord-calendar-cell" tabIndex={key === day ? 0 : -1} data-day={key} aria-pressed={day === key && !undated}
              aria-current={key === today ? 'date' : undefined} data-outside={date.getMonth() !== month.getMonth()} data-has-deliveries={!!bucket}
              aria-label={[accessibleDate.format(date), ...counts.map(({ label }) => label)].join(', ')}
              onClick={() => show({ day: key })}>
              <span className="ord-calendar-number">{date.getDate()}{key===today&&<small>Today</small>}</span>
              <span className="ord-calendar-counts" aria-hidden="true">
                {counts.map(({ stage, count, label }) => {const Icon=status[stage].Icon;return <span key={stage} data-stage={stage} title={label}><Icon size={12}/>{count}</span>})}
              </span>
            </button>;
          })}
        </div>
      </div>
      <footer className="ord-calendar-footer">
        <div className="ord-calendar-legend">{legend.map(stage => {
          const { label, Icon } = status[stage];
          if (stage === 'delivered') {
            return <button type="button" key={stage} data-stage={stage} onClick={onDelivered} disabled={!loaded}
              aria-label={'View all ' + data.deliveredOrders.toLocaleString() + ' delivered orders (all time)'} title="View all delivered orders across all dates">
              <Icon size={16} aria-hidden="true"/>{label} (all time)<strong>{data.deliveredOrders.toLocaleString()}</strong><ChevronRight size={13} aria-hidden="true"/>
            </button>;
          }
          return <span key={stage} data-stage={stage}><Icon size={16} aria-hidden="true"/>{label}</span>;
        })}</div>
        <div className="ord-calendar-shortcuts">
          <button type="button" aria-pressed={!!undated} title="Moving parcels without an estimated delivery date across all months" onClick={() => show({ day, undated: !undated })}>No delivery date (all time) <strong>{data.undated.length}</strong><ChevronRight size={14} aria-hidden="true"/></button>
          <button type="button" onClick={onAwaiting} title="Orders with tracking numbers not yet scanned by the carrier (all time)">Awaiting shipment (all time) <strong>{data.awaiting}</strong><ChevronRight size={14} aria-hidden="true"/></button>
        </div>
      </footer>
    </section>
    <section className="ord-tracker-day" aria-label={undated ? 'Parcels without a delivery date' : 'Deliveries for ' + accessibleDate.format(selected)}>
      <header className="ord-tracker-day-header">
        {undated ? <span className="ord-day-stamp"><CalendarX size={20} aria-hidden="true"/></span>
          : <span className="ord-day-stamp" aria-hidden="true"><span>{monthShort.format(selected)}</span><strong>{selected.getDate()}</strong></span>}
        <h2>{undated ? 'No delivery date' : accessibleDate.format(selected)}</h2>
        <span className="ord-day-total" aria-live="polite">{countLabel}</span>
      </header>
      <div className="ord-tracker-parcels" ref={panelScroll}>
        {groups.map(({ stage, rows }) => {
          const shipments = visible.filter(delivery => delivery.stage === stage);
          if (!shipments.length) return null;
          const { label, Icon } = status[stage];
          return <section key={stage} className="ord-parcel-group" data-stage={stage} aria-label={label}>
            <h3><Icon size={17} aria-hidden="true"/>{label}<span>{rows.length}</span></h3>
            {shipments.map(delivery => <ParcelCard key={delivery.order.id + ':' + (delivery.parcel?.tracking ?? '')} delivery={delivery} onOpenOrder={onOpenOrder}/>)}
          </section>;
        })}
        {!visible.length && <div className="ord-tracker-empty"><CalendarDays size={24} aria-hidden="true"/><p>{!loaded ? 'Loading deliveries…' : undated ? 'No moving parcels without a delivery date.' : 'No deliveries for this day.'}</p></div>}
      </div>
      {pageCount > 1 && <nav className="ord-tracker-pagination" aria-label="Delivery pages">
        <span>Page {currentPage} of {pageCount}</span>
        <button type="button" className="ord-icon-button" aria-label="Previous delivery page" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button>
        <button type="button" className="ord-icon-button" aria-label="Next delivery page" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button>
      </nav>}
    </section>
  </div>;
}
