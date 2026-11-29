import { useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Search } from 'lucide-react';
import { reportUnauthorized } from '../api';
import { StationPill } from '../agent/StationPill';
import { API_URL } from '../config';
import { clearCaches } from '../data/directory';
import { InboxProvider } from '../decisions/InboxProvider';
import { teamLabel } from '../i18n/format';
import { LanguageSwitch, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { createStreamHub, type StreamState } from '../live/stream';
import { StreamProvider, useStreamState } from '../live/StreamProvider';
import { initials, useSession } from '../session/session';
import { Dialog } from '../ui/Dialog';
import { Menu, menuItem } from '../ui/Menu';
import { SEARCH_EVENT } from '../tickets/TicketsHome';
import { useHotkeys } from './hotkeys';

const NAV_CLS = ({ isActive }: { isActive: boolean }) =>
  `ark-focusable inline-flex h-8 shrink-0 items-center rounded-full px-3 transition-colors ${isActive ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]'}`;

const LIVE_KEY: Record<StreamState, MessageKey> = { live: 'stream.live', connecting: 'stream.connecting', reconnecting: 'stream.reconnecting', offline: 'stream.offline' };
const LIVE_DOT: Record<StreamState, string> = {
  live: 'bg-[#3fa66b]',
  connecting: 'bg-[var(--ark-amber)]',
  reconnecting: 'bg-[var(--ark-amber)]',
  offline: 'bg-[var(--ark-red)]',
};

/** Live-updates state: a quiet dot; the word only when something is wrong. */
export function StreamIndicator() {
  const t = useT();
  const s = useStreamState();
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--ark-text-subtle)]" title={`${t('stream.title')}: ${t(LIVE_KEY[s])}`}>
      <i aria-hidden className={`inline-block h-[7px] w-[7px] rounded-full ${LIVE_DOT[s]}`} />
      <span className={s === 'live' ? 'sr-only' : ''}>{t(LIVE_KEY[s])}</span>
    </span>
  );
}

export const SHORTCUTS: [string, MessageKey][] = [
  ['j / k', 'help.next'],
  ['Enter', 'help.open'],
  ['c', 'help.confirm'],
  ['x', 'help.reject'],
  ['/', 'help.search'],
  ['n', 'help.create'],
  ['Esc', 'help.back'],
  ['g t', 'help.goTickets'],
  ['g l', 'help.goLive'],
  ['g b', 'help.goBuildings'],
  ['?', 'help.help'],
];

export function HelpSheet({ onClose }: { onClose(): void }) {
  const t = useT();
  return (
    <Dialog title={t('help.title')} onClose={onClose}>
      <dl className="m-0 grid grid-cols-[88px_1fr] gap-x-3 gap-y-2.5 text-[14px]">
        {SHORTCUTS.map(([k, key]) => (
          <div key={k} className="contents">
            <dt>
              <kbd className="rounded-[5px] bg-[var(--ark-background-tint)] px-1.5 py-0.5 font-mono text-[12px]">{k}</kbd>
            </dt>
            <dd className="m-0">{t(key)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

const onTickets = (path: string) => path === '/' || path.startsWith('/t/');

function Chrome() {
  const t = useT();
  const s = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [help, setHelp] = useState(false);
  const [g, setG] = useState(false);
  const go = (path: string) => () => {
    if (!g) return false;
    setG(false);
    navigate(path);
  };
  const search = () => {
    if (onTickets(pathname)) window.dispatchEvent(new Event(SEARCH_EVENT));
    else navigate('/', { state: { focusSearch: true } });
  };
  useHotkeys({
    '?': () => setHelp(true),
    '/': () => {
      if (onTickets(pathname)) return false;
      search();
    },
    g: () => {
      setG(true);
      setTimeout(() => setG(false), 1200);
    },
    t: go('/'),
    l: go('/live'),
    b: go('/buildings'),
  });
  const who = `${s.name} · ${teamLabel(t, s.team)}${s.lead ? ` · ${t('shell.lead')}` : ''}`;
  return (
    <div className="flex h-dvh flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <a href="#main" className="ark-focusable sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-[var(--ark-background)] focus:px-2">
        {t('shell.skip')}
      </a>
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-[var(--ark-divider)] px-3 text-[14px] sm:gap-3 sm:px-5">
        <Link to="/" className="ark-focusable mr-2 inline-flex shrink-0 items-center gap-1.5 rounded-sm text-[16px] font-medium tracking-[-0.02em]">
          arbio <b className="rounded-[5px] bg-[var(--ark-brand)] px-1.5 text-[12px] font-medium leading-[18px] text-[var(--ark-dark-100)]">ops</b>
        </Link>
        <nav aria-label={t('shell.nav')} className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          <NavLink to="/" className={() => NAV_CLS({ isActive: onTickets(pathname) })}>{t('nav.tickets')}</NavLink>
          <NavLink to="/live" className={NAV_CLS}>{t('nav.live')}</NavLink>
          <NavLink to="/buildings" className={NAV_CLS}>{t('nav.buildings')}</NavLink>
          {s.lead && <NavLink to="/learning" className={NAV_CLS}>{t('nav.learning')}</NavLink>}
        </nav>
        <span className="flex-1" />
        <StationPill />
        <button type="button" onClick={search} aria-label={t('sheet.search')} title={`${t('sheet.search')} (/)`} className="ark-focusable grid h-8 w-8 shrink-0 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)] hover:text-[var(--ark-text-default)]">
          <Search size={16} aria-hidden />
        </button>
        <StreamIndicator />
        <Menu
          label={who}
          triggerClass="ark-focusable grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--ark-text-default)] text-[11px] font-medium text-[var(--ark-background)]"
          width="w-[240px]"
          trigger={initials(s.name)}
        >
          {(close) => (
            <>
              <p className="m-0 px-2.5 pb-2 pt-1.5 text-[13px]">
                <span className="block font-medium">{s.name}</span>
                <span className="block text-[12px] text-[var(--ark-text-subtle)]">
                  {teamLabel(t, s.team)}
                  {s.lead ? ` · ${t('shell.lead')}` : ''}
                </span>
              </p>
              <div className="flex items-center justify-between gap-3 px-2.5 py-1.5">
                <span>{t('shell.language')}</span>
                <LanguageSwitch />
              </div>
              <div className="my-1 border-t border-[var(--ark-divider)]" />
              <Link role="menuitem" to="/guest-links" className={menuItem} onClick={close}>{t('nav.links')}</Link>
              <button
                type="button"
                role="menuitem"
                className={menuItem}
                onClick={() => {
                  close();
                  setHelp(true);
                }}
              >
                {t('help.title')}
              </button>
              <div className="my-1 border-t border-[var(--ark-divider)]" />
              <button type="button" role="menuitem" className={menuItem} onClick={s.signOut}>{t('auth.signOut')}</button>
            </>
          )}
        </Menu>
      </header>
      <main id="main" className="flex min-h-0 flex-1 flex-col overflow-auto">
        <Outlet />
      </main>
      {help && <HelpSheet onClose={() => setHelp(false)} />}
    </div>
  );
}

/** The signed-in app: one stream and one inbox for everything, the top bar, routes. */
export default function Frame() {
  const hub = useMemo(() => {
    clearCaches();
    return createStreamHub({ baseUrl: API_URL, onUnauthorized: reportUnauthorized });
  }, []);
  return (
    <StreamProvider hub={hub}>
      <InboxProvider>
        <Chrome />
      </InboxProvider>
    </StreamProvider>
  );
}
