import React from 'react';
import type { Profile } from '../../types';
import { AddressJigBadge } from './AddressJigBadge';

export const GenerationTierBadge: React.FC<{ profile: Profile }> = ({ profile }) => {
  if (profile.addressJigMode) return <AddressJigBadge profile={profile} />;
  if (!profile.generationTier) return null;

  return (
    <span
      data-generation-tier={profile.generationTier}
      title={
        profile.creationMethod === 'random'
          ? 'Randomly generated synthetic test data'
          : profile.fallbackReason === 'forced'
          ? 'Fallback explicitly forced'
          : profile.fallbackReason === 'smart_exhausted'
          ? 'Smart variations exhausted'
          : undefined
      }
      className={`inline-block whitespace-nowrap rounded px-1.5 py-0.2 text-[10px] font-medium border ${
        profile.generationTier === 'base_jig'
          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
          : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-400 border-amber-200 dark:border-amber-800'
      }`}
    >
      {profile.creationMethod === 'random' ? 'Random' : profile.generationTier === 'base_jig' ? 'Smart Jig' : 'Fallback'}
    </span>
  );
};
