import { useLayoutEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

/** CVV input. A saved code stays encrypted until the user explicitly reveals it. */
export function CvvField({ value, encrypted, onChange, disabled, onError }: { value: string; encrypted?: string; onChange: (value: string, typed: boolean) => void; disabled?: boolean; onError?: (error: string) => void }) {
  const [show, setShow] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const revealVersion = useRef(0);
  useLayoutEffect(() => {
    setShow(false);
    setRevealing(false);
    return () => { revealVersion.current++; };
  }, [encrypted]);

  const toggle = async () => {
    if (show) { setShow(false); return; }
    if (value || !encrypted) { setShow(true); return; }
    const version = ++revealVersion.current;
    setRevealing(true);
    try {
      const result = await window.desktopApp?.decryptCardCvv(encrypted);
      if (version !== revealVersion.current) return;
      if (!result?.value) throw new Error(result?.error || 'Open the desktop app to unlock the saved CVV.');
      onChange(result.value, false); setShow(true);
    } catch (error) {
      if (version === revealVersion.current) onError?.((error as Error).message);
    } finally {
      if (version === revealVersion.current) setRevealing(false);
    }
  };
  return <div className="space-y-1">
    <div className="flex items-center justify-between">
      <label htmlFor="card-cvv" className="text-xs font-medium text-slate-700 dark:text-slate-300">CVV</label>
      {(encrypted || value) && <button type="button" aria-label={show ? 'Hide CVV' : 'Show CVV'} onClick={toggle} disabled={disabled || revealing} className="flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
        {show ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}<span>{show ? 'Hide' : revealing ? 'Decrypting...' : 'Show'}</span>
      </button>}
    </div>
    <input id="card-cvv" aria-label="CVV" type={show ? 'text' : 'password'} inputMode="numeric" autoComplete="off" maxLength={4} disabled={disabled || revealing}
      value={value} onChange={e => onChange(e.target.value.replace(/\D/g, ''), true)}
      placeholder={encrypted ? 'Saved (leave blank to keep)' : '3 or 4 digits'}
      className="w-full px-3 py-1.5 font-mono text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500" />
  </div>;
}
