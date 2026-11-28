const KEY = 'arbio.demoNow';
const DEFAULT_NOW = '2026-11-28T10:00:00+01:00';
let override: string | null = null;

const store = (): Storage | null => {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
};

export function setNow(iso: string | null): void {
  override = iso;
  const s = store();
  try { if (iso) s?.setItem(KEY, iso); else s?.removeItem(KEY); } catch { /* storage blocked */ }
}

export function now(): Date {
  let iso = override;
  if (!iso) { try { iso = store()?.getItem(KEY) ?? null; } catch { iso = null; } }
  iso ??= (import.meta.env?.VITE_DEMO_NOW as string | undefined) || DEFAULT_NOW;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date(DEFAULT_NOW) : d;
}
