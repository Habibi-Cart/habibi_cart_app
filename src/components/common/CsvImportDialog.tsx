import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileUp, X } from 'lucide-react';
import { downloadFile } from '../../utils/profileExport';
import { useDialogAccessibility } from '../profiles/useDialogAccessibility';

export interface CsvImportResult<T> { items: T[]; errors: string[]; notes?: string[] }

/**
 * Import dialog shared by Card Vault and Saved Library: download our blank template, then upload a
 * filled-in CSV. Every row is checked and listed before anything is saved.
 */
export function CsvImportDialog<T>({ title, intro, templateName, template, noun, read, describe, preview, onImport, onClose }: {
  title: string;
  intro: React.ReactNode;
  templateName: string;
  template: string;
  noun: [string, string];
  read: (text: string) => Promise<CsvImportResult<T>>;
  describe?: (item: T) => React.ReactNode;
  preview?: { content: React.ReactNode; count: number };
  onImport: (items: T[]) => void | Promise<string | void>;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const dialog = useDialogAccessibility(() => { if (!saving) onClose(); });
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<CsvImportResult<T> | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [dragging, setDragging] = useState(false);
  const count = (n: number) => `${n} ${n === 1 ? noun[0] : noun[1]}`;
  const importCount = result?.items.length ? preview?.count ?? result.items.length : 0;

  const readFile = async (file?: File) => {
    if (!file || busy || saving) return;
    setBusy(true); setSaveError(''); setFileName(file.name);
    try { setResult(await read(await file.text())); }
    catch (e) { setResult({ items: [], errors: [e instanceof Error ? e.message : 'The file could not be read.'] }); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  };

  const importItems = async () => {
    if (!result || !importCount || busy || saving) return;
    setSaving(true); setSaveError('');
    try {
      const message = await onImport(result.items);
      if (message) setSaveError(message);
      else onClose();
    } catch {
      setSaveError('Import could not be saved. Your existing library was preserved. Check storage access or free space, then retry.');
    } finally {
      setSaving(false);
    }
  };

  return <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="csv-import-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
    <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between border-b border-slate-100 px-6 py-4 dark:border-slate-800">
        <h2 id="csv-import-title" tabIndex={-1} data-dialog-focus className="text-base font-bold outline-none">{title}</h2>
        <button type="button" aria-label="Close" disabled={saving} onClick={onClose} className="rounded-xl border border-slate-200 p-2 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
      </header>
      <div className="min-h-0 space-y-5 overflow-y-auto p-6 text-xs">
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">1. Download the template</h3>
          <p className="leading-relaxed text-slate-600 dark:text-slate-300">{intro}</p>
          <button type="button" onClick={() => downloadFile(template, templateName, 'text/csv')} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"><Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />Download blank template</button>
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">2. Import your CSV</h3>
          <label
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer.files[0]); }}
            className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors ${dragging ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/50'}`}
          >
            <FileUp className="h-6 w-6 text-indigo-500" />
            <span className="font-semibold text-slate-800 dark:text-slate-100">{busy ? 'Reading…' : fileName ? `${fileName} · choose another file` : 'Drop your CSV here, or click to choose'}</span>
            <input ref={input} type="file" aria-label={`${title} file`} accept=".csv,text/csv" className="sr-only" disabled={busy || saving} onChange={e => void readFile(e.target.files?.[0])} />
          </label>
        </section>
        {result && <section className="space-y-2">
          {preview && result.items.length ? <fieldset disabled={busy || saving} className="min-w-0">{preview.content}</fieldset>
            : result.items.length > 0 && <>
              <p className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" />{count(result.items.length)} ready to import</p>
              <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-xl border border-slate-200 p-2 text-slate-600 dark:border-slate-700 dark:text-slate-300">{result.items.slice(0, 50).map((item, i) => <li key={i} className="truncate">{describe?.(item)}</li>)}{result.items.length > 50 && <li className="text-slate-400">…and {result.items.length - 50} more</li>}</ul>
            </>}
          {result.notes?.map(note => <p key={note} className="text-slate-500 dark:text-slate-400">{note}</p>)}
          {result.errors.length > 0 && <div role="alert" className="space-y-0.5 rounded-xl border border-red-200 bg-red-50 p-3 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-3.5 w-3.5" />{result.items.length ? `${result.errors.length} row${result.errors.length === 1 ? ' was' : 's were'} left out:` : 'Nothing could be imported:'}</p>
            {result.errors.slice(0, 8).map(message => <p key={message}>{message}</p>)}
            {result.errors.length > 8 && <p>…and {result.errors.length - 8} more.</p>}
          </div>}
        </section>}
      </div>
      <footer className="flex items-center justify-end gap-3 border-t border-slate-100 px-6 py-4 dark:border-slate-800">
        {saveError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{saveError}</p>}
        <button type="button" disabled={saving} onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800">Cancel</button>
        <button type="button" disabled={!importCount || busy || saving} onClick={() => void importItems()}
          className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">{saving ? 'Saving…' : `Import ${importCount ? count(importCount) : noun[1]}`}</button>
      </footer>
    </div>
  </div>;
}
