import React, { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { fixDuplicateFields, DEFAULT_UNIQUE_FIELDS, DUPLICATE_LABELS, displayDuplicateValue, type DuplicateField } from '../../utils/profileWorkflow';
import { reviewGroupDuplicates, prepareDuplicateDeletion, confirmedDuplicateDeletion, type DuplicateDeletionReview } from '../../utils/duplicateReview';
import { workflowButton as button } from './GenerationPreviewModal';

const Pages: React.FC<{ page: number; total: number; size: number; change: (page: number) => void; label: string }> = ({ page, total, size, change, label }) => total > size ? <div className="flex gap-2"><button className={button} disabled={!page} onClick={() => change(page - 1)}>Previous {label}</button><span>Page {page + 1} of {Math.ceil(total / size)}</span><button className={button} disabled={(page + 1) * size >= total} onClick={() => change(page + 1)}>Next {label}</button></div> : null;

export const GroupDuplicatesModal: React.FC = () => {
  const groupId = useProfileStore(state => state.dupesGroupId);
  return groupId ? <DuplicateReviewForm key={groupId} /> : null;
};

const DuplicateReviewForm: React.FC = () => {
  const { dupesGroupId, setDupesGroupId, profiles, groups, moveToIncomplete, deleteMultipleProfiles, openEditProfile, pushHistory } = useProfileStore(useShallow(s => ({
    dupesGroupId: s.dupesGroupId,
    setDupesGroupId: s.setDupesGroupId,
    profiles: s.profiles,
    groups: s.groups,
    moveToIncomplete: s.moveToIncomplete,
    deleteMultipleProfiles: s.deleteMultipleProfiles,
    openEditProfile: s.openEditProfile,
    pushHistory: s.pushHistory
  })));
  const [fixing, setFixing] = useState<{ id: string; field: DuplicateField } | null>(null);
  const [fixAllOpen, setFixAllOpen] = useState(false);
  const [domain, setDomain] = useState('');
  const [message, setMessage] = useState('');
  const [equivalentPage, setEquivalentPage] = useState(0);
  const [possiblePage, setPossiblePage] = useState(0);
  const [matchPage, setMatchPage] = useState(0);
  const [affectedPages, setAffectedPages] = useState<Record<string, number>>({});
  const [deletion, setDeletion] = useState<DuplicateDeletionReview | null>(null);
  const [selectedDeletions, setSelectedDeletions] = useState<Set<string>>(new Set());
  const profileMap = useMemo(() => new Map(profiles.map(p => [p.id, p])), [profiles]);
  const report = useMemo(() => reviewGroupDuplicates(profiles, dupesGroupId || ''), [profiles, dupesGroupId]);
  if (!dupesGroupId) return null;
  const groupId = dupesGroupId;
  const group = groups.find(g => g.id === groupId);
  const jobs = report.conflicts.flatMap(m => m.requiredIds.filter(id => id !== (m.sharedIds[0] ?? m.profileIds[0])).map(id => ({ id, field: m.field })));
  const targets = [...new Set(jobs.map(job => job.id))];
  const safely = (action: () => void) => { try { action(); return true; } catch { setMessage('The operation could not be saved. No records were changed. The review is retained for retry.'); return false; } };
  const close = () => { setDupesGroupId(null); setFixing(null); setDeletion(null); setMessage(''); setFixAllOpen(false); };
  const remove = (ids?: string[]) => {
    try { const next = prepareDuplicateDeletion(profiles, groupId, ids); setDeletion(next); setSelectedDeletions(new Set(next.targets.map(t => t.id))); setMessage(''); }
    catch (e) { setMessage((e as Error).message); }
  };
  const commitDeletion = () => {
    if (!deletion) return;
    try {
      if (deletion.groupId !== groupId) throw new Error('The reviewed group changed. Cancel and refresh Check Dupes.');
      const ids = confirmedDuplicateDeletion(deletion, selectedDeletions, useProfileStore.getState().profiles);
      if (safely(() => deleteMultipleProfiles(ids))) { setDeletion(null); setMessage(`Deleted ${ids.length} reviewed profile(s). Undo is available.`); }
    } catch (e) { setMessage((e as Error).message); }
  };
  const autoFix = (all = false) => {
    const result = fixDuplicateFields(useProfileStore.getState().profiles, groupId, all ? jobs : fixing ? [fixing] : [], all ? undefined : domain || undefined);
    if (result.count) {
      const now = new Date().toISOString();
      if (!safely(() => useProfileStore.getState().withPersistenceTransaction(() => {
        pushHistory('Fix group field conflicts');
        useProfileStore.setState({ profiles: result.profiles.map(p => result.changedIds.has(p.id) ? { ...p, updatedAt: now } : p) });
      }))) return;
    }
    setMessage(`${result.count} field(s) fixed.${result.errors.length ? ' ' + result.errors.slice(0, 5).join(' ') + (result.errors.length > 5 ? ` (${result.errors.length - 5} more unresolved fields; review the remaining matches below.)` : '') : ''}`);
    setFixing(null); setFixAllOpen(false);
  };
  const describe = (id: string, rows = profiles) => {
    const p = rows.find(p => p.id === id)!;
    return `${p.profileName} | ID ${p.id} | ${p.email} | ${p.shippingAddress1}, ${p.shippingAddress2 || ''}, ${p.shippingCity}, ${p.shippingState} ${p.shippingZip}${p.status === 'incomplete' ? ' | Incomplete (excluded)' : ''}`;
  };
  const matchesPage = Math.min(matchPage, Math.max(0, Math.ceil(report.conflicts.length / 20) - 1));
  const equivalentsPage = Math.min(equivalentPage, Math.max(0, Math.ceil(report.equivalent.length / 20) - 1));
  const overlapsPage = Math.min(possiblePage, Math.max(0, Math.ceil(report.possible.length / 20) - 1));
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4" role="dialog" aria-modal="true" aria-label="Check for Dupes"><div className="flex max-h-[85vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs shadow-2xl overflow-hidden">
    <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-6 py-4"><h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Duplicate Detective · {group?.name}</h2><button className={button} onClick={close}>Close</button></div>
    <div className="space-y-3 overflow-auto p-4">
      <p>Only completed profiles in this group are compared. Field conflicts compare shipping identity only. Whole-record equality also checks saved billing, payment references, metadata and sharing policies without displaying payment data.</p>
      {message && <p role="status" className="text-amber-700 dark:text-amber-400">{message}</p>}
      {deletion && <section aria-label="Review duplicate deletion" className="space-y-3 rounded border border-red-300 p-3 dark:border-red-800">
        <h3 className="font-semibold">Review exact deletion targets</h3><p>Check the records to delete. Unchecked records remain. No deletion occurs until you confirm. Undo remains available.</p>
        {deletion.targets.map(t => <label key={t.id} className="block rounded border border-slate-200 p-2 dark:border-slate-700"><input type="checkbox" aria-label={`Delete profile ${deletion.sources.find(p => p.id === t.id)!.profileName}`} checked={selectedDeletions.has(t.id)} onChange={e => setSelectedDeletions(previous => { const next = new Set(previous); e.target.checked ? next.add(t.id) : next.delete(t.id); return next; })} /> {describe(t.id, deletion.sources)}<span className="block">{t.reason}</span></label>)}
        <h4 className="font-semibold">Records that will remain in this group</h4>
        {deletion.sources.filter(p => !selectedDeletions.has(p.id)).map(p => <p key={p.id}>{describe(p.id, deletion.sources)}</p>)}
        <div className="flex gap-2"><button className={button} disabled={!selectedDeletions.size} onClick={commitDeletion}>Confirm deletion of {selectedDeletions.size} profile{selectedDeletions.size === 1 ? '' : 's'}</button><button className={button} onClick={() => { setDeletion(null); setMessage(''); }}>Cancel deletion</button></div>
      </section>}
      <h3 className="font-semibold">Exact whole-record duplicates ({report.whole.length} sets)</h3>
      <p>Only records with matching saved fields are suggested for deletion. Labels, IDs and timestamps may differ. Fully shared records are never preselected. Field-match chains do not select deletion targets.</p>
      {report.whole.map(ids => <p key={ids[0]}>{ids.map(id => profileMap.get(id)?.profileName).join(' / ')}</p>)}
      {!!report.suggested.length && <button className={button} onClick={() => remove()}>Review duplicate deletions</button>}
      {!!report.shared.length && <details><summary>Intentional shared values ({report.shared.length})</summary>{report.shared.map((m, i) => <p key={i}>{DUPLICATE_LABELS[m.field]}: {displayDuplicateValue(m.field, m.value)} — sharing permitted for {m.sharedIds.map(id => profileMap.get(id)?.profileName).join(', ')}</p>)}</details>}
      <h3 className="font-semibold">Shared-field conflicts ({report.conflicts.length} matching fields)</h3>
      {!report.conflicts.length && <p>No shared-field conflicts found.</p>}
      {!!targets.length && <div className="flex flex-wrap gap-2"><button className={button} onClick={() => setFixAllOpen(true)}>Fix All</button><button className={button} onClick={() => safely(() => moveToIncomplete(targets, groupId, 'Duplicate fields found by Check for Dupes'))}>Move All to Incomplete</button><p>Bulk actions affect only records requiring uniqueness. Shared fields are not proof of whole-record duplication.</p></div>}
      {fixAllOpen && !!targets.length && <div className="space-y-2 rounded border border-purple-300 p-3"><p>Fix duplicated fields automatically, or edit affected records one at a time.</p><div className="flex gap-2"><button className={button} onClick={() => autoFix(true)}>Auto-Fix All</button><button className={button} onClick={() => { openEditProfile(targets[0]); close(); }}>Fix Manually</button><button className={button} onClick={() => setFixAllOpen(false)}>Cancel</button></div></div>}
      <Pages page={matchesPage} total={report.conflicts.length} size={20} change={setMatchPage} label="matches" />
      {report.conflicts.slice(matchesPage * 20, (matchesPage + 1) * 20).map(match => {
        const key = JSON.stringify([match.field, match.value]); const page = Math.min(affectedPages[key] || 0, Math.ceil(match.profileIds.length / 50) - 1);
        return <div className="space-y-2 rounded border border-zinc-200 dark:border-slate-800 p-3" key={key}>
          <p><strong>{DUPLICATE_LABELS[match.field]}</strong>: {displayDuplicateValue(match.field, match.value)}</p>
          <button className={button} onClick={() => safely(() => useProfileStore.getState().withPersistenceTransaction(() => {
            pushHistory('Allow shared field'); useProfileStore.setState({ profiles: useProfileStore.getState().profiles.map(p => match.profileIds.includes(p.id) ? { ...p, uniqueFields: (p.uniqueFields ?? DEFAULT_UNIQUE_FIELDS).filter(f => f !== match.field) } : p) });
          }))}>Allow this shared value</button>
          {match.profileIds.slice(page * 50, (page + 1) * 50).map(id => {
            const p = profileMap.get(id)!;
            return <div key={id} className="flex flex-wrap items-center gap-2"><span className="min-w-36">{p.profileName} · {group?.name}{match.sharedIds.includes(id) ? ' · sharing permitted' : ' · requires uniqueness'}</span>{match.requiredIds.includes(id) && <><button className={button} onClick={() => { setFixing({ id, field: match.field }); setDomain(p.email?.split('@')[1] || ''); }}>Fix</button><button className={button} onClick={() => safely(() => moveToIncomplete([id], groupId, `Duplicate ${DUPLICATE_LABELS[match.field]}: ${displayDuplicateValue(match.field, match.value)}`))}>Move to Incomplete</button><button className={button} onClick={() => remove([id])}>Review deletion</button></>}</div>;
          })}
          <Pages page={page} total={match.profileIds.length} size={50} change={n => setAffectedPages(previous => ({ ...previous, [key]: n }))} label="affected profiles" />
        </div>;
      })}
      {fixing && <div className="space-y-2 rounded border border-purple-300 p-3"><p>Fix {DUPLICATE_LABELS[fixing.field]} for {profileMap.get(fixing.id)?.profileName}. Only this identity field changes.</p>{fixing.field === 'email' && <label>Your email domain <input aria-label="Replacement email domain" className="ml-2 rounded bg-white dark:bg-slate-900 p-2" value={domain} onChange={e => setDomain(e.target.value)} /></label>}<div className="flex gap-2"><button className={button} onClick={() => { openEditProfile(fixing.id); close(); }}>Fix Manually</button><button className={button} onClick={() => autoFix()}>Auto-Fix</button><button className={button} onClick={() => setFixing(null)}>Leave unchanged</button></div><p className="text-amber-800 dark:text-amber-400">Generated email addresses and phone numbers are unverified.</p></div>}
      <h3 className="font-semibold text-amber-800 dark:text-amber-400">Possible Address Overlaps ({report.possible.length})</h3><p>Secondary components or full ZIP values differ. Review manually; matching delivery destinations are not established. No automatic deletion targets are added.</p>
      <Pages page={overlapsPage} total={report.possible.length} size={20} change={setPossiblePage} label="possible overlaps" />
      {report.possible.slice(overlapsPage * 20, (overlapsPage + 1) * 20).map(m => {
        const key = 'possible:'+m.value; const page = Math.min(affectedPages[key] || 0, Math.ceil(m.profileIds.length / 50) - 1);
        return <div className="space-y-2 rounded border border-zinc-200 dark:border-slate-800 p-3" key={key}><p>{m.profileIds.slice(page*50,(page+1)*50).map(id=>describe(id)).join(' / ')}</p><Pages page={page} total={m.profileIds.length} size={50} change={n=>setAffectedPages(previous=>({...previous,[key]:n}))} label="possible profiles" /></div>;
      })}
      <h3 className="font-semibold text-amber-800 dark:text-amber-400">Equivalent-Address Warnings ({report.equivalent.length})</h3><p>Matching address components differ only in formatting. Delivery is unverified. Review manually; these warnings are not automatically fixed or deleted.</p>
      <Pages page={equivalentsPage} total={report.equivalent.length} size={20} change={setEquivalentPage} label="equivalent matches" />
      {report.equivalent.slice(equivalentsPage * 20, (equivalentsPage + 1) * 20).map(m => {
        const key = `equivalent:${m.value}`; const page = Math.min(affectedPages[key] || 0, Math.ceil(m.profileIds.length / 50) - 1);
        return <div className="space-y-2 rounded border border-zinc-200 dark:border-slate-800 p-3" key={key}><p>{m.profileIds.slice(page * 50, (page + 1) * 50).map(id => describe(id)).join(' / ')}</p><Pages page={page} total={m.profileIds.length} size={50} change={n => setAffectedPages(previous => ({ ...previous, [key]: n }))} label="equivalent profiles" /></div>;
      })}
    </div>
  </div></div>;
};
