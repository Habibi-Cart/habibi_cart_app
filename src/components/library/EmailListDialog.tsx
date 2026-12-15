import { useRef, useState } from 'react';
import { Copy, Download, Eye, EyeOff, Search, Trash2, Upload, X } from 'lucide-react';
import type { SavedList } from '../../types';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { emailListErrors, formatAccount, parseAccounts, type EmailAccount } from '../../utils/quickGeneration';
import { emailFileText, listAccounts } from '../../utils/savedLibrary';
import { saveExportFile } from '../../utils/profileExport';
import { useDialogAccessibility } from '../profiles/useDialogAccessibility';

const tool = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40';

/** Every email in a saved list, passwords hidden until shown. Actions apply to the ticked emails, or else to the ones shown. */
export function EmailListDialog({ list, onClose }: { list: SavedList; onClose: () => void }) {
  const { updateSavedList, showToast } = useProfileStore(useShallow(s => ({
    updateSavedList: s.updateSavedList,
    showToast: s.showToast
  })));
  const dialog = useDialogAccessibility(onClose);
  const input = useRef<HTMLInputElement>(null);
  const accounts = listAccounts(list);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const key = (a: EmailAccount) => a.email.toLowerCase();
  const q = query.trim().toLowerCase();
  const shown = accounts.filter(a => !q || a.email.toLowerCase().includes(q));
  const allShown = shown.length > 0 && shown.every(a => selected.has(key(a)));
  // Ticked emails, or else the ones shown by the search, or else all of them.
  const target = selected.size ? accounts.filter(a => selected.has(key(a))) : shown;
  const scope = selected.size ? `${selected.size} selected` : q ? `${shown.length} shown` : 'all';
  const withPassword = accounts.filter(a => a.password).length;

  const copy = async (text: string, message: string) => {
    try { await navigator.clipboard.writeText(text); showToast(message); } catch { showToast('Could not copy to clipboard.'); }
  };
  const toggle = (set: Set<string>, id: string) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; };
  const toggleShown = () => setSelected(previous => { const next = new Set(previous); for (const a of shown) { if (allShown) next.delete(key(a)); else next.add(key(a)); } return next; });
  const save = (next: EmailAccount[]) => updateSavedList(list.id, { items: next.map(formatAccount) });

  const importFile = async (file?: File) => {
    if (!file) return;
    try {
      const incoming = parseAccounts(emailFileText(await file.text()));
      const errors = emailListErrors(incoming.map(a => a.email)).filter(e => !/duplicate/.test(e));
      // New, valid emails only; ones already in the list keep their saved password.
      const known = new Set(accounts.map(key));
      const added: EmailAccount[] = [];
      for (const a of incoming) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email) || known.has(key(a))) continue;
        known.add(key(a)); added.push(a);
      }
      save([...accounts, ...added]);
      setImportErrors(errors);
      showToast(`Added ${added.length} email${added.length === 1 ? '' : 's'} to "${list.name}"${incoming.length - added.length ? `; ${incoming.length - added.length} were already in the list or invalid` : ''}.`);
    } catch (e) { setImportErrors([e instanceof Error ? e.message : 'The file could not be read.']); }
    finally { if (input.current) input.current.value = ''; }
  };
  const removeSelected = () => {
    if (!selected.size || !window.confirm(`Remove ${selected.size} email${selected.size === 1 ? '' : 's'} from "${list.name}"?`)) return;
    save(accounts.filter(a => !selected.has(key(a))));
    setSelected(new Set());
  };

  return <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="email-list-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
    <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-slate-800">
        <div>
          <h2 id="email-list-title" tabIndex={-1} data-dialog-focus className="text-base font-bold outline-none">{list.name}</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{accounts.length} email{accounts.length === 1 ? '' : 's'} · {withPassword} with an account password</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-xl border border-slate-200 p-2 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
      </header>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-6 py-3 dark:border-slate-800">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input aria-label="Search emails" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search emails" className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900" />
        </div>
        <button type="button" className={tool} disabled={!target.length} onClick={() => copy(target.map(a => a.email).join('\n'), `Copied ${target.length} email${target.length === 1 ? '' : 's'}.`)}><Copy className="h-3 w-3" />Copy emails ({scope})</button>
        <button type="button" className={tool} disabled={!target.length} onClick={() => copy(target.map(formatAccount).join('\n'), `Copied ${target.length} email:password line${target.length === 1 ? '' : 's'}.`)}><Copy className="h-3 w-3" />Copy email:password ({scope})</button>
        <button type="button" className={tool} disabled={!target.length} onClick={() => { const fname = `${list.name.replace(/[^\w -]+/g, '').trim() || 'emails'}.txt`; void saveExportFile(target.map(formatAccount).join('\r\n') + '\r\n', fname, 'text/plain', 'Export saved emails').then(res => { if (!res.canceled) showToast(`Exported ${target.length} email${target.length === 1 ? '' : 's'} to ${res.filename || fname}.`); }).catch(err => showToast(err instanceof Error ? err.message : 'Export failed.')); }}><Download className="h-3 w-3" />Export ({scope})</button>
        <button type="button" className={tool} onClick={() => input.current?.click()}><Upload className="h-3 w-3" />Import</button>
        <input ref={input} type="file" aria-label="Import emails into this list" accept=".txt,.csv,text/plain,text/csv" className="sr-only" onChange={e => void importFile(e.target.files?.[0])} />
        <button type="button" className={tool} disabled={!selected.size} onClick={removeSelected}><Trash2 className="h-3 w-3" />Remove selected</button>
      </div>
      {importErrors.length > 0 && <div role="alert" className="mx-6 mt-3 space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">{importErrors.slice(0, 5).map(e => <p key={e}>Skipped {e.charAt(0).toLowerCase() + e.slice(1)}</p>)}{importErrors.length > 5 && <p>…and {importErrors.length - 5} more.</p>}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
        <table className="w-full table-fixed text-left text-xs">
          <colgroup><col className="w-8" /><col /><col className="w-56" /></colgroup>
          <thead className="sticky top-0 bg-white text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <th className="py-2"><input type="checkbox" aria-label="Select all shown emails" checked={allShown} onChange={toggleShown} /></th>
              <th className="py-2">Email</th>
              <th className="py-2"><span className="inline-flex items-center gap-2">Password<button type="button" onClick={() => { setShowAll(v => !v); setRevealed(new Set()); }} className="inline-flex items-center gap-1 normal-case tracking-normal text-indigo-600 hover:underline dark:text-indigo-400">{showAll ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}{showAll ? 'Hide all' : 'Show all'}</button></span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {shown.map(a => {
              const visible = showAll || revealed.has(key(a));
              return <tr key={key(a)} className={selected.has(key(a)) ? 'bg-indigo-50/60 dark:bg-indigo-950/30' : ''}>
                <td className="py-1.5"><input type="checkbox" aria-label={`Select ${a.email}`} checked={selected.has(key(a))} onChange={() => setSelected(previous => toggle(previous, key(a)))} /></td>
                <td className="truncate py-1.5 font-mono text-slate-800 dark:text-slate-100" title={a.email}>{a.email}</td>
                <td className="py-1.5">{a.password
                  ? <span className="inline-flex max-w-full items-center gap-1.5"><span className="truncate font-mono text-slate-700 dark:text-slate-300">{visible ? a.password : '••••••••'}</span>{!showAll && <button type="button" aria-label={`${visible ? 'Hide' : 'Show'} password for ${a.email}`} onClick={() => setRevealed(previous => toggle(previous, key(a)))} className="shrink-0 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">{visible ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}</button>}</span>
                  : <span className="text-slate-400">—</span>}</td>
              </tr>;
            })}
          </tbody>
        </table>
        {!shown.length && <p className="p-6 text-center text-xs text-slate-400">No emails match.</p>}
      </div>
    </div>
  </div>;
}
