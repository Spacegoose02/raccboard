import { useSyncExternalStore } from 'react';

const KEY = 'rackboard.settings';
const listeners = new Set();
let state = load();
// Older web versions saved the session token here; the browser only needs its HttpOnly cookie.
if (state.authToken && !(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.())) {
  state = { ...state, authToken: '' };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage blocked */ }
}

function load() {
  try { return { theme: 'dark', serverUrl: '', authToken: '', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { theme: 'dark', serverUrl: '', authToken: '' }; }
}

export function getSettings() { return state; }

export function updateSettings(patch) {
  state = { ...state, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage blocked */ }
  applyTheme();
  listeners.forEach((l) => l());
}

export function applyTheme() {
  document.documentElement.dataset.theme = state.theme || 'dark';
  // Match the browser/OS status bar to the theme.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--topbar').trim() || '#1d2125';
}

export function useSettings() {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => state);
}
