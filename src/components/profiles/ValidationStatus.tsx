import { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, EyeOff, RotateCcw, X } from 'lucide-react';
import { ProfileValidation } from '../../types';
import { useProfileStore } from '../../store/useProfileStore';
import {ignoredWarningChanges} from '../../utils/profileWarnings';
import {billingNameCorrection} from '../../utils/profileQuickEdits';
import {fixProfileBillingName} from './profileWarningActions';

/** Status badge; opens the issues, where warnings can be ignored (or restored) for this profile. */
export const ValidationStatus = ({
  validation,
  name,
  profileId,initiallyOpen=false,hideBadge=false
}: {
  validation: ProfileValidation;
  name: string;
  profileId?: string;
  initiallyOpen?:boolean; hideBadge?:boolean;
}) => {
  const [open, setOpen] = useState(initiallyOpen);
  const warnings = [...validation.issues,...(validation.information??[])].filter(i => i.severity === 'warning');
  const ignored = validation.ignored ?? [];
  const setIgnored = (messages: string[]) => {
    if (!profileId) return;
    const state = useProfileStore.getState();
    const p=state.profiles.find(p=>p.id===profileId);if(!p)return;
    const failure = state.updateProfile(profileId, messages.length?ignoredWarningChanges(p,warnings.filter(i=>messages.includes(i.message))):ignoredWarningChanges(p,[],true));
    if (failure) { state.showToast(failure); return; }
    state.showToast(messages.length ? `Ignoring ${messages.length} warning${messages.length === 1 ? '' : 's'} on ${name}.` : `Warnings restored on ${name}.`);
  };
  const alreadyIgnored = () => useProfileStore.getState().profiles.find(p => p.id === profileId)?.ignoredWarnings ?? [];

  const isWarning = validation.status === 'warning';
  const badge = validation.status === 'valid' ? (
    <button
      type="button"
      onClick={() => ignored.length && setOpen(true)}
      title={ignored.length ? `${ignored.length} ignored warning${ignored.length === 1 ? '' : 's'}` : undefined}
      className={`inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium text-[11px] ${ignored.length ? 'hover:underline' : 'cursor-default'}`}
    >
      <CheckCircle2 className="h-3 w-3" />
      <span>Valid</span>
      {ignored.length > 0 && <EyeOff className="h-3 w-3 text-slate-400" />}
    </button>
  ) : (
    <button
      type="button"
      onClick={() => setOpen(true)}
      title={validation.issues.map(i => i.message).join(' | ')}
      className={`inline-flex items-center gap-1 text-[11px] font-medium hover:underline transition-colors ${
        isWarning ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400'
      }`}
    >
      <AlertTriangle className="h-3 w-3" />
      <span>{isWarning ? 'Warning' : 'Error'}</span>
    </button>
  );

  return (
    <>
      {!hideBadge&&badge}
      {open && createPortal(
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Issues for ${name}`}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 text-left text-slate-800 dark:text-slate-100 shadow-2xl animate-in"
            onClick={e => e.stopPropagation()}
            onKeyDown={e => {
              if (e.key === 'Escape') setOpen(false);
            }}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">Issues for {name}</h3>
              <button
                autoFocus
                type="button"
                aria-label="Close issues"
                onClick={() => setOpen(false)}
                className="p-1 rounded text-slate-400 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {validation.issues.length > 0 && <ul className="mt-3.5 space-y-2 text-xs">
              {validation.issues.map((issue, index) => (
                <li
                  key={index}
                  className={`p-2 rounded-lg border ${
                    issue.severity === 'error'
                      ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-700 dark:text-red-400'
                      : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400'
                  }`}
                >
                  <strong className="capitalize">{issue.field}: </strong>
                  {issue.message}
                  {profileId&&issue.severity==='warning'&&<button type="button" className="ml-2 underline" onClick={()=>setIgnored([issue.message])}>Dismiss this warning</button>}
                </li>
              ))}
            </ul>}
            {ignored.length > 0 && (
              <div className="mt-3.5 space-y-1.5 text-xs">
                <p className="font-medium text-slate-500 dark:text-slate-400">Ignored ({ignored.length})</p>
                {ignored.map((issue, index) => <p key={index} className="rounded-lg border border-slate-200 p-2 text-slate-400 line-through dark:border-slate-700">{issue.message}</p>)}
              </div>
            )}
            {!!validation.information?.length&&<details className="mt-3 text-xs"><summary>Generation information</summary>{validation.information.map(i=><p key={i.message}>{i.message}</p>)}</details>}
            {(()=>{const s=useProfileStore.getState(),p=s.profiles.find(p=>p.id===profileId),reason=p&&billingNameCorrection(p,s.cards).reason;return reason&&validation.issues.some(i=>i.field==='billingName')?<p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Automatic billing-name fix unavailable: {reason}</p>:null;})()}
            {profileId && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                {(()=>{const s=useProfileStore.getState(),p=s.profiles.find(p=>p.id===profileId);return p&&billingNameCorrection(p,s.cards).changes?<button type="button" className="hc-button" onClick={()=>fixProfileBillingName(profileId)}>Fix Warning</button>:null;})()}
                {validation.status === 'error' && warnings.length === 0 && <span className="mr-auto text-[11px] text-slate-500 dark:text-slate-400">Errors must be fixed by editing the profile.</span>}
                {ignored.length > 0 && <button type="button" onClick={() => { setIgnored([]); setOpen(false); }} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"><RotateCcw className="h-3.5 w-3.5" />Restore warnings</button>}
                {warnings.length > 0 && <button type="button" onClick={() => { setIgnored([...new Set([...alreadyIgnored(), ...warnings.map(w => w.message)])]); setOpen(false); }} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"><EyeOff className="h-3.5 w-3.5" />Ignore {warnings.length === 1 ? 'warning' : `${warnings.length} warnings`}</button>}
              </div>
            )}
          </div>
        </div>, document.body
      )}
    </>
  );
};
