import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { CardReference, Profile, SavedAddress } from '../../types';
import { addressCardPlanDetails, savedAddressCardIds } from '../../utils/addressCardAssignments';
import { cardMatchesSearch } from '../../utils/cardPicker';

export function AddressCardAssignmentFields({
  value,
  cards,
  label,
  onChange,
  sourceAddressId,
  profileCount,
  existingProfiles = [],
  allProfiles,
  targetIds = [],
  initiallyExpanded = false
}: {
  value: SavedAddress['cardAssignment'];
  cards: readonly CardReference[];
  label: string;
  onChange: (value: SavedAddress['cardAssignment']) => void;
  sourceAddressId?: string;
  profileCount?: number;
  existingProfiles?: readonly Profile[];
  allProfiles?: readonly Profile[];
  targetIds?: readonly string[];
  initiallyExpanded?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const selected = savedAddressCardIds(value);
  const missing = selected.filter(id => !cards.some(c => c.id === id));
  const choose = (ids: string[]) => onChange(ids.length ? { cardIds: ids, allowReuse: value?.allowReuse === true } : undefined);
  const toggle = (id: string) => choose(selected.includes(id) ? selected.filter(old => old !== id) : [...selected, id]);
  const move = (id: string, delta: -1 | 1) => {
    const idx = selected.indexOf(id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= selected.length) return;
    const copy = [...selected];
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    choose(copy);
  };
  const shown = cards.filter(c => cardMatchesSearch(c, query) && (!selectedOnly || selected.includes(c.id)));
  const details = sourceAddressId && profileCount !== undefined ? addressCardPlanDetails(value, sourceAddressId, profileCount, cards, existingProfiles, targetIds) : undefined;
  const otherGroupsUsed =
    sourceAddressId && allProfiles
      ? selected.filter(id => allProfiles.some(p => p.sourceAddressId === sourceAddressId && p.cardId === id && !existingProfiles.some(ep => ep.id === p.id))).length
      : 0;

  return (
    <fieldset className="min-w-0 space-y-2.5 text-xs">
      <legend className="mb-1 font-semibold">{label}</legend>

      {details && (
        <div
          aria-label={`Card coverage for ${label}`}
          role="status"
          className={`space-y-1.5 rounded-xl p-3 ${
            details.waiting
              ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
              : 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
          }`}
        >
          <dl className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-white/70 px-2 py-1.5 dark:bg-slate-900/50">
              <dt className="text-[10px] uppercase tracking-wide opacity-75">Selected</dt>
              <dd className="text-sm font-bold">{details.selected}</dd>
            </div>
            <div className="rounded-lg bg-white/70 px-2 py-1.5 dark:bg-slate-900/50">
              <dt className="text-[10px] uppercase tracking-wide opacity-75">Eligible</dt>
              <dd className="text-sm font-bold">{details.eligible}</dd>
            </div>
            <div className="rounded-lg bg-white/70 px-2 py-1.5 dark:bg-slate-900/50">
              <dt className="text-[10px] uppercase tracking-wide opacity-75">Assigned</dt>
              <dd className="text-sm font-bold">
                {details.assigned} / {profileCount}
              </dd>
            </div>
          </dl>
          <p className="text-[11px] leading-relaxed">
            {details.waiting > 0
              ? `${details.assigned} profile${details.assigned === 1 ? ' gets' : 's get'} a unique card first; ${details.waiting} waiting for a card.${details.alreadyUsed ? ` (${details.alreadyUsed} already used in this group.)` : ''}`
              : details.reusedSlots > 0
                ? `All ${profileCount} profiles receive a card (${details.distinctCards} card${details.distinctCards === 1 ? '' : 's'} rotated across ${profileCount} profiles).`
                : `All ${profileCount} profiles receive their own card (1 card per profile).`}
            {otherGroupsUsed > 0 && ` (${otherGroupsUsed} also used in older groups — eligible here.)`}
          </p>
        </div>
      )}

      {value && (
        <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5 dark:border-slate-700">
          <input
            type="checkbox"
            className="mt-0.5"
            aria-label={`Allow card reuse for ${label}`}
            checked={value.allowReuse}
            onChange={e => onChange({ ...value, allowReuse: e.target.checked })}
          />
          <span>
            <span className="font-medium">Allow reuse within this address</span>
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              {value.allowReuse
                ? 'Rotates your selected cards so all profiles on this address get a card (recommended to add more cards when possible, or keep as-is).'
                : 'Assigns each selected card once in this group; any extra profiles wait in Incomplete until you add more cards or turn on reuse.'}
            </span>
          </span>
        </label>
      )}

      {details && details.slots.length > 0 && selected.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 dark:border-slate-700 dark:bg-slate-800/40">
          <p className="mb-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">Assignment order ({label})</p>
          <ol className="max-h-32 space-y-1 overflow-y-auto text-[11px]">
            {details.slots.map(s => (
              <li key={s.slot} className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-500 dark:text-slate-400">Profile {s.slot}</span>
                {s.card ? (
                  <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                    {s.card.nickname} · {s.card.brand} •••• {s.card.last4}
                    {s.reused && <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">reused</span>}
                  </span>
                ) : s.missing ? (
                  <span className="text-amber-700 dark:text-amber-300">Removed card ({s.cardId})</span>
                ) : (
                  <span className="text-slate-400">Waiting for card</span>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
        <summary aria-label={`Choose cards for ${label}`} className="cursor-pointer px-3 py-2.5 font-medium">
          {selected.length ? `Choose & reorder cards (${selected.length} selected)` : 'Choose cards (optional)'}
        </summary>
        <div className="space-y-2 border-t border-slate-200 p-2 dark:border-slate-700">
          <input
            type="search"
            aria-label={`Search cards for ${label}`}
            placeholder="Search name, cardholder or last four…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full rounded-md border border-slate-200 bg-transparent px-2 py-2 dark:border-slate-700"
          />
          <div className="flex items-center justify-between gap-2 px-2 text-slate-500 dark:text-slate-400">
            <span>
              {selected.length} selected · {shown.length} of {cards.length} shown
            </span>
            <button
              type="button"
              aria-label={`Show selected cards for ${label}`}
              aria-pressed={selectedOnly}
              className="shrink-0 rounded px-1 py-1 font-medium text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-950/40"
              onClick={() => setSelectedOnly(v => !v)}
            >
              {selectedOnly ? 'Show all' : 'Selected only'}
            </button>
          </div>
          <div className="max-h-[min(13rem,24vh)] overflow-y-auto" role="group" aria-label={`Cards for ${label}`}>
            {shown.map(card => {
              const orderIdx = selected.indexOf(card.id);
              const isChecked = orderIdx >= 0;
              return (
                <div key={card.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-violet-50 dark:hover:bg-violet-950/40">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input type="checkbox" aria-label={`${card.nickname} for ${label}`} checked={isChecked} onChange={() => toggle(card.id)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{card.nickname}</span>
                      <span className="block truncate text-slate-500 dark:text-slate-400">
                        {card.cardholderName} · {card.brand} •••• {card.last4}
                      </span>
                    </span>
                  </label>
                  {isChecked && (
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:bg-violet-950 dark:text-violet-300">#{orderIdx + 1}</span>
                      {selected.length > 1 && (
                        <>
                          <button type="button" aria-label={`Move ${card.nickname} earlier`} disabled={orderIdx === 0} onClick={() => move(card.id, -1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-700">
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button type="button" aria-label={`Move ${card.nickname} later`} disabled={orderIdx === selected.length - 1} onClick={() => move(card.id, 1)} className="rounded p-0.5 text-slate-400 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-700">
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </span>
                  )}
                </div>
              );
            })}
            {!shown.length && <p className="p-2 text-slate-500">No matching cards.</p>}
            {missing.map(id => (
              <label key={id} className="flex items-center gap-2 p-2 text-amber-700 dark:text-amber-300">
                <input type="checkbox" aria-label={`Remove missing card ${id} for ${label}`} checked onChange={() => toggle(id)} />
                Missing saved card — uncheck to remove
              </label>
            ))}
          </div>
          {!!selected.length && (
            <button type="button" onClick={() => choose([])} className="px-2 py-1 text-violet-600 dark:text-violet-300">
              Clear selected cards
            </button>
          )}
        </div>
      </details>

      {!!missing.length && <p className="text-amber-700 dark:text-amber-300">A selected card was removed from Card Vault. Uncheck it or choose a replacement.</p>}
    </fieldset>
  );
}
