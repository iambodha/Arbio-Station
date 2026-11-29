import { useState } from 'react';
import { Navigate, Outlet, ScrollRestoration, createBrowserRouter, useLocation, useParams, useRouteError, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { EmptyState, ErrorState } from '@arbio-station/ui';
import { BuildingDetail, BuildingList } from './buildings/Buildings';
import LiveList from './conversations/LiveList';
import GuestLinksPage from './guest-links/GuestLinks';
import { I18nProvider, useT } from './i18n/i18n';
import { SessionGate } from './session/SessionGate';
import Frame from './shell/Frame';
import TicketsHome, { NoSelection } from './tickets/TicketsHome';
import TicketPane from './workspace/TicketPage';

function RouteError() {
  const t = useT();
  console.error(useRouteError());
  return <ErrorState message={t('common.error')} onRetry={() => window.location.reload()} />;
}

function NotFound() {
  const t = useT();
  return <EmptyState title={t('shell.notFound')} />;
}

/** Old links: `/tickets?…` → `/?…`, `/tickets/:id` → `/t/:id`. */
function OldTickets() {
  const { ticketId } = useParams();
  const { search } = useLocation();
  return <Navigate to={ticketId ? `/t/${encodeURIComponent(ticketId)}${search}` : `/${search}`} replace />;
}

function Root() {
  return (
    <I18nProvider>
      <Outlet />
      <ScrollRestoration />
    </I18nProvider>
  );
}

/** Routes (relative to the `/ops` basename). Enrolment is public; everything else is behind the session gate. */
export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      { path: 'enroll/:token', lazy: async () => ({ Component: (await import('./session/Enroll')).default }) },
      {
        element: (
          <SessionGate>
            <Frame />
          </SessionGate>
        ),
        children: [
          {
            errorElement: <RouteError />,
            children: [
              {
                element: <TicketsHome />,
                children: [
                  { index: true, element: <NoSelection /> },
                  { path: 't/:ticketId', element: <TicketPane /> },
                ],
              },
              { path: 'tickets', element: <OldTickets /> },
              { path: 'tickets/:ticketId', element: <OldTickets /> },
              { path: 'decisions', element: <Navigate to="/?view=needs_you" replace /> },
              { path: 'learning', lazy: async () => ({ Component: (await import('./learning/Learning')).default }) },
              { path: 'live', element: <LiveList /> },
              { path: 'live/:conversationId', lazy: async () => ({ Component: (await import('./conversations/LiveSession')).default }) },
              { path: 'buildings', element: <BuildingList /> },
              { path: 'buildings/:buildingId', element: <BuildingDetail /> },
              { path: 'guest-links', element: <GuestLinksPage /> },
              { path: '*', element: <NotFound /> },
            ],
          },
        ],
      },
    ],
  },
];

/** The operator app is served under /ops (vite.config.ts `base`, ARCHITECTURE.md §3). */
export default function App() {
  const [router] = useState(() => createBrowserRouter(routes, { basename: '/ops' }));
  return <RouterProvider router={router} />;
}
