import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

export const UpdateButton: React.FC = () => {
  const [phase, setPhase] = useState<'idle' | 'checking' | 'installing'>('idle');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const busy = phase !== 'idle';

  useEffect(() => {
    const unsubscribe = window.desktopApp?.onUpdateProgress?.(percent => {
      setMessage(`Downloading update… ${percent}%`);
    });
    return () => {
      clearTimeout(dismissTimer.current);
      unsubscribe?.();
    };
  }, []);

  const checkAndInstall = async () => {
    if (busy) return;
    clearTimeout(dismissTimer.current);
    if (!window.desktopApp) {
      setError(false);
      setMessage('Automatic updates are available in the desktop app.');
      dismissTimer.current = setTimeout(() => setMessage(''), 3000);
      return;
    }
    setError(false);
    setPhase('checking');
    setMessage('Checking for updates…');
    try {
      const result = await window.desktopApp.checkForUpdates();
      if (result.status === 'available') {
        setPhase('installing');
        setMessage('Downloading update. App will restart…');
        const installation = await window.desktopApp.installUpdate();
        setMessage(installation.message);
        setError(installation.status === 'error');
        if (installation.status !== 'installing') setPhase('idle');
      } else {
        if (result.status === 'manual') await window.desktopApp.openDownloadPage?.();
        setMessage(result.message);
        setError(result.status === 'error');
        setPhase('idle');
        dismissTimer.current = setTimeout(() => setMessage(''), 4000);
      }
    } catch {
      setError(true);
      setMessage('Could not check for updates.');
      setPhase('idle');
      dismissTimer.current = setTimeout(() => setMessage(''), 4000);
    }
  };

  return (
    <div>
      {message && (
        <p
          role="status"
          className={`mb-1 px-1 text-[11px] leading-tight ${error ? 'text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-300'}`}
        >
          {message}
        </p>
      )}
      <button
        type="button"
        onClick={checkAndInstall}
        disabled={busy}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-[12px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100 disabled:opacity-60 transition-colors"
        title="Check for application updates"
      >
        <span className="flex items-center gap-1.5">
          <RefreshCw className={`h-3 w-3 shrink-0 ${busy ? 'animate-spin text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'}`} />
          <span className="whitespace-nowrap">
            {phase === 'checking' ? 'Checking…' : phase === 'installing' ? 'Updating…' : 'Check for Updates'}
          </span>
        </span>
      </button>
      <p className="hc-footer-version text-center text-[10px] text-slate-500 dark:text-slate-400 font-mono leading-tight mt-1" aria-label={"App version " + __APP_DISPLAY_VERSION__}>{__APP_DISPLAY_VERSION__}</p>
    </div>
  );
};
