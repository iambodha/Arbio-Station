import './a11y.css';

export const A11Y = [
  { attr: 'data-text', on: 'large', label: 'settings.a11y.text' },
  { attr: 'data-contrast', on: 'high', label: 'settings.a11y.contrast' },
  { attr: 'data-motion', on: 'reduce', label: 'settings.a11y.motion' },
] as const;
const KEY = 'guest.a11y';

function read(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
}

export function isOn(attr: string): boolean {
  return read()[attr] === true;
}

export function setA11y(attr: string, on: boolean): void {
  const item = A11Y.find((a) => a.attr === attr);
  if (!item) return;
  if (on) document.documentElement.setAttribute(attr, item.on); else document.documentElement.removeAttribute(attr);
  try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [attr]: on })); } catch { /* storage blocked: attribute still applies this session */ }
}

// Re-apply on load. Settings is imported by App, so this runs at startup, not only when the page is opened.
if (typeof document !== 'undefined') for (const a of A11Y) if (isOn(a.attr)) document.documentElement.setAttribute(a.attr, a.on);
