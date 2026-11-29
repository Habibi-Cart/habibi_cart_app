import { create } from 'zustand';
import { APP_SIZE_KEY, applyAppSize, canSetAppSize, isAppSize, readAppSize, type AppSize } from '../utils/appSize';
import { setAppLayoutFactor } from '../utils/appLayout';

interface AppAppearance {
  size: AppSize;
  retrySize: AppSize;
  changing: boolean;
  error: string;
  setSize: (size: AppSize) => Promise<void>;
}

// Appearance stays outside profile data, backups and Undo history.
const savedSize = readAppSize();
export const useAppAppearance = create<AppAppearance>((set, get) => ({
  size: savedSize, retrySize: savedSize, changing: false, error: '',
  setSize: async size => {
    if (!isAppSize(size) || get().changing) return;
    set({ changing: true, error: '', retrySize: size });
    try {
      await applyAppSize(size);
      set({ size });
      try { localStorage.setItem(APP_SIZE_KEY, size); }
      catch { set({ error: 'App size changed for this session, but could not be saved. Try again to remember it.' }); }
    } catch (error) {
      set({ error: error instanceof Error ? error.message : 'Could not change the app size. Please try again.' });
    } finally { set({ changing: false }); }
  },
}));

export async function initializeAppSize(): Promise<void> {
  if (!canSetAppSize()) {
    useAppAppearance.setState({ size: 'default' });
    setAppLayoutFactor(1, null);
    return;
  }
  try { await applyAppSize(useAppAppearance.getState().size); }
  catch {
    useAppAppearance.setState({ size: 'default', error: 'Could not restore your saved app size. Choose a size to try again.' });
    await applyAppSize('default').catch(() => {});
  }
}
