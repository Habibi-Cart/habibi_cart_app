import React, { useMemo, useRef, useState } from 'react';
import { Upload, Download, Copy, Check, CheckCircle2, AlertTriangle, FolderPlus, Search, FileUp, ChevronRight, X } from 'lucide-react';
import type { Profile, Template } from '../../types';
import { completionReasons } from '../../utils/profileWorkflow';
import { PROFILE_SEARCH_FIELDS, profileMatchesSearch, type ProfileSearchField } from '../../utils/profileSearch';
import { isIncompleteProfile, profileNeedsAddressReview } from '../../utils/profileReadiness';
import { exportWarningsPrompt, reviewExport, verifyExport } from '../../utils/transferReview';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { parseCsvFile, DEFAULT_TEMPLATE } from '../../utils/csvHandler';
import { exportProfilesWithCards, importProfileRows, referenceOnlyCards, referenceOnlyWarning } from '../../utils/cardCsv';
import { exportProfiles as serializeProfiles, exportExtension, exportMimeType, saveExportFile } from '../../utils/profileExport';
import { IMPORT_FIELDS, describeImportMapping, importCoverage, parseProfileFile, resolveImportMapping, templateFromImport, type ImportMapping, type ParsedProfileFile } from '../../utils/profileImport';
import { PRESET_COLORS } from '../groups/groupActions';
import { BotBadge, BotPicker, OTHER_BOT } from './BotPicker';

const card = 'rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900';
const field = 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/30 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
const segment = (active: boolean) => `rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${active ? 'bg-white text-indigo-600 shadow-2xs dark:bg-slate-900 dark:text-indigo-400' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'}`;
const modeButton = (active: boolean) => `inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold transition-colors ${active ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-900 dark:hover:text-slate-100'}`;
const NEW_GROUP = '__new__';

function Step({ n, title, done, children, aside }: { n: number; title: string; done?: boolean; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className={card}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${done ? 'bg-emerald-500 text-white' : 'bg-indigo-600 text-white'}`}>{done ? <Check className="h-3 w-3" /> : n}</span>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const ImportExportView: React.FC = () => {
  const [tab, setTab] = useState<'import' | 'export'>('import');
  return (
    <div className="flex-1 space-y-5 overflow-y-auto bg-slate-50/60 p-6 dark:bg-slate-800/60">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Import & Export</h1>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Bring profiles in from any bot, or send them out in your bot's exact format.</p>
      </div>
      {/* The main choice on this page, so it sits large and centered where it can't be missed. */}
      <div className="flex justify-center">
        <div className="flex w-full max-w-md gap-1 rounded-2xl border border-slate-200 bg-slate-100/80 p-1.5 shadow-2xs dark:border-slate-800 dark:bg-slate-800/80">
          <button type="button" aria-pressed={tab === 'import'} onClick={() => setTab('import')} className={modeButton(tab === 'import')}><Upload className="h-4 w-4" />Import</button>
          <button type="button" aria-pressed={tab === 'export'} onClick={() => setTab('export')} className={modeButton(tab === 'export')}><Download className="h-4 w-4" />Export</button>
        </div>
      </div>
      {tab === 'import' ? <ImportFlow /> : <ExportFlow />}
    </div>
  );
};

interface PendingImport { profiles: Profile[]; file: ParsedProfileFile; fileName: string; mapping: ImportMapping }

function ImportFlow() {
  const { groups, templates, filterGroupId, bulkAddProfiles, addGroup, addTemplate, showToast, setActiveTab, setFilterGroupId } = useProfileStore(useShallow(s => ({
    groups: s.groups,
    templates: s.templates,
    filterGroupId: s.filterGroupId,
    bulkAddProfiles: s.bulkAddProfiles,
    addGroup: s.addGroup,
    addTemplate: s.addTemplate,
    showToast: s.showToast,
    setActiveTab: s.setActiveTab,
    setFilterGroupId: s.setFilterGroupId
  })));
  const [botId, setBotId] = useState('');
  const [groupId, setGroupId] = useState(groups.some(g => g.id === filterGroupId) ? filterGroupId : groups[0]?.id || '');
  const [newGroupName, setNewGroupName] = useState('');
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [saveTemplate, setSaveTemplate] = useState(true);
  const [templateName, setTemplateName] = useState('');
  const [dragging, setDragging] = useState(false);
  const [done, setDone] = useState<{ count: number; groupId: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const bot = templates.find(t => t.id === botId);
  const other = botId === OTHER_BOT;
  const creatingGroup = groupId === NEW_GROUP;
  const groupReady = creatingGroup ? !!newGroupName.trim() && !groups.some(g => g.name.trim().toLowerCase() === newGroupName.trim().toLowerCase()) : groups.some(g => g.id === groupId);
  const accept = other ? '.csv,.json,.txt,.tsv' : bot?.format === 'json' ? '.json' : '.csv,.tsv,.txt';
  const canUpload = !!botId && groupReady;

  const build = async (file: ParsedProfileFile, fileName: string, mapping: ImportMapping) => {
    const created = await importProfileRows(file.rows, 'pending', undefined, mapping);
    const now = new Date().toISOString();
    setPending({
      file, fileName, mapping,
      profiles: created.map((p, index) => {
        const profile: Profile = { ...p, id: `import-review-${crypto.randomUUID()}-${index}`, createdAt: now, updatedAt: now };
        const reasons = completionReasons(profile);
        return { ...profile, lockedFields: ['name', 'email', 'phone', 'address'], uniqueFields: [], status: reasons.length ? 'incomplete' : 'complete', incompleteReasons: reasons };
      })
    });
  };
  const readFile = async (selected: File | undefined) => {
    if (!selected || busy || !canUpload) return;
    setBusy(true); setError(''); setDone(null);
    try {
      const file = parseProfileFile(await selected.text(), parseCsvFile);
      if (!file.rows.length) throw new Error('This file has no profiles in it.');
      if (bot && (bot.format || 'csv') !== file.format) throw new Error(`${bot.name} files are ${(bot.format || 'csv').toUpperCase()}, but this file is ${file.format.toUpperCase()}. Pick the right bot or use Other bot.`);
      const mapping = resolveImportMapping(file.headers, templates, bot?.id, file.format);
      setTemplateName(selected.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim());
      setSaveTemplate(other);
      await build(file, selected.name, mapping);
      setPage(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be read.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remap = async (header: string, expression: string) => {
    if (!pending || busy) return;
    setBusy(true); setError('');
    try { await build(pending.file, pending.fileName, { ...pending.mapping, fields: { ...pending.mapping.fields, [header]: expression } }); }
    catch (e) { setError(e instanceof Error ? e.message : 'The column could not be mapped.'); }
    finally { setBusy(false); }
  };
  const confirm = () => {
    if (!pending || !groupReady) return;
    const target = creatingGroup ? addGroup(newGroupName.trim(), PRESET_COLORS[groups.length % PRESET_COLORS.length]).id : groupId;
    // Profile names must stay unique in the group; a clash gets a number, like "Drop1 2".
    const used = new Set(useProfileStore.getState().profiles.filter(p => p.groupId === target).map(p => p.profileName.trim().toLowerCase()));
    let renamed = 0;
    const failure = bulkAddProfiles(pending.profiles.map(p => {
      let name = p.profileName.trim(), n = 1;
      while (used.has(name.toLowerCase())) name = `${p.profileName.trim()} ${++n}`;
      used.add(name.toLowerCase());
      if (n > 1) renamed++;
      return { ...p, profileName: name, groupId: target };
    }));
    if (failure) { setError(failure); return; }
    if (renamed) setTimeout(() => showToast(`${renamed} profile name${renamed === 1 ? ' was' : 's were'} already in the group and got a number added.`), 2900);
    if (other && saveTemplate && templateName.trim()) {
      addTemplate(templateFromImport(templateName, pending.file, pending.mapping));
      showToast(`Imported ${pending.profiles.length} profiles and saved "${templateName.trim()}" as a bot template.`);
    } else showToast(`Imported ${pending.profiles.length} profiles.`);
    setDone({ count: pending.profiles.length, groupId: target });
    setPending(null);
    if (creatingGroup) { setGroupId(target); setNewGroupName(''); }
  };

  const columns = pending ? describeImportMapping(pending.mapping) : null;
  const coverage = pending ? importCoverage(pending.mapping) : null;
  const ready = pending ? pending.profiles.filter(p => p.status !== 'incomplete').length : 0;
  const templateNameTaken = templates.some(t => t.name.trim().toLowerCase() === templateName.trim().toLowerCase());
  const visible = pending ? pending.profiles.slice(page * 20, (page + 1) * 20) : [];

  return (
    <div className="space-y-4">
      <Step n={1} title="Which bot is this file from?" done={!!botId}>
        <BotPicker label="Import from bot" templates={templates} value={botId} onChange={id => { setBotId(id); setPending(null); setError(''); }} allowOther />
        {other && <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">Columns are matched by name (for example "Ship First Name" or shipping.firstName). You can fix any column before importing and save the layout for next time.</p>}
      </Step>

      <Step n={2} title="Add the profiles to" done={groupReady}>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Destination group" value={groupId} onChange={e => setGroupId(e.target.value)} className={`${field} min-w-[200px] py-2`}>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            <option value={NEW_GROUP}>+ New group…</option>
          </select>
          {creatingGroup && (
            <span className="relative">
              <FolderPlus className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input aria-label="New group name" autoFocus value={newGroupName} onChange={e => setNewGroupName(e.target.value)} placeholder="New group name" className={`${field} py-2 pl-8`} />
            </span>
          )}
          {creatingGroup && groups.some(g => g.name.trim().toLowerCase() === newGroupName.trim().toLowerCase()) && <span className="text-[11px] text-red-600 dark:text-red-400">A group with this name already exists.</span>}
          {creatingGroup && <span className="text-[11px] text-slate-500 dark:text-slate-400">Created when you import.</span>}
        </div>
      </Step>

      <Step n={3} title="Upload the file" done={!!pending}>
        <label
          onDragOver={e => { e.preventDefault(); if (canUpload) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer.files[0]); }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors ${!canUpload ? 'cursor-not-allowed border-slate-200 opacity-50 dark:border-slate-700' : dragging ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-300 hover:border-indigo-400 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/50'}`}
        >
          <FileUp className="h-6 w-6 text-indigo-500" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{busy ? 'Reading…' : canUpload ? `Drop your ${bot ? `${bot.name} ${(bot.format || 'csv').toUpperCase()}` : 'CSV or JSON'} file here, or click to choose` : 'Pick a bot and a group first'}</span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">Full card numbers and CVVs are encrypted on this computer as they're read.</span>
          <input ref={input} type="file" aria-label="Import profiles file" accept={accept} disabled={!canUpload || busy} className="sr-only" onChange={e => void readFile(e.target.files?.[0])} />
        </label>
        {error && <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />{error}</p>}
        {done && !pending && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4" />Imported {done.count} profiles.
            <button type="button" onClick={() => { setFilterGroupId(done.groupId); setActiveTab('profiles'); }} className="inline-flex items-center gap-0.5 font-semibold hover:underline">Open group <ChevronRight className="h-3 w-3" /></button>
          </div>
        )}
      </Step>

      {pending && columns && coverage && (
        <section role="dialog" aria-label="Review import" className={`${card} space-y-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <BotBadge name={pending.mapping.template?.name || 'Other'} />
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Review {pending.profiles.length} profiles</h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{pending.fileName} · read as {pending.mapping.template?.name || 'Other bot'} · <span className="text-emerald-600 dark:text-emerald-400">{ready} ready</span>{pending.profiles.length - ready ? <> · <span className="text-amber-600 dark:text-amber-400">{pending.profiles.length - ready} incomplete</span></> : null}</p>
              </div>
            </div>
            <button type="button" aria-label="Discard this file" onClick={() => setPending(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button>
          </div>

          {(coverage.missingRequired.length > 0 || coverage.missingRecommended.length > 0) && (
            <div className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${coverage.missingRequired.length ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'}`}>
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>
                {coverage.missingRequired.length > 0 && <>No column fills <strong>{coverage.missingRequired.join(', ')}</strong>, so those profiles will be Incomplete. Map the right column below. </>}
                {coverage.missingRecommended.length > 0 && <>Not in this file: {coverage.missingRecommended.join(', ')} (optional).</>}
              </span>
            </div>
          )}

          <details className="rounded-xl border border-slate-200 dark:border-slate-800" open={other || columns.ignored.length > 0 || coverage.missingRequired.length > 0}>
            <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-slate-700 dark:text-slate-300">
              Columns: {columns.mapped.length} of {pending.file.headers.length} used{columns.ignored.length > 0 && <span className="text-amber-700 dark:text-amber-400"> · {columns.ignored.length} ignored</span>}
            </summary>
            <div className="grid max-h-64 grid-cols-1 gap-x-4 gap-y-1 overflow-y-auto border-t border-slate-100 p-3 dark:border-slate-800 lg:grid-cols-2">
              {[...columns.ignored, ...columns.mapped.map(([h]) => h)].map(header => {
                const expression = pending.mapping.fields[header];
                const custom = expression && !IMPORT_FIELDS.some(f => f.key === expression);
                return (
                  <label key={header} className="flex items-center gap-2 text-[11px]">
                    <span className={`w-40 shrink-0 truncate font-mono ${expression ? 'text-slate-700 dark:text-slate-300' : 'text-amber-700 dark:text-amber-400'}`} title={header}>{header}</span>
                    <span className="text-slate-400">→</span>
                    <select aria-label={`Field for column ${header}`} value={expression} disabled={busy} onChange={e => void remap(header, e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900">
                      <option value="">Ignore column</option>
                      {custom && <option value={expression}>{pending.mapping.template?.name} format</option>}
                      {IMPORT_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                    </select>
                  </label>
                );
              })}
            </div>
          </details>

          <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-400">
                <tr><th className="p-2">Profile</th><th className="p-2">Name</th><th className="p-2">Email / Phone</th><th className="p-2">Shipping</th><th className="p-2">Billing</th><th className="p-2">Card</th><th className="p-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map(p => (
                  <tr key={p.id} className="align-top">
                    <td className="p-2 font-mono font-medium text-slate-800 dark:text-slate-100">{p.profileName}</td>
                    <td className="p-2 text-slate-700 dark:text-slate-300">{p.shippingName || <span className="text-slate-400">—</span>}</td>
                    <td className="p-2"><span className="block font-mono text-indigo-700 dark:text-indigo-400">{p.email || '—'}</span><span className="block text-slate-500 dark:text-slate-400">{p.shippingPhone}</span></td>
                    <td className="p-2 text-slate-600 dark:text-slate-300"><span className="block">{[p.shippingAddress1, p.shippingAddress2].filter(Boolean).join(', ') || '—'}</span><span className="block text-slate-500 dark:text-slate-400">{[p.shippingCity, p.shippingState, p.shippingZip].filter(Boolean).join(' ')} {p.shippingCountry}</span></td>
                    <td className="p-2 text-slate-600 dark:text-slate-300">{p.billingSameAsShipping ? <span className="text-slate-400">Same as shipping</span> : <><span className="block">{p.billingName}</span><span className="block text-slate-500 dark:text-slate-400">{[p.billingAddress1, p.billingCity, p.billingState, p.billingZip].filter(Boolean).join(', ')}</span></>}</td>
                    <td className="p-2 font-mono text-slate-600 dark:text-slate-300">{p.cardNumberLast4 ? `${p.cardType || 'Card'} ••${p.cardNumberLast4}${p.expirationMonth ? ` · ${p.expirationMonth}/${(p.expirationYear || '').slice(-2)}` : ''}` : <span className="text-slate-400">—</span>}</td>
                    <td className="p-2">{p.incompleteReasons?.length ? <span className="text-amber-700 dark:text-amber-400">{p.incompleteReasons.join('; ')}</span> : <span className="text-emerald-600 dark:text-emerald-400">✓ Ready</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {other && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 text-xs dark:border-indigo-900 dark:bg-indigo-950/30">
              <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={saveTemplate} onChange={e => setSaveTemplate(e.target.checked)} />Save as a bot template for next time</label>
              {saveTemplate && <input aria-label="Bot template name" value={templateName} onChange={e => setTemplateName(e.target.value)} placeholder="Bot name, e.g. Wrath" className={`${field} min-w-[180px]`} />}
              {saveTemplate && templateNameTaken && <span className="text-[11px] text-amber-700 dark:text-amber-400">A template with this name exists; this saves another.</span>}
              <span className="text-[11px] text-slate-500 dark:text-slate-400">It appears in the bot list for import, export and blank downloads.</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
            <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              {pending.profiles.length > 20 && <>
                <button type="button" disabled={!page} onClick={() => setPage(n => n - 1)} className={`${field} disabled:opacity-40`}>Previous</button>
                Page {page + 1} of {Math.ceil(pending.profiles.length / 20)}
                <button type="button" disabled={(page + 1) * 20 >= pending.profiles.length} onClick={() => setPage(n => n + 1)} className={`${field} disabled:opacity-40`}>Next</button>
              </>}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPending(null)} className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">Cancel</button>
              <button type="button" disabled={busy || !groupReady || (other && saveTemplate && !templateName.trim())} onClick={confirm} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40">
                <Upload className="h-3.5 w-3.5" />Import {pending.profiles.length} profiles into {creatingGroup ? newGroupName.trim() || 'new group' : groups.find(g => g.id === groupId)?.name}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

function ExportFlow() {
  const { profiles, groups, cards, templates, activeTemplateId, setActiveTemplateId, filterGroupId, selectedProfileIds, showToast } = useProfileStore(useShallow(s => ({
    profiles: s.profiles,
    groups: s.groups,
    cards: s.cards,
    templates: s.templates,
    activeTemplateId: s.activeTemplateId,
    setActiveTemplateId: s.setActiveTemplateId,
    filterGroupId: s.filterGroupId,
    selectedProfileIds: s.selectedProfileIds,
    showToast: s.showToast
  })));
  const [botId, setBotId] = useState(templates.some(t => t.id === activeTemplateId) ? activeTemplateId : DEFAULT_TEMPLATE.id);
  const [scopeGroup, setScopeGroup] = useState(groups.some(g => g.id === filterGroupId) ? filterGroupId : 'all');
  const [choose, setChoose] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(selectedProfileIds));
  const [query, setQuery] = useState('');
  const [searchField, setSearchField] = useState<ProfileSearchField>('all');
  const [includeIncomplete, setIncludeIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const template: Template = templates.find(t => t.id === botId) || DEFAULT_TEMPLATE;
  const inScope = useMemo(() => profiles.filter(p => scopeGroup === 'all' || p.groupId === scopeGroup), [profiles, scopeGroup]);
  const shown = inScope.filter(p => profileMatchesSearch(p, query, searchField));
  const chosen = choose ? inScope.filter(p => picked.has(p.id)) : inScope;
  const review = reviewExport(chosen, includeIncomplete, cards);
  const excluded = review.omitted.filter(({ profile }) => !review.profiles.some(ready => ready.id === profile.id));
  const preview = useMemo(() => { try { return serializeProfiles(review.profiles.slice(0, 3), template, undefined, groups); } catch (e) { return `// ${(e as Error).message}`; } }, [review.profiles, template, groups]);
  const groupName = (id: string) => groups.find(g => g.id === id)?.name || '';
  const allShown = shown.length > 0 && shown.every(p => picked.has(p.id));

  const pickBot = (id: string) => { setBotId(id); setActiveTemplateId(id); };
  const run = async (copy: boolean) => {
    if (busy || !review.profiles.length) return;
    // Cards saved only by their last 4 digits export as ****1234, after asking.
    const references = referenceOnlyCards(review.profiles, template, cards);
    if (references.length && !window.confirm(referenceOnlyWarning(references))) return;
    if (review.warnings.length && !window.confirm(exportWarningsPrompt(review.warnings))) return;
    setBusy(true); setError('');
    try {
      const output = await exportProfilesWithCards(review.profiles, template, cards, undefined, groups, { allowCardReferences: true, readVault: () => useProfileStore.getState().cards });
      verifyExport(output, review.profiles, template);
      if (copy) {
        await navigator.clipboard.writeText(output);
        setCopied(true); setTimeout(() => setCopied(false), 2000);
        showToast(`Copied ${review.profiles.length} profiles in ${template.name} format.`);
      } else {
        const scopeName = scopeGroup === 'all' ? 'All' : groupName(scopeGroup).replace(/\s+/g, '_');
        const defaultFilename = `HabibiCart_${template.name.replace(/\s+/g, '')}_${scopeName}_${Date.now()}.${exportExtension(template)}`;
        const saved = await saveExportFile(output, defaultFilename, exportMimeType(template), `Export ${review.profiles.length} profiles (${template.name})`);
        if (saved.canceled) return;
        showToast(`Exported ${review.profiles.length} profile${review.profiles.length === 1 ? '' : 's'} for ${template.name} to ${saved.filename || defaultFilename}.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed. Try again.');
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Step n={1} title="Export to which bot?" done>
        <BotPicker label="Export to bot" templates={templates} value={botId} onChange={pickBot} />
      </Step>

      <Step n={2} title="Which profiles?" done={chosen.length > 0} aside={<span className="text-[11px] text-slate-500 dark:text-slate-400">{chosen.length} selected</span>}>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Export group" value={scopeGroup} onChange={e => { setScopeGroup(e.target.value); setQuery(''); }} className={`${field} min-w-[200px] py-2`}>
            <option value="all">All groups ({profiles.length})</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({profiles.filter(p => p.groupId === g.id).length})</option>)}
          </select>
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-slate-700 dark:bg-slate-800/80">
            <button type="button" aria-pressed={!choose} onClick={() => setChoose(false)} className={segment(!choose)}>All {inScope.length} profiles</button>
            <button type="button" aria-pressed={choose} onClick={() => setChoose(true)} className={segment(choose)}>Choose profiles</button>
          </div>
          <label className="ml-auto flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><input type="checkbox" checked={includeIncomplete} onChange={e => setIncludeIncomplete(e.target.checked)} />Include incomplete</label>
        </div>
        {choose && (
          <div className="mt-3 space-y-2">
            <div className="flex items-center gap-2">
              <select aria-label="Search export profiles by" className={field} value={searchField} onChange={event => setSearchField(event.target.value as ProfileSearchField)}>{PROFILE_SEARCH_FIELDS.map(field => <option key={field.value} value={field.value}>{field.label}</option>)}</select>
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input aria-label="Search profiles to export" value={query} onChange={e => setQuery(e.target.value)} placeholder={PROFILE_SEARCH_FIELDS.find(field => field.value === searchField)?.placeholder} className={`${field} w-full pl-8`} />
              </div>
              <button type="button" disabled={!shown.length} onClick={() => setPicked(prev => { const next = new Set(prev); for (const p of shown) { if (allShown) next.delete(p.id); else next.add(p.id); } return next; })} className="text-xs font-medium text-indigo-600 disabled:opacity-40 dark:text-indigo-400">{allShown ? 'Clear shown' : `Select shown (${shown.length})`}</button>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
              {shown.length ? shown.map(p => (
                <label key={p.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-1.5 text-xs last:border-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60">
                  <input type="checkbox" aria-label={`Export ${p.profileName}`} checked={picked.has(p.id)} onChange={() => setPicked(prev => { const next = new Set(prev); if (next.has(p.id)) next.delete(p.id); else next.add(p.id); return next; })} />
                  <span className="w-40 shrink-0 truncate font-medium">{p.profileName}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400">{p.shippingName} · {p.email}</span>
                  {scopeGroup === 'all' && <span className="shrink-0 text-[10px] text-slate-400">{groupName(p.groupId)}</span>}
                  {isIncompleteProfile(p) && <span className="shrink-0 text-[10px] text-amber-600 dark:text-amber-400">{profileNeedsAddressReview(p) ? 'Address review' : 'Incomplete'}</span>}
                </label>
              )) : <p className="p-4 text-center text-xs text-slate-400">No profiles match.</p>}
            </div>
          </div>
        )}
      </Step>

      <Step n={3} title="Download" done={false} aside={<BotBadge name={template.name} size="sm" />}>
        <p className="text-xs text-slate-600 dark:text-slate-300">
          <strong className="text-slate-900 dark:text-slate-100">{review.profiles.length}</strong> profile{review.profiles.length === 1 ? '' : 's'} ready for <strong className="text-slate-900 dark:text-slate-100">{template.name}</strong> ({(template.format || 'csv').toUpperCase()})
          {excluded.length > 0 && <span className="text-amber-600 dark:text-amber-400"> · {excluded.length} left out</span>}
          {review.warnings.length > 0 && <span className="text-amber-600 dark:text-amber-400"> · {review.warnings.length} expired card{review.warnings.length === 1 ? '' : 's'}</span>}
        </p>
        {review.warnings.length > 0 && (
          <details className="mt-2 text-[11px] text-amber-700 dark:text-amber-400">
            <summary className="cursor-pointer font-medium">Review {review.warnings.length} expired card warning{review.warnings.length === 1 ? '' : 's'}</summary>
            <ul className="mt-1 space-y-0.5 pl-4">
              {review.warnings.slice(0, 8).map(({ profile, reasons }) => <li key={profile.id}><strong>{profile.profileName}</strong>: {reasons.join('; ')} <button type="button" className="ml-2 font-semibold text-violet-700 underline dark:text-violet-300" onClick={() => useProfileStore.getState().openEditProfile(profile.id)}>Review profile</button></li>)}
              {review.warnings.length > 8 && <li>…and {review.warnings.length - 8} more with expired cards.</li>}
            </ul>
          </details>
        )}
        {excluded.length > 0 && (
          <details className="mt-2 text-[11px] text-amber-700 dark:text-amber-400">
            <summary className="cursor-pointer">Why were {excluded.length === 1 ? 'it' : 'they'} left out?</summary>
            <ul className="mt-1 space-y-0.5 pl-4">
              {excluded.slice(0, 8).map(({ profile, reasons }) => <li key={profile.id}><strong>{profile.profileName}</strong>: {reasons.join('; ') || profile.incompleteReasons?.join('; ') || 'marked Incomplete'} <button type="button" className="ml-2 font-semibold text-violet-700 underline dark:text-violet-300" onClick={() => useProfileStore.getState().openEditProfile(profile.id)}>Review profile</button></li>)}
              {excluded.length > 8 && <li>…and {excluded.length - 8} more. Fix them in the group's Incomplete tab.</li>}
            </ul>
          </details>
        )}
        <details className="mt-3 rounded-xl border border-slate-200 dark:border-slate-800">
          <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-slate-600 dark:text-slate-300">Preview the first {Math.min(3, review.profiles.length)} (card numbers hidden)</summary>
          <pre className="max-h-64 overflow-auto whitespace-pre border-t border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-200 dark:border-slate-800">{review.profiles.length ? preview : '// No ready profiles selected.'}</pre>
        </details>
        {error && <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />{error}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" disabled={busy || !review.profiles.length} onClick={() => void run(false)} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40">
            <Download className="h-3.5 w-3.5" />{busy ? 'Preparing…' : `Download ${(template.format || 'csv').toUpperCase()}`}
          </button>
          <button type="button" disabled={busy || !review.profiles.length} onClick={() => void run(true)} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy to clipboard'}
          </button>
        </div>
      </Step>
    </div>
  );
}
