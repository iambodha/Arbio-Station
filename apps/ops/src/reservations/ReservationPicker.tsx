import { useEffect, useId, useState } from 'react';
import type { ReservationSummary } from '@arbio-station/api-client';
import { staff } from '../api';
import { dateOnly, label } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';
import { field, Spinner } from '../ui/chips';
import { errorMessage } from '../ui/errors';

/** Search the PMS reservations (`GET /reservations?q=`): guest name, booking ref, id or unit. */
export function ReservationPicker({ value, onChange, autoFocus = false }: { value: ReservationSummary | null; onChange(r: ReservationSummary | null): void; autoFocus?: boolean }) {
  const t = useT();
  const id = useId();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<readonly ReservationSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const needle = q.trim();
    if (needle.length < 2) {
      setResults(null);
      setError(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      setBusy(true);
      staff()
        .reservations({ q: needle, limit: 10 })
        .then(
          (r) => live && (setResults(r.data), setError(null)),
          (e: unknown) => live && setError(e),
        )
        .finally(() => live && setBusy(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  if (value)
    return (
      <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--ark-divider-medium)] px-3 py-2 text-[13px]">
        <ReservationLine r={value} />
        <button type="button" className="ark-focusable shrink-0 text-[var(--ark-text-subtle)] underline underline-offset-4" onClick={() => onChange(null)}>
          {t('common.change')}
        </button>
      </div>
    );

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs text-[var(--ark-text-subtle)]">{t('reservations.search')}</label>
      <div className="relative">
        <input
          id={id}
          type="search"
          className={field}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('reservations.placeholder')}
          // biome-ignore lint/a11y/noAutofocus: first field of a dialog the operator just opened.
          autoFocus={autoFocus}
          aria-describedby={`${id}-hint`}
        />
        {busy && <span className="absolute right-2 top-2.5"><Spinner /></span>}
      </div>
      <span id={`${id}-hint`} className="text-[11px] text-[var(--ark-text-subtle)]">{t('reservations.hint')}</span>
      {error ? <p role="alert" className="text-[13px] text-[var(--ark-red)]">{errorMessage(t, error)}</p> : null}
      {results && results.length === 0 && <p className="text-[13px] text-[var(--ark-text-subtle)]">{t('reservations.none')}</p>}
      {results && results.length > 0 && (
        <ul className="m-0 flex max-h-64 list-none flex-col overflow-auto rounded-lg border border-[var(--ark-divider-medium)] p-0" aria-label={t('reservations.results')}>
          {results.map((r) => (
            <li key={r.reservationId} className="border-b border-[var(--ark-divider)] last:border-b-0">
              <button type="button" className="ark-focusable w-full px-3 py-2 text-left text-[13px] hover:bg-[var(--ark-background-tint)]" onClick={() => onChange(r)}>
                <ReservationLine r={r} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <span className="sr-only" aria-live="polite">{results ? t('reservations.count', { n: results.length }) : ''}</span>
    </div>
  );
}

export function ReservationLine({ r }: { r: ReservationSummary }) {
  const t = useT();
  const loc = useLocale();
  return (
    <span className="flex flex-col">
      <span className="font-medium">
        {r.guestName} <span className="font-mono text-[11px] text-[var(--ark-text-subtle)]">{r.bookingRef ?? r.reservationId}</span>
      </span>
      <span className="text-[var(--ark-text-subtle)]">
        {r.unitName} · {dateOnly(r.checkIn, loc)} – {dateOnly(r.checkOut, loc)} · {label(t, 'reservationStatus', r.status)}
      </span>
    </span>
  );
}
