import { useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { reportUnauthorized } from '../api';
import { API_URL } from '../config';
import { clearCaches } from '../data/directory';
import { teamLabel } from '../i18n/format';
import { LanguageSwitch, useT } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { createStreamHub, type StreamState } from '../live/stream';
import { StreamProvider, useStreamState } from '../live/StreamProvider';
import { initials, useSession } from '../session/session';
import { Dialog } from '../ui/Dialog';
import { useHotkeys } from './hotkeys';

const NAV: [string, MessageKey, boolean][] = [
  ['/', 'nav.tickets', true],
  ['/decisions', 'nav.decisions', false],
  ['/live', 'nav.live', false],
  ['/buildings', 'nav.buildings', false],
  ['/guest-links', 'nav.links', false],
];

const NAV_CLS = ({ isActive }: { isActive: boolean }) =>
  `ark-focusable shrink-0 rounded-sm px-2 py-1 hover:text-[var(--ark-text-default)] ${isActive ? 'font-medium text-[var(--ark-text-default)]' : 'text-[var(--ark-text-subtle)]'}`;

const LIVE_KEY: Record<StreamState, MessageKey> = { live: 'stream.live', connecting: 'stream.connecting', reconnecting: 'stream.reconnecting', offline: 'stream.offline' };
const LIVE_DOT: Record<StreamState, string> = {
  live: 'bg-[#3fa66b]',
  connecting: 'bg-[var(--ark-amber)]',
  reconnecting: 'bg-[var(--ark-amber)]',
  offline: 'bg-[var(--ark-red)]',
};

export function StreamIndicator() {
  const t = useT();
  const s = useStreamState();
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-[var(--ark-text-subtle)]" title={t('stream.title')}>
      <i aria-hidden className={`inline-block h-[7px] w-[7px] rounded-full ${LIVE_DOT[s]} ${s === 'live' ? 'motion-safe:animate-pulse' : ''}`} />
      {t(LIVE_KEY[s])}
    </span>
  );
}

export const SHORTCUTS: [string, MessageKey][] = [
  ['j / ↓', 'help.next'],
  ['k / ↑', 'help.prev'],
  ['Enter', 'help.open'],
  ['/', 'help.search'],
  ['c', 'help.create'],
  ['n', 'help.note'],
  ['Esc', 'help.back'],
  ['g t', 'help.goTickets'],
  ['g d', 'help.goDecisions'],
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
    t: go('/'),
    d: go('/decisions'),
    l: go('/live'),
    b: go('/buildings'),
  });
  return (
    <div className="flex h-dvh flex-col bg-[var(--ark-background)] text-[var(--ark-text-default)]">
      <a href="#main" className="ark-focusable sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-[var(--ark-background)] focus:px-2">
        {t('shell.skip')}
      </a>
      <header className="ark-t-display-14 flex h-12 shrink-0 items-center gap-3 border-b border-[var(--ark-divider-medium)] px-4">
        <Link to="/" className="ark-focusable shrink-0 rounded-sm font-medium tracking-[-0.01em]">
          arbio <b className="ml-1 rounded bg-[var(--ark-brand)] px-1.5 py-px font-medium text-[var(--ark-dark-100)]">ops</b>
        </Link>
        <nav aria-label={t('shell.nav')} className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {NAV.map(([to, key, end]) => (
            <NavLink key={to} end={end} to={to} className={NAV_CLS}>
              {t(key)}
            </NavLink>
          ))}
        </nav>
        <span className="flex-1" />
        <StreamIndicator />
        <button type="button" onClick={() => setHelp(true)} className="ark-focusable shrink-0 rounded px-1.5 text-[var(--ark-text-subtle)]" aria-label={t('help.title')}>
          ?
        </button>
        <LanguageSwitch />
        <span title={`${s.name} · ${teamLabel(t, s.team)}${s.lead ? ` · ${t('shell.lead')}` : ''}`} aria-label={s.name} className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[var(--ark-background-tint)] text-[11px]">
          {initials(s.name)}
        </span>
        <button type="button" className="ark-focusable shrink-0 text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={s.signOut}>
          {t('auth.signOut')}
        </button>
      </header>
      <main id="main" className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </main>
      {help && <HelpSheet onClose={() => setHelp(false)} />}
    </div>
  );
}

/** The signed-in app: one stream for everything, header, routes. */
export default function Frame() {
  const hub = useMemo(() => {
    clearCaches();
    return createStreamHub({ baseUrl: API_URL, onUnauthorized: reportUnauthorized });
  }, []);
  return (
    <StreamProvider hub={hub}>
      <Chrome />
    </StreamProvider>
  );
}
