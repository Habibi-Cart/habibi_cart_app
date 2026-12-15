import { CalendarDays, Clock3, Copy, DollarSign, Download, Glasses, Moon, Store, Sun, UserRound, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { OrderRecord } from '../../types/orders';
import { dashboardShareData, shareDisplayName, sharePage, sharePageCount, sharePageItems, shareItemPrice, shareRoundedMoney, type DashboardShareData } from '../../utils/dashboard-share';
import { presetRange, validRange, type DatePreset, type ReportRange } from '../../utils/order-reporting';
import { downloadFile } from '../../utils/profileExport';
import { reportInput } from './OrderReportControls';
import { createDashboardSharePng } from './dashboardShareImage';

const dateLabels = { period: 'Share period', from: 'Share start date', to: 'Share end date' };
const percent = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const preferencesKey = 'habibi-share-preferences-v1';
function readPreferences(): { displayName: string; anonymous: boolean; hideSpend: boolean } {
  try {
    const value = JSON.parse(localStorage.getItem(preferencesKey) ?? '{}');
    return {
      displayName: typeof value?.displayName === 'string' ? shareDisplayName(value.displayName) : '',
      anonymous: value?.anonymous === true,
      hideSpend: value?.hideSpend === true,
    };
  } catch { return { displayName: '', anonymous: false, hideSpend: false }; }
}
type ShareRequest = { data: DashboardShareData; theme: 'light' | 'dark'; name?: string; hideSpend: boolean };
type Preview = ShareRequest & { key: string; blob: Blob; url: string };

export function DashboardShareDialog({ orders, initialRange, theme: initialTheme, onClose }: {
  orders: OrderRecord[]; initialRange: ReportRange; theme: 'light' | 'dark'; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId(), caption = useId();
  const [theme, setTheme] = useState(initialTheme);
  const [range, setRange] = useState(initialRange);
  const [retailer, setRetailer] = useState('');
  const [page, setPage] = useState(0);
  const [preferences] = useState(readPreferences);
  const [anonymous, setAnonymous] = useState(preferences.anonymous);
  const [hideSpend, setHideSpend] = useState(preferences.hideSpend);
  const [displayName, setDisplayName] = useState(preferences.displayName);
  const [image, setImage] = useState<Preview>();
  const [imageError, setImageError] = useState<string>();
  const [copying, setCopying] = useState(false);
  const [feedback, setFeedback] = useState<{ blob: Blob; message: string; error?: boolean }>();
  const name = anonymous ? undefined : shareDisplayName(displayName) || undefined;
  const retailers = useMemo(() => [...new Set(orders.map(order => order.retailer).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [orders]);
  const data = useMemo(() => validRange(range) ? { ...dashboardShareData(orders, range, retailer), page } : undefined, [orders, range, retailer, page]);
  useEffect(() => { setPage(0); }, [range, retailer]);
  // The orders refresh in the background; identical data must not rebuild the PNG.
  const requestKey = data ? JSON.stringify({ data, theme, name, hideSpend } satisfies ShareRequest) : '';
  const preview = image?.key === requestKey ? image : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    try { localStorage.setItem(preferencesKey, JSON.stringify({ displayName: shareDisplayName(displayName), anonymous, hideSpend })); } catch { /* Sharing still works when storage is unavailable. */ }
  }, [displayName, anonymous, hideSpend]);
  useEffect(() => {
    let canceled = false;
    let url: string | undefined;
    setImageError(undefined);
    const request: ShareRequest | undefined = requestKey ? JSON.parse(requestKey) : undefined;
    const timer = request ? setTimeout(() => {
      void createDashboardSharePng(request.data, request.theme, request.name, { hideSpend: request.hideSpend }).then(blob => {
        if (canceled) return;
        url = URL.createObjectURL(blob);
        setImage({ ...request, key: requestKey, blob, url });
      }).catch(error => { if (!canceled) setImageError(error instanceof Error ? error.message : 'Could not create the share image.'); });
    }, 120) : undefined;
    return () => {
      canceled = true;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [requestKey]);

  function saveImage() {
    if (!preview) return;
    const period = range.preset === 'all' ? 'all-history' : range.from === range.to ? range.from : `${range.from}-to-${range.to}`;
    downloadFile(preview.blob, `habibi-cart-recap-${period}${sharePageCount(preview.data) > 1 ? '-page-' + (sharePage(preview.data) + 1) : ''}.png`, 'image/png');
  }
  async function copyImage() {
    if (!preview || copying) return;
    setCopying(true);
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': preview.blob })]);
      setFeedback({ blob: preview.blob, message: 'Image copied. Paste it into Discord or another app.' });
    } catch {
      setFeedback({ blob: preview.blob, message: 'Could not copy the image. You can still save the PNG.', error: true });
    } finally { setCopying(false); }
  }

  return <dialog ref={dialog} className="nd-share-dialog" data-share-theme={theme} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="nd-share-heading">
      <div className="nd-share-title"><h2 id={title}>Share Dashboard</h2><p>Turn your checkout insights into a shareable recap.</p></div>
      <img className="nd-share-crown" src="/assets/dashboard/share-crown.svg" alt="" aria-hidden="true"/>
    </header>
    <button className="nd-share-button nd-share-close" type="button" aria-label="Close share dashboard" onClick={onClose}><X size={24} aria-hidden="true"/></button>
    <div className="nd-share-body">
      <figure className="nd-share-preview">
        <div className="nd-share-preview-image">
        {preview ? <>
          <img src={preview.url} alt="Dashboard share preview" aria-describedby={caption}/>
          <figcaption id={caption} className="sr-only">
            {preview.data.period}. {preview.data.totalOrders} total orders. {preview.data.successful} successful checkouts. {preview.data.failed} failed orders.
            {' '}Success rate {preview.data.successRate === undefined ? 'unavailable' : percent.format(preview.data.successRate)}.
            {preview.hideSpend
              ? ' Total spent hidden.'
              : <>
                  {' '}Total spent {preview.data.spend.length ? preview.data.spend.map(shareRoundedMoney).join(' + ') : 'unavailable'}.
                  {preview.data.missingAmounts > 0 && ` ${preview.data.missingAmounts} kept orders without a known amount.`}
                </>}
            {' '}{preview.data.quantity} Items ordered.{preview.data.quantityIncomplete && ' Some quantities are unavailable.'}
            {sharePageItems(preview.data).map((item, index) => <span key={index}>
              {' '}{item.name}{item.retailer ? ' · ' + item.retailer : ''} · Qty {item.quantity || (item.unknownQuantity ? 'unknown' : '0')}{item.quantity > 0 && item.unknownQuantity ? '+' : ''}.
              {!preview.hideSpend && ` ${shareItemPrice(item)}.`}
            </span>)}
            {` Page ${sharePage(preview.data) + 1} of ${sharePageCount(preview.data)}.`}
            {' '}{preview.name ? `Shared by ${preview.name}.` : 'Shared anonymously.'}
          </figcaption>
        </> : <div className="nd-share-placeholder" role={imageError ? 'alert' : 'status'}>
          {!data ? 'Choose a valid period to preview the image.' : imageError || 'Preparing preview…'}
        </div>}
        </div>
        {data && sharePageCount(data) > 1 && <nav className="nd-share-pages" aria-label="Recap pages">
          <button type="button" className="nd-share-button" disabled={sharePage(data) === 0 || copying} onClick={() => setPage(sharePage(data) - 1)}>Previous page</button>
          <span aria-live="polite">Page {sharePage(data) + 1} of {sharePageCount(data)}</span>
          <button type="button" className="nd-share-button" disabled={sharePage(data) + 1 >= sharePageCount(data) || copying} onClick={() => setPage(sharePage(data) + 1)}>Next page</button>
        </nav>}
      </figure>
      <div className="nd-share-settings">
        <div className="nd-share-theme-switch" role="group" aria-label="Share image theme">
          <button type="button" aria-label="Light share theme" aria-pressed={theme === 'light'} disabled={copying} onClick={() => setTheme('light')}><Sun size={24}/></button>
          <button type="button" aria-label="Dark share theme" aria-pressed={theme === 'dark'} disabled={copying} onClick={() => setTheme('dark')}><Moon size={24}/></button>
        </div>
        <section className="nd-share-filter-card">
          <h3><UserRound size={20}/>Display name</h3>
          <label className="nd-share-field"><span className="sr-only">Display name</span>
            <input className={reportInput} aria-label="Display name" maxLength={40} value={displayName} onChange={event => setDisplayName(event.target.value)} placeholder="Your name (optional)"/>
          </label>
          <h3 className="nd-share-section-heading"><CalendarDays size={20}/>Date range</h3>
          <select aria-label={dateLabels.period} className={reportInput} value={range.preset} onChange={event => {
            const preset = event.target.value as DatePreset;
            setRange(preset === 'custom' ? { ...range, preset } : preset === 'day' ? { ...range, preset, to: range.from } : presetRange(preset));
          }}>{[['all', 'All saved history'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['day', 'Choose a day'], ['last7', 'Last 7 days'], ['last14', 'Last 14 days'], ['last30', 'Last 30 days'], ['month', 'This month'], ['custom', 'Custom range']].map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
          {range.preset !== 'all' && <div className="nd-share-date-fields"><label><span className="sr-only">{range.preset === 'day' ? 'Day' : 'From'}</span><CalendarDays size={22} aria-hidden="true"/><input type="date" aria-label={dateLabels.from} value={range.from} onChange={event => setRange({ preset: range.preset === 'day' ? 'day' : 'custom', from: event.target.value, to: range.preset === 'day' ? event.target.value : range.to })}/></label>{range.preset !== 'day' && <label><span className="sr-only">To</span><CalendarDays size={22} aria-hidden="true"/><input type="date" aria-label={dateLabels.to} value={range.to} onChange={event => setRange({ ...range, preset: 'custom', to: event.target.value })}/></label>}</div>}
          <p className="nd-share-timezone"><Clock3 size={18} aria-hidden="true"/>Dates use your local time ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
          {!validRange(range) && <p role="alert">Choose valid dates with the start on or before the end.</p>}
          <h3 className="nd-share-section-heading"><Store size={22}/>Retailer</h3>
          <label className="nd-share-field"><span className="sr-only">Retailer</span>
          <select aria-label="Share retailer" className={reportInput} value={retailer} onChange={event => setRetailer(event.target.value)}>
            <option value="">All retailers</option>
            {retailers.map(site => <option key={site} value={site}>{site}</option>)}
          </select>
          </label>
        </section>
        <div className="nd-share-privacy">
          <label><Glasses size={22}/><span>Share anonymously</span><input type="checkbox" checked={anonymous} onChange={event => setAnonymous(event.target.checked)} aria-label="Share anonymously" role="switch"/></label>
          <label><DollarSign size={22}/><span>Hide total spent ($)</span><input type="checkbox" checked={hideSpend} onChange={event => setHideSpend(event.target.checked)} aria-label="Hide total spent ($)" role="switch"/></label>
          <p title="Recap Success Rate counts active checkouts out of all outcomes (including declines), while Dashboard Stick Rate excludes declines.">Hide your name or dollar totals on the recap.</p>
        </div>
    <footer className="nd-share-footer">
      {feedback?.blob === preview?.blob && feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      <button className="nd-share-button nd-share-primary" type="button" disabled={!preview} onClick={saveImage}><Download size={24} aria-hidden="true"/>Save Image</button>
      <button className="nd-share-button nd-share-copy" type="button" disabled={!preview || copying} onClick={() => void copyImage()}><Copy size={24} aria-hidden="true"/>Copy Image</button>
    </footer>
      </div>
    </div>
  </dialog>;
}
