import { setAppLayoutFactor } from './appLayout';

export const APP_SIZE_KEY = 'habibi-app-size';
export const APP_SIZES = [
  { value: 'compact', label: 'Compact', factor: 0.9, description: 'More room on screen' },
  { value: 'default', label: 'Default', factor: 1, description: 'Original app size' },
  { value: 'comfortable', label: 'Comfortable', factor: 1.15, description: 'Larger text and controls' },
] as const;
export type AppSize = typeof APP_SIZES[number]['value'];

export function isAppSize(value: unknown): value is AppSize {
  return APP_SIZES.some(option => option.value === value);
}

export function readAppSize(): AppSize {
  try {
    const saved = localStorage.getItem(APP_SIZE_KEY);
    return isAppSize(saved) ? saved : 'default';
  } catch { return 'default'; }
}

export function canSetAppSize(): boolean {
  return typeof window !== 'undefined' && typeof window.desktopApp?.setAppSize === 'function';
}

export async function applyAppSize(size: AppSize): Promise<void> {
  if (!isAppSize(size) || !canSetAppSize()) throw new Error('App sizing is available in the desktop app.');
  const result = await window.desktopApp!.setAppSize!(size);
  if (result.error || result.value !== APP_SIZES.find(option => option.value === size)!.factor) {
    throw new Error(result.error || 'Could not change the app size. Please try again.');
  }
  setAppLayoutFactor(result.value, result.viewport);
}
