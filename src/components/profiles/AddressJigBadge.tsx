import type { Profile } from '../../types';

export function AddressJigBadge({ profile }: { profile: Profile }) {
  if (!profile.addressJigMode) return null;
  const advanced = profile.addressJigMode === 'advanced';
  return <span data-address-jig-mode={profile.addressJigMode} title={advanced ? `Advanced band ${profile.addressJigBand || 1}; carrier acceptance and delivery are unverified.` : 'Standard generation rules; this address has not been verified by a carrier.'} className={`inline-block whitespace-nowrap rounded-md border px-2 py-0.5 text-[10px] font-semibold ${advanced ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300' : 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-300'}`}>{advanced ? 'Advanced · Unverified' : 'Standard · Unverified'}</span>;
}
