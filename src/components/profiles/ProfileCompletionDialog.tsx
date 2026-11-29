
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useProfileStore, type ProfileCompletionReport } from '../../store/useProfileStore';
import { useDialogAccessibility } from './useDialogAccessibility';

export function ProfileCompletionDialog() {
  const report = useProfileStore(s => s.profileCompletionReport);
  return report ? <CompletionDetails report={report} /> : null;
}

function CompletionDetails({ report }: { report: ProfileCompletionReport }) {
  const close = () => useProfileStore.getState().setProfileCompletionReport(null);
  const ref = useDialogAccessibility(close);
  const review = (id: string) => {
    const state = useProfileStore.getState();
    if (!state.profiles.some(p => p.id === id)) { state.showToast('This profile no longer exists.'); return; }
    close(); state.openEditProfile(id);
  };
  return <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="profile-completion-title" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-xs">
    <section className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
        <h2 id="profile-completion-title" className="flex items-center gap-2 font-semibold"><AlertCircle size={20} className="text-amber-600 dark:text-amber-400" />Profiles needing attention</h2>
        <button data-dialog-focus type="button" aria-label="Close completion details" onClick={close} className="rounded-lg p-2 hover:bg-slate-100 dark:hover:bg-slate-800"><X size={19} /></button>
      </header>
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4 text-sm">
        {!!report.completed && <p className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300"><CheckCircle2 size={18} />{report.completed} profile{report.completed === 1 ? '' : 's'} moved to Completed.</p>}
        <p>{report.blocked.length} profile{report.blocked.length === 1 ? ' is' : 's are'} still Incomplete. Review the details below, then try Move to Completed again.</p>
        <ul className="space-y-3" aria-label="Incomplete profile issues">{report.blocked.map(p => <li key={p.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="break-words font-semibold">{p.name}</h3><p className="text-xs text-slate-500 dark:text-slate-400">{p.group}</p></div><button type="button" onClick={() => review(p.id)} className="shrink-0 rounded-lg border border-violet-200 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-950">Review profile</button></div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-600 dark:text-slate-300">{p.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
        </li>)}</ul>
      </div>
      <footer className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-slate-700"><button type="button" onClick={close} className="rounded-lg bg-violet-600 px-5 py-2 text-sm font-semibold text-white hover:bg-violet-700">Done</button></footer>
    </section>
  </div>;
}
