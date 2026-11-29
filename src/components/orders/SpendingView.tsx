import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, ChartNoAxesCombined, ChevronRight, CreditCard, ShieldX, Trophy, Wallet } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import type { OrderRecord } from '../../types/orders';
import { cohortDate, type ReportRange } from '../../utils/order-reporting';
import { approvedCardActivity, spendingCurrency, spendingReport, type SpendingMode, type SpendingNetwork } from '../../utils/spending-report';
import { DateFilters } from './OrderReportControls';
import { RetailerMark } from './RetailerMark';
import './spending.css';

const shortDay = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const shortDate = (date: string) => new Date(date.length === 10 ? date + 'T12:00:00' : date)
  .toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const dateSpan = ({ from, to }: { from: string; to: string }) => from === to ? shortDay(from) : shortDay(from) + ' – ' + shortDay(to);
const cardBadges: Partial<Record<SpendingNetwork, string>> = {
  Amex: 'AMEX', Visa: 'VISA', Mastercard: 'MC', Discover: 'DISC',
};

function CardMark({ network }: { network: SpendingNetwork }) {
  const text = cardBadges[network];
  return <span className="sp-card-mark" data-network={network} aria-hidden="true">{text || <CreditCard size={15}/>}</span>;
}

function SpendingTrend({ points, currency }: {
  points: ReturnType<typeof spendingCurrency>['points']; currency: string;
}) {
  const gradientId = useId();
  const [active, setActive] = useState<number>();
  if (!points.length) return <section className="sp-panel sp-trend" aria-label="Spending trend">
    <h2>Spending trend</h2><p className="sp-empty">No known order totals to chart for these dates.</p>
  </section>;

  const max = Math.max(1, ...points.map(point => point.cents));
  const base = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.max(1, Math.ceil(max / 4 / base) * base);
  const ceiling = step * 4;
  const axis = new Intl.NumberFormat(undefined, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 2 });
  const full = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  const plotWidth = 600, plotHeight = 130;
  const x = (index: number) => points.length > 1 ? index * plotWidth / (points.length - 1) : plotWidth / 2;
  const y = (cents: number) => plotHeight * (1 - cents / ceiling);
  const line = points.map((point, index) => (index === 0 ? 'M' : 'L') + x(index) + ',' + y(point.cents)).join(' ');
  const area = line + ' L' + x(points.length - 1) + ',' + plotHeight + ' L' + x(0) + ',' + plotHeight + ' Z';
  const ticks = [...new Set(Array.from({ length: 5 }, (_, index) => Math.round(index * (points.length - 1) / 4)))];
  const activeIndex = active === undefined ? undefined : Math.min(active, points.length - 1);
  const selected = activeIndex === undefined ? undefined : points[activeIndex];
  const activeX = activeIndex === undefined ? 0 : x(activeIndex);
  const cursorPercent = activeX / plotWidth * 100;
  const selectedLabel = selected && dateSpan(selected) + ' · ' + full.format(selected.cents / 100);
  return <section className="sp-panel sp-trend" aria-label="Spending trend">
    <h2>Spending trend</h2>
    <div className="sp-chart">
      <div className="sp-y-axis" aria-hidden="true">
        {[4, 3, 2, 1, 0].map(tick => <span key={tick}>{axis.format(tick * step / 100)}</span>)}
      </div>
      <div className="sp-plot" role="slider" tabIndex={0} aria-label="Spending trend data points"
        aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={(activeIndex ?? 0) + 1}
        aria-valuetext={selectedLabel || dateSpan(points[0]) + ' · ' + full.format(points[0].cents / 100)}
        onFocus={() => setActive(old => old ?? 0)} onBlur={() => setActive(undefined)}
        onPointerMove={event => {
          const box = event.currentTarget.getBoundingClientRect();
          const fraction = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
          setActive(Math.round(fraction * (points.length - 1)));
        }}
        onPointerLeave={event => { if (document.activeElement !== event.currentTarget) setActive(undefined); }}
        onKeyDown={event => {
          const previous = activeIndex ?? 0;
          const last = points.length - 1;
          const targets: Record<string, number> = {
            ArrowLeft: Math.max(0, previous - 1), ArrowDown: Math.max(0, previous - 1),
            ArrowRight: Math.min(last, previous + 1), ArrowUp: Math.min(last, previous + 1),
            Home: 0, End: last,
          };
          if (Object.hasOwn(targets, event.key)) { event.preventDefault(); setActive(targets[event.key]); }
        }}>
        <svg viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={gradientId} x2="0" y2="1">
            <stop offset="0" stopColor="var(--sp-line)" stopOpacity=".44"/>
            <stop offset="1" stopColor="var(--sp-line)" stopOpacity=".04"/>
          </linearGradient></defs>
          {[0, 1, 2, 3, 4].map(tick => <line className="sp-gridline" key={tick} x1="0" x2={plotWidth}
            y1={tick * plotHeight / 4} y2={tick * plotHeight / 4} vectorEffect="non-scaling-stroke"/>)}
          {points.length > 1 && <>
            <path d={area} fill={`url(#${gradientId})`}/>
            <path d={line} className="sp-series" vectorEffect="non-scaling-stroke"/>
          </>}
          {selected && <line className="sp-cursor" x1={activeX} x2={activeX} y1="0" y2={plotHeight} vectorEffect="non-scaling-stroke"/>}
        </svg>
        {points.length === 1 && <span className="sp-point" style={{ left: '50%', top: y(points[0].cents) / plotHeight * 100 + '%' }} aria-hidden="true"/>}
        {selected && <>
          <span className="sp-point" style={{ left: cursorPercent + '%', top: y(selected.cents) / plotHeight * 100 + '%' }} aria-hidden="true"/>
          <span className="sp-chart-tooltip" style={{ left: `clamp(78px, ${cursorPercent}%, calc(100% - 78px))` }} aria-hidden="true">{selectedLabel}</span>
        </>}
      </div>
      <div className="sp-x-axis" aria-hidden="true">
        {ticks.map(index => <span key={index} style={{ left: x(index) / plotWidth * 100 + '%' }}
          data-edge={points.length === 1 ? undefined : index === 0 ? 'start' : index === points.length - 1 ? 'end' : undefined}>
          {shortDay(points[index].from)}
        </span>)}
      </div>
    </div>
  </section>;
}

export function SpendingView({ orders, range, onRangeChange, onOpenOrders, visible, available, loaded, error, children }: {
  orders: OrderRecord[];
  range: ReportRange;
  onRangeChange: (range: ReportRange) => void;
  onOpenOrders: (ids: string[], label: string) => void;
  visible: boolean;
  available: boolean;
  loaded: boolean;
  error: string;
  children?: ReactNode;
}) {
  const vaultCards = useProfileStore(state => state.cards);
  const profiles = useProfileStore(state => state.profiles);
  const report = useMemo(() => spendingReport(orders, range, vaultCards, profiles), [orders, range, vaultCards, profiles]);
  const [currencyChoice, setCurrencyChoice] = useState('USD');
  const [selection, setSelection] = useState<{ holder: string; mode: SpendingMode }>();
  const lastOpenedCard = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (visible && lastOpenedCard.current) {
      lastOpenedCard.current.focus({ preventScroll: true });
      lastOpenedCard.current = null;
    }
  }, [visible]);
  const currency = report.currencies.includes(currencyChoice) ? currencyChoice
    : report.currencies.includes('USD') ? 'USD' : report.currencies[0] ?? 'USD';
  const totals = useMemo(() => spendingCurrency(report, range, currency), [report, range, currency]);
  const dollars = useMemo(() => new Intl.NumberFormat(undefined, { style: 'currency', currency }), [currency]);
  const money = (cents: number) => dollars.format(cents / 100);
  const rows = useMemo(() => report.holders.map(group => {
    const cards = group.cards.map(card => ({ ...card, activity: approvedCardActivity(card, currency) }));
    return {
      key: group.key, name: group.name, cards,
      types: [...new Set(cards.map(card => card.network))].map(network => ({ network,
        hasAmount: cards.some(card => card.network === network && card.activity.hasAmount),
        approved: cards.some(card => card.network === network && card.activity.orders.length > 0),
        cents: cards.filter(card => card.network === network).reduce((sum, card) => sum + card.activity.cents, 0) })),
      cents: cards.reduce((sum, card) => sum + card.activity.cents, 0),
      approved: cards.reduce((sum, card) => sum + card.activity.orders.length, 0),
      hasAmount: cards.some(card => card.activity.hasAmount),
      declines: cards.reduce((sum, card) => sum + card.declined.length, 0),
    };
  }), [report, currency]);
  const group = rows.find(row => row.key === selection?.holder) ?? rows[0];
  const mode = selection?.holder === group?.key ? selection?.mode ?? 'approved' : group?.approved ? 'approved' : 'declined';
  const breakdown = group?.cards.filter(card => mode === 'approved' ? card.activity.orders.length : card.declined.length)
    .sort((a, b) => (mode === 'approved' ? b.activity.cents - a.activity.cents : b.declined.length - a.declined.length) || a.label.localeCompare(b.label));
  const highest = totals.highest;
  const highestDate = highest && cohortDate(highest.order);
  return <section className="spending" aria-label="Finance workspace">
    <header className="sp-header">
      <div><h1><ChartNoAxesCombined size={23}/>Spending</h1><p>Order totals from saved sources</p></div>
      <div className="sp-controls">
        {report.currencies.length > 1 && <select aria-label="Spending currency" className="ord-field sp-currency" value={currency}
          onChange={event => setCurrencyChoice(event.target.value)}>{report.currencies.map(code => <option key={code}>{code}</option>)}</select>}
        <DateFilters compact icon={<CalendarDays size={15} aria-hidden="true"/>} value={range} onChange={onRangeChange}/>
      </div>
    </header>
    {!available && <p role="alert">Saved order reports are available in the desktop app.</p>}
    {error && <p className="sp-alert" role="alert">{error}</p>}
    <div className="sp-metrics">
      <article className="sp-panel sp-metric" data-tone="positive" aria-label="Total spent">
        <span className="sp-metric-icon"><Wallet size={16}/></span>
        <div><h2>Total spent</h2><strong>{totals.count ? money(totals.total) : '—'}</strong><p>Approved order totals</p></div>
      </article>
      <article className="sp-panel sp-metric" data-tone="negative" aria-label="Total declines">
        <span className="sp-metric-icon"><ShieldX size={16}/></span>
        <div><h2>Total declines</h2><strong>{loaded ? report.declines.toLocaleString() : '—'}</strong><p>Declined checkout attempts</p></div>
      </article>
      <article className="sp-panel sp-metric" data-tone="blue" aria-label="Highest single order">
        <span className="sp-metric-icon"><CreditCard size={16}/></span>
        <div><h2>Highest single order</h2><strong>{highest ? money(highest.cents) : '—'}</strong>
          <p>{highest ? highest.order.retailer + (highestDate ? ' · ' + shortDate(highestDate) : '') : 'No known order totals'}</p></div>
      </article>
      <article className="sp-panel sp-metric" data-tone="gold" aria-label="Top retailers">
        <span className="sp-metric-icon"><Trophy size={16}/></span>
        <div><h2>Top retailers</h2>
          {totals.topRetailers.length ? <ul className="sp-retailers">{totals.topRetailers.map(row => <li key={row.retailer}>
            <RetailerMark retailer={row.retailer}/><span title={row.retailer}>{row.retailer}</span><b>{money(row.cents)}</b>
          </li>)}</ul> : <p>No known order totals</p>}
        </div>
      </article>
    </div>
    <SpendingTrend key={[currency, range.preset, range.from, range.to].join(':')} points={totals.points} currency={currency}/>
    <section className="sp-panel sp-networks" aria-label="Spend by cardholder">
      <h2>Spend by cardholder</h2>
      {!group ? <p className="sp-empty">{loaded ? 'No approved orders or declines match these filters.' : 'Loading saved orders…'}</p> :
        <div className="sp-network-grid">
          <div className="sp-network-table">
            <table>
              <thead><tr><th scope="col">Cardholder</th><th scope="col">Approved spend</th><th scope="col">Declines</th></tr></thead>
              <tbody>{rows.map(row => {
                const spend = row.hasAmount ? money(row.cents) : row.approved ? '—' : money(0);
                return <tr key={row.key} className={group.key === row.key ? 'sp-active-row' : undefined}>
                <th scope="row"><button type="button" className="sp-holder-select" aria-label={'Select cardholder ' + row.name} aria-pressed={group.key === row.key}
                  onClick={() => setSelection({ holder: row.key, mode })}><span className="sp-holder-name">{row.name}</span><span className="sp-holder-types">{row.types.map(type => <span key={type.network}><CardMark network={type.network}/><span>{type.network} · {type.hasAmount || !type.approved ? money(type.cents) : '—'}</span></span>)}</span></button></th>
                <td><button type="button" className="sp-spend-button" aria-label={row.name + ' approved spend, ' + (spend === '—' ? 'amount unavailable' : spend)}
                  aria-pressed={group.key === row.key && mode === 'approved'} onClick={() => setSelection({ holder: row.key, mode: 'approved' })}>
                  {spend}<ChevronRight size={13}/>
                </button></td>
                <td><button type="button" className="sp-decline-button" aria-label={row.name + ' declines, ' + row.declines}
                  aria-pressed={group.key === row.key && mode === 'declined'} onClick={() => setSelection({ holder: row.key, mode: 'declined' })}>
                  {row.declines.toLocaleString()}<ChevronRight size={13}/>
                </button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <section className="sp-breakdown" aria-label={group.name + ' breakdown'}>
            <header>
              <h3>{group.name} · Cards</h3>
              <div className="sp-mode" aria-label="Breakdown outcome">
                {(['approved', 'declined'] as const).map(value => <button type="button" key={value} aria-pressed={mode === value}
                  onClick={() => setSelection({ holder: group.key, mode: value })}>{value === 'approved' ? 'Approved' : 'Declined'}</button>)}
              </div>
            </header>
            {breakdown?.length ? <ul>{breakdown.map(card => {
              const matching = mode === 'approved' ? card.activity.orders : card.declined;
              return <li key={card.key}>
                <button type="button" className="sp-card-row"
                  onClick={event => {
                    lastOpenedCard.current = event.currentTarget;
                    onOpenOrders(matching.map(order => order.id), card.label + ' · ' + mode);
                  }}>
                  <CardMark network={card.network}/>
                  <span className="sp-card-row-label"><strong>{card.label}</strong><small>{card.network}</small>
                    {mode === 'approved' && <small>{matching.length} {matching.length === 1 ? 'order' : 'orders'}
                      {card.activity.missing > 0 && ' · ' + card.activity.missing + ' missing totals'}</small>}</span>
                  <b className={mode === 'declined' ? 'sp-negative' : undefined}>
                    {mode === 'approved' ? (card.activity.hasAmount ? money(card.activity.cents) : '—')
                      : matching.length.toLocaleString() + (matching.length === 1 ? ' decline' : ' declines')}
                  </b>
                  <ChevronRight size={13} aria-hidden="true"/>
                </button>
              </li>;
            })}</ul> : <p className="sp-empty">{mode === 'approved' ? 'No approved orders for this cardholder and currency.' : 'No declines for this cardholder.'}</p>}
            <p>Based on assigned card references.</p>
          </section>
        </div>}
    </section>
    <p className="sp-footnote">Amounts reflect active orders from saved sources. Currencies are shown separately.
      {report.missingAmounts > 0 && ' ' + report.missingAmounts + ' orders have missing or conflicting totals.'}
    </p>
    {children}
  </section>;
}
