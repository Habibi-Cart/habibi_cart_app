import { useState } from 'react';
import type { CardReference, Profile, SavedAddress } from '../../types';
import { addressCardCoverage, savedAddressCardIds } from '../../utils/addressCardAssignments';
import { cardMatchesSearch } from '../../utils/cardPicker';

export function AddressCardAssignmentFields({ value, cards, label, onChange, sourceAddressId, profileCount, existingProfiles = [], targetIds = [], initiallyExpanded = false }: { value: SavedAddress['cardAssignment']; cards: readonly CardReference[]; label: string; onChange: (value: SavedAddress['cardAssignment']) => void; sourceAddressId?: string; profileCount?: number; existingProfiles?: readonly Profile[]; targetIds?: readonly string[]; initiallyExpanded?: boolean }) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const selected = savedAddressCardIds(value);
  const missing = selected.filter(id => !cards.some(c => c.id === id));
  const choose = (ids: string[]) => onChange(ids.length ? { cardIds: ids, allowReuse: value?.allowReuse === true } : undefined);
  const toggle = (id: string) => choose(selected.includes(id) ? selected.filter(old => old !== id) : [...selected, id]);
  const shown = cards.filter(c => cardMatchesSearch(c, query) && (!selectedOnly || selected.includes(c.id)));
  const coverage = sourceAddressId && profileCount !== undefined ? addressCardCoverage(value, sourceAddressId, profileCount, cards, existingProfiles, targetIds) : undefined;
  return <fieldset className="min-w-0 space-y-2 text-xs">
    <legend className="mb-1 font-semibold">{label}</legend>
    {coverage && <p aria-label={`Card coverage for ${label}`} role="status" className={`rounded-lg px-3 py-2 ${coverage.waiting ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'}`}><strong>{coverage.assigned} of {profileCount} profiles receive a card</strong> · {coverage.distinctCards} different card{coverage.distinctCards === 1 ? '' : 's'} used{coverage.waiting ? ` · ${coverage.waiting} waiting for a card` : ''}{coverage.alreadyUsed ? ` · ${coverage.alreadyUsed} selected card${coverage.alreadyUsed === 1 ? ' is' : 's are'} already used for this address` : ''}.</p>}
    {value && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" aria-label={`Allow card reuse for ${label}`} checked={value.allowReuse} onChange={e => onChange({ ...value, allowReuse: e.target.checked })} /><span>Allow reuse within this address.<span className="block text-slate-500 dark:text-slate-400">{value.allowReuse ? 'Rotate these cards when more profiles need one.' : 'Each card is used once for this address, including existing profiles.'}</span></span></label>}
    <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
      <summary aria-label={`Choose cards for ${label}`} className="cursor-pointer px-3 py-2.5 font-medium">{selected.length ? `Selected: ${selected.length} card${selected.length === 1 ? '' : 's'} total` : 'Choose cards (optional)'}</summary>
      <div className="space-y-2 border-t border-slate-200 p-2 dark:border-slate-700">
        <input type="search" aria-label={`Search cards for ${label}`} placeholder="Search name, cardholder or last four…" value={query} onChange={e => setQuery(e.target.value)} className="w-full rounded-md border border-slate-200 bg-transparent px-2 py-2 dark:border-slate-700" />
        <div className="flex items-center justify-between gap-2 px-2 text-slate-500 dark:text-slate-400"><span>{selected.length} cards selected · {shown.length} of {cards.length} shown</span><button type="button" aria-label={`Show selected cards for ${label}`} aria-pressed={selectedOnly} className="shrink-0 rounded px-1 py-1 font-medium text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/40" onClick={() => setSelectedOnly(value => !value)}>{selectedOnly ? 'Show all' : 'Selected only'}</button></div>
        <div className="max-h-[min(12rem,22vh)] overflow-y-auto" role="group" aria-label={`Cards for ${label}`}>
          {shown.map(card => <label key={card.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 hover:bg-violet-50 dark:hover:bg-violet-950/40">
            <input type="checkbox" aria-label={`${card.nickname} for ${label}`} checked={selected.includes(card.id)} onChange={() => toggle(card.id)} />
            <span className="min-w-0 flex-1"><span className="block font-medium">{card.nickname}</span><span className="text-slate-500 dark:text-slate-400">{card.cardholderName} · {card.brand} · ending {card.last4}</span></span>
            {selected.includes(card.id) && <span className="text-violet-600 dark:text-violet-300">#{selected.indexOf(card.id) + 1}</span>}
          </label>)}
          {!shown.length && <p className="p-2 text-slate-500">No matching cards.</p>}
          {missing.map(id => <label key={id} className="flex items-center gap-2 p-2 text-amber-700 dark:text-amber-300"><input type="checkbox" aria-label={`Remove missing card ${id} for ${label}`} checked onChange={() => toggle(id)} />Missing saved card — uncheck to remove</label>)}
        </div>
        {!!selected.length && <button type="button" onClick={() => choose([])} className="px-2 py-1 text-violet-600 dark:text-violet-300">Clear selected cards</button>}
      </div>
    </details>
    {!!selected.length && <details className="text-slate-500 dark:text-slate-400"><summary className="cursor-pointer">Assignment order · {selected.length} cards</summary><p className="mt-1 break-words">{selected.map(id => cards.find(c => c.id === id)?.nickname || 'Missing card').join(' → ')}</p></details>}
    {!!missing.length && <p className="text-amber-700 dark:text-amber-300">A selected card was removed. Its assignment stays Incomplete until you choose a replacement.</p>}
  </fieldset>;
}
