import { ErrorState, UiStringsProvider } from '@arbio-station/ui';
import { lazy, type ReactNode, useEffect, useState } from 'react';
import { createBrowserRouter, Outlet, ScrollRestoration, useLocation, useRouteError } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { useT } from './i18n/i18n';
import Entry, { Page } from './screens/Entry';
import NotFound from './screens/NotFound';
import Shell from './ui/Shell';

// Route-level code splitting: each screen is its own chunk (Station carries the voice runtime).
const Home = lazy(() => import('./screens/Home'));
const Issues = lazy(() => import('./screens/Issues'));
const IssueDetail = lazy(() => import('./screens/IssueDetail'));
const ReportProblem = lazy(() => import('./screens/ReportProblem'));
const Emergency = lazy(() => import('./screens/Emergency'));
const Requests = lazy(() => import('./screens/Requests'));
const Guide = lazy(() => import('./screens/Guide'));
const More = lazy(() => import('./screens/More'));
const Stay = lazy(() => import('./screens/Stay'));
const Station = lazy(() => import('./screens/Station'));
const Settings = lazy(() => import('./screens/Settings'));

const TITLES: Record<string, string> = {
  issues: 'issues.title',
  'issues/new': 'report.title',
  emergency: 'report.emergency.title',
  requests: 'requests.title',
  guide: 'guide.title',
  more: 'more.title',
  stay: 'stay.title',
  station: 'station.title',
  settings: 'settings.title',
};
export function titleKey(path: string): string {
  if (path === '/') return 'shell.access.title';
  const rest = /^\/s\/[^/]+\/?(.*?)\/?$/.exec(path)?.[1];
  if (rest === undefined) return 'shell.notFound.title';
  if (rest === '') return 'home.title';
  return TITLES[rest] ?? (rest.startsWith('issues/') ? 'issues.detail.title' : 'shell.notFound.title');
}

/** "<Screen> · Arbio", updated on route and locale change. */
function useDocumentTitle() {
  const t = useT();
  const { pathname } = useLocation();
  const title = t(titleKey(pathname)).replace(/\.$/, '');
  useEffect(() => {
    document.title = `${title} · ${t('shell.brand')}`;
  }, [title, t]);
}

function Root() {
  useDocumentTitle();
  return (
    <>
      <Outlet />
      <ScrollRestoration />
    </>
  );
}

/** Render errors (including a chunk that failed to load): a quiet message with "Try again". */
function RouteError({ page }: { page?: boolean }) {
  console.error(useRouteError());
  const body = (
    <div className="my-auto">
      <ErrorState onRetry={() => window.location.reload()} />
    </div>
  );
  return page ? <Page>{body}</Page> : body;
}

export const routes = [
  {
    element: <Root />,
    errorElement: <RouteError page />,
    children: [
      { path: '/', element: <Entry /> },
      {
        path: '/s/:reservationId',
        element: <Shell />,
        children: [
          {
            errorElement: <RouteError />,
            children: [
              { index: true, element: <Home /> },
              { path: 'issues', element: <Issues /> },
              { path: 'issues/new', element: <ReportProblem /> },
              { path: 'issues/:ticketId', element: <IssueDetail /> },
              { path: 'emergency', element: <Emergency /> },
              { path: 'requests', element: <Requests /> },
              { path: 'guide', element: <Guide /> },
              { path: 'more', element: <More /> },
              { path: 'stay', element: <Stay /> },
              { path: 'station', element: <Station /> },
              { path: 'settings', element: <Settings /> },
              { path: '*', element: <NotFound /> },
            ],
          },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
];

/** Words the shared components say, in the guest's language. */
export function GuestUiStrings({ children }: { children: ReactNode }) {
  const t = useT();
  const value = { loading: t('shell.loading'), errorTitle: t('shell.error.title'), retry: t('shell.error.retry'), close: t('shell.close') };
  return <UiStringsProvider value={value}>{children}</UiStringsProvider>;
}

export default function App() {
  const [router] = useState(() => createBrowserRouter(routes));
  return (
    <GuestUiStrings>
      <RouterProvider router={router} />
    </GuestUiStrings>
  );
}
