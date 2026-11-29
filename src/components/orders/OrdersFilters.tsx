import { useId, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronDown, Search, SlidersHorizontal } from 'lucide-react';
import type { OrderFilter } from '../../utils/order-list-filter';
export type { OrderFilter } from '../../utils/order-list-filter';
import { presetRange, validRange, type DatePreset, type ReportRange } from '../../utils/order-reporting';

export const orderOutcomes = [['confirmed', 'Confirmed'], ['canceled', 'Canceled'], ['declined', 'Declined'], ['pending_review', 'Review hold']] as const;
type OrderOutcome = typeof orderOutcomes[number][0];

export function orderOutcome(status: Exclude<OrderFilter, 'all'>): OrderOutcome {
  return status === 'canceled' || status === 'declined' || status === 'pending_review' ? status : 'confirmed';
}

const datePresets: [DatePreset, string][] = [
  ['today', 'Today'], ['last7', 'Past week'], ['last14', 'Past two weeks'],
  ['last30', 'Past 30 days'], ['all', 'All time'], ['custom', 'Custom dates'],
];
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
function rangeLabel(range: ReportRange) {
  if (range.preset === 'all') return 'All time';
  if (range.preset === 'today') return 'Today';
  if (range.preset === 'yesterday') return 'Yesterday';
  if (!validRange(range)) return 'Custom dates';
  const start = monthDay.format(new Date(range.from + 'T12:00:00'));
  if (range.from === range.to) return start;
  if (range.from.slice(0, 7) === range.to.slice(0, 7)) return start + '–' + Number(range.to.slice(-2));
  return start + ' – ' + monthDay.format(new Date(range.to + 'T12:00:00'));
}

function OrdersDate({ range, onRange }: { range: ReportRange; onRange: (range: ReportRange) => void }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<ReportRange>();
  const close = () => popover.current?.hidePopover();
  return <>
    <button type="button" className="ord-button ord-date-button" popoverTarget={id} aria-label={'Order date range, ' + rangeLabel(range)} title="Checkout date for confirmed orders; cancellation or decline date for those outcomes. Undated orders are included in All time.">
      <CalendarDays size={16} aria-hidden="true"/><span>{rangeLabel(range)}</span><ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div id={id} ref={popover} popover="auto" className="ord-popover ord-date-menu" role="group" aria-label="Order date presets"
      onToggle={event => { if (event.newState === 'closed') setDraft(undefined); }}>
      {datePresets.map(([preset, label]) => <button key={preset} type="button" aria-pressed={draft ? preset === 'custom' : range.preset === preset} onClick={() => {
        if (preset === 'custom') setDraft({ ...range, preset: 'custom' });
        else { onRange(presetRange(preset)); close(); }
      }}>
        {label}{(draft ? preset === 'custom' : range.preset === preset) && <Check size={15} aria-hidden="true"/>}
      </button>)}
      {draft && <form className="ord-custom-period" onSubmit={event => {
        event.preventDefault();
        if (validRange(draft)) { onRange(draft); close(); }
      }}>
        <label>From<input type="date" className="ord-field" aria-label="Report start date" value={draft.from} required max={draft.to || undefined}
          onChange={event => setDraft({ ...draft, from: event.target.value })}/></label>
        <label>To<input type="date" className="ord-field" aria-label="Report end date" value={draft.to} required min={draft.from || undefined}
          onChange={event => setDraft({ ...draft, to: event.target.value })}/></label>
        <button type="submit" className="ord-button ord-primary" disabled={!validRange(draft)}>Apply dates</button>
      </form>}
    </div>
  </>;
}

export function OrdersFilters({ filter, onFilter, search, onSearch, range, onRange, retailer, retailers, onRetailer, source, onSource }: {
  filter: OrderFilter; onFilter: (filter: OrderFilter) => void; search: string; onSearch: (search: string) => void;
  range: ReportRange; onRange: (range: ReportRange) => void; retailer: string; retailers: string[]; onRetailer: (retailer: string) => void;
  source: string; onSource: (source: string) => void;
}) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const outcome = filter === 'all' ? 'all' : orderOutcome(filter);
  const filterCount = Number(filter !== outcome) + Number(!!retailer) + Number(source !== 'all');
  return <div className="ord-filters">
    <label className="ord-search"><Search size={16} aria-hidden="true"/><input aria-label="Search orders" className="ord-field" placeholder="Search orders…" value={search} onChange={event => onSearch(event.target.value)}/></label>
    <div className="ord-filter-actions">
      <OrdersDate range={range} onRange={onRange}/>
      <button type="button" className="ord-button ord-filter-button" aria-label="Filters" popoverTarget={id} data-filtered={filterCount > 0}>
        <SlidersHorizontal size={16} aria-hidden="true"/>Filters{filterCount > 0 && <span aria-hidden="true">{filterCount}</span>}
      </button>
      <div id={id} ref={popover} popover="auto" className="ord-popover ord-advanced-menu" role="group" aria-label="Order filters">
        <label>Status<select aria-label="Order status filter" className="ord-field" value={filter} onChange={event => onFilter(event.target.value as OrderFilter)}>
          <option value="all">All orders</option>
          <optgroup label="Confirmed">
            <option value="confirmed">All confirmed</option><option value="ordered">Ordered</option>
            <option value="shipped">Shipped</option><option value="delivered">Delivered</option>
            <option value="awaiting">Awaiting shipment</option>
          </optgroup>
          <option value="canceled">Canceled</option><option value="declined">Declined</option>
          <option value="pending_review">Review hold</option>
        </select></label>
        <label>Retailer<select aria-label="Retailer filter" className="ord-field" value={retailer} onChange={event => onRetailer(event.target.value)}>
          <option value="">All retailers</option>{retailers.map(site => <option key={site}>{site}</option>)}
        </select></label>
        <label>Source<select aria-label="Source check" className="ord-field" value={source} onChange={event => onSource(event.target.value)}>
          <option value="all">All sources</option><option value="email_only">Email only</option><option value="discord_only">Discord only</option><option value="matched">Email + Discord</option><option value="conflict">Sources disagree</option>
        </select></label>
        <div className="ord-filter-footer">
          <button type="button" className="ord-button" onClick={() => {
            onFilter(outcome === 'all' ? 'confirmed' : outcome); onRetailer(''); onSource('all');
          }}>Clear filters</button>
          <button type="button" className="ord-button ord-primary" onClick={() => popover.current?.hidePopover()}>Done</button>
        </div>
      </div>
    </div>
  </div>;
}
