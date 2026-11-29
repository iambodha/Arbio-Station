import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { UiStringsProvider, type UiStrings } from '@arbio-station/ui';
import type { ReactNode } from 'react';
import { de } from './de';
import { en, type MessageKey } from './en';

export type OpsLocale = 'en' | 'de';
export const LOCALES: readonly OpsLocale[] = ['en', 'de'];
const STORAGE_KEY = 'arbio-ops.locale';
const DICT: Record<OpsLocale, Record<MessageKey, string>> = { en, de };

const listeners = new Set<() => void>();

function readStored(): OpsLocale | null {
  try {
    const v = globalThis.localStorage?.getItem(STORAGE_KEY);
    return v === 'en' || v === 'de' ? v : null;
  } catch {
    return null;
  }
}

function initial(): OpsLocale {
  const stored = readStored();
  if (stored) return stored;
  const nav = typeof navigator === 'undefined' ? '' : navigator.language ?? '';
  return nav.toLowerCase().startsWith('de') ? 'de' : 'en';
}

let locale: OpsLocale = initial();

export const getLocale = (): OpsLocale => locale;

export function setLocale(next: OpsLocale): void {
  locale = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Private mode: the choice lasts for this tab only.
  }
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  for (const fn of [...listeners]) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export type Vars = Record<string, string | number>;

/** `{name}` placeholders are replaced from `vars`. Missing keys fall back to English. */
export function translate(loc: OpsLocale, key: MessageKey, vars?: Vars): string {
  const raw = DICT[loc][key] ?? en[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export type T = (key: MessageKey, vars?: Vars) => string;

export function useLocale(): OpsLocale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function useT(): T {
  const loc = useLocale();
  return useCallback((key: MessageKey, vars?: Vars) => translate(loc, key, vars), [loc]);
}

/** Has a translation for this key (for optional maps such as event types). */
export const hasKey = (key: string): key is MessageKey => key in en;

export function I18nProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const ui: UiStrings = useMemo(
    () => ({ loading: t('common.loading'), errorTitle: t('common.error'), retry: t('common.retry'), close: t('common.close') }),
    [t],
  );
  return <UiStringsProvider value={ui}>{children}</UiStringsProvider>;
}

export function LanguageSwitch() {
  const loc = useLocale();
  const t = useT();
  return (
    <div role="group" aria-label={t('shell.language')} className="inline-flex overflow-hidden rounded-[7px] border border-[var(--ark-divider-medium)]">
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          aria-pressed={loc === l}
          onClick={() => setLocale(l)}
          className={`ark-focusable px-2 py-0.5 font-mono text-[11px] uppercase ${loc === l ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
