import type { ReactNode } from 'react';
import { ApiClientError, signInWithBookingRef } from '@arbio-station/api-client';
import { Button } from '@arbio-station/ui';
import { type FormEvent, useId, useLayoutEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { API_URL } from '../config';
import { type AuthProblem, initAuth, useAuth } from '../auth/session';
import { reservationOf, saveToken } from '../auth/token';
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

const INPUT =
  'ark-t-display-16 w-full border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)] focus:border-b-2';

/**
 * Sign in with booking reference + last name (POST /guest/sessions). The API answers with the same
 * token a guest link carries, so it is stored exactly like one and we go to that stay. A guessed
 * reference alone reveals nothing; every miss gets the same message.
 */
function BookingForm() {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const [bookingRef, setBookingRef] = useState('');
  const [lastName, setLastName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'denied' | 'tooMany' | 'failed' | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !bookingRef.trim() || !lastName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { reservationId, token } = await signInWithBookingRef({ baseUrl: API_URL }, { bookingRef: bookingRef.trim(), lastName: lastName.trim() });
      saveToken(token);
      initAuth(token);
      void navigate(`/s/${encodeURIComponent(reservationId)}`, { replace: true });
    } catch (err) {
      const status = err instanceof ApiClientError ? err.status : 0;
      setError(status === 401 ? 'denied' : status === 429 ? 'tooMany' : 'failed');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="mt-6 flex flex-col gap-5" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="ark-t-display-20">
        {t('shell.booking.title')}
      </h2>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-ref`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">
          {t('shell.booking.ref')}
        </label>
        <input
          id={`${id}-ref`}
          name="bookingRef"
          value={bookingRef}
          onChange={(e) => setBookingRef(e.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          required
          maxLength={64}
          className={INPUT}
        />
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-name`} className="ark-t-display-14 text-[var(--ark-text-subtle)]">
          {t('shell.booking.lastName')}
        </label>
        <input
          id={`${id}-name`}
          name="lastName"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          autoComplete="family-name"
          required
          maxLength={100}
          className={INPUT}
        />
      </div>
      {error && (
        <p role="alert" className="ark-t-display-14">
          {t(`shell.booking.error.${error}`)}
        </p>
      )}
      <Button type="submit" size="lg" disabled={busy} className="self-start">
        {t('shell.booking.submit')}
      </Button>
    </form>
  );
}

/**
 * No usable guest access in this tab. Shown at "/" without a token, and inside a stay when the API
 * refused the token (expired or revoked link). The guest can open their link, or sign in with the
 * booking reference and last name (BookingForm).
 */
export function NoAccess({ problem }: { problem: AuthProblem }) {
  const t = useT();
  useLayoutEffect(initBrowserLocale, []);
  return (
    <Page>
      <div className="my-auto flex flex-col gap-4">
        <h1 className="ark-t-display-40">{t('shell.access.title')}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{t(`shell.access.${problem}`)}</p>
        <BookingForm />
        <p className="ark-t-display-14 mt-4 text-[var(--ark-text-subtle)]">{t('shell.access.emergency')}</p>
      </div>
    </Page>
  );
}

/** "/": with a token in this tab, go to that stay; otherwise the link hint and the booking-reference form. */
export default function Entry() {
  const { token, problem } = useAuth();
  const reservationId = token ? reservationOf(token) : null;
  if (reservationId) return <Navigate to={`/s/${encodeURIComponent(reservationId)}`} replace />;
  return <NoAccess problem={problem ?? 'invalid'} />;
}
