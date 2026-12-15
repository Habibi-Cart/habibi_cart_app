import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { OrderModal as Modal } from './OrderModal';
import { ArrowLeft, ScanSearch, UserRoundPlus, ShoppingBag, ChevronLeft, ChevronRight, Ellipsis, Eye, Pencil, Clipboard, FileText, Truck, RefreshCw, Mail, CreditCard, CalendarDays, List, CircleX, CircleCheck, Trash2 } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import { useContextMenu, type ContextMenuItem } from '../common/ContextMenu';
import type { EmailAccount, EmailResult } from '../../types/desktop';
import type { OrderAssignment, OrderBulkAmountEdit, OrderBulkAssignment, OrderManualDetails, OrderMoney, OrderProgress, OrderRecord, OrderWorkspace } from '../../types/orders';
import { planAssignments, profileSnapshot } from '../../utils/order-assignments';
import { isActiveConfirmedCheckout, localDay, orderParcels, presetRange, reportRangeMatcher, scanSummary, type ReportRange } from '../../utils/order-reporting';
import { reuseOrderData } from '../../utils/order-data';
import { orderDataColumns as orderColumns, fixedOrderColumns, fitOrderColumns, orderColumnMinimums, resizeOrderColumn, restoreOrderColumnLayouts, type OrderColumn, type OrderColumnWidths, type OrderColumnLayout } from '../../utils/order-columns';
import { orderStatusLabel } from '../../utils/order-status';
import { OrderDeliveryTracker } from './OrderDeliveryTracker';
import { OrdersFilters, orderOutcome, orderOutcomes, type OrderFilter } from './OrdersFilters';
import { canonicalOrderScope, matchesOrderFilter, orderActivityDate, orderActivityTime, orderListCounts } from '../../utils/order-list-filter';
import { orderDeliveryHint, shippingRecipient } from '../../utils/order-deliveries';
import type { Group, Profile } from '../../types';
import { RetailerMark } from './RetailerMark';
import { OrderDetailPanel, parcelStatusLabels } from './OrderDetailPanel';
import { ProductPhotoEditor } from './ProductPhoto';
import { OrderCardAssignment } from './OrderCardAssignment';
import { ScanSettingsDialog } from './ScanSettingsDialog';
import { orderEmailVisit } from '../../utils/order-email';
import './orders.css';

const button = 'ord-button';
const primary = 'ord-button ord-primary';
const input = 'ord-field';
const pageSize = 15;
const amountCurrencies = ['USD', 'CAD', 'GBP', 'EUR', 'AUD', 'JPY'];
const orderColumnWidthKey = 'habibi-order-column-widths';
const selectionColumnWidth = fixedOrderColumns.selection, actionsColumnWidth = fixedOrderColumns.actions;

function readOrderColumnLayouts() {
  try { return restoreOrderColumnLayouts(localStorage.getItem(orderColumnWidthKey)); }
  catch { return restoreOrderColumnLayouts(null); }
}
const statusLabels: Record<OrderRecord['status'], string> = { ordered: 'Ordered', pending_review: 'Review Hold', shipped: 'Shipped', delivered: 'Delivered', canceled: 'Canceled', declined: 'Declined' };
const emptyOrders: OrderRecord[] = [];
const allDateRange = presetRange('all');
type OrdersScope = { ids: string[]; label: string; includeAllDates?: boolean; initialFilter?: 'confirmed' };
type OrdersSubview = 'orders' | 'tracker';
function orderRouteFilter(order: OrderRecord): OrderFilter {
  const outcome = orderOutcome(order.status);
  return outcome === 'confirmed' && !isActiveConfirmedCheckout(order) ? order.status : outcome;
}
const productName = (o: OrderRecord) => o.products[0]?.name || (o.attempt ? 'Declined checkout attempt' : `${o.retailer} order`);
const scanDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function orderQuantity(o: OrderRecord) {
  const total = o.products.reduce((sum, p) => sum + (p.quantity ?? 0), 0);
  return total ? `${total.toLocaleString()}${o.products.some(p => p.quantity == null) ? '+' : ''}` : '—';
}
function OrderStatus({ order }: { order: OrderRecord }) {
  const text = orderStatusLabel(order);
  const label = order.shippingStatusSource === 'manual' && text === statusLabels[order.status] ? 'Manually marked ' + statusLabels[order.status].toLowerCase()
    : order.shippingStatusSource === 'tracking' ? 'Shipped based on manually entered tracking' : undefined;
  const Icon = order.status === 'canceled' ? CircleX : order.status === 'declined' ? CreditCard : undefined;
  return <span className="ord-status" data-status={text === 'Delivery issue' ? 'canceled' : order.status} title={label}>{Icon && <Icon size={12} aria-hidden="true"/>}{text}</span>;
}
function shippingActions(order: OrderRecord) {
  const actions: { label: string; status: OrderManualDetails['shippingStatus'] }[] = [];
  if (!order.attempt && order.status === 'ordered') actions.push({ label: 'Mark shipped', status: 'shipped' });
  if (!order.attempt && (order.status === 'ordered' || order.status === 'shipped')) actions.push({ label: 'Mark delivered', status: 'delivered' });
  if (order.manualDetails?.shippingStatus) actions.push({ label: 'Clear manual shipping status', status: undefined });
  return actions;
}
const money = (value?: OrderMoney) => value ? value.currency
  ? new Intl.NumberFormat(undefined, { style: 'currency', currency: value.currency }).format(value.cents / 100)
  : `${(value.cents / 100).toFixed(2)} · currency unconfirmed` : 'Amount unavailable';
const currentAmount = (order: OrderRecord) => order.manualDetails?.amount ?? order.amount ?? order.reportedTotal;
function parseAmount(text: string) {
  const input = text.trim();
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(input)) return undefined;
  const [whole, fraction = ''] = input.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
const date = (value?: string) => {
  const parsed = value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00' : value) : undefined;
  if (!parsed || !Number.isFinite(parsed.getTime())) return 'Date unavailable';
  return value?.length === 10 ? parsed.toLocaleDateString() : parsed.toLocaleString();
};
function activityDay(order: OrderRecord) {
  const value = orderActivityDate(order);
  if (!value || !Number.isFinite(Date.parse(value))) return 'unknown';
  return localDay(new Date(value.length === 10 ? value + 'T12:00:00' : value));
}
async function unwrap<T>(result: Promise<EmailResult<T>>): Promise<T> {
  const response = await result;
  if (response.error !== undefined) throw new Error(response.error);
  return response.value as T;
}
export function OrdersView({ sharedRange, onRangeChange, includeAllDates, initialOrderId, initialScope, initialSection, initialTracker, reportReturn, onOpenRecipientEmail }: {
  sharedRange: ReportRange; onRangeChange: (range: ReportRange) => void; includeAllDates?: boolean;
  initialOrderId?: string; initialScope?: OrdersScope; initialSection?: 'shipping'; initialTracker?: boolean; reportReturn?: { label: string; onBack: () => void };
  onOpenRecipientEmail?: (order: OrderRecord) => void;
}) {
  const api = window.desktopApp?.outlook;
  const profiles = useProfileStore(s => s.profiles);
  const groups = useProfileStore(s => s.groups);
  const showToast = useProfileStore(s => s.showToast);
  const [workspace, setWorkspace] = useState<OrderWorkspace>();
  const [progress, setProgress] = useState<OrderProgress>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [listStyle, setListStyle] = useState<'timeline'|'table'>('timeline');
  const [view, setView] = useState<OrdersSubview>(initialTracker ? 'tracker' : 'orders');
  const [deliverySelection, setDeliverySelection] = useState<{ day: string; undated?: boolean }>(() => ({ day: localDay(new Date()) }));
  const [filter, setFilter] = useState<OrderFilter>(initialScope?.initialFilter ?? (initialOrderId || initialScope ? 'all' : 'confirmed'));
  const [allShipmentDates, setAllShipmentDates] = useState(false);
  const [selected, setSelected] = useState<string | undefined>(initialOrderId);
  const [reportRange, setReportRange] = useState(() => presetRange('all'));
  const [reportScope, setReportScope] = useState(initialScope);
  // A report link can include older orders, such as shipments arriving today.
  const useReportRange = reportScope?.includeAllDates || includeAllDates && (!initialScope || !!reportScope);
  const range = allShipmentDates ? allDateRange : useReportRange ? reportRange : sharedRange;
  const setRange = useReportRange ? setReportRange : onRangeChange;
  const [sourceFilter, setSourceFilter] = useState('all');
  const [retailerFilter, setRetailerFilter] = useState('');
  const [page, setPage] = useState(1);
  const [drawerJump, setDrawerJump] = useState<{ section: 'shipping' | 'evidence' }>();
  const [assign, setAssign] = useState(false);
  const [assignCard, setAssignCard] = useState(false);
  const [checked, setChecked] = useState<string[]>([]), [bulkAssign, setBulkAssign] = useState(false), [editDetails, setEditDetails] = useState<OrderRecord>();
  const [bulkPrice, setBulkPrice] = useState<OrderRecord[]>();
  const [deleteTargets, setDeleteTargets] = useState<OrderRecord[]>();
  const [photoEdit, setPhotoEdit] = useState<{ order: OrderRecord; index: number }>();
  const [scanSettingsOpen, setScanSettingsOpen] = useState(false);
  const [scanAccounts, setScanAccounts] = useState<EmailAccount[]>([]);
  const context = useContextMenu('orders-context-menu');
  const tableScroll = useRef<HTMLDivElement>(null);
  const [tableViewportWidth, setTableViewportWidth] = useState(0);
  const [columnLayouts, setColumnLayouts] = useState(readOrderColumnLayouts);
  const [columnPreview, setColumnPreview] = useState<OrderColumnWidths>();
  const columnDrag = useRef<{ pointer: number; x: number; viewport: number; layout: OrderColumnLayout; base: OrderColumnWidths } | null>(null);
  const columnFrame = useRef<number | undefined>(undefined);
  const pendingColumnWidths = useRef<OrderColumnWidths | undefined>(undefined);
  const evidenceSection = useRef<HTMLElement>(null);
  const shippingSection = useRef<HTMLElement>(null);
  const selectPageBox = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const sequence = useRef(0);
  const pendingInitialOrder = useRef(initialOrderId);
  const routedFilter = useRef<OrderFilter | undefined>(undefined);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useLayoutEffect(() => {
    const viewport = tableScroll.current;
    if (!viewport) return;
    const measure = () => setTableViewportWidth(old => old === viewport.clientWidth ? old : viewport.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    measure();
    return () => { observer.disconnect(); if (columnFrame.current !== undefined) cancelAnimationFrame(columnFrame.current); };
  }, [view, listStyle]);
  const refresh = useCallback(async () => {
    if (!api) return false;
    const request = ++sequence.current;
    const [data, status] = await Promise.all([unwrap(api.ordersList()), unwrap(api.ordersStatus())]);
    if (alive.current && request === sequence.current) { setWorkspace(previous => reuseOrderData(previous, data)); setProgress(previous => reuseOrderData(previous, status)); }
    return Boolean(status?.running || data?.tracking?.running || data?.raffleScan?.running);
  }, [api]);
  useEffect(() => {
    let mounted = true;
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 15_000;
    const schedule = () => {
      if (!mounted) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!document.hidden) poll();
        else schedule();
      }, delay);
    };
    const poll = () => {
      if (!api || polling) return;
      polling = true;
      void refresh()
        .then(active => { delay = active ? 5000 : 15_000; })
        .catch(e => { if (alive.current) setError(e.message); })
        .finally(() => { polling = false; schedule(); });
    };
    const onVisibility = () => { if (!document.hidden) poll(); };
    document.addEventListener('visibilitychange', onVisibility);
    poll();
    return () => {
      mounted = false;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, refresh]);
  async function action(operation: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await operation(); await refresh(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not complete this action.'); }
    finally { setBusy(false); }
  }
  async function openScanSettings() {
    if (!api) return;
    setError('');
    try {
      const list = await unwrap(api.list());
      if (alive.current) {
        setScanAccounts(list);
        setScanSettingsOpen(true);
      }
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Could not load connected email accounts.');
    }
  }
  async function scanAll() {
    if (api) await unwrap(api.ordersScan({ withTracking: true }));
  }
  async function stopScan() {
    if (!api) return;
    const jobs: Promise<unknown>[] = [];
    if (progress?.running) jobs.push(unwrap(api.ordersCancel({ runId: progress.runId! })));
    if (workspace?.tracking?.running) jobs.push(unwrap(api.ordersCancelTracking()));
    const results = await Promise.allSettled(jobs);
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
  const orders = workspace?.orders ?? emptyOrders;
  const retailers = useMemo(() => [...new Set(orders.map(o => o.retailer))].sort((a, b) => a.localeCompare(b)), [orders]);
  const scopedOrders = useMemo(() => {
    const needle = search.trim().toLowerCase(), matchesRange = reportRangeMatcher(range);
    return canonicalOrderScope(orders, reportScope?.ids).filter(o => (range.preset === 'all' || matchesRange(orderActivityDate(o))) && (sourceFilter === 'all' || (o.coverage ?? 'email_only') === sourceFilter) &&
    (!retailerFilter || o.retailer === retailerFilter) &&
    (!needle || [o.retailer, o.orderNumber, o.originalRecipient, o.purchaser, o.recipientName, o.assignment?.name, o.assignment?.profileName,
      o.shippingAddress, o.assignment?.shippingAddress, ...orderParcels(o).flatMap(parcel => [parcel.tracking, parcel.recipientName, parcel.shippingAddress]), ...o.sources.map(s => s.accountEmail), ...o.products.map(p => p.name)].join(' ').toLowerCase().includes(needle)))
    .map(order => ({ order, time: orderActivityTime(order) }))
    .sort((a, b) => b.time - a.time || (b.order.updatedAt ?? '').localeCompare(a.order.updatedAt ?? ''))
    .map(({ order }) => order);
  }, [orders, search, sourceFilter, retailerFilter, range, reportScope]);
  const visible = useMemo(() => scopedOrders.filter(o => matchesOrderFilter(o, filter)), [scopedOrders, filter]);
  const statusCounts = useMemo(()=>orderListCounts(scopedOrders),[scopedOrders]);
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const offset = (currentPage - 1) * pageSize;
  const pageOrders = visible.slice(offset, offset + pageSize);
  const timelineDays = new Map<string, number>();
  for (const entry of pageOrders) {
    const day = activityDay(entry);
    timelineDays.set(day, (timelineDays.get(day) ?? 0) + 1);
  }
  const today = localDay(new Date()), yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const pageNumbers = Array.from({ length: Math.min(pageCount, 5) }, (_, index) =>
    Math.max(1, Math.min(currentPage - 2, pageCount - 4)) + index);
  const scan = useMemo(() => workspace && scanSummary(workspace), [workspace]);
  const scanRunning = !!(progress?.running || workspace?.tracking?.running);
  const sourceConflicts = workspace?.sourceConflicts?.filter(c => !c.acknowledged) ?? [];
  // A selection is meaningful only in the current filtered list.
  const order = visible.find(o => o.id === selected);
  useEffect(()=>{
    if(!workspace||!selected||order)return;
    setSelected(undefined);setDrawerJump(undefined);setAssign(false);setAssignCard(false);
  },[workspace,selected,order]);
  const columnLayout: OrderColumnLayout = order ? 'details' : 'full';
  const columnWidths = columnLayouts[columnLayout];
  const previewWidths = columnDrag.current?.layout === columnLayout && columnDrag.current?.viewport === tableViewportWidth ? columnPreview : undefined;
  const displayedWidths = fitOrderColumns(previewWidths ?? columnWidths, tableViewportWidth);
  const minimums = orderColumnMinimums(tableViewportWidth);
  const widthOf = (column: OrderColumn) => displayedWidths[column.id];
  function cancelColumnResize() {
    if (columnFrame.current !== undefined) cancelAnimationFrame(columnFrame.current);
    columnFrame.current = undefined; pendingColumnWidths.current = undefined;
    columnDrag.current = null; setColumnPreview(undefined);
  }
  useLayoutEffect(() => {
    cancelColumnResize();
    if (tableScroll.current) setTableViewportWidth(tableScroll.current.clientWidth);
  }, [columnLayout, view]);
  useLayoutEffect(() => {
    if (columnDrag.current && columnDrag.current.viewport !== tableViewportWidth) cancelColumnResize();
  }, [tableViewportWidth]);
  useEffect(() => {
    try { localStorage.setItem(orderColumnWidthKey, JSON.stringify({ version: 3, layouts: columnLayouts })); } catch { /* The table still works without persistent preferences. */ }
  }, [columnLayouts]);
  function saveColumnWidths(widths: OrderColumnWidths) {
    setColumnLayouts(old => ({ ...old, [columnLayout]: widths }));
  }
  function startColumnResize(event: React.PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    columnDrag.current = { pointer: event.pointerId, x: event.clientX, viewport: tableViewportWidth, layout: columnLayout, base: displayedWidths };
    setColumnPreview(displayedWidths);
  }
  function resizeColumn(event: React.PointerEvent, column: OrderColumn, phase: 'move' | 'commit' | 'cancel') {
    const drag = columnDrag.current;
    if (drag?.pointer !== event.pointerId) return;
    if (phase === 'cancel' || drag.layout !== columnLayout || drag.viewport !== tableViewportWidth) { cancelColumnResize(); return; }
    const next = resizeOrderColumn(drag.base, drag.viewport, column.id, event.clientX - drag.x);
    if (phase === 'move') {
      pendingColumnWidths.current = next;
      if (columnFrame.current === undefined) columnFrame.current = requestAnimationFrame(() => {
        columnFrame.current = undefined;
        if (columnDrag.current) setColumnPreview(pendingColumnWidths.current);
      });
      return;
    }
    cancelColumnResize(); saveColumnWidths(next);
  }
  useEffect(() => {
    if (!workspace || !pendingInitialOrder.current) return;
    const id = pendingInitialOrder.current;
    pendingInitialOrder.current = undefined;
    const target = canonicalOrderScope(orders, [id])[0];
    if (!target) { setError('This order is no longer saved. Return to the report and refresh it.'); return; }
    setSelected(target.id);
    const targetFilter = orderRouteFilter(target);
    routedFilter.current = targetFilter;
    setFilter(targetFilter);
    const index = scopedOrders.filter(order => matchesOrderFilter(order, targetFilter)).findIndex(order => order.id === target.id);
    setPage(Math.max(1, Math.floor(index / pageSize) + 1));
    if (initialSection) setDrawerJump({ section: initialSection });
  }, [workspace, orders, scopedOrders, initialSection]);
  useEffect(() => {
    if (!initialSection || order?.id !== initialOrderId || !order) return;
    const previous = routedFilter.current, next = orderRouteFilter(order);
    routedFilter.current = next;
    if (reportScope?.ids.length === 1 && previous && filter === previous && next !== filter) {
      setFilter(next); setPage(1);
    }
  }, [initialSection, initialOrderId, order, filter, reportScope]);
  const checkedIds = new Set(checked);
  const checkedOrders = visible.filter(o => checkedIds.has(o.id));
  const pageChecked = pageOrders.filter(o => checkedIds.has(o.id)).length;
  const wholePageChecked = pageOrders.length > 0 && pageChecked === pageOrders.length;
  useEffect(() => {
    if (selectPageBox.current) selectPageBox.current.indeterminate = pageChecked > 0 && !wholePageChecked;
  }, [pageChecked, wholePageChecked, currentPage, view]);
  useEffect(() => { if (tableScroll.current) tableScroll.current.scrollTop = 0; }, [currentPage, search, filter, retailerFilter, sourceFilter, range, reportScope]);
  useEffect(() => { setPage(old => Math.min(old, pageCount)); }, [pageCount]);
  useEffect(() => {
    if (!drawerJump) return;
    const section = drawerJump.section === 'evidence' ? evidenceSection.current : shippingSection.current;
    if (drawerJump.section === 'evidence' && section) { const details = section.querySelector('details'); if (details) details.open = true; }
    section?.scrollIntoView({ block: 'start' });
  }, [drawerJump]);
  function resetList() { setChecked([]); setPage(1); }
  function setStatus(value: OrderFilter) {
    if (value !== filter) { setAllShipmentDates(false); setSelected(undefined); setDrawerJump(undefined); }
    setFilter(value); resetList();
  }
  function resetOrderFilters() {
    setSearch(''); setRetailerFilter(''); setSourceFilter('all'); setChecked([]); setPage(1);
  }
  function showShipmentOrders(status: 'awaiting' | 'delivered') {
    resetOrderFilters();
    setReportScope(undefined); setSelected(undefined); setFilter(status);
    setAllShipmentDates(true); setView('orders');
  }
  function openDelivery(order: OrderRecord) {
    resetOrderFilters();
    setAllShipmentDates(false); setReportRange(allDateRange);
    setReportScope({ ids: [order.id], label: 'Delivery Tracker', includeAllDates: true });
    setFilter(orderRouteFilter(order));
    setView('orders'); openOrder(order, 'shipping');
  }
  function openOrder(o: OrderRecord, section?: 'shipping' | 'evidence') {
    setSelected(o.id);
    setDrawerJump(section ? { section } : undefined);
  }
  function togglePage() {
    const ids = new Set(pageOrders.map(o => o.id));
    setChecked(old => wholePageChecked ? old.filter(id => !ids.has(id)) : [...new Set([...old, ...ids])].slice(0, 1000));
  }
  function openBulkPrice() {
    setError('');
    setBulkPrice(checkedOrders);
  }
  function updateShippingStatus(order: OrderRecord, shippingStatus: OrderManualDetails['shippingStatus']) {
    if (!api) return;
    const { amount, notes, packages = [], itemPrices = [], revision } = order.manualDetails ?? {};
    const details = shippingStatus || amount || notes || packages.length || itemPrices.length ? { shippingStatus, amount, notes, packages, itemPrices } : null;
    void action(() => unwrap(api.ordersEditDetails({
      id: order.id, fingerprint: order.fingerprint, expectedRevision: revision ?? null, details,
    })));
  }
  function markConfirmed(order: OrderRecord) {
    if (!api) return;
    void action(async () => {
      await unwrap(api.ordersConfirm({ id: order.id, fingerprint: order.fingerprint }));
      if (filter === 'pending_review' && selected === order.id) setSelected(undefined);
      setChecked(ids => ids.filter(id => id !== order.id));
      showToast('Order marked as confirmed');
    });
  }
  function openDelete(ordersToDelete: OrderRecord[]) {
    setError('');
    setDeleteTargets(ordersToDelete);
  }
  function deleteOrders(targets: OrderRecord[]) {
    if (!api) return;
    void action(async () => {
      const items = targets.map(({ id, fingerprint }) => ({ id, fingerprint }));
      await unwrap(api.ordersDelete({ items }));
      const deleted = new Set(items.map(item => item.id));
      if (selected && deleted.has(selected)) setSelected(undefined);
      setChecked(ids => ids.filter(id => !deleted.has(id)));
      setReportScope(scope => {
        if (!scope) return scope;
        const ids = scope.ids.filter(id => !deleted.has(id));
        return ids.length ? { ...scope, ids } : undefined;
      });
      setDeleteTargets(undefined);
      showToast(items.length === 1 ? 'Order deleted' : items.length + ' orders deleted');
    });
  }
  function openOrderMenu(event: React.MouseEvent, o: OrderRecord) {
    const tracking = orderParcels(o).filter(p => ['UPS', 'USPS', 'FedEx'].includes(p.carrier ?? ''));
    const email = orderEmailVisit(o, 'menu');
    const items: ContextMenuItem[] = [
      { label: 'View order details', icon: Eye, onSelect: () => openOrder(o) },
      { label: 'Edit price, tracking and notes', icon: Pencil, disabled: busy || !api, onSelect: () => { setError(''); setEditDetails(structuredClone(o)); } },
      { label: 'Assign profile or details', icon: UserRoundPlus, disabled: busy || !api, onSelect: () => { openOrder(o); setError(''); setAssign(true); } },
      { label: 'Assign saved card', icon: CreditCard, disabled: busy || !api, onSelect: () => { openOrder(o); setError(''); setAssignCard(true); } },
      { label: 'Go to recipient email', icon: Mail, disabled: !onOpenRecipientEmail || (!email.recipient && !email.sourceAccountIds.length && !email.sourceAccountEmails.length), onSelect: () => onOpenRecipientEmail?.(o) },
      ...(o.status === 'pending_review' ? [{
        label: 'Mark as confirmed', icon: CircleCheck, disabled: busy || !api, onSelect: () => markConfirmed(o),
      }] : []),
      ...shippingActions(o).map(({ label, status }) => ({
        label, icon: Truck, disabled: busy || !api, onSelect: () => updateShippingStatus(o, status),
      })),
      { divider: true },
      { label: 'View source evidence', icon: FileText, disabled: !o.sources.length, onSelect: () => openOrder(o, 'evidence') },
    ];
    if (tracking.length && api) items.push({ label: 'Track package', icon: Truck, disabled: busy, onSelect: () => {
      if (tracking.length === 1) void action(() => unwrap(api.ordersOpenTracking({ id: o.id, tracking: tracking[0].tracking })));
      else openOrder(o, 'shipping');
    } });
    if (o.orderNumber) items.push({ label: 'Copy order ID', icon: Clipboard, onSelect: () => {
      void navigator.clipboard.writeText(o.orderNumber).then(() => showToast('Order ID copied')).catch(() => showToast('Could not copy order ID'));
    } });
    items.push({ divider: true }, { label: 'Delete order', icon: Trash2, danger: true, disabled: busy || !api, onSelect: () => openDelete([o]) });
    if (checkedIds.has(o.id) && checkedOrders.length > 1) {
      items.unshift(
        { heading: checkedOrders.length + ' orders selected' },
        { label: 'Bulk edit price', icon: Pencil, disabled: busy || !api, onSelect: openBulkPrice },
        { label: 'Delete selected orders', icon: Trash2, danger: true, disabled: busy || !api, onSelect: () => openDelete(checkedOrders) },
        { divider: true },
        { heading: 'This order' },
      );
    }
    context.open(event, items);
  }
  return <section className="orders-workspace" aria-label="Orders workspace">
    <header className="ord-header">
      <div>
        <h1><span className="ord-header-icon"><ShoppingBag size={22} aria-hidden="true"/></span>Orders</h1>
      </div>
      <div className="ord-header-actions">
        {reportReturn && <button type="button" className={button} onClick={reportReturn.onBack}><ArrowLeft size={15}/>Back to {reportReturn.label}</button>}
        {scanRunning && <div className="ord-scan-activity">
          <RefreshCw size={13} aria-hidden="true" className="motion-safe:animate-spin"/>
          <span role="status">{progress?.running ? 'Scanning orders' : workspace?.tracking?.scraper?.state === 'preparing'
            ? 'Preparing tracking' : 'Updating deliveries'}</span>
          {progress?.running && <span className="ord-scan-count">{progress.checked.toLocaleString()} messages checked</span>}
        </div>}
        <button className={primary} disabled={!api || busy || !workspace} onClick={() => void action(scanRunning ? stopScan : scanAll)}>
          <ScanSearch size={15}/>{scanRunning ? 'Stop scan' : 'Scan orders'}
        </button>
      </div>
    </header>
    <nav className="ord-view-tabs" aria-label="Orders views">
      <button type="button" aria-current={view === 'orders' ? 'page' : undefined} onClick={() => setView('orders')}><List size={17} aria-hidden="true"/>Orders</button>
      <button type="button" aria-current={view === 'tracker' ? 'page' : undefined} onClick={() => setView('tracker')}><CalendarDays size={17} aria-hidden="true"/>Delivery Tracker</button>
    </nav>
    <div className="ord-notices">
    {workspace?.tracking?.error && <p role="status" className="ord-tracking-error">{workspace.tracking.error}</p>}
    {scan && !progress?.running && (scan.failed > 0 || scan.incomplete > 0) && <div className="ord-scan-summary" role="region" aria-label="Order scan status">
      <strong>{scan.scanned} {scan.scanned === 1 ? 'source' : 'sources'} scanned</strong>
      <span>{scan.lastScan === undefined ? 'No completed scan yet' : `Last scanned ${scanDate.format(scan.lastScan)}`}</span>
      {scan.failed > 0 && <span className="text-red-700 dark:text-red-300">{scan.failed} failed</span>}
      {scan.incomplete > 0 && <span className="text-amber-700 dark:text-amber-300">{scan.incomplete} incomplete</span>}
      {scan.failed > 0 && <button type="button" className={button} disabled={!api || busy}
        onClick={() => void action(() => unwrap(api!.ordersScan({ failedOnly: true })))}>Retry failed sources ({scan.failed})</button>}
      {scan.incomplete > 0 && <button type="button" className={button} disabled={!api || busy}
        onClick={() => void action(() => unwrap(api!.ordersScan({ incompleteOnly: true })))}>Continue incomplete scans ({scan.incomplete})</button>}
    </div>}
    {view === 'orders' && reportScope && <div className="ord-report-scope"><p>From report: {reportScope.label} · {reportScope.ids.length} saved {reportScope.ids.length === 1 ? 'order' : 'orders'}</p><button className={button} onClick={() => { setReportScope(undefined); resetList(); }}>Show all orders</button></div>}
    {!!sourceConflicts.length && <details className="mb-3 rounded-lg border border-amber-300 p-3 text-xs" open><summary>{sourceConflicts.length} changed source notifications need review</summary><p className="my-2">Their original orders and assignments were kept. Other notifications continue scanning.</p>{sourceConflicts.map(c => <div key={c.sourceId} className="mb-2 border-t py-2"><p>{c.source.subject} · proposed order {c.proposedOrderNumber || 'unknown'} · {c.proposedRecipient || 'recipient unknown'}</p><details className="my-2"><summary>Changed notification evidence</summary><pre className="whitespace-pre-wrap break-words font-sans">{c.source.text}</pre></details><button className={button + ' mr-2'} onClick={() => { const target=orders.find(item=>item.id===c.orderId);if(target){resetOrderFilters();setReportScope({ids:[target.id],label:'Source review',includeAllDates:true});setAllShipmentDates(false);setReportRange(allDateRange);setFilter(orderRouteFilter(target));setView('orders');openOrder(target,'evidence');} }}>View original order</button><button className={button} disabled={busy} onClick={() => void action(() => unwrap(api!.ordersDismissSourceConflict({ sourceId: c.sourceId, revision: c.revision })))}>Keep original order and acknowledge</button></div>)}</details>}
    {!api && <p role="alert">Email scanning is available in the desktop app.</p>}
    {error && !assign && !assignCard && !bulkAssign && !bulkPrice && !editDetails && !deleteTargets && !scanSettingsOpen && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
    {progress && !progress.running && progress.errors.length > 0 && <details className="ord-scan-errors">
      <summary>Scan {progress.canceled ? 'stopped' : 'finished'} with {progress.errors.length} {progress.errors.length === 1 ? 'issue' : 'issues'}</summary>
      <ul>{progress.errors.map((e, i) => <li key={i}>{e.accountId?.startsWith('discord') ? `Discord ${workspace?.discord?.channels.find(c => `discord:${c.id}` === e.accountId)?.name ?? ''}` : workspace?.scanCoverage?.find(source => source.id === e.accountId)?.label ?? 'Inbox'}: {e.message}</li>)}</ul>
    </details>}
    {workspace && !workspace.settings.accountIds.length && !workspace.discord?.enabled && <div className="mb-4 rounded-xl border border-indigo-200 bg-white p-5 dark:border-indigo-900 dark:bg-slate-900">
      <h2 className="font-semibold">Start with your inboxes</h2><p className="my-2 text-sm text-slate-500">Choose which connected inboxes to scan and how far back to look. Scanning reads Inbox messages without marking them read or changing them.</p>
      <button className={button} disabled={busy} onClick={openScanSettings}>Set up scanning</button>
    </div>}

    </div>
    {view === 'tracker' ? <OrderDeliveryTracker orders={orders} loaded={!!workspace} selection={deliverySelection}
      onSelect={setDeliverySelection} onAwaiting={() => showShipmentOrders('awaiting')}
      onDelivered={() => showShipmentOrders('delivered')} onOpenOrder={openDelivery}/> :
    <div className="ord-orders-layout">
      <div className="ord-order-toolbar">
        <div className="ord-status-tabs" aria-label="Order outcomes">
          {orderOutcomes.filter(([value])=>value !== 'pending_review').map(([value, label]) => <button type="button" className="ord-tab" key={value}
            aria-label={label + ' (' + statusCounts[value] + ')'}
            title={value === 'confirmed' ? 'Successful checkouts that have not been canceled' : undefined} aria-pressed={filter !== 'all' && (orderOutcome(filter) === value || value === 'confirmed' && filter === 'pending_review')} onClick={() => setStatus(value)}>
            {label} <span>{statusCounts[value]}</span>{value==='confirmed'&&statusCounts.pending_review>0&&<small className="ord-review-count">+{statusCounts.pending_review} review hold</small>}
          </button>)}
        </div>
        <OrdersFilters filter={filter} onFilter={setStatus} search={search} onSearch={value => { setSearch(value); resetList(); }}
          range={range} onRange={value => { setAllShipmentDates(false); setRange(value); resetList(); }}
          retailer={retailerFilter} retailers={retailers} onRetailer={value => { setRetailerFilter(value); resetList(); }}
          source={sourceFilter} onSource={value => { setSourceFilter(value); resetList(); }}/>
      </div>
    <div className={'ord-content' + (order ? ' has-drawer' : '') + (columnPreview ? ' is-column-resizing' : '')}>
      <div className="ord-table-panel">
        {!!checkedOrders.length && <div className="ord-selection-bar">
          <strong>{checkedOrders.length} selected</strong>
          <button className={button} disabled={busy} onClick={() => setChecked(visible.slice(0, 1000).map(o => o.id))}>{visible.length > 1000 ? 'Select first 1,000 matches' : 'Select all matching'}</button>
          <button className={button} onClick={() => setChecked([])}>Clear checked</button>
          {checkedOrders.length > 1 && <button className={button} disabled={busy || !api} onClick={openBulkPrice}><Pencil size={14}/>Bulk edit price</button>}
          <button className={primary} disabled={busy || !api} onClick={() => { setError(''); setBulkAssign(true); }}>Assign selected by group</button>
        </div>}
        <div className="ord-list-layout"><label>{listStyle==='timeline'&&<input ref={selectPageBox} type="checkbox" aria-label="Select orders on this page" checked={wholePageChecked} disabled={busy || (!wholePageChecked && checked.length >= 1000)} onChange={togglePage}/>} {listStyle==='timeline'?'Select page':''}</label><div className="ord-layout-switch"><button className="ord-button" type="button" aria-pressed={listStyle==='timeline'} onClick={()=>{setListStyle('timeline');setPage(1)}}>Timeline</button><button className="ord-button" type="button" aria-pressed={listStyle==='table'} onClick={()=>{setListStyle('table');setPage(1)}}>Table</button></div></div>
        <div className="ord-table-scroll" ref={tableScroll} tabIndex={0} aria-label="Order list scroll area">
          {!!pageOrders.length && listStyle==='timeline' ? <div className="ord-timeline" aria-label="Orders timeline">{pageOrders.map((o,i)=>{
            const day=activityDay(o), previous=i?activityDay(pageOrders[i-1]):undefined;
            const title=day==='unknown'?'Date unavailable':(day===today?'Today · ':day===localDay(yesterday)?'Yesterday · ':'')+new Date(day+'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:day.slice(0,4)===today.slice(0,4)?undefined:'numeric'});
            const parcels=orderParcels(o), recipient=shippingRecipient(o, parcels.length===1?parcels[0]:undefined), estimate=orderDeliveryHint(o);
            const amount=currentAmount(o);
            return <React.Fragment key={o.id}>{(i===0||previous!==day)&&<h3 className="ord-timeline-day">{title}<small>{timelineDays.get(day)} {timelineDays.get(day)===1?'order':'orders'}</small></h3>}<article className={'ord-timeline-row '+(o.id===selected?'is-current':'')} onClick={()=>openOrder(o)} onContextMenu={e=>openOrderMenu(e,o)}>
            <input type="checkbox" aria-label={'Select '+o.retailer+' '+(o.orderNumber||'declined attempt')} checked={checkedIds.has(o.id)} disabled={busy || (!checkedIds.has(o.id)&&checked.length>=1000)} onClick={e=>e.stopPropagation()} onChange={e=>{const on=e.target.checked;setChecked(old=>on?[...old,o.id].slice(0,1000):old.filter(id=>id!==o.id))}}/>
            <RetailerMark retailer={o.retailer}/><button type="button" className="ord-timeline-main" aria-current={o.id===selected} onClick={e=>{e.stopPropagation();openOrder(o)}}><strong>{productName(o)}{o.products.length>1?' · +'+(o.products.length-1)+' more':''}</strong><small>{o.retailer} · {o.orderNumber?'#'+o.orderNumber:'No order ID'}</small><small>{[recipient.name||'Recipient unavailable',o.originalRecipient].filter(Boolean).join(' · ')}</small><small>{[recipient.address,estimate].filter(Boolean).join(' · ')||'Shipping details unavailable'}</small></button>
            <div className="ord-timeline-value"><strong>{amount?money(amount):'—'}</strong><small>{orderQuantity(o)} items</small><OrderStatus order={o}/></div><button type="button" className="ord-icon-button" aria-label={'Actions for '+o.retailer+' '+(o.orderNumber||'declined attempt')} aria-haspopup="menu" onClick={e=>openOrderMenu(e,o)}><Ellipsis size={17}/></button></article></React.Fragment>
          })}</div> : !!pageOrders.length ? <table className="ord-table" data-sparse={pageOrders.length <= 8} aria-label="Orders" style={{ width: tableViewportWidth || '100%', '--ord-actions-width': actionsColumnWidth + 'px' } as React.CSSProperties}>
            <colgroup><col style={{ width: selectionColumnWidth }}/>
              {orderColumns.map(column => <col key={column.id} style={{ width: widthOf(column) }}/>)}
              <col style={{ width: fixedOrderColumns.status }}/>
              <col style={{ width: actionsColumnWidth }}/>
            </colgroup>
            <thead><tr>
              <th scope="col"><input ref={selectPageBox} type="checkbox" aria-label="Select orders on this page" checked={wholePageChecked} disabled={busy || (!wholePageChecked && checked.length >= 1000)} onChange={togglePage}/></th>
              {orderColumns.map(column => <th key={column.id} scope="col" aria-label={column.id === 'date' ? 'Date' : column.label}
                className={(column.id !== 'total' ? 'ord-resizable' : '') + ('numeric' in column ? ' ord-num' : '')}>
                <span className="ord-column-label" title={column.id === 'date' ? 'Order or outcome date' : column.label}>{column.id === 'items' && widthOf(column) < 52 ? 'Qty' : column.id === 'retailer' && widthOf(column) < 78 ? 'Site' : column.id === 'date' ? 'Date' : column.label}</span>
                {column.id !== 'total' && <span role="separator" aria-label={'Resize ' + column.label + ' column'} aria-orientation="vertical"
                  aria-valuemin={minimums[column.id]} aria-valuemax={resizeOrderColumn(displayedWidths, tableViewportWidth, column.id, tableViewportWidth)[column.id]} aria-valuenow={widthOf(column)}
                  title={'Resize ' + column.label + ' and ' + orderColumns[orderColumns.indexOf(column) + 1]?.label} tabIndex={0} className="ord-column-handle"
                  onPointerDown={startColumnResize}
                  onPointerMove={event => resizeColumn(event, column, 'move')}
                  onPointerUp={event => resizeColumn(event, column, 'commit')}
                  onPointerCancel={event => resizeColumn(event, column, 'cancel')}
                  onLostPointerCapture={event => resizeColumn(event, column, 'cancel')}
                  onKeyDown={event => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    if (columnDrag.current) return;
                    const delta = event.key === 'Home' ? -tableViewportWidth : event.key === 'End' ? tableViewportWidth : event.key === 'ArrowRight' ? 16 : -16;
                    saveColumnWidths(resizeOrderColumn(displayedWidths, tableViewportWidth, column.id, delta));
                  }}/>}
              </th>)}
              <th className="ord-status-cell" scope="col">Status</th>
              <th className="ord-actions-cell" scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{pageOrders.map(o => {
              const name = productName(o);
              const amount = currentAmount(o);
              const ordered = orderActivityDate(o);
              return <tr key={o.id} className={o.id === selected ? 'is-current' : ''} onClick={() => openOrder(o)} onContextMenu={e => openOrderMenu(e, o)}>
                <td onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={'Select ' + o.retailer + ' ' + (o.orderNumber || 'declined attempt') + ' ' + (o.originalRecipient || o.id)} checked={checkedIds.has(o.id)} disabled={busy || (!checkedIds.has(o.id) && checked.length >= 1000)} onChange={e => {
                  const checkedNow = e.target.checked;
                  setChecked(old => checkedNow ? [...old, o.id].slice(0, 1000) : old.filter(id => id !== o.id));
                }}/></td>
                <td><button type="button" className="ord-order-link" aria-label={o.retailer + ' order ' + (o.orderNumber || 'declined attempt')} aria-current={o.id === selected} onClick={e => { e.stopPropagation(); openOrder(o); }}>
                  <span className="ord-product-line"><span className="ord-truncate" title={name}>{name}</span>{o.products.length > 1 && <small>+{o.products.length - 1} more</small>}</span>
                  <small>{o.orderNumber ? '#' + o.orderNumber : 'No order ID'}</small>
                </button></td>
                <td className="ord-nowrap" title={ordered ? date(ordered) : undefined}>{ordered && Number.isFinite(Date.parse(ordered)) ? new Date(ordered.length === 10 ? ordered + 'T12:00:00' : ordered).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(displayedWidths.date >= 92 && { year: 'numeric' as const }) }) : '—'}</td>
                <td aria-label={o.retailer} title={o.retailer}><span className={'ord-retailer' + (displayedWidths.retailer < 88 ? ' is-compact' : '')}><RetailerMark retailer={o.retailer}/><span className="ord-truncate">{o.retailer}</span></span></td>
                <td className="ord-num" title={orderQuantity(o)}>{orderQuantity(o)}</td>
                <td className="ord-num"><span title={amount ? money(amount) : 'Amount unavailable'}>{amount ? (amount.currency ? money(amount) : (amount.cents / 100).toFixed(2)) : '—'}</span>
                  {amount && (o.manualDetails?.amount || !o.amount || !amount.currency) && <small>{o.manualDetails?.amount ? 'Manual' : !amount.currency ? 'Currency unknown' : 'Bot reported'}</small>}
                </td>
                <td className="ord-status-cell"><OrderStatus order={o}/></td>
                <td className="ord-actions-cell"><button className="ord-icon-button" type="button" aria-label={'Actions for ' + o.retailer + ' ' + (o.orderNumber || 'declined attempt')} aria-haspopup="menu" onClick={e => openOrderMenu(e, o)}><Ellipsis size={17}/></button></td>
              </tr>;
            })}</tbody>
          </table> : <div className="ord-empty"><ShoppingBag size={24}/><p>{!workspace ? 'Loading saved orders…' : orders.length ? 'No orders match these filters.' : 'Orders will appear after a scan finds matching purchase emails.'}</p></div>}
        </div>
        <footer className="ord-pagination">
          <div className="ord-pagination-summary">
            <span>{visible.length ? 'Showing ' + (offset + 1) + '–' + (offset + pageOrders.length) + ' of ' + visible.length.toLocaleString() + ' orders' : '0 orders'}</span>
            {listStyle==='table' && Object.keys(columnWidths).length > 0 && <button type="button" className={button + ' ord-reset-columns'}
              onClick={() => saveColumnWidths({})}>Reset column widths</button>}
          </div>
          <nav aria-label="Order pages">
            <button className="ord-icon-button" aria-label="Previous page" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16}/></button>
            {pageNumbers[0] > 1 && <button className="ord-page" onClick={() => setPage(1)} aria-label="First page">1</button>}
            {pageNumbers[0] > 2 && <span aria-hidden="true">…</span>}
            {pageNumbers.map(number => <button key={number} className="ord-page" aria-label={'Page ' + number} aria-current={number === currentPage ? 'page' : undefined} onClick={() => setPage(number)}>{number}</button>)}
            {pageNumbers.at(-1)! < pageCount - 1 && <span aria-hidden="true">…</span>}
            {pageNumbers.at(-1)! < pageCount && <button className="ord-page" onClick={() => setPage(pageCount)} aria-label="Last page">{pageCount}</button>}
            <button className="ord-icon-button" aria-label="Next page" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16}/></button>
          </nav>
        </footer>
      </div>
      {order && <OrderDetailPanel order={order} busy={busy} onClose={() => setSelected(undefined)}
        onMenu={event=>openOrderMenu(event,order)}
        onEdit={() => { setError(''); setEditDetails(structuredClone(order)); }}
        onAssign={() => { setError(''); setAssign(true); }}
        onAssignCard={() => { setError(''); setAssignCard(true); }}
        onPhoto={index => setPhotoEdit({ order: structuredClone(order), index })}
        onMark={status => updateShippingStatus(order, status)} onAction={action}
        shippingRef={shippingSection} evidenceRef={evidenceSection}/>}
    </div></div>}
    {assign && order && <AssignDetails key={order.id} orderLabel={[order.retailer, order.orderNumber && "#" + order.orderNumber].filter(Boolean).join(" · ")} error={error} profiles={profiles} groups={groups} previous={order.assignment} onClose={() => setAssign(false)} busy={busy} onSave={assignment => action(async () => {
      await unwrap(api!.ordersAssign({ id: order.id, assignment })); setAssign(false);
    })}/>}
    {assignCard && order && <OrderCardAssignment key={order.id} orderLabel={[order.retailer, order.orderNumber && '#' + order.orderNumber].filter(Boolean).join(' · ')} previous={order.assignment} busy={busy} error={error} onClose={() => setAssignCard(false)} onSave={assignment => action(async () => {
      await unwrap(api!.ordersAssign({ id: order.id, assignment })); setAssignCard(false);
    })}/>}
    {bulkAssign && <BulkAssign orders={checkedOrders} profiles={profiles} groups={groups} error={error} busy={busy} onClose={() => setBulkAssign(false)} onSave={input => action(async () => { await unwrap(api!.ordersBulkAssign(input)); setBulkAssign(false); setChecked([]); })}/>}
    {bulkPrice && <BulkPrice orders={bulkPrice} error={error} busy={busy} onClose={() => { setBulkPrice(undefined); setError(''); }}
      onSave={request => action(async () => {
        await unwrap(api!.ordersBulkEditAmount(request));
        setBulkPrice(undefined);
        showToast('Updated ' + bulkPrice.length + ' order totals.');
      })}/>}
    {editDetails && <ManualDetails key={editDetails.id} order={editDetails} error={error} busy={busy} onClose={() => setEditDetails(undefined)} onSave={details => action(async () => { await unwrap(api!.ordersEditDetails({ id: editDetails.id, fingerprint: editDetails.fingerprint, expectedRevision: editDetails.manualDetails?.revision ?? null, details })); setEditDetails(undefined); })}/>}
    {deleteTargets && <DeleteOrdersDialog targets={deleteTargets} busy={busy} error={error}
      onClose={() => { setDeleteTargets(undefined); setError(''); }} onDelete={() => deleteOrders(deleteTargets)}/>}
    {photoEdit && <ProductPhotoEditor order={photoEdit.order} index={photoEdit.index} onClose={() => setPhotoEdit(undefined)} onSaved={setWorkspace}/>}
    {scanSettingsOpen && workspace && <ScanSettingsDialog accounts={scanAccounts} settings={workspace.settings} busy={busy} error={error}
      onClose={() => { setScanSettingsOpen(false); setError(''); }}
      onSave={settings => void action(async () => {
        const next = await unwrap(api!.ordersConfigure(settings));
        setWorkspace(next);
        setScanSettingsOpen(false);
        showToast('Saved scan settings.');
      })}/>}
    {context.menu}
  </section>;
}

function DeleteOrdersDialog({ targets, busy, error, onClose, onDelete }: {
  targets: OrderRecord[]; busy: boolean; error: string; onClose: () => void; onDelete: () => void;
}) {
  const first = targets[0];
  const label = targets.length === 1 ? 'order' : targets.length.toLocaleString() + ' orders';
  return <Modal title={'Delete ' + label + '?'} busy={busy} onClose={onClose} icon={<Trash2 size={18}/>}
    subtitle={targets.length === 1 ? first.retailer + ' · ' + (first.orderNumber ? '#' + first.orderNumber : productName(first)) : undefined}
    footer={<button type="button" className={button + ' ord-danger'} onClick={onDelete} disabled={busy}>{busy ? 'Deleting…' : 'Delete ' + label}</button>}>
    <p>Remove {targets.length === 1 ? 'this order' : 'these orders'} from Habibi Cart and exclude {targets.length === 1 ? 'it' : 'them'} from future email and Discord scans. This is permanent.</p>
    {error && <p className="ord-error" role="alert">{error}</p>}
  </Modal>;
}

function BulkAssign({ orders, profiles, groups, error, busy, onClose, onSave }: { orders: OrderRecord[]; profiles: Profile[]; groups: Group[]; error: string; busy: boolean; onClose: () => void; onSave: (input: OrderBulkAssignment) => void }) {
  const cards = useProfileStore(state => state.cards);
  const [groupId, setGroupId] = useState(''), [replace, setReplace] = useState(false);
  const group = groups.find(g => g.id === groupId), plan = planAssignments(orders, profiles, group, replace, cards);
  const matches = plan.filter(p => p.assignment);
  return <Modal title="Assign selected by group" subtitle={orders.length + " orders selected"} onClose={onClose} busy={busy} footer={<button className={primary} disabled={busy || !matches.length} onClick={() => onSave({ groupId, items: matches.map(p => ({ id: p.order.id, fingerprint: p.order.fingerprint, expectedAssignment: p.order.assignment ?? null, assignment: p.assignment! })) })}>Assign {matches.length} matching orders</button>}>
    <p className="ord-subdued">Match each selected order’s original email to exactly one profile in your chosen group. Missing and duplicate matches are skipped. Existing assignments are kept unless you choose to replace them.</p>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    <label className="ord-form-label">Profile group<select aria-label="Bulk profile group" className={input} disabled={busy} value={groupId} onChange={e => setGroupId(e.target.value)}><option value="">Choose a group</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
    <label className="ord-checkline"><input type="checkbox" disabled={busy} checked={replace} onChange={e => setReplace(e.target.checked)}/>Replace existing assignments on selected orders</label>
    <p className="ord-preview-summary" aria-live="polite">{matches.length} will be assigned · {plan.length - matches.length} skipped</p>
    <ul className="ord-bulk-preview">{plan.map(p => <li key={p.order.id} className="ord-bulk-row"><strong>{p.order.retailer} · {p.order.orderNumber || 'Declined attempt'}</strong><p>{p.order.originalRecipient || 'Original email unavailable'}</p><p className={p.reason ? 'ord-skipped' : 'ord-matched'}>{p.reason || `${p.assignment!.profileName} · ${p.assignment!.profileGroupName}`}</p>{p.assignment && <p className="text-slate-500">{p.assignment.shippingAddress || 'No shipping address'} · {p.assignment.cardNickname || 'Card unassigned'}{p.assignment.cardLast4 ? ` · •••• ${p.assignment.cardLast4}` : ''}</p>}</li>)}</ul>
  </Modal>;
}
function BulkPrice({ orders, error, busy, onClose, onSave }: {
  orders: OrderRecord[];
  error: string;
  busy: boolean;
  onClose: () => void;
  onSave: (request: OrderBulkAmountEdit) => void;
}) {
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(() => {
    const known = [...new Set(orders.map(order => currentAmount(order)?.currency).filter(Boolean))];
    if (!known.length) return 'USD';
    return known.length === 1 && known[0] && amountCurrencies.includes(known[0]) ? known[0] : '';
  });
  const cents = parseAmount(price);
  const valid = cents !== undefined && amountCurrencies.includes(currency);
  function applyPrice() {
    if (!valid || cents === undefined) return;
    onSave({
      amount: { cents, currency },
      items: orders.map(order => ({
        id: order.id, fingerprint: order.fingerprint, expectedRevision: order.manualDetails?.revision ?? null,
      })),
    });
  }
  return <Modal title="Bulk edit price" subtitle={orders.length + ' orders selected'} onClose={onClose} busy={busy}
    footer={<button className={primary} disabled={busy || !valid} onClick={applyPrice}>Update {orders.length} order totals</button>}>
    <p className="ord-subdued">Set the same manual order total for every selected order.</p>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    <div className="ord-field-pair">
      <label className="ord-form-label">Total per order
        <input className={input} inputMode="decimal" value={price} disabled={busy} placeholder="e.g. 29.97" onChange={e => setPrice(e.target.value)} />
      </label>
      <label className="ord-form-label">Currency
        <select className={input} value={currency} disabled={busy} onChange={e => setCurrency(e.target.value)}>
          <option value="" disabled>Choose currency</option>
          {amountCurrencies.map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
    </div>
    {price.trim() && cents === undefined && <p className="ord-form-error">Enter a non-negative amount with up to two decimal places.</p>}
    {orders.some(order => order.manualDetails?.amount) && <p className="ord-subdued">This replaces any manual totals on the selected orders.</p>}
    <h3 className="ord-preview-summary">Current totals</h3>
    <ul className="ord-bulk-preview">
      {orders.map(order => <li className="ord-bulk-row" key={order.id}>
        <strong>{order.retailer} · {order.orderNumber ? '#' + order.orderNumber : 'No order ID'}</strong>
        <p>{money(currentAmount(order))}{order.manualDetails?.amount && ' · Manual'}</p>
      </li>)}
    </ul>
  </Modal>;
}

function ManualDetails({ order, error, busy, onClose, onSave }: { order: OrderRecord; error: string; busy: boolean; onClose: () => void; onSave: (details: OrderManualDetails | null) => void }) {
  const previous = order.manualDetails;
  const [price, setPrice] = useState(previous?.amount ? (previous.amount.cents / 100).toFixed(2) : ''), [currency, setCurrency] = useState(previous?.amount?.currency || order.amount?.currency || 'USD');
  const [packages, setPackages] = useState<(OrderManualDetails['packages'][number] & { editedDelivery?: boolean })[]>(() => orderParcels(order).map(p => ({ ...p, carrier: ['UPS','USPS','FedEx','Other'].includes(p.carrier ?? '') ? p.carrier as 'UPS' | 'USPS' | 'FedEx' | 'Other' : 'Other', status: p.statusSource === 'manual' ? p.status : undefined }))), [notes, setNotes] = useState(previous?.notes ?? '');
  const cents = parseAmount(price);
  const [itemPrices, setItemPrices] = useState(() => order.products.map(product => {
    const manual = previous?.itemPrices?.find(item => item.identity === product.photoIdentity);
    return { identity: product.photoIdentity || '', price: manual ? (manual.amount.cents / 100).toFixed(2) : '', currency: manual?.amount.currency || product.unitPrice?.currency || 'USD' };
  }));
  const validPrice = !price.trim() || cents !== undefined;
  const validItemPrices = itemPrices.every(item => !item.price.trim() || !!item.identity && parseAmount(item.price) !== undefined);
  const validTracking = packages.every(p => /^[A-Z0-9]{8,34}$/i.test(p.tracking.replace(/[ -]/g, '')));
  const hasManualFields = !!(previous?.amount || previous?.notes || previous?.packages.length || previous?.itemPrices?.length);
  function saveDetails() {
    const amount = cents === undefined ? undefined : { cents, currency };
    const edits = packages.map(({ editedDelivery, ...parcel }) => ({ ...parcel,
      expectedDelivery: !editedDelivery && parcel.expectedDeliverySource !== 'manual' && order.packages.some(p => p.tracking === parcel.tracking) ? undefined : parcel.expectedDelivery }));
    onSave({ amount, itemPrices: itemPrices.filter(item => item.price.trim()).map(item => ({ identity: item.identity, amount: { cents: parseAmount(item.price)!, currency: item.currency } })), packages: edits, notes, shippingStatus: previous?.shippingStatus });
  }
  return <Modal title="Edit price, tracking and notes"
    subtitle={[order.retailer, order.orderNumber && '#' + order.orderNumber].filter(Boolean).join(' · ')}
    onClose={onClose} busy={busy}
    secondary={hasManualFields && <button className={button + ' ord-footer-left'} disabled={busy}
      onClick={() => onSave(previous?.shippingStatus ? { packages: [], itemPrices: [], shippingStatus: previous.shippingStatus } : null)}>Clear manual details</button>}
    footer={<button className={primary} disabled={busy || !validPrice || !validItemPrices || !validTracking} onClick={saveDetails}>Save manual details</button>}>
    <p className="ord-subdued">Manual entries are labelled and saved separately. Scanning keeps them and preserves the original email/Discord evidence. Leave the amount blank to use the source amount.</p>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    <div className="ord-field-pair">
      <label className="ord-form-label">Manual order total
        <input aria-label="Manual order total" className={input} inputMode="decimal" value={price} disabled={busy}
          onChange={e => setPrice(e.target.value)} placeholder={order.amount ? (order.amount.cents / 100).toFixed(2) : 'e.g. 29.97'}/>
      </label>
      <label className="ord-form-label">Currency
        <select aria-label="Manual currency" className={input} disabled={busy} value={currency}
          onChange={e => setCurrency(e.target.value)}>{amountCurrencies.map(c => <option key={c}>{c}</option>)}</select>
      </label>
    </div>
    {order.amount && <p className="ord-subdued">Original email total: {money(order.amount)}</p>}
    <h3 className="ord-preview-summary">Item prices</h3>
    <p className="ord-subdued">Enter the price paid for one item. Leave blank to use its receipt price. These prices appear in the recap; the order total stays separate.</p>
    {order.products.map((product, index) => <fieldset className="ord-package" key={product.photoIdentity || index}>
      <legend className="ord-package-label">{product.name}</legend>
      <div className="ord-field-pair"><label className="ord-form-label">Price each<input className={input} aria-label={`Item ${index + 1} price each`} inputMode="decimal" disabled={busy || !itemPrices[index].identity} value={itemPrices[index].price} placeholder={product.priceSource !== 'manual' && product.unitPrice ? (product.unitPrice.cents / 100).toFixed(2) : 'Not provided by source'} onChange={e => setItemPrices(old => old.map((item, n) => n === index ? { ...item, price: e.target.value } : item))}/></label>
        <label className="ord-form-label">Currency<select className={input} aria-label={`Item ${index + 1} price currency`} disabled={busy} value={itemPrices[index].currency} onChange={e => setItemPrices(old => old.map((item, n) => n === index ? { ...item, currency: e.target.value } : item))}>{amountCurrencies.map(c => <option key={c}>{c}</option>)}</select></label></div>
    </fieldset>)}
    <h3 className="ord-preview-summary">Manual tracking numbers</h3>
    <p className="ord-subdued">Saving a tracking number marks an ordered purchase as Shipped.</p>
    {packages.map((p, i) => <fieldset key={i} className="ord-package"><legend className="ord-package-label">Package {i + 1}</legend>
      <div className="ord-field-pair"><label className="ord-form-label">Carrier<select aria-label={`Package ${i + 1} carrier`} className={input} disabled={busy} value={p.carrier} onChange={e => setPackages(old => old.map((v, n) => n === i ? { ...v, carrier: e.target.value as typeof p.carrier } : v))}>{['UPS', 'USPS', 'FedEx', 'Other'].map(c => <option key={c}>{c}</option>)}</select></label>
      <label className="ord-form-label">Status<select className={input} aria-label={`Package ${i + 1} status`} disabled={busy} value={p.status ?? ''} onChange={e => setPackages(old => old.map((v, n) => n === i ? { ...v, status: (e.target.value || undefined) as typeof p.status } : v))}><option value="">Use carrier / source status</option>{Object.entries(parcelStatusLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
      <label className="ord-form-label">Tracking number<input aria-label={`Package ${i + 1} tracking number`} className={input} maxLength={80} value={p.tracking} disabled={busy} onChange={e => setPackages(old => old.map((v, n) => n === i ? { ...v, tracking: e.target.value } : v))}/></label>
      <label className="ord-form-label">Expected delivery (optional)<input type="date" aria-label={`Package ${i + 1} expected delivery`} className={input} value={/^\d{4}-\d{2}-\d{2}$/.test(p.expectedDelivery ?? '') ? p.expectedDelivery : ''} disabled={busy} onChange={e => setPackages(old => old.map((v, n) => n === i ? { ...v, editedDelivery: true, expectedDelivery: e.target.value || undefined } : v))}/></label>
      {p.expectedDelivery && !/^\d{4}-\d{2}-\d{2}$/.test(p.expectedDelivery) && <p className="ord-subdued">Saved estimate {p.expectedDelivery}. Choose a calendar date to replace it.</p>}
      <button className={button} disabled={busy} onClick={() => setPackages(old => old.filter((_, n) => n !== i))}>Remove package {i + 1}</button>
    </fieldset>)}
    <button className={button + ' mb-3'} disabled={busy || packages.length >= 30} onClick={() => setPackages(old => [...old, { carrier: 'UPS', tracking: '' }])}>Add tracking number</button>
    <label className="ord-form-label">Notes<textarea aria-label="Manual order notes" className={input + ' min-h-20'} maxLength={2000} value={notes} disabled={busy} onChange={e => setNotes(e.target.value)}/></label>
    {(!validPrice || !validItemPrices || !validTracking) && <p className="ord-form-error">Enter non-negative prices with up to two decimal places and tracking numbers with 8–34 letters or digits.</p>}
  </Modal>;
}
function AssignDetails({ profiles, groups, previous, orderLabel, onSave, onClose, busy, error }: {
  profiles: Profile[]; groups: Group[]; previous?: OrderAssignment; orderLabel: string;
  onSave: (value: OrderAssignment | null) => void; onClose: () => void; busy: boolean; error: string;
}) {
  const cards = useProfileStore(state => state.cards);
  const [mode, setMode] = useState<'profile' | 'manual'>(previous?.kind === 'manual' ? 'manual' : 'profile');
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState<OrderAssignment | undefined>(previous?.kind === 'profile' ? previous : undefined);
  const [manual, setManual] = useState<OrderAssignment>(previous?.kind === 'manual' ? previous : { kind: 'manual' });
  const [groupId, setGroupId] = useState(groups.some(g => g.id === previous?.profileGroupId) ? previous!.profileGroupId! : '__all__');
  const groupName = (p: Profile) => groups.find(g => g.id === p.groupId)?.name ?? 'Ungrouped / unavailable group';
  const filtered = profiles.filter(p => (groupId === '__all__' || (groupId === '__ungrouped__' ? !groups.some(g => g.id === p.groupId) : p.groupId === groupId)) &&
    [p.profileName, p.email, p.shippingName, groupName(p)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const matches = filtered.slice(0, 30);
  function selectProfile(p: Profile) {
    setSaved(profileSnapshot(p, { id: p.groupId, name: groupName(p) }, cards));
  }
  function field(key: 'name' | 'email' | 'phone' | 'shippingAddress' | 'billingAddress' | 'cardNickname' | 'cardLast4' | 'cardholderName', label: string, placeholder: string) {
    return <label className="ord-form-label">{label}
      <input className={input} maxLength={key === 'cardLast4' ? 4 : 600} inputMode={key === 'cardLast4' ? 'numeric' : undefined}
        disabled={busy} placeholder={placeholder} value={manual[key] ?? ''} onChange={e => {
          const value = e.target.value;
          setManual(old => ({ ...old, [key]: value }));
        }}/>
    </label>;
  }
  const draft = mode === 'profile' ? saved : manual;
  const valid = !!draft && (!draft.cardLast4 || /^\d{4}$/.test(draft.cardLast4));
  return <Modal title="Assign profile or details" subtitle={orderLabel} busy={busy} onClose={onClose}
    secondary={previous && <button className={button + ' ord-footer-left'} disabled={busy} onClick={() => onSave(null)}>Clear assignment</button>}
    footer={
    <button className={primary} disabled={busy || !valid} onClick={() => { if (draft && valid) onSave(draft); }}>Save assignment</button>
  }>
    <div className="ord-mode-switch" aria-label="Assignment method">
      <button type="button" aria-pressed={mode === 'profile'} disabled={busy} onClick={() => setMode('profile')}>Saved profile</button>
      <button type="button" aria-pressed={mode === 'manual'} disabled={busy} onClick={() => setMode('manual')}>Manual entry</button>
    </div>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    {mode === 'profile' ? <>
      <div className="ord-field-pair">
        <label className="ord-form-label">Profile group
          <select aria-label="Profile group" className={input} value={groupId} disabled={busy} onChange={e => setGroupId(e.target.value)}>
            <option value="__all__">All groups</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name} ({profiles.filter(p => p.groupId === g.id).length})</option>)}
            {profiles.some(p => !groups.some(g => g.id === p.groupId)) && <option value="__ungrouped__">Ungrouped / unavailable group</option>}
          </select>
        </label>
        <label className="ord-form-label">Search saved profiles
          <input className={input} placeholder="Search by name or email" value={query} disabled={busy} onChange={e => setQuery(e.target.value)}/>
        </label>
      </div>
      <p className="ord-subdued" aria-live="polite">{filtered.length > 30 ? 'Showing 30 of ' + filtered.length + ' matches. Choose a group or narrow your search.' : filtered.length + ' matching profiles'}</p>
      <div className="ord-profile-results">
        {matches.map(p => <button key={p.id} type="button" className="ord-profile-option"
          aria-label={p.profileName + ' · ' + p.email + ' · ' + groupName(p)}
          aria-pressed={saved?.profileId === p.id} disabled={busy} onClick={() => selectProfile(p)}>
          <span aria-hidden="true" className="ord-profile-radio"/>
          <span><strong>{p.profileName}</strong><small>{p.email}</small></span>
          <small className="ord-profile-group">{groupName(p)}</small>
        </button>)}
        {!matches.length && <p className="ord-subdued p-3">No profiles match this group and search.</p>}
      </div>
      {saved && <section className="ord-assignment-preview">
        <h3>Assignment preview</h3>
        <dl>
          <dt>Profile</dt><dd>{[saved.profileName, saved.profileGroupName].filter(Boolean).join(' · ')}</dd>
          <dt>Contact</dt><dd>{[saved.name, saved.email, saved.phone].filter(Boolean).join(' · ') || 'Not available'}</dd>
          <dt>Ship to</dt><dd>{saved.shippingAddress || 'No shipping address'}</dd>
          <dt>Card reference</dt><dd>{saved.cardNickname || 'Unassigned'}{saved.cardLast4 && ' · •••• ' + saved.cardLast4}</dd>
        </dl>
        <p className="ord-subdued">Later profile edits will not change this order. The card reference is an assignment.</p>
      </section>}
    </> : <>
      <fieldset className="ord-form-section"><legend>Contact</legend>
        <div className="ord-field-pair">{field('name', 'Name', 'Enter full name')}{field('phone', 'Phone', 'Enter phone number')}</div>
        {field('email', 'Email', 'Enter email address')}
      </fieldset>
      <fieldset className="ord-form-section"><legend>Addresses</legend>
        {field('shippingAddress', 'Shipping address', 'Enter shipping address')}
        {field('billingAddress', 'Billing address', 'Enter billing address')}
      </fieldset>
      <fieldset className="ord-form-section"><legend>Card reference</legend>
        {field('cardholderName', 'Cardholder name', 'Name on the card')}
        <div className="ord-field-pair">{field('cardNickname', 'Card nickname', 'e.g. Work Card')}{field('cardLast4', 'Card last four', 'e.g. 4242')}</div>
        {!valid && <p className="ord-form-error">Enter four digits for the card reference.</p>}
      </fieldset>
    </>}
  </Modal>;
}
