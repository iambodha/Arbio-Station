import type { ReactNode } from 'react';
import { useLayoutEffect } from 'react';
import { Navigate } from 'react-router';
import { type AuthProblem, useAuth } from '../auth/session';
import { reservationOf } from '../auth/token';
import { initBrowserLocale, useT } from '../i18n/i18n';

/** Full-page frame outside a stay: wordmark top-left, centred column. */
export function Page({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <div className="flex min-h-dvh flex-col px-5 py-5 sm:px-9 sm:py-7">
      <p className="ark-t-display-24">{t('shell.brand')}</p>
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-[600px] flex-1 flex-col py-10 focus:outline-none">
        {children}
      </main>
    </div>
  );
}

/**
 * No usable guest link in this tab. Shown at "/" without a token, and inside a stay when the API
 * refused the token (expired or revoked link). There is no lookup by booking reference.
 */
export function NoAccess({ problem }: { problem: AuthProblem }) {
  const t = useT();
  useLayoutEffect(initBrowserLocale, []);
  return (
    <Page>
      <div className="my-auto flex flex-col gap-4">
        <h1 className="ark-t-display-40">{t('shell.access.title')}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t(`shell.access.${problem}`)}</p>
        <p className="ark-t-display-14 mt-4 text-[var(--ark-text-subtle)]">{t('shell.access.emergency')}</p>
      </div>
    </Page>
  );
}

/** "/": with a link in this tab, go to that stay; otherwise explain where the link is. */
export default function Entry() {
  const { token, problem } = useAuth();
  const reservationId = token ? reservationOf(token) : null;
  if (reservationId) return <Navigate to={`/s/${encodeURIComponent(reservationId)}`} replace />;
  return <NoAccess problem={problem ?? 'invalid'} />;
}
