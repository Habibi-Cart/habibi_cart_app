import { useCallback } from 'react';
import { create } from 'zustand';
import { limitedEmailNumbers, normalizeEmailView, type EmailViewPreferences } from '../../utils/emailView';

export const EMAIL_VIEW_KEY = 'habibi-email-view-v1';
type Change<T> = T | ((previous: T) => T);
type Control = Exclude<keyof EmailViewPreferences, 'positions' | 'refreshedAt'>;
interface ViewState {
  preferences: EmailViewPreferences;
  error: string;
  setPreference: <K extends Control>(key: K, value: Change<EmailViewPreferences[K]>) => void;
  rememberScroll: (key: string, top: number) => void;
  markRefreshed: (id: string, timestamp?: number) => void;
  reconcile: (accountIds: readonly string[], groupIds: readonly string[]) => void;
}
function read() {
  try { return normalizeEmailView(JSON.parse(localStorage.getItem(EMAIL_VIEW_KEY) || 'null')); }
  catch { return normalizeEmailView(null); }
}
let timer: ReturnType<typeof setTimeout> | undefined;
const resetsList = new Set<Control>(['search', 'statusFilter', 'providerFilter', 'groupId', 'directoryDomain', 'sortBy', 'direction', 'grouped']);
const schedule = () => { clearTimeout(timer); timer = setTimeout(flushEmailViewPreferences, 150); };
export const useEmailView = create<ViewState>((set, get) => ({
  preferences: read(), error: '',
  setPreference: (key, value) => {
    const before = get().preferences;
    const next = typeof value === 'function' ? value(before[key]) : value;
    if (Object.is(next, before[key])) return;
    set({ preferences: { ...before, [key]: next, ...(resetsList.has(key) ? { positions: { ...before.positions, accounts: 0 } } : {}) } });
    schedule();
  },
  rememberScroll: (key, top) => {
    if (!Number.isFinite(top) || top < 0) return;
    const before = get().preferences, value = Math.min(10000000, Math.round(top));
    if (before.positions[key] === value) return;
    const positions = { ...before.positions }; delete positions[key]; positions[key] = value;
    set({ preferences: { ...before, positions: limitedEmailNumbers(positions, 52, 10000000) } }); schedule();
  },
  markRefreshed: (id, timestamp = Date.now()) => {
    if (!id || !Number.isFinite(timestamp) || timestamp <= 0) return;
    const before = get().preferences, refreshedAt = { ...before.refreshedAt }; delete refreshedAt[id]; refreshedAt[id] = timestamp;
    set({ preferences: { ...before, refreshedAt: limitedEmailNumbers(refreshedAt, 5000, 8640000000000000) } }); schedule();
  },
  reconcile: (accountIds, groupIds) => {
    const ids = new Set(accountIds), before = get().preferences;
    const next = { ...before, selectedId: ids.has(before.selectedId) ? before.selectedId : '', groupId: groupIds.includes(before.groupId) ? before.groupId : '',
      inboxAccountId: ids.has(before.inboxAccountId) ? before.inboxAccountId : '',
      inboxGroupId: groupIds.includes(before.inboxGroupId) ? before.inboxGroupId : '',
      refreshedAt: Object.fromEntries(Object.entries(before.refreshedAt).filter(([id]) => ids.has(id))),
      positions: Object.fromEntries(Object.entries(before.positions).filter(([key]) => !key.startsWith('inbox:') || ids.has(key.slice(6)))) };
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    set({ preferences: next }); schedule();
  }
}));
export function flushEmailViewPreferences() {
  clearTimeout(timer); timer = undefined;
  try { localStorage.setItem(EMAIL_VIEW_KEY, JSON.stringify(normalizeEmailView(useEmailView.getState().preferences))); useEmailView.setState({ error: '' }); }
  catch { useEmailView.setState({ error: 'Email view preferences could not be saved. You can keep using this view.' }); }
}
export function useEmailViewPreference<K extends Control>(key: K) {
  const value = useEmailView(s => s.preferences[key]);
  const update = useCallback((next: Change<EmailViewPreferences[K]>) => useEmailView.getState().setPreference(key, next), [key]);
  return [value, update] as const;
}
