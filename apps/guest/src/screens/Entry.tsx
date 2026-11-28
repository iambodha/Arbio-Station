import { useId, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { toGuestView } from '../domain/toGuestView';
import { clearLocaleReservation, useT } from '../i18n/i18n';
import { Button } from '@arbio-station/ui';

/** Full-page frame outside a stay: wordmark top-left, centred column. */
export function Page({ children }: { children: ReactNode }) {
  const t = useT();
  useLayoutEffect(clearLocaleReservation, []); // outside a stay, setLocale must not write to the last guest's key
  return (
    <div className="flex min-h-dvh flex-col px-5 py-5 sm:px-9 sm:py-7">
      <p className="ark-t-display-24">{t('shell.brand')}</p>
      <main id="main" tabIndex={-1} className="mx-auto focus:outline-none flex w-full max-w-[600px] flex-1 flex-col py-10">{children}</main>
    </div>
  );
}

/** "/": booking reference → /s/<reservationId>. Accepts the reservation ID (rsv-…) or the channel's externalId. */
export default function Entry() {
  const t = useT();
  const navigate = useNavigate();
  const id = useId();
  const [ref, setRef] = useState('');
  const [error, setError] = useState(false);

  const submit = () => {
    const stay = ref.trim() ? toGuestView(ref.trim()) : null;
    if (!stay) { setError(true); return; }
    navigate(`/s/${stay.reservationId}`);
  };

  return (
    <Page>
      <form className="my-auto flex flex-col" noValidate onSubmit={e => { e.preventDefault(); submit(); }}>
        <h1 className="ark-t-display-40">{t('shell.entry.title')}</h1>
        <p className="ark-t-display-16 mt-3 text-[var(--ark-text-subtle)]">{t('shell.entry.help')}</p>
        <label htmlFor={id} className="sr-only">{t('shell.entry.label')}</label>
        <input
          id={id} value={ref} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder={t('shell.entry.placeholder')}
          aria-invalid={error} aria-describedby={error ? `${id}-err` : undefined}
          onChange={e => { setRef(e.target.value); setError(false); }}
          className="ark-t-display-18 mt-10 border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-3 outline-none placeholder:text-[var(--ark-text-subtle)] focus:shadow-[0_2px_0_0_var(--ark-text-default)]"
        />
        {error && <p id={`${id}-err`} role="alert" className="ark-t-display-14 mt-3">{t('shell.entry.notFound')}</p>}
        <div className="mt-8"><Button type="submit" size="lg">{t('shell.entry.submit')}</Button></div>
      </form>
    </Page>
  );
}
