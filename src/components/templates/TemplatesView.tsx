import React, { useState } from 'react';
import { Download, Search, Trash2, Edit2, X, Check, ArrowRight } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { DEFAULT_TEMPLATE, isStandardTemplate } from '../../data/templates';
import { exportTemplateFile, saveExportFile } from '../../utils/profileExport';
import { IMPORT_FIELDS } from '../../utils/profileImport';
import type { Template } from '../../types';
import { BotBadge } from '../importExport/BotPicker';

/** Download blank files in any bot's format, and manage bots saved from imports. */
export const TemplatesView: React.FC = () => {
  const { templates, updateTemplate, deleteTemplate, showToast, setActiveTab } = useProfileStore(useShallow(s => ({
    templates: s.templates,
    updateTemplate: s.updateTemplate,
    deleteTemplate: s.deleteTemplate,
    showToast: s.showToast,
    setActiveTab: s.setActiveTab
  })));
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Template | null>(null);

  const download = async (template: Template) => {
    const file = exportTemplateFile(template);
    const saved = await saveExportFile(file.content, file.filename, file.mimeType, `Save blank ${template.name} template`);
    if (saved.canceled) return;
    showToast(`Saved blank ${template.name} template to ${saved.filename || file.filename}.`);
  };
  const matches = (t: Template) => !query.trim() || `${t.name} ${t.description}`.toLowerCase().includes(query.trim().toLowerCase());
  const bots = templates.filter(t => isStandardTemplate(t.id) && matches(t));
  const saved = templates.filter(t => !isStandardTemplate(t.id) && matches(t));

  const card = (t: Template) => (
    <div key={t.id} className={`flex flex-col justify-between gap-3 rounded-2xl border bg-white p-4 shadow-2xs dark:bg-slate-900 ${t.id === DEFAULT_TEMPLATE.id ? 'border-indigo-300 ring-2 ring-indigo-500/10 dark:border-indigo-800' : 'border-slate-200/80 dark:border-slate-800'}`}>
      <div className="flex items-start gap-3">
        <BotBadge name={t.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{t.name}</h3>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">{t.format || 'csv'}</span>
            {t.id === DEFAULT_TEMPLATE.id && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">Default</span>}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{t.description || `${t.name} profile layout.`}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => download(t)} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700">
          <Download className="h-3.5 w-3.5" />Download blank {(t.format || 'csv').toUpperCase()}
        </button>
        {!isStandardTemplate(t.id) && <>
          <button type="button" title={`Edit columns for ${t.name}`} aria-label={`Edit ${t.name}`} onClick={() => setEditing(structuredClone(t))} className="rounded-xl p-2 text-slate-500 hover:bg-indigo-50 hover:text-indigo-600 dark:text-slate-400 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"><Edit2 className="h-4 w-4" /></button>
          <button type="button" title="Delete saved bot" aria-label={`Delete ${t.name}`} onClick={() => { if (window.confirm(`Delete saved bot "${t.name}"?`)) deleteTemplate(t.id); }} className="rounded-xl p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"><Trash2 className="h-4 w-4" /></button>
        </>}
      </div>
    </div>
  );

  return (
    <div className="flex-1 space-y-6 overflow-y-auto bg-slate-50/60 p-6 dark:bg-slate-800/60">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Bot Templates</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Download a blank file in any bot's format. Raw CSV is the Habibi Cart format and the default everywhere.</p>
        </div>
        <button type="button" onClick={() => download(DEFAULT_TEMPLATE)} className="inline-flex items-center gap-1.5 self-start rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 sm:self-auto">
          <Download className="h-3.5 w-3.5" />Download Raw CSV Template
        </button>
      </div>

      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input type="text" aria-label="Search bots" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search bots (e.g. Valor, Stellar, Shikari)…" className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100" />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{bots.map(card)}</div>

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">Your saved bots</h2>
        {saved.length ? <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{saved.map(card)}</div> : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-slate-300 bg-white/60 p-4 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-400">
            <span>Using a bot that isn't listed? Import one of its files with <strong>Other bot</strong> and choose <strong>Save as a bot template</strong>.</span>
            <button type="button" onClick={() => setActiveTab('import-export')} className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Go to Import <ArrowRight className="h-3 w-3" /></button>
          </div>
        )}
      </section>

      {editing && (
        <div role="dialog" aria-modal="true" aria-label="Edit saved bot" onKeyDown={e => { if (e.key === 'Escape') setEditing(null); }} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 animate-in">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-800/50">
              <h3 className="text-sm font-semibold">Edit {editing.name}</h3>
              <button type="button" aria-label="Close" onClick={() => setEditing(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-700/60"><X className="h-4 w-4" /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <label className="block space-y-1 font-medium">Name
                <input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-normal dark:border-slate-700 dark:bg-slate-900" />
              </label>
              <div className="space-y-1">
                {editing.columns.map(column => (
                  <label key={column} className="flex items-center gap-2">
                    <span className="w-40 shrink-0 truncate font-mono text-[11px] text-slate-600 dark:text-slate-300" title={column}>{column}</span>
                    <select aria-label={`Field for ${column}`} value={editing.mappings[column] || ''} onChange={e => setEditing({ ...editing, mappings: { ...editing.mappings, [column]: e.target.value } })} className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-900">
                      <option value="">Not used</option>
                      {IMPORT_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                      {editing.mappings[column] && !IMPORT_FIELDS.some(f => f.key === editing.mappings[column]) && <option value={editing.mappings[column]}>{editing.mappings[column]}</option>}
                    </select>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50/50 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/50">
              <button type="button" onClick={() => setEditing(null)} className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-700/60">Cancel</button>
              <button type="button" disabled={!editing.name.trim()} onClick={() => { updateTemplate(editing.id, { name: editing.name.trim(), mappings: editing.mappings }); showToast(`Saved ${editing.name.trim()}.`); setEditing(null); }} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"><Check className="h-3.5 w-3.5" />Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
