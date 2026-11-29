import { Search } from 'lucide-react';
import type { CardPickerFilter } from '../../utils/cardPicker';

export function CardPickerFilters({ value, onChange }: { value: CardPickerFilter; onChange: (value: CardPickerFilter) => void }) {
  const field = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
  return <div className="flex flex-wrap gap-2">
    <div className="relative min-w-40 flex-1"><Search size={15} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
      <input type="search" aria-label="Search cards" placeholder="Search card name, cardholder, brand or last four…" value={value.query} onChange={event => onChange({ ...value, query: event.target.value })} style={{ paddingInlineStart: '2rem' }} className={`${field} w-full pl-8`} />
    </div>
    <select aria-label="Card usage filter" value={value.usage} onChange={event => onChange({ ...value, usage: event.target.value as CardPickerFilter['usage'] })} className={field}>
      <option value="all">All cards</option><option value="unused">Unused in this group</option><option value="used">Used in this group</option>
    </select>
  </div>;
}
