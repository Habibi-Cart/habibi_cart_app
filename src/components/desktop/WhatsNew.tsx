import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import release from '../../data/releaseNotes.json';

const storageKey = `habibi-whats-new-${release.version}`;

export function WhatsNew() {
  const dialog = useRef<HTMLDialogElement>(null);
  const eligible = Boolean(window.desktopApp) && __APP_VERSION__ === release.version;
  const [open, setOpen] = useState(() => {
    if (!eligible) return false;
    try {
      return !localStorage.getItem(storageKey) && Boolean(localStorage.getItem('profileforge_storage'));
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!eligible) return;
    if (open) {
      const modal = dialog.current;
      if (modal && !modal.open) modal.showModal();
      return;
    }
    try { localStorage.setItem(storageKey, '1'); } catch {}
  }, [eligible, open]);

  if (!open) return null;
  return (
    <dialog ref={dialog} aria-labelledby="whats-new-title"
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      className="m-auto w-[min(92vw,570px)] max-h-[90vh] overflow-auto rounded-2xl border border-violet-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 dark:border-violet-900 dark:bg-[#151025] dark:text-slate-100">
      <header className="flex gap-4 border-b border-violet-100 bg-violet-50 px-6 py-5 dark:border-violet-900 dark:bg-violet-950/50">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-violet-700 text-white"><Sparkles size={21} aria-hidden="true" /></span>
        <div>
          <p className="text-xs font-semibold text-violet-700 dark:text-violet-300">What's new</p>
          <h2 id="whats-new-title" className="text-xl font-bold">Habibi Cart {release.label}</h2>
        </div>
      </header>
      <div className="px-6 py-5 text-sm">
        <p className="mb-4 text-slate-600 dark:text-slate-300">{release.intro}</p>
        <dl className="divide-y divide-slate-100 dark:divide-slate-800">
          {release.highlights.map(([name, summary]) => (
            <div key={name} className="py-2.5">
              <dt className="font-semibold">{name}</dt>
              <dd className="mt-0.5 text-slate-600 dark:text-slate-300">{summary}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex justify-end">
          <button type="button" autoFocus onClick={() => setOpen(false)}
            className="rounded-lg bg-violet-700 px-4 py-2 font-semibold text-white hover:bg-violet-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600">
            Go to Dashboard
          </button>
        </div>
      </div>
    </dialog>
  );
}
