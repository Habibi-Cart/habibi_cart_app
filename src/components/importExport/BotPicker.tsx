import { Check, HelpCircle } from 'lucide-react';
import type { Template } from '../../types';
import { DEFAULT_TEMPLATE, isStandardTemplate } from '../../data/templates';

const PALETTE = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#64748b'];
const colorFor = (name: string) => PALETTE[[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % PALETTE.length];

/** A coloured initial badge standing in for each bot's logo. */
export function BotBadge({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const initials = name.replace(/\b(aio|ios|csv)\b/gi, '').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || name.slice(0, 2).toUpperCase();
  return <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-xl font-bold text-white ${size === 'sm' ? 'h-7 w-7 text-[10px]' : 'h-9 w-9 text-xs'}`} style={{ backgroundColor: colorFor(name) }}>{initials}</span>;
}

export const OTHER_BOT = '__other__';

/** Grid of bots to pick from. `allowOther` adds an "Other bot" tile for files from unlisted bots. */
export function BotPicker({ templates, value, onChange, allowOther = false, label }: { templates: Template[]; value: string; onChange: (id: string) => void; allowOther?: boolean; label: string }) {
  const tile = (active: boolean) => `relative flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-all ${active ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/40' : 'border-slate-200 bg-white hover:border-indigo-300 hover:shadow-xs dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700'}`;
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {templates.map(t => {
        const active = value === t.id;
        return (
          <button key={t.id} type="button" role="radio" aria-checked={active} onClick={() => onChange(t.id)} className={tile(active)}>
            <BotBadge name={t.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold text-slate-900 dark:text-slate-100">{t.name}</span>
              <span className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                {(t.format || 'csv').toUpperCase()}
                {t.id === DEFAULT_TEMPLATE.id && <span className="rounded bg-emerald-100 px-1 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">Default</span>}
                {!isStandardTemplate(t.id) && <span className="rounded bg-slate-100 px-1 font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">Saved</span>}
              </span>
            </span>
            {active && <Check className="absolute right-2 top-2 h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />}
          </button>
        );
      })}
      {allowOther && (
        <button type="button" role="radio" aria-checked={value === OTHER_BOT} onClick={() => onChange(OTHER_BOT)} className={tile(value === OTHER_BOT)}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 text-slate-400 dark:border-slate-600"><HelpCircle className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-slate-900 dark:text-slate-100">Other bot</span>
            <span className="block text-[10px] text-slate-500 dark:text-slate-400">CSV or JSON · map columns</span>
          </span>
          {value === OTHER_BOT && <Check className="absolute right-2 top-2 h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />}
        </button>
      )}
    </div>
  );
}
