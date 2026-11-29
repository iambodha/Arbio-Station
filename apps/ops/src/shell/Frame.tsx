import { useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { MoreHorizontal } from 'lucide-react';
import { reportUnauthorized } from '../api';
import { StationStrip } from '../agent/StationStrip';
import { API_URL } from '../config';
import { clearCaches } from '../data/directory';
import { InboxProvider, useInbox } from '../decisions/InboxProvider';
import { teamLabel } from '../i18n/format';
import { LanguageSwitch, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { createStreamHub, type StreamState } from '../live/stream';
import { StreamProvider, useStreamState } from '../live/StreamProvider';
import { initials, useSession } from '../session/session';
import { Dialog } from '../ui/Dialog';
import { Menu, menuItem } from '../ui/Menu';
import { useHotkeys } from './hotkeys';

const NAV_CLS = ({ isActive }: { isActive: boolean }) =>
  `ark-focusable inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 transition-colors ${isActive ? 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]'}`;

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
  ['x', 'help.reject'],
  ['/', 'help.search'],
  ['c', 'help.create'],
  ['n', 'help.note'],
  ['Esc', 'help.back'],
  ['g d', 'help.goDecisions'],
  ['g t', 'help.goTickets'],
  ['g l', 'help.goLive'],
  ['g b', 'help.goBuildings'],
  ['?', 'help.help'],
];

export function HelpSheet({ onClose }: { onClose(): void }) {
  const t = useT();
  return (
    <Dialog title={t('help.title')} onClose={onClose}>
      <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-[13px]">
        {SHORTCUTS.map(([k, key]) => (
          <div key={k} className="contents">
            <dt>
              <kbd className="rounded-[3px] border border-[var(--ark-divider-strong)] px-1.5 font-mono text-[11px]">{k}</kbd>
            </dt>
            <dd className="m-0">{t(key)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function InboxBadge() {
  const { cards } = useInbox();
  const n = cards?.length ?? 0;
  if (!n) return null;
  return <span className="min-w-[18px] rounded-full bg-[var(--ark-brand)] px-1.5 text-center font-mono text-[11px] leading-[18px] text-[var(--ark-dark-100)]">{n}</span>;
}

function Chrome() {
  const t = useT();
  const s = useSession();
  const navigate = useNavigate();
  const [help, setHelp] = useState(false);
  const [g, setG] = useState(false);
  const go = (path: string) => () => {
    if (!g) return false;
    setG(false);
    navigate(path);
  };
  useHotkeys({
    '?': () => setHelp(true),
    g: () => {
      setG(true);
      setTimeout(() => setG(false), 1200);
    },
    t: go('/tickets'),
    d: go('/'),
    l: go('/live'),
    b: go('/buildings'),
  });
  return (
    <div className="flex h-dvh flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <a href="#main" className="ark-focusable sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-[var(--ark-background)] focus:px-2">
        {t('shell.skip')}
      </a>
      <header className="ark-t-display-14 flex h-14 shrink-0 items-center gap-2 border-b border-[var(--ark-divider)] px-4 sm:gap-4 sm:px-6">
        <Link to="/" className="ark-focusable mr-1 shrink-0 rounded-sm font-medium tracking-[-0.01em]">
          arbio <b className="ml-0.5 rounded bg-[var(--ark-brand)] px-1.5 py-px font-medium text-[var(--ark-dark-100)]">ops</b>
        </Link>
        <nav aria-label={t('shell.nav')} className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          <NavLink end to="/" className={NAV_CLS}>
            {t('nav.confirm')}
            <InboxBadge />
          </NavLink>
          <NavLink to="/tickets" className={NAV_CLS}>{t('nav.tickets')}</NavLink>
          <NavLink to="/live" className={NAV_CLS}>{t('nav.live')}</NavLink>
          <NavLink to="/buildings" className={NAV_CLS}>{t('nav.buildings')}</NavLink>
          {s.lead && <NavLink to="/learning" className={NAV_CLS}>{t('nav.learning')}</NavLink>}
        </nav>
        <span className="flex-1" />
        <StreamIndicator />
        <Menu label={t('shell.more')} triggerClass="ark-focusable grid h-8 w-8 shrink-0 place-items-center rounded-full text-[var(--ark-text-subtle)] hover:bg-[var(--ark-background-tint)]" trigger={<MoreHorizontal size={18} aria-hidden />}>
          {(close) => (
            <>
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
              <div className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-[var(--ark-text-subtle)] sm:hidden">
                <span>{t('shell.language')}</span>
                <LanguageSwitch />
              </div>
              <div className="my-1 border-t border-[var(--ark-divider)]" />
              <p className="m-0 px-2.5 py-1.5 text-[12px] text-[var(--ark-text-subtle)]">
                {s.name} · {teamLabel(t, s.team)}
                {s.lead ? ` · ${t('shell.lead')}` : ''}
              </p>
            </>
          )}
        </Menu>
        <span className="max-sm:hidden">
          <LanguageSwitch />
        </span>
        <span title={`${s.name} · ${teamLabel(t, s.team)}${s.lead ? ` · ${t('shell.lead')}` : ''}`} aria-label={s.name} className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--ark-background-tint)] text-[11px] max-sm:hidden">
          {initials(s.name)}
        </span>
        <button type="button" className="ark-focusable shrink-0 rounded-sm text-[12px] text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]" onClick={s.signOut}>
          {t('auth.signOut')}
        </button>
      </header>
      <StationStrip />
      <main id="main" className="flex min-h-0 flex-1 flex-col overflow-auto">
        <Outlet />
      </main>
      {help && <HelpSheet onClose={() => setHelp(false)} />}
    </div>
  );
}

/** The signed-in app: one stream and one inbox for everything, header, Station strip, routes. */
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
