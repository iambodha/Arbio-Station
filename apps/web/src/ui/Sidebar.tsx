import { Link, useLocation } from 'react-router';
import { Bell } from 'lucide-react';
import { LOCALES, getLocale, setLocale, useT } from '../i18n/i18n';
import { setThemePref, useThemePref } from './theme';
import type { ThemePref } from './theme';
import { StatusDot } from './StatusDot';

export type Tab = 'home' | 'issues' | 'requests' | 'guide' | 'more';
export const NAV: { tab: Tab; to: string }[] = [
  { tab: 'home', to: '.' }, { tab: 'issues', to: 'issues' }, { tab: 'requests', to: 'requests' },
  { tab: 'guide', to: 'guide' }, { tab: 'more', to: 'more' },
];
export const MORE_PAGES = ['more', 'stay', 'station', 'settings', 'emergency', 'history', 'device', 'roadmap'];

/** Pure helper mapping a `/s/:reservationId/<segment>/...` pathname to its active nav tab. */
export function activeTabForPathname(pathname: string): Tab | null {
  const seg = pathname.split('/')[3] ?? '';
  if (seg === '') return 'home';
  if (MORE_PAGES.includes(seg)) return 'more';
  return NAV.some(n => n.tab === seg) ? (seg as Tab) : null;
}

/** Which tab a /s/:reservationId/<segment>/… path belongs to (pages under More keep More active). */
export function useActiveTab(): Tab | null {
  return activeTabForPathname(useLocation().pathname);
}

const THEMES: ThemePref[] = ['light', 'dark', 'system'];
const FOOT = 'ark-focusable rounded-sm text-left hover:text-[var(--ark-text-default)]';

/** Desktop (≥ 640 px): text only, no background or border. */
export function Sidebar({ issuesOpen, unread, onBell }: { issuesOpen: boolean; unread: number; onBell(): void }) {
  const t = useT();
  const active = useActiveTab();
  const theme = useThemePref();
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;

  return (
    <aside className="fixed inset-y-0 left-0 hidden w-[200px] flex-col py-7 pl-9 sm:flex">
      <Link to="." className="ark-focusable ark-t-display-24 self-start rounded-sm">{t('shell.brand')}</Link>
      <nav aria-label={t('shell.nav.label')} className="mt-9">
        <ul className="ark-t-display-16 m-0 flex list-none flex-col gap-3 p-0 text-[var(--ark-text-subtle)]">
          {NAV.map(n => (
            <li key={n.tab} className="relative">
              {active === n.tab && <StatusDot tone="ink" size={5} className="absolute top-1/2 -left-3.5 -translate-y-1/2" />}
              <Link
                to={n.to} aria-current={active === n.tab ? 'page' : undefined}
                className={`ark-focusable inline-flex items-center gap-2 rounded-sm hover:text-[var(--ark-text-default)] ${active === n.tab ? 'font-medium text-[var(--ark-text-default)]' : ''}`}
              >
                {t(`shell.nav.${n.tab}`)}
                {n.tab === 'issues' && issuesOpen && <StatusDot tone="amber" label={t('shell.nav.issuesOpen')} />}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="ark-t-display-14 mt-auto flex flex-col items-start gap-3 text-[var(--ark-text-subtle)]">
        <button type="button" onClick={onBell} className={`${FOOT} inline-flex items-center gap-2`}>
          <Bell size={15} strokeWidth={1.5} aria-hidden />
          {t('shell.bell')}
          {unread > 0 && <span className="ark-t-mono-11uc text-[var(--ark-text-default)]">{unread}</span>}
        </button>
        <Link to="emergency" className="ark-focusable rounded-sm text-red hover:underline">{t('shell.emergency')}</Link>
        <button
          type="button" className={FOOT} aria-label={`${t('shell.theme.label')}: ${t(`shell.theme.${theme}`)}`}
          onClick={() => setThemePref(next)}
        >
          {t(`shell.theme.${theme}`)}
        </button>
        <LanguagePicker />
      </div>
    </aside>
  );
}

/** EN · DE · IT · FR. Exported so Settings can reuse it. */
export function LanguagePicker() {
  const t = useT();
  const cur = getLocale();
  return (
    <div role="group" aria-label={t('shell.language')} className="flex gap-2.5">
      {LOCALES.map(l => (
        <button
          key={l} type="button" lang={l} aria-pressed={l === cur} onClick={() => setLocale(l)}
          aria-label={new Intl.DisplayNames([l], { type: 'language' }).of(l)}
          className={`ark-focusable ark-t-mono-11uc rounded-sm py-0.5 ${l === cur ? 'text-[var(--ark-text-default)] underline underline-offset-4' : 'hover:text-[var(--ark-text-default)]'}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
