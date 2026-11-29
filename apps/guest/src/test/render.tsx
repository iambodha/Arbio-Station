/**
 * Test harness: the real routes in a memory router, with the API replaced by a fetch double.
 * Test-only (never imported by product code).
 */
import { cleanup, configure, render } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, vi } from 'vitest';
import { GuestUiStrings, routes } from '../App';
import { initAuth } from '../auth/session';
import { forgetToken, saveToken } from '../auth/token';
import { setLocale } from '../i18n/i18n';

export type FakeResponse = { status?: number; body?: unknown } | ((req: { url: string; init: RequestInit | undefined; body: unknown }) => { status?: number; body?: unknown });
export type Calls = { method: string; path: string; body: unknown; headers: Record<string, string> }[];

/** Routes like 'GET /guest/stay' → response. Unknown routes answer 404. Returns the call log. */
export function fakeApi(routes: Record<string, FakeResponse>): Calls {
  const calls: Calls = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '').split('?')[0] ?? '';
    const method = init?.method ?? 'GET';
    let body: unknown = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        /* raw */
      }
    }
    const headers = Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ method, path, body, headers });
    const r = routes[`${method} ${path}`];
    const res = typeof r === 'function' ? r({ url, init, body }) : r;
    if (!res) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'not found' } }), { status: 404 });
    return new Response(res.body === undefined ? '' : JSON.stringify(res.body), { status: res.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

export function signIn(token: string | null): void {
  forgetToken();
  if (token) saveToken(token);
  initAuth(token);
}

if (typeof window !== 'undefined') window.scrollTo = () => {}; // jsdom has no layout
// Lazy route chunks are transformed on first use; on a busy machine that takes more than 1 s.
configure({ asyncUtilTimeout: 15_000 });

export function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <GuestUiStrings>
      <RouterProvider router={router} />
    </GuestUiStrings>,
  );
  return { ...view, router };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale('en');
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* no storage */
  }
});
