import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Outlet, useParams } from 'react-router';
import { clients } from '../clients';
import { useCaseStream } from '../clients/useCaseStream';
import { toGuestView } from '../domain/toGuestView';
import { initLocale, useT } from '../i18n/i18n';
import NotFound from '../screens/NotFound';
import NotificationsPanel from '../screens/NotificationsPanel';
import { StayContext } from '../StayContext';
import { BottomTabs } from './BottomTabs';
import { Sheet } from './Sheet';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

// Kept for existing imports; the theme store lives in ./theme.
export { getThemePref, setThemePref, initTheme } from './theme';
export type { ThemePref } from './theme';

function useUnread(reservationId: string): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => clients.notifications.list(reservationId).then(l => { if (live) setN(l.filter(x => !x.read).length); }, () => {});
    void load();
    const off = clients.notifications.subscribe(() => void load());
    return () => { live = false; off(); };
  }, [reservationId]);
  return n;
}

/** Layout route for /s/:reservationId/*: loads the stay, provides useStay(), renders nav + the centred column. */
export default function Shell() {
  const { reservationId = '' } = useParams();
  const stay = useMemo(() => toGuestView(reservationId), [reservationId]);
  const ctx = useMemo(() => (stay ? { stay, reservationId } : null), [stay, reservationId]);
  useLayoutEffect(() => { if (stay) initLocale(reservationId, stay.locale); }, [reservationId, stay]);
  if (!ctx) return <NotFound kind="booking" />;
  return <StayContext.Provider value={ctx}><Frame reservationId={reservationId} /></StayContext.Provider>;
}

function Frame({ reservationId }: { reservationId: string }) {
  const t = useT();
  const { cases } = useCaseStream(reservationId);
  const issuesOpen = cases.some(c => c.stage !== 'resolved');
  const unread = useUnread(reservationId);
  const [bell, setBell] = useState(false);

  return (
    <div className="min-h-dvh">
      <a href="#main" className="ark-focusable sr-only fixed top-2 left-2 z-20 rounded-full bg-[var(--ark-background)] px-4 py-2 focus:not-sr-only">{t('shell.skip')}</a>
      <Sidebar issuesOpen={issuesOpen} unread={unread} onBell={() => setBell(true)} />
      <TopBar unread={unread} onBell={() => setBell(true)} />
      {/* Screens get a flex column: use my-auto to centre vertically (Home), or just stack. */}
      <main id="main" tabIndex={-1} className="mx-auto focus:outline-none flex min-h-[calc(100dvh-3.5rem)] max-w-[600px] flex-col px-5 pt-6 pb-28 sm:ml-[200px] sm:min-h-dvh sm:px-8 sm:py-16 lg:mx-auto">
        <Outlet />
      </main>
      <BottomTabs issuesOpen={issuesOpen} />
      <Sheet open={bell} onClose={() => setBell(false)} title={t('notifications.title')}>
        <NotificationsPanel onClose={() => setBell(false)} />
      </Sheet>
    </div>
  );
}
