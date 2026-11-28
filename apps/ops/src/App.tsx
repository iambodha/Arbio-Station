import { ScrollRestoration, Outlet, createBrowserRouter, useRouteError } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { EmptyState, ErrorState } from '@arbio-station/ui';
import StaffApp from './StaffApp';
import OperationsSheet from './operations/OperationsSheet';
import CaseWorkspace from './case-workspace/CaseWorkspace';

function RouteError() {
  console.error(useRouteError());
  return <ErrorState onRetry={() => window.location.reload()} />;
}

function NotFound() {
  return <EmptyState title="Page not found." />;
}

/** The operator app is served under /ops (see vite.config.ts `base`). */
const router = createBrowserRouter([{
  element: <><Outlet /><ScrollRestoration /></>,
  errorElement: <RouteError />,
  children: [{
    path: '/', element: <StaffApp />,
    children: [{
      errorElement: <RouteError />,
      children: [
        { index: true, element: <OperationsSheet /> },
        { path: 'cases/:caseId', element: <CaseWorkspace /> },
        { path: '*', element: <NotFound /> },
      ],
    }],
  }],
}], { basename: '/ops' });

export default function App() {
  return <RouterProvider router={router} />;
}
