import { useEffect } from 'react';
import { Outlet, ScrollRestoration, createBrowserRouter, useLocation, useRouteError } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { DemoSwitcher } from './ui/DemoSwitcher';
import Shell from './ui/Shell';
import Entry, { Page } from './screens/Entry';
import { useT } from './i18n/i18n';
import { ErrorState } from './ui/ErrorState';
import NotFound from './screens/NotFound';
import Home from './screens/Home';
import Issues from './screens/Issues';
import IssueDetail from './screens/IssueDetail';
import ReportProblem from './screens/ReportProblem';
import Emergency from './screens/Emergency';
import Requests from './screens/Requests';
import Guide from './screens/Guide';
import More from './screens/More';
import Stay from './screens/Stay';
import History from './screens/History';
import Station from './screens/Station';
import Device from './screens/Device';
import Settings from './screens/Settings';
import Roadmap from './screens/Roadmap';
import StaffApp from './staff/StaffApp';
import Inbox from './staff/Inbox';
import TicketTree from './staff/TicketTree';
import { BuildingDetail, BuildingList } from './staff/Buildings';

const TITLES: Record<string, string> = {
  issues: 'issues.title', 'issues/new': 'report.title', emergency: 'report.emergency.title', requests: 'requests.title',
  guide: 'guide.title', more: 'more.title', stay: 'stay.title', history: 'history.title', station: 'station.title',
  device: 'device.title', settings: 'settings.title', roadmap: 'more.roadmap.title',
};
function titleKey(path: string): string {
  if (path === '/') return 'shell.entry.title';
  const rest = /^\/s\/[^/]+\/?(.*?)\/?$/.exec(path)?.[1];
  if (rest === undefined) return 'shell.notFound.title';
  if (rest === '') return 'home.title';
  return TITLES[rest] ?? (rest.startsWith('issues/') ? 'issues.detail.title' : 'shell.notFound.title');
}

/** "<Screen> · Arbio", updated on route and locale change. */
function useDocumentTitle() {
  const t = useT();
  const { pathname } = useLocation();
  const staff = pathname.startsWith('/staff');
  const title = t(titleKey(pathname)).replace(/\.$/, '');
  useEffect(() => { if (!staff) document.title = `${title} · ${t('shell.brand')}`; }, [title, t, staff]);
}

function Root() {
  useDocumentTitle();
  return <><Outlet /><DemoSwitcher /><ScrollRestoration /></>;
}

/** Render errors: a quiet message with "Try again" (reload). Inside a stay the nav stays visible. */
function RouteError({ page }: { page?: boolean }) {
  console.error(useRouteError());
  const body = <div className="my-auto"><ErrorState onRetry={() => window.location.reload()} /></div>;
  return page ? <Page>{body}</Page> : body;
}

const router = createBrowserRouter([{
  element: <Root />,
  errorElement: <RouteError page />,
  children: [
    { path: '/', element: <Entry /> },
    {
      path: '/s/:reservationId', element: <Shell />,
      children: [{
        errorElement: <RouteError />,
        children: [
          { index: true, element: <Home /> },
          { path: 'issues', element: <Issues /> },
          { path: 'issues/new', element: <ReportProblem /> },
          { path: 'issues/:caseId', element: <IssueDetail /> },
          { path: 'emergency', element: <Emergency /> },
          { path: 'requests', element: <Requests /> },
          { path: 'guide', element: <Guide /> },
          { path: 'more', element: <More /> },
          { path: 'stay', element: <Stay /> },
          { path: 'history', element: <History /> },
          { path: 'station', element: <Station /> },
          { path: 'device', element: <Device /> },
          { path: 'settings', element: <Settings /> },
          { path: 'roadmap', element: <Roadmap /> },
          { path: '*', element: <NotFound /> },
        ],
      }],
    },
    {
      path: '/staff', element: <StaffApp />,
      children: [{
        errorElement: <RouteError />,
        children: [
          { index: true, element: <Inbox /> },
          { path: 'tickets/:ticketId', element: <TicketTree /> },
          { path: 'buildings', element: <BuildingList /> },
          { path: 'buildings/:buildingId', element: <BuildingDetail /> },
          { path: '*', element: <NotFound /> },
        ],
      }],
    },
    { path: '*', element: <NotFound /> },
  ],
}]);

export default function App() {
  return <RouterProvider router={router} />;
}
