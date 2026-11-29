import type { GuestStay } from '@arbio-station/contracts';
import { useLayoutEffect, useMemo, useState } from 'react';
import { Navigate, Outlet, useLocation, useParams } from 'react-router';
import { useAuth } from '../auth/session';
import { reservationOf } from '../auth/token';
import { isOpen } from '../domain/stage';
import { isNotImplemented } from '../guest-api/errors';
import { useCasesQuery, useNotificationsQuery, useStayQuery } from '../guest-api/queries';
import { initLocale, useT } from '../i18n/i18n';
import { NoAccess, Page } from '../screens/Entry';
import NotificationsPanel from '../screens/NotificationsPanel';
import { StayContext, type StayContextValue } from '../StayContext';
import { BottomTabs } from './BottomTabs';
import { ErrorState } from './ErrorState';
import { Loading } from './Loading';
import { NotYet } from './NotYet';
import { Sheet } from './Sheet';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

/** Same sub-path under another reservation: /s/A/issues → /s/B/issues. */
const swapReservation = (pathname: string, to: string) => pathname.replace(/^\/s\/[^/]+/, `/s/${encodeURIComponent(to)}`);

/**
 * Layout route for /s/:reservationId/*. Needs the guest token from the link; loads the stay from
 * GET /v1/guest/stay and provides useStay(). The reservation always comes from the token (and the
 * stay the API returns for it), never from the path: a wrong path redirects to the right stay.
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
  const stay = useStayQuery();

  if (stay.data && stay.data.reservationId !== reservationId) return <Navigate to={swapReservation(pathname, stay.data.reservationId)} replace />;
  if (stay.data) return <StayFrame stay={stay.data} />;
  return (
    <Page>
      <div className="my-auto">
        {stay.loading ? (
          <Loading />
        ) : isNotImplemented(stay.error) ? (
          <NotYet />
        ) : (
          <>
            <ErrorState message={t('shell.stayError')} onRetry={() => void stay.refresh()} />
            <p className="ark-t-display-14 text-center text-[var(--ark-text-subtle)]">{t('shell.access.emergency')}</p>
          </>
        )}
      </div>
    </Page>
  );
}

function StayFrame({ stay }: { stay: GuestStay }) {
  const reservationId = stay.reservationId;
  useLayoutEffect(() => initLocale(reservationId, stay.language), [reservationId, stay.language]);
  const ctx = useMemo<StayContextValue>(() => ({ stay, reservationId, base: `/s/${encodeURIComponent(reservationId)}` }), [stay, reservationId]);
  return (
    <StayContext.Provider value={ctx}>
      <Frame />
    </StayContext.Provider>
  );
}

function Frame() {
  const t = useT();
  const cases = useCasesQuery();
  const notifications = useNotificationsQuery();
  const [bell, setBell] = useState(false);
  const issuesOpen = cases.data?.some(isOpen) ?? false;
  const unread = notifications.data?.filter((n) => n.readAt === null).length ?? 0;
  return (
    <div className="min-h-dvh">
      <a href="#main" className="ark-focusable sr-only fixed top-2 left-2 z-20 rounded-full bg-[var(--ark-background)] px-4 py-2 focus:not-sr-only">
        {t('shell.skip')}
      </a>
      <Sidebar issuesOpen={issuesOpen} unread={unread} onBell={() => setBell(true)} />
      <TopBar unread={unread} onBell={() => setBell(true)} />
      {/* Screens get a flex column: use my-auto to centre vertically (Home), or just stack. */}
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-[600px] flex-col px-5 pt-6 pb-28 focus:outline-none sm:ml-[200px] sm:min-h-dvh sm:px-8 sm:py-16 lg:mx-auto"
      >
        <Outlet />
      </main>
      <BottomTabs issuesOpen={issuesOpen} />
      <Sheet open={bell} onClose={() => setBell(false)} title={t('notifications.title')}>
        <NotificationsPanel onClose={() => setBell(false)} />
      </Sheet>
    </div>
  );
}
