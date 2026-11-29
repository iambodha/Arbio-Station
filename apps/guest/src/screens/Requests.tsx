import type { GuestRequest, GuestRequestKind } from '@arbio-station/api-client';
import { Button, Divider, type DotTone, ErrorState, Loading, StatusDot, TextLink } from '@arbio-station/ui';
import { useCallback, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { guestApi, newIntentId } from '../api/guest';
import { usePoll } from '../api/poll';
import { nextDay, nightsBetween, stayDay } from '../domain/stay';
import { formatDate, formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { StaleNote } from '../ui/StaleNote';

const TONE: Record<GuestRequest['status'], DotTone> = { received: 'amber', approved: 'ink', declined: 'ring' };
const FIELD = 'ark-focusable ark-t-display-18 border-b border-[var(--ark-divider-strong)] bg-transparent py-2';
const NOTE = 'ark-t-display-14 text-[var(--ark-text-subtle)]';
const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** "11:00" + hours → "13:00" (clamped to the same day). */
export function shiftTime(hhmm: string, hours: number): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]) + hours;
  if (h < 0 || h > 23) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** Requests the API supports (GuestRequestKind), sent as POST /guest/intents. No prices: staff confirm. */
export default function Requests() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const [params] = useSearchParams();
  const list = usePoll(useCallback(() => guestApi().requests(), []), `requests:${reservationId}`, { intervalMs: 30_000 });
  const status = stay.stay.status;
  const kinds: GuestRequestKind[] = [
    ...(status === 'upcoming' ? (['guest_requests_early_checkin'] as const) : []),
    ...(status !== 'departed' ? (['guest_requests_late_checkout', 'guest_requests_extension'] as const) : []),
  ];
  const [open, setOpen] = useState<string | null>(params.get('kind'));
  const requests = [...(list.data?.requests ?? [])].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  return (
    <div className="flex flex-col gap-2">
      <h1 className="ark-t-display-40">{t('requests.title')}</h1>
      <p className={`${NOTE} mb-6`}>{t('requests.intro')}</p>

      {kinds.length === 0 ? (
        <p className={NOTE}>{t('requests.noneAvailable')}</p>
      ) : (
        <ul>
          {kinds.map((kind) => {
            const isOpen = open === kind;
            return (
              <li key={kind}>
                <Divider />
                <div className="py-5">
                  <div className="flex items-baseline justify-between gap-4">
                    <h2 className="ark-t-display-18">
                      <button type="button" className="ark-focusable rounded-sm text-left" aria-expanded={isOpen} aria-controls={`req-${kind}`} onClick={() => setOpen(isOpen ? null : kind)}>
                        {t(`requests.kind.${kind}`)}
                      </button>
                    </h2>
                    <TextLink onClick={() => setOpen(isOpen ? null : kind)}>{t(isOpen ? 'requests.hide' : 'requests.open')}</TextLink>
                  </div>
                  {isOpen && (
                    <div id={`req-${kind}`} className="mt-4">
                      <RequestForm
                        kind={kind}
                        onSent={() => {
                          setOpen(null);
                          void list.refresh();
                        }}
                      />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Divider />

      <section className="mt-10 flex flex-col gap-2" aria-labelledby="my-requests">
        <h2 id="my-requests" className="ark-t-display-24">
          {t('requests.mine')}
        </h2>
        {list.data && <StaleNote error={list.error} />}
        {!list.data ? (
          list.loading ? (
            <Loading />
          ) : (
            <ErrorState message={t('requests.loadError')} onRetry={() => void list.refresh()} />
          )
        ) : requests.length === 0 ? (
          <p className={NOTE}>{t('requests.empty')}</p>
        ) : (
          <ul className="flex flex-col">
            {requests.map((r) => (
              <li key={r.requestId} className="flex gap-3 border-b border-[var(--ark-divider)] py-4 last:border-b-0">
                <StatusDot tone={TONE[r.status]} size={9} className="mt-[7px]" />
                <span className="flex flex-col">
                  <span className="ark-t-display-16">
                    {t(`requests.kind.${r.kind}`)}
                    {r.details.requestedTime ? ` · ${r.details.requestedTime}` : ''}
                    {r.details.requestedDate ? ` · ${formatDay(r.details.requestedDate)}` : ''}
                  </span>
                  <span className={NOTE}>
                    {t(`requests.status.${r.status}`)} · {formatDate(r.updatedAt, WHEN, stay.unit.timeZone)}
                    {r.ticketId && (
                      <>
                        {' · '}
                        <TextLink to={`/s/${reservationId}/issues/${encodeURIComponent(r.ticketId)}`} muted>
                          {t('issues.ticketId', { id: r.ticketId })}
                        </TextLink>
                      </>
                    )}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RequestForm({ kind, onSent }: { kind: GuestRequestKind; onSent(): void }) {
  const t = useT();
  const id = useId();
  const { stay } = useStay();
  const tz = stay.unit.timeZone;
  const checkOut = stayDay(stay.stay.checkOut, tz);
  const base = kind === 'guest_requests_late_checkout' ? stay.stay.checkOutTime : kind === 'guest_requests_early_checkin' ? stay.stay.checkInTime : null;
  const times = base
    ? (kind === 'guest_requests_late_checkout' ? [1, 2, 3] : [-1, -2, -3]).flatMap((h) => shiftTime(base, h) ?? [])
    : [];
  const [time, setTime] = useState(times[0] ?? '');
  const [date, setDate] = useState('');
  const [intentId, setIntentId] = useState(newIntentId);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');

  const details =
    kind === 'guest_requests_extension'
      ? date && date > checkOut
        ? { requestedDate: date, nights: nightsBetween(checkOut, date) }
        : null
      : /^\d{2}:\d{2}$/.test(time)
        ? { requestedTime: time }
        : null;

  const send = () => {
    if (!details || state === 'busy') return;
    setState('busy');
    guestApi()
      .intent({ intentId, kind, details })
      .then(
        () => {
          setState('idle');
          setIntentId(newIntentId());
          onSent();
        },
        () => setState('failed'),
      );
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {kind === 'guest_requests_extension' ? (
        <label className="flex flex-col gap-1" htmlFor={`${id}-date`}>
          <span className={NOTE}>{t('requests.extend.until', { date: formatDay(checkOut) })}</span>
          <input id={`${id}-date`} type="date" className={FIELD} min={nextDay(checkOut)} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      ) : times.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className={NOTE}>{t(kind === 'guest_requests_late_checkout' ? 'requests.late.question' : 'requests.early.question', { time: base ?? '' })}</legend>
          <div className="flex flex-wrap gap-6">
            {times.map((h) => (
              <label key={h} className="ark-t-display-18 flex cursor-pointer items-center gap-2">
                <input type="radio" name={`${id}-time`} className="ark-focusable accent-[var(--ark-text-default)]" checked={time === h} onChange={() => setTime(h)} />
                {h}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <label className="flex flex-col gap-1" htmlFor={`${id}-time`}>
          <span className={NOTE}>{t('requests.time')}</span>
          <input id={`${id}-time`} type="time" className={FIELD} value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      )}
      <p className={NOTE}>{t('requests.confirmNote')}</p>
      {state === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t('requests.error')}
        </p>
      )}
      <div>
        <Button type="submit" disabled={!details || state === 'busy'}>
          {state === 'busy' ? t('report.sending') : t('requests.send')}
        </Button>
      </div>
    </form>
  );
}
