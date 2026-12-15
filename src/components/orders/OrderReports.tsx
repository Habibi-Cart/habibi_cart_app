import { useEffect, useMemo, useState } from 'react';
import type { OrderRecord, OrderWorkspace, RaffleRecord } from '../../types/orders';
import { checkout, currentReportRange, financeRows, localDay, presetRange, readSavedReportRange, saveReportRange, uniqueOrders, usableAmount, type FinanceDimension, type ReportRange } from '../../utils/order-reporting';
import { reuseOrderData } from '../../utils/order-data';
import { CheckoutAnalyzer } from './CheckoutAnalyzer';
import { DashboardView, type OpenDashboardOrders } from './DashboardView';
import { SpendingView } from './SpendingView';
import { moneyList, reportButton as button, reportInput as input, reportMoney } from './OrderReportControls';
type ReportPage = 'dashboard' | 'finance' | 'checkout-analyzer';
const remembered = new Map<ReportPage, { range: ReturnType<typeof presetRange>; retailer: string; search: string; dimension: FinanceDimension; groupKey?: string }>();
const noOrders: OrderRecord[] = [];
type ReportProps = { page: 'dashboard'; range: ReportRange; onRangeChange: (range: ReportRange) => void; onOpenOrder: (id: string) => void; onOpenOrders?: OpenDashboardOrders; onOpenTracker?: () => void; onOpenRaffleInbox?: (raffle: RaffleRecord) => void }
  | { page: 'finance'; visible: boolean; onOpenOrder: (id: string) => void; onOpenOrders: (ids: string[], label: string) => void }
  | { page: 'checkout-analyzer'; visible: boolean; onOpenOrder: (id: string) => void };
export function OrderReports(props: ReportProps) {
  const { page } = props;
  const api = window.desktopApp?.outlook;
  const [workspace, setWorkspace] = useState<OrderWorkspace>(), [error, setError] = useState('');
  const [, setToday] = useState(() => localDay(new Date()));
  const visible = props.page === 'dashboard' || props.visible;
  const saved = remembered.get(page);
  const [reportRange, setReportRange] = useState(() => saved
    ? currentReportRange(saved.range)
    : readSavedReportRange(`habibi-report-range-${page}`, page === 'checkout-analyzer' ? 'last7' : 'last30'));
  const range = props.page === 'dashboard' ? props.range : reportRange;
  const [retailer, setRetailer] = useState(saved?.retailer ?? 'all'), [search, setSearch] = useState(saved?.search ?? ''), [dimension, setDimension] = useState<FinanceDimension>(saved?.dimension ?? 'card');
  const [groupKey, setGroupKey] = useState<string | undefined>(saved?.groupKey);
  useEffect(() => {
    if (page !== 'dashboard') {
      remembered.set(page, { range, retailer, search, dimension, groupKey });
      saveReportRange(`habibi-report-range-${page}`, range);
    }
  }, [page, range, retailer, search, dimension, groupKey]);
  useEffect(() => {
    if (!visible) return;
    let alive = true, pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let nextDelay = 15_000;
    const schedule = () => {
      if (!alive) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!document.hidden) void refresh();
        else schedule();
      }, nextDelay);
    };
    async function refresh() {
      if (!api || pending) return;
      pending = true;
      try {
        const result = await api.ordersList();
        if (result.error) throw new Error(result.error);
        if (alive) {
          setWorkspace(previous => reuseOrderData(previous, result.value));
          setToday(localDay(new Date()));
          setError('');
          if (page !== 'dashboard') setReportRange(currentReportRange);
          const active = Boolean(result.value?.tracking?.running || result.value?.raffleScan?.running);
          nextDelay = active ? 5000 : 15_000;
        }
      }
      catch (e) { if (alive) setError(e instanceof Error ? e.message : 'Could not load saved orders.'); }
      finally { pending = false; schedule(); }
    }
    const onVisibility = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', onVisibility);
    void refresh();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, visible, page]);
  const all = workspace?.orders ?? noOrders;
  const scoped = useMemo(() => page === 'finance' ? uniqueOrders(all).filter(o => (retailer === 'all' || o.retailer === retailer) && [o.orderNumber, o.originalRecipient, o.assignment?.profileName, ...o.products.map(p => p.name)].join(' ').toLowerCase().includes(search.toLowerCase())) : noOrders, [all, retailer, search, page]);
  const rows = useMemo(() => page === 'finance' ? financeRows(scoped, range, dimension) : [], [page, scoped, range, dimension]);
  const retailers = useMemo(() => [...new Set(all.map(o => o.retailer))].sort(), [all]);
  if (props.page === 'dashboard') return <DashboardView workspace={workspace} error={error} available={!!api} range={range} onRangeChange={props.onRangeChange} onOpenOrder={props.onOpenOrder} onOpenOrders={props.onOpenOrders} onOpenTracker={props.onOpenTracker} onOpenRaffleInbox={props.onOpenRaffleInbox} onWorkspaceUpdate={next => setWorkspace(previous => reuseOrderData(previous, next))}/>;
  if (props.page === 'checkout-analyzer') return <CheckoutAnalyzer orders={all} range={range} onRangeChange={setReportRange}
    onOpenOrder={props.onOpenOrder} visible={props.visible} available={!!api} loaded={!!workspace} error={error}/>;
  const clearFilters = () => setGroupKey(undefined);
  const reportFilters = <div className="mb-4 flex flex-wrap gap-2">
    <label className="text-xs">Retailer
      <select aria-label="Report retailer" className={input} value={retailer} onChange={e => { setRetailer(e.target.value); clearFilters(); }}>
        <option value="all">All retailers</option>{retailers.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>
    <input aria-label="Search report products or orders" className={input + ' min-w-64 flex-1'} placeholder="Search product, order number, email or profile"
      value={search} onChange={e => { setSearch(e.target.value); clearFilters(); }}/>
  </div>;
  if (props.page === 'finance') {
    const selectedGroup = rows.find(row => row.key === groupKey);
    return <SpendingView orders={scoped} range={range} onRangeChange={next => { setReportRange(next); clearFilters(); }}
      onOpenOrders={props.onOpenOrders} visible={props.visible} available={!!api} loaded={!!workspace} error={error}>
      <details className="sp-panel sp-more">
        <summary>Filters and more breakdowns</summary>
        <div className="sp-more-body">
          {reportFilters}
          <p className="mb-3">These breakdowns include placed orders that later canceled. Mixed-product orders stay in Mixed products.</p>
          <label className="mb-3 block text-xs">Break down by
            <select aria-label="Finance breakdown" className={input} value={dimension}
              onChange={e => { setDimension(e.target.value as FinanceDimension); setGroupKey(undefined); }}>
              <option value="card">Card</option><option value="person">Person / profile</option>
              <option value="retailer">Retailer</option><option value="category">Product category</option>
            </select>
          </label>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b border-slate-200 dark:border-slate-800">
                {['Group', 'Orders', 'Order amounts', 'Canceled amounts', 'Missing totals'].map(label => <th key={label} className="p-3">{label}</th>)}
              </tr></thead>
              <tbody>{rows.map(row => <tr key={row.key} className="border-b border-slate-100 dark:border-slate-800">
                <td className="p-3"><button className="text-left font-medium text-indigo-600 dark:text-indigo-300"
                  onClick={() => setGroupKey(row.key)}>{row.label}</button></td>
                <td className="p-3">{row.orders.length}</td><td className="p-3">{moneyList(row.totals)}</td>
                <td className="p-3">{moneyList(row.canceledAmounts)}</td><td className="p-3">{row.missing}</td>
              </tr>)}</tbody>
            </table>
            {!rows.length && <p className="p-5 text-sm text-slate-500">No placed orders match these dates and filters.</p>}
          </div>
          {selectedGroup && <div className="mt-4"><h2 className="mb-2 font-semibold">{selectedGroup.label}</h2>
            <OrderTable orders={selectedGroup.orders} onOpen={props.onOpenOrder}/>
          </div>}
        </div>
      </details>
    </SpendingView>;
  }
  return null;
}
function OrderTable({ orders, onOpen }: { orders: OrderRecord[]; onOpen: (id: string) => void }) {
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"><table className="w-full text-left text-xs"><thead><tr>{['Order', 'Email', 'Checkout → current status', 'Amount', 'Shipping', 'Details'].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead><tbody>{orders.map(o => <tr key={o.id} className="border-t border-slate-100 dark:border-slate-800"><td className="p-3">{o.retailer} · {o.orderNumber || 'Declined attempt'}</td><td className="p-3">{o.originalRecipient || 'Unknown'}</td><td className="p-3">{checkout(o)} → {o.status.replace('_', ' ')}</td><td className="p-3">{reportMoney(usableAmount(o))}{o.manualDetails?.amount && ' · manual'}</td><td className="p-3">{[...(o.manualDetails?.packages ?? []), ...o.packages].map(p => `${p.carrier || 'Carrier unknown'} ${p.tracking} · ${p.expectedDelivery || 'ETA unknown'}`).join('; ') || 'Not recorded'}</td><td className="p-3"><button className={button} onClick={() => onOpen(o.id)}>View order</button></td></tr>)}</tbody></table>{!orders.length && <p className="p-5 text-sm text-slate-500">No saved orders match these dates and filters.</p>}</div>;
}
