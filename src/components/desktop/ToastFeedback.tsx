import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import { logCreatorEvent } from '../../utils/creatorTestLogger';

/** Notification updates should not rerender the active workspace or overflow the screen. */
export function ToastFeedback() {
  const toastMessage = useProfileStore(state => state.toastMessage);
  useEffect(() => {
    if (toastMessage) {
      logCreatorEvent('ui.toast', { message: toastMessage });
    }
  }, [toastMessage]);

  if (!toastMessage) return null;

  const isProblem = /\b(failed|no ready profiles|no profiles exported|could not|missing|differ|changed|invalid|blocked|error)\b/i.test(toastMessage) && !/^Exported\s+\d+/i.test(toastMessage);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`animate-in fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] flex max-h-36 max-w-[min(90vw,560px)] items-start gap-2.5 overflow-y-auto rounded-xl border bg-white px-4 py-2.5 text-xs text-slate-800 shadow-xl shadow-slate-900/10 dark:bg-slate-900 dark:text-slate-100 dark:shadow-black/40 ${
        isProblem ? 'border-amber-200 dark:border-amber-900/60' : 'border-indigo-100 dark:border-indigo-900/50'
      }`}
    >
      <span
        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
          isProblem ? 'bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400'
        }`}
      >
        {isProblem ? <AlertCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
      </span>
      <span className="min-w-0 flex-1 break-words font-medium leading-snug">{toastMessage}</span>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => useProfileStore.setState({ toastMessage: null })}
        className="mt-0.5 shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
