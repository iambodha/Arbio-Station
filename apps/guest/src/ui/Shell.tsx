import { ErrorState, Loading, Sheet } from '@arbio-station/ui';
import { Suspense, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { Navigate, Outlet, useLocation, useParams } from 'react-router';
import { guestApi } from '../api/guest';
import { useLoad } from '../api/load';
import { usePoll } from '../api/poll';
import { useAuth } from '../auth/session';
import { reservationOf } from '../auth/token';
import { isOpen } from '../domain/stage';
import { getLocale, initLocale, useT } from '../i18n/i18n';
import { NoAccess, Page } from '../screens/Entry';
import NotificationsPanel from '../screens/NotificationsPanel';
import { StayContext, type StayContextValue, useStay } from '../StayContext';
import { BottomTabs } from './BottomTabs';
import { RequestToast } from './RequestToast';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

/** Same sub-path under another reservation: /s/A/issues → /s/B/issues. */
const swapReservation = (pathname: string, to: string) => pathname.replace(/^\/s\/[^/]+/, `/s/${encodeURIComponent(to)}`);

/**
 * Layout route for /s/:reservationId/*. Needs the guest token from the link; loads the stay from
 * the API and provides useStay(). The reservation always comes from the token, never the path.
 */
export default function Shell() {
  const { token, problem } = useAuth();
  const { reservationId = '' } = useParams();
  const { pathname } = useLocation();
  if (!token) return <NoAccess problem={problem ?? 'missing'} />;
  const own = reservationOf(token);
  if (own && own !== reservationId) return <Navigate to={swapReservation(pathname, own)} replace />;
  return <StayLoader key={token} reservationId={reservationId} />;
}

function StayLoader({ reservationId }: { reservationId: string }) {
  const t = useT();
  const { pathname } = useLocation();
  const stay = useLoad(() => guestApi().stay(), reservationId);

  if (stay.data && stay.data.reservationId !== reservationId) return <Navigate to={swapReservation(pathname, stay.data.reservationId)} replace />;
  if (stay.data) return <StayFrame stay={stay.data} />;
  return (
    <Page>
      <div className="my-auto">
        {stay.loading ? <Loading /> : <ErrorState message={t('shell.stayError')} onRetry={stay.reload} />}
      </div>
    </Page>
  );
}

function StayFrame({ stay }: { stay: StayContextValue['stay'] }) {
  const reservationId = stay.reservationId;
  useLayoutEffect(() => initLocale(reservationId, String(stay.guest.language)), [reservationId, stay.guest.language]);
  const tickets = usePoll(useCallback(() => guestApi().tickets(), []), `tickets:${reservationId}`, { intervalMs: 10_000 });
  const notifications = usePoll(useCallback(() => guestApi().notifications(), []), `notifications:${reservationId}`, { intervalMs: 30_000 });
  useT(); // re-render on a language change so request texts follow it
  const lang = getLocale();
  const requests = usePoll(useCallback(() => guestApi().requests(lang), [lang]), `requests:${reservationId}:${lang}`, { intervalMs: 15_000 });
  const ctx = useMemo<StayContextValue>(() => ({ stay, reservationId, tickets, notifications, requests }), [stay, reservationId, tickets, notifications, requests]);
  return (
    <StayContext.Provider value={ctx}>
      <Frame />
    </StayContext.Provider>
  );
}

function Frame() {
  const t = useT();
  const { tickets, notifications } = useStay();
  const [bell, setBell] = useState(false);
  const issuesOpen = tickets.data?.tickets.some(isOpen) ?? false;
  const unread = notifications.data?.notifications.filter((n) => !n.read).length ?? 0;
  return (
    <div className="min-h-dvh">
      <a href="#main" className="ark-focusable sr-only fixed top-2 left-2 z-20 rounded-full bg-[var(--ark-background)] px-4 py-2 focus:not-sr-only">
        {t('shell.skip')}
      </a>
      <Sidebar issuesOpen={issuesOpen} unread={unread} onBell={() => setBell(true)} />
      <TopBar unread={unread} onBell={() => setBell(true)} />
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-[600px] flex-col px-5 pt-6 pb-28 focus:outline-none sm:ml-[200px] sm:min-h-dvh sm:px-8 sm:py-16 lg:mx-auto"
      >
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
      <BottomTabs issuesOpen={issuesOpen} />
      <RequestToast />
      <Sheet open={bell} onClose={() => setBell(false)} title={t('notifications.title')}>
        <NotificationsPanel onClose={() => setBell(false)} />
      </Sheet>
    </div>
  );
}
