import { useState } from 'react';
import type { CardReference, Profile, SavedAddress } from '../../types';
import { addressCardCoverage } from '../../utils/addressCardAssignments';
import { AddressCardAssignmentFields } from './AddressCardAssignmentFields';

/** Keep one picker open while the address list shows every assignment's actual coverage. */
export function AddressCardAssignmentPanel({ addresses, cards, profiles, profileCount, targetIds = [], onChange }: {
  addresses: readonly SavedAddress[]; cards: readonly CardReference[]; profiles: readonly Profile[];
  profileCount: (addressId: string) => number; targetIds?: readonly string[];
  onChange: (addressId: string, value: SavedAddress['cardAssignment']) => void;
}) {
  const [activeId, setActiveId] = useState(addresses[0]?.id ?? '');
  const active = addresses.find(a => a.id === activeId) ?? addresses[0];
  if (!active) return <p className="text-xs text-slate-500">Select profiles with a saved source address to configure their cards.</p>;
  return <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
    <div role="group" aria-label="Address card selections" className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-1.5 dark:border-slate-700">
      {addresses.map(address => {
        const count = profileCount(address.id), coverage = addressCardCoverage(address.cardAssignment, address.id, count, cards, profiles, targetIds);
        return <button type="button" key={address.id} aria-label={`Select address ${address.label}`} aria-pressed={active.id === address.id} onClick={() => setActiveId(address.id)}
          className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${active.id === address.id ? 'border-violet-400 bg-violet-50 text-violet-900 dark:border-violet-600 dark:bg-violet-950/50 dark:text-violet-100' : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
          <span className="block truncate font-semibold" title={address.label}>{address.label}</span>
          <span className="mt-1 block text-slate-500 dark:text-slate-400">{coverage.selected} cards selected · {coverage.assigned}/{count} profiles</span>
          {!!coverage.waiting && <span className="mt-1 block text-amber-700 dark:text-amber-300">{coverage.waiting} waiting for a card</span>}
        </button>;
      })}
    </div>
    <AddressCardAssignmentFields key={active.id} label={active.label} value={active.cardAssignment} cards={cards} sourceAddressId={active.id}
      profileCount={profileCount(active.id)} existingProfiles={profiles} targetIds={targetIds} initiallyExpanded onChange={value => onChange(active.id, value)} />
  </div>;
}
