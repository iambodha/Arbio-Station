import { Outlet, ScrollRestoration, createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { DemoSwitcher } from './ui/DemoSwitcher';
import Shell from './ui/Shell';
import Entry from './screens/Entry';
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

function Root() {
  return <><Outlet /><DemoSwitcher /><ScrollRestoration /></>;
}

const router = createBrowserRouter([{
  element: <Root />,
  children: [
    { path: '/', element: <Entry /> },
    {
      path: '/s/:reservationId', element: <Shell />,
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
    },
    { path: '*', element: <NotFound /> },
  ],
}]);

export default function App() {
  return <RouterProvider router={router} />;
}
