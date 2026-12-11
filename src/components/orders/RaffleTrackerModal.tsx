import { CheckCircle2, Clock, ExternalLink, Inbox, RefreshCw, Search, Sparkles, Square, Trash2, Trophy, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { OrderProgress, RaffleKind, RaffleRecord } from '../../types/orders';
import { AccessibleDialog } from '../common/AccessibleDialog';

const fullDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

const KIND_META: Record<RaffleKind, { label: string; badgeClass: string }> = {
  won: {
    label: 'Won',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70'
  },
  selected: {
    label: 'Selected',
    badgeClass: 'bg-violet-100 text-violet-800 dark:bg-violet-950/70 dark:text-violet-300 border border-violet-200 dark:border-violet-800/70'
  },
  invited: {
    label: 'Invited',
    badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70'
  }
};

type FilterKind = '24h' | 'all' | RaffleKind | 'unclaimed';
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

export function RaffleTrackerModal({
  raffles,
  initialSelectedId,
  lastScan,
  scanProgress,
  onStartScan,
  onCancelScan,
  onToggleClaimed,
  onDismiss,
  onOpenInbox,
  onClose
}: {
  raffles: RaffleRecord[];
  initialSelectedId?: string;
  lastScan?: string;
  scanProgress?: OrderProgress | null;
  onStartScan: (days: 7 | 30 | 90 | 365) => void;
  onCancelScan: () => void;
  onToggleClaimed: (id: string, claimed: boolean) => Promise<void>;
  onDismiss: (ids: string[]) => Promise<void>;
  onOpenInbox?: (raffle: RaffleRecord) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<FilterKind>(initialSelectedId ? 'all' : '24h');
  const [query, setQuery] = useState('');
  const [scanDays, setScanDays] = useState<7 | 30 | 90 | 365>(30);
  const [selectedId, setSelectedId] = useState<string>(initialSelectedId || raffles[0]?.id || '');
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');

  const cutoff24h = Date.now() - WINDOW_24H_MS;
  const counts = useMemo(() => {
    let recent = 0, won = 0, selected = 0, invited = 0, unclaimed = 0;
    for (const r of raffles) {
      const ts = r.receivedAt ? Date.parse(r.receivedAt) : NaN;
      if (Number.isFinite(ts) && ts >= cutoff24h) recent++;
      if (r.kind === 'won') won++;
      else if (r.kind === 'selected') selected++;
      else invited++;
      if (!r.claimed) unclaimed++;
    }
    return { recent, all: raffles.length, won, selected, invited, unclaimed };
  }, [raffles, cutoff24h]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return raffles.filter(item => {
      if (filter === '24h') {
        const ts = item.receivedAt ? Date.parse(item.receivedAt) : NaN;
        if (!Number.isFinite(ts) || ts < cutoff24h) return false;
      }
      if (filter === 'unclaimed' && item.claimed) return false;
      if (filter !== 'all' && filter !== '24h' && filter !== 'unclaimed' && item.kind !== filter) return false;
      if (!q) return true;
      return [
        item.retailer,
        item.product,
        item.subject,
        item.originalRecipient,
        item.accountEmail,
        item.from,
        item.matchedPhrase,
        item.snippet
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [raffles, filter, query, cutoff24h]);

  useEffect(() => {
    if (initialSelectedId && raffles.some(r => r.id === initialSelectedId)) {
      setSelectedId(initialSelectedId);
    }
  }, [initialSelectedId, raffles]);

  const active = useMemo(() => {
    return filtered.find(r => r.id === selectedId) ?? filtered[0] ?? null;
  }, [filtered, selectedId]);

  const scanning = !!scanProgress?.running;

  async function handleClaimToggle(item: RaffleRecord) {
    setActionError('');
    setBusyId(item.id);
    try {
      await onToggleClaimed(item.id, !item.claimed);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update raffle status.');
    } finally {
      setBusyId('');
    }
  }

  async function handleDismissItem(item: RaffleRecord) {
    setActionError('');
    setBusyId(item.id);
    try {
      await onDismiss([item.id]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not dismiss raffle.');
    } finally {
      setBusyId('');
    }
  }

  async function handleOpenClaimLink(url: string) {
    setActionError('');
    const open = window.desktopApp?.outlook?.openExternalUrl;
    if (!open) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    const res = await open({ url });
    if (res?.error) setActionError(res.error);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <AccessibleDialog
        label="Raffle Tracker"
        onClose={onClose}
        className="flex flex-col w-full max-w-5xl h-[min(760px,calc(100vh-32px))] rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#14182a] text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300 flex-none">
              <Trophy size={19} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight">Raffle Tracker</h2>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300">
                  {raffles.length} found
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Scans connected emails for wins, selections, and purchase invitations
                {lastScan && Number.isFinite(Date.parse(lastScan)) ? ` · Last scan ${fullDate.format(new Date(lastScan))}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Raffle scan lookback period"
              className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200"
              value={scanDays}
              disabled={scanning}
              onChange={e => setScanDays(Number(e.target.value) as 7 | 30 | 90 | 365)}
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
              <option value={365}>Last 365 days</option>
            </select>

            {scanning ? (
              <button
                type="button"
                onClick={onCancelScan}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-semibold hover:bg-rose-100 dark:hover:bg-rose-950/70 transition-colors"
              >
                <Square size={12} aria-hidden="true" />
                Stop Scan
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onStartScan(scanDays)}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-colors"
              >
                <RefreshCw size={13} aria-hidden="true" />
                Scan Connected Emails
              </button>
            )}

            <button
              type="button"
              aria-label="Close Raffle Tracker"
              onClick={onClose}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Live Scan Status / Errors */}
        {(scanning || (scanProgress?.errors?.length ?? 0) > 0 || actionError) && (
          <div className="px-5 py-2 border-b border-slate-200 dark:border-slate-800 bg-violet-50/70 dark:bg-violet-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
            {scanning ? (
              <span className="inline-flex items-center gap-2 text-violet-700 dark:text-violet-300 font-medium">
                <RefreshCw size={13} className="animate-spin" aria-hidden="true" />
                Scanning {scanProgress?.accountEmail || 'connected inboxes'}… ({scanProgress?.checked ?? 0} emails checked · {scanProgress?.matched ?? 0} matched)
              </span>
            ) : null}
            {actionError && <span role="alert" className="text-rose-600 dark:text-rose-400 font-medium">{actionError}</span>}
            {!scanning && scanProgress?.errors?.length ? (
              <span role="alert" className="text-amber-700 dark:text-amber-300">
                {scanProgress.errors[0].message}
                {scanProgress.errors.length > 1 ? ` (+${scanProgress.errors.length - 1} more)` : ''}
              </span>
            ) : null}
          </div>
        )}

        {/* Filters + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter raffle notifications">
            {(
              [
                ['24h', `Last 24h (${counts.recent})`],
                ['all', `All (${counts.all})`],
                ['won', `Won (${counts.won})`],
                ['selected', `Selected (${counts.selected})`],
                ['invited', `Invited (${counts.invited})`],
                ['unclaimed', `Unclaimed (${counts.unclaimed})`]
              ] as [FilterKind, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  filter === key
                    ? 'bg-violet-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-700/80'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="relative flex items-center min-w-[220px] flex-1 max-w-xs">
            <Search size={14} className="absolute left-2.5 text-slate-400 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filter retailer, drop, email..."
              className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
            />
          </label>
        </div>

        {/* Body Split */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
          {/* Left List */}
          <div className="overflow-y-auto p-3 space-y-1.5">
            {filtered.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500 dark:text-slate-400 space-y-2">
                <Sparkles size={26} className="text-violet-400/80" aria-hidden="true" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {raffles.length === 0 ? 'No raffle wins or invites detected yet' : 'No raffles match your filter'}
                </p>
                <p className="text-xs max-w-xs">
                  {raffles.length === 0
                    ? 'Click Scan Connected Emails above to check all connected inboxes for wins, selections, and purchase invitations.'
                    : 'Try switching tabs or clearing your search query.'}
                </p>
              </div>
            ) : (
              filtered.map(item => {
                const isSelected = active?.id === item.id;
                const meta = KIND_META[item.kind];
                const dt = item.receivedAt && Number.isFinite(Date.parse(item.receivedAt)) ? new Date(item.receivedAt) : null;
                const recipient = item.originalRecipient || item.accountEmail;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={`w-full text-left rounded-xl p-3 border transition-colors ${
                      isSelected
                        ? 'border-violet-500 bg-violet-50/70 dark:bg-violet-950/40 dark:border-violet-500/80'
                        : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/50 hover:border-violet-300 dark:hover:border-violet-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-md ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                        <strong className="text-xs font-semibold truncate">{item.retailer}</strong>
                        {item.claimed && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            Claimed
                          </span>
                        )}
                      </div>
                      {dt && <span className="text-[11px] text-slate-500 dark:text-slate-400 flex-none">{shortDate.format(dt)}</span>}
                    </div>
                    <p className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                      {item.product || item.subject}
                    </p>
                    <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="truncate">{recipient}</span>
                      {item.claimDeadline && (
                        <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 flex-none">
                          <Clock size={10} aria-hidden="true" />
                          {item.claimDeadline}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Right Detail Pane */}
          <div className="overflow-y-auto p-5 flex flex-col gap-4">
            {active ? (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-md ${KIND_META[active.kind].badgeClass}`}>
                      {KIND_META[active.kind].label}
                    </span>
                    <span className="text-sm font-semibold">{active.retailer}</span>
                    {active.claimed && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        Claimed
                      </span>
                    )}
                    {active.receivedAt && Number.isFinite(Date.parse(active.receivedAt)) && (
                      <span className="text-xs text-slate-500 dark:text-slate-400 ml-auto">
                        {fullDate.format(new Date(active.receivedAt))}
                      </span>
                    )}
                  </div>

                  <h3 className="text-base font-semibold leading-snug text-slate-900 dark:text-white">
                    {active.product || active.subject}
                  </h3>
                  {active.product && active.product !== active.subject && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">Subject: {active.subject}</p>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Matched signal</span>
                    <span className="font-medium text-violet-700 dark:text-violet-300">&ldquo;{active.matchedPhrase}&rdquo;</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Inbox / Recipient</span>
                    <span className="font-mono text-[11px] truncate">{active.originalRecipient || active.accountEmail}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">From</span>
                    <span className="font-mono text-[11px] truncate">{active.from}</span>
                  </div>
                  {active.claimDeadline && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">Claim window</span>
                      <span className="font-medium text-amber-700 dark:text-amber-300">{active.claimDeadline}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {active.claimUrl && (
                    <button
                      type="button"
                      onClick={() => void handleOpenClaimLink(active.claimUrl!)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-colors"
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                      Open Claim Link
                    </button>
                  )}
                  {onOpenInbox && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenInbox(active);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium transition-colors"
                    >
                      <Inbox size={13} aria-hidden="true" />
                      Open Inbox
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === active.id}
                    onClick={() => void handleClaimToggle(active)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium transition-colors disabled:opacity-50"
                  >
                    <CheckCircle2 size={13} aria-hidden="true" />
                    {active.claimed ? 'Mark Unclaimed' : 'Mark Claimed'}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === active.id}
                    onClick={() => void handleDismissItem(active)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rose-200 dark:border-rose-900/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium ml-auto transition-colors disabled:opacity-50"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    Dismiss
                  </button>
                </div>

                <div className="flex-1 min-h-[160px] flex flex-col">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                    Email Preview
                  </span>
                  <pre className="flex-1 whitespace-pre-wrap break-words rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300 font-sans overflow-y-auto max-h-[280px]">
                    {active.text || active.snippet || 'No message preview available.'}
                  </pre>
                </div>
              </>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                Select a raffle notification to view its details.
              </div>
            )}
          </div>
        </div>
      </AccessibleDialog>
    </div>
  );
}
