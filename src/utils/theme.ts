export type Theme = 'light' | 'dark';

export function readTheme(): Theme {
  // Light is the default; dark only when chosen.
  try { return localStorage.getItem('habibi-theme') === 'dark' ? 'dark' : 'light'; }
  catch { return 'light'; }
}

export function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export function saveTheme(theme: Theme) {
  applyTheme(theme);
  try { localStorage.setItem('habibi-theme', theme); } catch { /* The active theme still works when storage is unavailable. */ }
}
