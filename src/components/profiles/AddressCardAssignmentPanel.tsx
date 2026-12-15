import { useMemo, useState } from 'react';
import type { CardReference, Profile, SavedAddress } from '../../types';
import { addressCardPlanDetails } from '../../utils/addressCardAssignments';
import { AddressCardAssignmentFields } from './AddressCardAssignmentFields';

/** Keep one picker open while the address list shows Selected, Eligible, and Assigned coverage plus friendly reuse guidance. */
export function AddressCardAssignmentPanel({
  addresses,
  cards,
  profiles,
  allProfiles,
  profileCount,
  targetIds = [],
  onChange
}: {
  addresses: readonly SavedAddress[];
  cards: readonly CardReference[];
  profiles: readonly Profile[];
  allProfiles?: readonly Profile[];
  profileCount: (addressId: string) => number;
  targetIds?: readonly string[];
  onChange: (addressId: string, value: SavedAddress['cardAssignment']) => void;
}) {
  const [activeId, setActiveId] = useState(addresses[0]?.id ?? '');
  const active = addresses.find(a => a.id === activeId) ?? addresses[0];

  const summary = useMemo(() => {
    const cardUses = new Map<string, { card: CardReference; count: number; addressLabels: Set<string> }>();
    let totalPlanned = 0;
    let totalAssigned = 0;
    let totalWaiting = 0;
    const perAddress = new Map<string, ReturnType<typeof addressCardPlanDetails>>();

    for (const address of addresses) {
      const count = profileCount(address.id);
      const details = addressCardPlanDetails(address.cardAssignment, address.id, count, cards, profiles, targetIds);
      perAddress.set(address.id, details);
      totalPlanned += count;
      totalAssigned += details.assigned;
      totalWaiting += details.waiting;
      for (const s of details.slots) {
        if (!s.card) continue;
        const entry = cardUses.get(s.card.id) ?? { card: s.card, count: 0, addressLabels: new Set<string>() };
        entry.count += 1;
        entry.addressLabels.add(address.label);
        cardUses.set(s.card.id, entry);
      }
    }

    // Also count existing uses in this destination group (excluding targetIds)
    const excluded = new Set(targetIds);
    for (const p of profiles) {
      if (excluded.has(p.id) || !p.cardId) continue;
      const card = cards.find(c => c.id === p.cardId);
      if (!card) continue;
      const entry = cardUses.get(card.id);
      if (entry) entry.count += 1;
    }

    const reusedCards = [...cardUses.values()].filter(e => e.count > 1);
    return { perAddress, totalPlanned, totalAssigned, totalWaiting, reusedCards };
  }, [addresses, cards, profiles, profileCount, targetIds]);

  if (!active) return <p className="text-xs text-slate-500">Select profiles with a saved source address to configure their cards.</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs dark:bg-slate-800/60">
        <span>
          <strong>{summary.totalAssigned} of {summary.totalPlanned}</strong> profiles assigned a card
          {summary.totalWaiting > 0 ? <span className="ml-1.5 text-amber-700 dark:text-amber-300">· {summary.totalWaiting} waiting for a card</span> : <span className="ml-1.5 text-emerald-700 dark:text-emerald-300">· All profiles covered</span>}
        </span>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">Other groups never block your saved address cards</span>
      </div>

      {summary.reusedCards.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-semibold">
            Friendly heads-up: {summary.reusedCards.length} card{summary.reusedCards.length === 1 ? ' is' : 's are'} reused across multiple profiles in this group
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed">
            {summary.reusedCards
              .slice(0, 4)
              .map(e => `${e.card.nickname} (•••• ${e.card.last4}) × ${e.count}`)
              .join(', ')}
            {summary.reusedCards.length > 4 ? `, +${summary.reusedCards.length - 4} more` : ''}. We recommend switching up or adding more cards to reduce retailer cancellation risk, or you can keep this setup as-is.
          </p>
        </div>
      )}

      <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div role="group" aria-label="Address card selections" className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-1.5 dark:border-slate-700">
          {addresses.map(address => {
            const count = profileCount(address.id);
            const details = summary.perAddress.get(address.id)!;
            const isSelected = active.id === address.id;
            return (
              <button
                type="button"
                key={address.id}
                aria-label={`Select address ${address.label}`}
                aria-pressed={isSelected}
                onClick={() => setActiveId(address.id)}
                className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${
                  isSelected
                    ? 'border-violet-400 bg-violet-50 text-violet-900 dark:border-violet-600 dark:bg-violet-950/50 dark:text-violet-100'
                    : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold" title={address.label}>
                    {address.label}
                  </span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      details.waiting
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                        : details.reusedSlots > 0
                          ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    }`}
                  >
                    {details.assigned}/{count} assigned
                  </span>
                </div>
                <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">
                  {details.selected} selected · {details.eligible} eligible{details.reusedSlots > 0 ? ` · ${details.distinctCards} card${details.distinctCards === 1 ? '' : 's'} rotated` : ''}
                </span>
                {!!details.waiting && <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">{details.waiting} waiting for a card</span>}
              </button>
            );
          })}
        </div>
        <AddressCardAssignmentFields
          key={active.id}
          label={active.label}
          value={active.cardAssignment}
          cards={cards}
          sourceAddressId={active.id}
          profileCount={profileCount(active.id)}
          existingProfiles={profiles}
          allProfiles={allProfiles}
          targetIds={targetIds}
          initiallyExpanded
          onChange={value => onChange(active.id, value)}
        />
      </div>
    </div>
  );
}
