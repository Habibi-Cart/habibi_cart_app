import { CheckCircle2 } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';

/** Notification updates should not rerender the active workspace. */
export function ToastFeedback() {
  const toastMessage = useProfileStore(state => state.toastMessage);
  return toastMessage ? (
        <div
          role="status"
          aria-live="polite"
          className="animate-in fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] flex max-w-[min(90vw,520px)] items-center gap-2.5 rounded-xl border border-indigo-100 dark:border-indigo-900/50 bg-white dark:bg-slate-900 px-4 py-2.5 text-xs text-slate-800 dark:text-slate-100 shadow-xl shadow-slate-900/10 dark:shadow-black/40"
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
          </span>
          <span className="font-medium leading-snug">{toastMessage}</span>
        </div>
  ) : null;
}
