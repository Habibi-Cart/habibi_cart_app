import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { GenerationPreferences } from '../../data/generationDefaults';
import { useProfileStore } from '../../store/useProfileStore';

export function useGenerationPreference<K extends keyof GenerationPreferences>(key: K): [GenerationPreferences[K], Dispatch<SetStateAction<GenerationPreferences[K]>>] {
  const value = useProfileStore(state => state.generationPreferences[key]);
  const setValue = useCallback((next: SetStateAction<GenerationPreferences[K]>) => {
    useProfileStore.getState().setGenerationPreference(key, next);
  }, [key]);
  return [value, setValue];
}
