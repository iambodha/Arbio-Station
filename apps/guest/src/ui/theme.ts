import { useSyncExternalStore } from 'react';

// html[data-theme] is always 'light' or 'dark'; 'system' follows the OS.
export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'guest.theme'; // not 'arbio.*', so "Reset demo" keeps it
const subs = new Set<() => void>();
let mem: ThemePref | null = null; // the last choice, so the toggle still cycles when storage is blocked
const dark = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;

export function getThemePref(): ThemePref {
  if (mem) return mem;
  try { const v = localStorage.getItem(KEY); if (v === 'light' || v === 'dark') return v; } catch { /* storage blocked */ }
  return 'system';
}
function apply(p: ThemePref) {
  document.documentElement.dataset.theme = p === 'system' ? (dark() ? 'dark' : 'light') : p;
}
export function setThemePref(p: ThemePref): void {
  mem = p;
  try { localStorage.setItem(KEY, p); } catch { /* storage blocked */ }
  apply(p);
  subs.forEach(cb => cb());
}
/** Call once before the first render (main.tsx). */
export function initTheme(): void {
  apply(getThemePref());
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (getThemePref() === 'system') apply('system'); });
}

const subscribe = (cb: () => void) => { subs.add(cb); return () => void subs.delete(cb); };
/** Current preference; re-renders when any component changes it. */
export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getThemePref, getThemePref);
}
