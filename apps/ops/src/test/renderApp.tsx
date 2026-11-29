/** TEST ONLY: render the real app routes in a memory router against a fake API. */
import { render } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { vi } from 'vitest';
import { makeStaffClient, setStaffClient } from '../api';
import { routes } from '../App';
import { setLocale, type OpsLocale } from '../i18n/i18n';
import type { FakeApi } from './fakeApi';

export function renderApp(path: string, api: FakeApi, locale: OpsLocale = 'en') {
  vi.stubGlobal('fetch', api.fetch);
  setStaffClient(makeStaffClient((i, init) => api.fetch(i, init)));
  setLocale(locale);
  const router = createMemoryRouter(routes, { initialEntries: [`/ops${path}`], basename: '/ops' });
  const utils = render(<RouterProvider router={router} />);
  return { ...utils, router };
}
