import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, CalendarDays, CheckSquare, CircleCheck, CircleX, ScanSearch, Shuffle, Sparkles } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import type { OrderRecord } from '../../types/orders';
import {
  checkoutFailure,
  checkoutPools,
  checkoutSampleSize,
  checkoutShipping,
  compareCheckouts,
  randomCheckouts,
  type CheckoutSide,
  type FailureScope
} from '../../utils/checkout-analysis';
import { checkout, cohortDate, inRange, usableAmount, validRange, type ReportRange } from '../../utils/order-reporting';
import { DateFilters, reportMoney } from './OrderReportControls';
import './checkout-analyzer.css';

type Comparison = NonNullable<ReturnType<typeof compareCheckouts>>;
type Picks = Record<CheckoutSide, string[]>;
const emptyPicks: Picks = { successful: [], failed: [] };
const nameFor = (order: OrderRecord) => order.assignment?.profileName || order.assignment?.name ||
  order.purchaser || order.recipientName || order.originalRecipient || order.profileHint || 'Unassigned profile';
const orderLabel = (order: OrderRecord) => order.retailer + (order.orderNumber ? ' #' + order.orderNumber : ' · declined attempt');
const productKey = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const outcomeLabel = (order: OrderRecord, failure?: ReturnType<typeof checkoutFailure>) =>
  failure?.kind === 'canceled' ? checkout(order) === 'succeeded' ? 'Canceled after checkout' : 'Canceled'
    : failure ? 'Declined' : order.status === 'delivered' ? 'Delivered' : order.status === 'shipped' ? 'Shipped' : 'Passed';
const displayDate = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T12:00:00').toLocaleDateString() : new Date(value).toLocaleString()
  : undefined;
const countLabel = ({ count, known }: { count: number; known: number }) =>
  known ? `${count}/${known} (${Math.round((count / known) * 100)}%)` : 'Unknown';

function SampleColumn({ side, title, orders, selected, pinned, onToggle, onRandom, onSelectAll }: {
  side: CheckoutSide; title: string; orders: OrderRecord[]; selected: string[]; pinned: string[];
  onToggle: (id: string, checked: boolean) => void; onRandom: () => void; onSelectAll: () => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const passed = side === 'successful';
  const Icon = passed ? CircleCheck : CircleX;
  const ordered = useMemo(() => {
    if (!pinned.length) return orders;
    const rank = new Map(pinned.map((id, index) => [id, index]));
    return orders.slice().sort((a, b) => (rank.get(a.id) ?? orders.length) - (rank.get(b.id) ?? orders.length));
  }, [orders, pinned]);
  const allSelected = orders.length > 0 && selected.length === orders.length;
  const randomCount = Math.min(checkoutSampleSize, orders.length);

  return <section className="ca-panel ca-sample" data-side={side} aria-label={title + ' checkouts'}>
    <header className="ca-panel-head">
      <div className="ca-sample-heading"><span className="ca-outcome-icon"><Icon size={17} aria-hidden="true"/></span>
        <div>
          <h2>{title}</h2>
          <p><span aria-live="polite">{selected.length.toLocaleString()} selected</span> · {orders.length.toLocaleString()} eligible</p>
        </div>
      </div>
      <div className="ca-head-actions">
        <button type="button" className="ca-button" disabled={!orders.length}
          onClick={() => { onSelectAll(); if (list.current) list.current.scrollTop = 0; }}>
          <CheckSquare size={13} aria-hidden="true"/>{allSelected ? 'Clear' : 'All'}
        </button>
        {orders.length > checkoutSampleSize && (
          <button type="button" className="ca-button ca-random"
            aria-label={`Random ${randomCount} ${title.toLowerCase()} checkouts`}
            onClick={() => { onRandom(); if (list.current) list.current.scrollTop = 0; }}>
            <Shuffle size={13} aria-hidden="true"/>Random {randomCount}
          </button>
        )}
      </div>
    </header>
    {ordered.length ? <ul className="ca-picks" ref={list} aria-label={title + ' candidates'}>
      {ordered.map(order => {
        const checked = selected.includes(order.id);
        const failure = passed ? undefined : checkoutFailure(order);
        const address = checkoutShipping(order);
        const name = nameFor(order);
        return <li key={order.id}>
          <label className="ca-pick" data-checked={checked}>
            <input type="checkbox" checked={checked}
              aria-label={'Select ' + name + ' · ' + orderLabel(order)}
              onChange={event => onToggle(order.id, event.target.checked)}/>
            <span className="ca-pick-copy">
              <span className="ca-pick-heading"><strong title={name}>{name}</strong><small title={orderLabel(order)}>{orderLabel(order)}</small></span>
              <span className="ca-pick-address" title={address || undefined}>{address || 'Shipping address unavailable'}</span>
            </span>
            <span className="ca-chip" title={failure ? outcomeLabel(order, failure) + ' · ' + failure.reason : undefined}>
              {failure?.reason ?? outcomeLabel(order)}
            </span>
          </label>
        </li>;
      })}
    </ul> : <p className="ca-empty">No {title.toLowerCase()} checkouts match these filters.</p>}
  </section>;
}

function CheckoutDetails({ result, detail, onSelect, onOpen }: {
  result: Comparison; detail: Comparison['details'][number]; onSelect: (id: string) => void;
  onOpen: (id: string, button: HTMLButtonElement) => void;
}) {
  const { order, card, failure } = detail;
  const assigned = order.assignment;
  const shipping = checkoutShipping(order);
  const assignedShipping = assigned?.shippingAddress?.trim();
  const otherShipping = assignedShipping && order.shippingAddress?.trim() !== shipping
    ? order.shippingAddress?.trim() : undefined;
  const split = result.sampleSize.successful;
  const facts: [string, string | undefined][] = [
    ['Profile', [assigned?.profileName || (assigned?.kind === 'manual' ? 'Manual details' : undefined), assigned?.profileGroupName].filter(Boolean).join(' · ')],
    ['Name', assigned?.name || order.purchaser || order.recipientName],
    ['Email', order.originalRecipient || assigned?.email],
    ['Assigned phone', assigned?.phone],
    [assignedShipping ? 'Ship to · assigned' : 'Ship to · order evidence', shipping],
    ...(otherShipping ? [['Ship to · order evidence', otherShipping] as [string, string]] : []),
    ['Bill to · assigned', assigned?.billingAddress],
    ['Saved address type', assigned?.shippingAddressType === 'house' ? 'House' : assigned?.shippingAddressType === 'apartment' ? 'Apartment' : undefined],
    ['Shipping unit', detail.shipping?.unitLabel || (detail.shipping?.unitPresent === false ? 'None recorded' : undefined)],
    ['Address comparison', detail.match === undefined ? 'Insufficient comparable details' : detail.match ? 'Shipping and billing match' : 'Shipping and billing differ'],
    ['Assigned card', card.label],
    ['Checkout date', displayDate(cohortDate(order))],
    ...(failure?.kind === 'canceled' ? [['Canceled on', displayDate(order.canceledAt)] as [string, string | undefined]] : []),
    ['Products', order.products.map(product => product.name + (product.quantity == null ? '' : ' × ' + product.quantity)).join('\n')],
    ['Order amount', reportMoney(usableAmount(order))],
    ...(failure ? [
      ['Reported reason', failure.reason + (failure.source ? ' · ' + failure.source : '')],
      ...(failure.alternate ? [['Discord also reported', failure.alternate]] : []),
    ] as [string, string][] : []),
  ];
  return <section className="ca-panel ca-details" aria-label="Checkout details">
    <header className="ca-panel-head"><h2>Checkout details</h2><span className="ca-chip" data-side={failure ? 'failed' : 'successful'}>{outcomeLabel(order, failure)}</span></header>
    <div className="ca-details-body">
      <label className="ca-field-label">Inspect a compared checkout
        <select className="ca-field" aria-label="Inspect a selected checkout" value={order.id} onChange={event => onSelect(event.target.value)}>
          <optgroup label={`Successful (${result.sampleSize.successful})`}>
            {result.details.slice(0, split).map(({ order: entry }) => <option key={entry.id} value={entry.id}>{nameFor(entry)} · {orderLabel(entry)}</option>)}
          </optgroup>
          <optgroup label={`Failed (${result.sampleSize.failed})`}>
            {result.details.slice(split).map(({ order: entry }) => <option key={entry.id} value={entry.id}>{nameFor(entry)} · {orderLabel(entry)}</option>)}
          </optgroup>
        </select>
      </label>
      <dl className="ca-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not recorded'}</dd></div>)}</dl>
      <button type="button" className="ca-button" onClick={event => onOpen(order.id, event.currentTarget)}>
        <ArrowUpRight size={15} aria-hidden="true"/>Open order and source evidence
      </button>
    </div>
  </section>;
}

export function CheckoutAnalyzer({ orders, range, onRangeChange, onOpenOrder, visible, loaded, available, error }: {
  orders: OrderRecord[]; range: ReportRange; onRangeChange: (value: ReportRange) => void;
  onOpenOrder: (id: string) => void; visible: boolean; loaded: boolean; available: boolean; error: string;
}) {
  const cards = useProfileStore(state => state.cards);
  const [retailer, setRetailer] = useState('');
  const [product, setProduct] = useState('');
  const [failureScope, setFailureScope] = useState<FailureScope>('all');
  const [picks, setPicks] = useState<Picks>(emptyPicks);
  const [pinned, setPinned] = useState<Picks>(emptyPicks);
  const [compared, setCompared] = useState<{ version: string; result: Comparison }>();
  const [inspect, setInspect] = useState<string>();
  const lastOpened = useRef<HTMLButtonElement | null>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  const retailers = useMemo(() => [...new Set(orders.map(order => order.retailer))].sort(), [orders]);
  const retailerOrders = useMemo(() => orders.filter(order => !retailer || order.retailer === retailer), [orders, retailer]);
  const products = useMemo(() => [...new Map(retailerOrders.flatMap(order => order.products.map(item => [productKey(item.name), item.name] as const)))
    .entries()].filter(([key]) => key).sort((a, b) => a[1].localeCompare(b[1])), [retailerOrders]);
  const filteredOrders = useMemo(() => retailerOrders.filter(order => inRange(cohortDate(order), range) &&
    (!product || order.products.some(item => productKey(item.name) === product))), [retailerOrders, range, product]);
  const pools = useMemo(() => checkoutPools(filteredOrders), [filteredOrders]);

  const activeFailedPool = failureScope === 'declined' ? pools.declined : failureScope === 'canceled' ? pools.canceled : pools.failed;
  const failedTitle = failureScope === 'declined' ? 'Bank declines' : failureScope === 'canceled' ? 'Cancellations' : 'Failed';
  const cohortPool = useMemo(() => [...pools.successful, ...pools.failed], [pools]);

  const selected = useMemo(() => {
    const pickFrom = (pool: OrderRecord[], chosen: string[]) => {
      const eligible = new Map(pool.map(order => [order.id, order]));
      return chosen.flatMap(id => eligible.get(id) ?? []);
    };
    return {
      successful: pickFrom(pools.successful, picks.successful),
      failed: pickFrom(activeFailedPool, picks.failed)
    };
  }, [pools.successful, activeFailedPool, picks]);

  const canCompareCohort = pools.successful.length >= 1 && activeFailedPool.length >= 1;
  const hasCustomSelection = selected.successful.length > 0 || selected.failed.length > 0;
  const effectiveSuccessful = hasCustomSelection ? selected.successful : pools.successful;
  const effectiveFailed = hasCustomSelection ? selected.failed : activeFailedPool;
  const ready = effectiveSuccessful.length >= 1 && effectiveFailed.length >= 1;

  const version = JSON.stringify([
    failureScope,
    ...[...effectiveSuccessful, ...effectiveFailed].map(order => [
      order.id, order.fingerprint, order.status, order.assignment, order.manualDetails?.revision,
    ])
  ]);
  const result = ready && compared?.version === version ? compared.result : undefined;
  const detail = result?.details.find(entry => entry.order.id === inspect) ?? result?.details[result.sampleSize.successful];

  useLayoutEffect(() => {
    if (visible && lastOpened.current) {
      lastOpened.current.focus({ preventScroll: true });
      lastOpened.current = null;
    }
  }, [visible]);

  function resetSample() {
    setPicks(emptyPicks);
    setPinned(emptyPicks);
    setCompared(undefined);
    setInspect(undefined);
  }
  function toggle(side: CheckoutSide, id: string, checked: boolean) {
    const ids = selected[side].map(order => order.id);
    setPicks(previous => ({ ...previous, [side]: checked ? [...ids, id] : ids.filter(value => value !== id) }));
    setCompared(undefined);
  }
  function toggleAll(side: CheckoutSide) {
    const pool = side === 'successful' ? pools.successful : activeFailedPool;
    const allSelected = selected[side].length === pool.length;
    setPicks(previous => ({ ...previous, [side]: allSelected ? [] : pool.map(o => o.id) }));
    setPinned(previous => ({ ...previous, [side]: [] }));
    setCompared(undefined);
  }
  function random(side: CheckoutSide) {
    const pool = side === 'successful' ? pools.successful : activeFailedPool;
    const ids = randomCheckouts(pool).map(order => order.id);
    if (!ids.length) return;
    setPicks(previous => ({ ...previous, [side]: ids }));
    setPinned(previous => ({ ...previous, [side]: ids }));
    setCompared(undefined);
  }
  function compare() {
    const analysis = compareCheckouts(effectiveSuccessful, effectiveFailed, cards, { cohortPool });
    if (!analysis) return;
    setInspect(analysis.details[analysis.sampleSize.successful]?.order.id ?? analysis.details[0]?.order.id);
    setCompared({ version, result: analysis });
    requestAnimationFrame(() => {
      resultsHeading.current?.scrollIntoView({ block: 'start' });
      resultsHeading.current?.focus({ preventScroll: true });
    });
  }

  return <section className="ca-workspace" aria-label="Checkout Analyzer workspace">
    <header className="ca-title"><h1><ScanSearch size={24} aria-hidden="true"/>Checkout Analyzer</h1>
      <p>Compare successful checkouts against bank declines or cancellations across your full filtered cohort or any custom sample.</p>
    </header>
    <div className="ca-filters" aria-label="Analyzer filters">
      <DateFilters compact icon={<CalendarDays size={16} aria-hidden="true"/>} value={range} onChange={next => { onRangeChange(next); resetSample(); }}/>
      <label className="ca-filter-field"><span className="sr-only">Retailer</span>
        <select className="ca-field" aria-label="Analyzer retailer" value={retailer} onChange={event => { setRetailer(event.target.value); setProduct(''); resetSample(); }}>
          <option value="">All retailers</option>{retailers.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label className="ca-filter-field"><span className="sr-only">Product</span>
        <select className="ca-field" aria-label="Analyzer product" value={product} onChange={event => { setProduct(event.target.value); resetSample(); }}>
          <option value="">All products</option>{products.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label className="ca-filter-field"><span className="sr-only">Failure type</span>
        <select className="ca-field" aria-label="Failure type" value={failureScope} onChange={event => { setFailureScope(event.target.value as FailureScope); resetSample(); }}>
          <option value="all">All failures ({pools.failed.length})</option>
          <option value="declined">Bank declines only ({pools.declined.length})</option>
          <option value="canceled">Cancellations only ({pools.canceled.length})</option>
        </select>
      </label>
    </div>
    {(!available || error) && <p role="alert" className="ca-notice">{error || 'Open the desktop app to compare saved checkouts.'}</p>}
    <div className="ca-selection-intro">
      <strong>{hasCustomSelection ? 'Custom selection' : 'Full filtered cohort ready'}</strong>
      <span>
        {hasCustomSelection
          ? `Comparing your checked rows (${selected.successful.length} successful vs ${selected.failed.length} ${failedTitle.toLowerCase()}). Clear checks to compare the full cohort.`
          : `Click Compare to analyze all ${pools.successful.length} successful vs ${activeFailedPool.length} ${failedTitle.toLowerCase()}, or check specific rows below.`}
      </span>
    </div>
    <div className="ca-grid">
      <SampleColumn side="successful" title="Successful" orders={pools.successful}
        selected={selected.successful.map(order => order.id)} pinned={pinned.successful}
        onToggle={(id, checked) => toggle('successful', id, checked)}
        onRandom={() => random('successful')}
        onSelectAll={() => toggleAll('successful')}/>
      <SampleColumn side="failed" title={failedTitle} orders={activeFailedPool}
        selected={selected.failed.map(order => order.id)} pinned={pinned.failed}
        onToggle={(id, checked) => toggle('failed', id, checked)}
        onRandom={() => random('failed')}
        onSelectAll={() => toggleAll('failed')}/>
    </div>
    <div className="ca-compare-bar">
      <button type="button" className="ca-button ca-primary" disabled={!ready} onClick={compare}>
        <Sparkles size={16} aria-hidden="true"/>
        {hasCustomSelection
          ? `Compare ${effectiveSuccessful.length} vs ${effectiveFailed.length} selected`
          : `Compare all (${effectiveSuccessful.length} vs ${effectiveFailed.length})`}
      </button>
      {hasCustomSelection && (
        <button type="button" className="ca-button" onClick={resetSample}>Use full cohort</button>
      )}
      <p aria-live="polite">
        {!loaded ? 'Loading saved checkouts…' : !validRange(range) ? 'Choose a valid date range.'
          : !canCompareCohort ? `Need at least 1 successful and 1 ${failedTitle.toLowerCase().replace(/s$/, '')} checkout in these filters.`
          : hasCustomSelection && !ready ? 'Select at least 1 checkout on each side (or click Use full cohort).'
          : compared && !result ? 'Saved checkout details changed. Compare again to refresh results.'
          : result ? `Compared ${result.sampleSize.successful} successful vs ${result.sampleSize.failed} ${failedTitle.toLowerCase()} (n=${result.sampleSize.total}).`
          : `Ready to compare ${effectiveSuccessful.length} successful vs ${effectiveFailed.length} ${failedTitle.toLowerCase()}.`}
        {pools.unresolved > 0 && ' ' + pools.unresolved + ' pending or unresolved excluded.'}
      </p>
    </div>
    {result && detail && <>
      <section className="ca-panel ca-insights" aria-label="Comparison summary">
        <div>
          <h2 ref={resultsHeading} tabIndex={-1}><Sparkles size={17} aria-hidden="true"/>What stands out</h2>
          <p className="ca-sample-banner">
            Sample size: <strong>{result.sampleSize.successful} successful</strong> vs <strong>{result.sampleSize.failed} {failedTitle.toLowerCase()}</strong> (total {result.sampleSize.total} · repeats measured across {result.sampleSize.cohortSize} filtered drop checkouts)
          </p>
          {result.findings.length ? <ul>{result.findings.map(finding => <li key={finding.label}>
            <div className="ca-finding-head">
              <strong>{finding.label}</strong>
              <span className="ca-confidence" data-level={finding.confidence.level}>{finding.confidence.label}</span>
            </div>
            <p><b>{countLabel(finding.successful)}</b> successful · <b>{countLabel(finding.failed)}</b> {failedTitle.toLowerCase()}</p>
            <small>{finding.review}</small>
          </li>)}</ul> : <p>No notable trait gap between successful and {failedTitle.toLowerCase()} checkouts in this sample.</p>}
          <p className="ca-muted">Statistical confidence uses a two-sided Fisher’s exact test. Small samples are directional only and should be verified across more orders.</p>
        </div>
        <div className="ca-reasons"><h3>Reported reasons</h3>
          <ul>{result.reasons.map(reason => <li key={reason.kind + ':' + reason.label}>
            <span>{reason.label} <small className="ca-muted">({reason.kind === 'declined' ? 'bank decline' : 'cancel'})</small></span>
            <strong>{reason.count}</strong>
          </li>)}</ul>
        </div>
      </section>
      <div className="ca-grid ca-result-grid">
        <section className="ca-panel ca-patterns" aria-label="Pattern breakdown">
          <header className="ca-panel-head"><h2>Pattern breakdown</h2><span>{result.sampleSize.successful} vs {result.sampleSize.failed} (n={result.sampleSize.total})</span></header>
          <table><thead><tr><th scope="col">Trait</th><th scope="col">Successful</th><th scope="col">{failedTitle}</th><th scope="col">Confidence</th></tr></thead>
            <tbody>{result.traits.map(trait => <tr key={trait.label}><th scope="row">{trait.label}</th>
              <td data-side="successful">{countLabel(trait.successful)}</td>
              <td data-side="failed">{countLabel(trait.failed)}</td>
              <td><span className="ca-confidence" data-level={trait.confidence.level}>{trait.confidence.label}</span></td>
            </tr>)}</tbody>
          </table>
          <p className="ca-muted">Repeats are counted across the full {result.sampleSize.cohortSize}-order filtered cohort. Card references come from saved assignments.</p>
        </section>
        <CheckoutDetails result={result} detail={detail} onSelect={setInspect} onOpen={(id, button) => { lastOpened.current = button; onOpenOrder(id); }}/>
      </div>
    </>}
    <p className="ca-muted ca-footnote">Dates refer to checkout or first observation. Use the Failure type filter to separate bank declines from post-checkout cancellations. Assigned details are saved profile snapshots.</p>
  </section>;
}
