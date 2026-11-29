import { useAppAppearance } from '../../store/useAppAppearance';
import { APP_SIZES, canSetAppSize } from '../../utils/appSize';

export function AppSizeSettings() {
  const { size, retrySize, changing, error, setSize } = useAppAppearance();
  const available = canSetAppSize();
  return <fieldset className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800" aria-label="App size" aria-describedby="app-size-description">
    <legend className="float-left w-full text-xs font-semibold text-slate-900 dark:text-white">App size</legend>
    <p id="app-size-description" className="clear-both text-xs text-slate-500 dark:text-slate-400">
      Change text, icons, buttons, and spacing together. Your choice is remembered on this computer.
    </p>
    <div role="radiogroup" aria-label="App size" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {APP_SIZES.map(option => <label key={option.value} className={`flex min-w-0 items-center gap-3 rounded-xl border p-3 ${!available || changing ? 'cursor-default opacity-70' : 'cursor-pointer'} ${size === option.value
        ? 'border-indigo-500 bg-indigo-50 text-indigo-900 ring-2 ring-indigo-500/15 dark:bg-indigo-950/60 dark:text-indigo-100'
        : 'border-slate-200 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:text-slate-200 dark:hover:border-slate-600'}`}>
        <input type="radio" name="app-size" aria-label={option.label} checked={size === option.value} disabled={!available || changing}
          onChange={() => { void setSize(option.value); }} className="shrink-0"/>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold">{option.label}</span>
          <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">{option.description}</span>
        </span>
        <span aria-hidden="true" className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-300" style={{ fontSize: 18 * option.factor }}>Aa</span>
      </label>)}
    </div>
    {!available && <p className="text-xs text-slate-500 dark:text-slate-400">App sizing is available in the desktop app.</p>}
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-rose-700 dark:text-rose-300"><p>{error}</p>
      <button type="button" disabled={changing || !available} onClick={() => { void setSize(retrySize); }} className="rounded-lg border border-current px-2 py-1">Retry</button>
    </div>}
  </fieldset>;
}
