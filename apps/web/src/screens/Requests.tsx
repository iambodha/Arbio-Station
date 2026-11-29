import type { GuestRequest, GuestStay } from '@arbio-station/contracts';
import { useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { nextDay, nightsBetween, shiftTime } from '../domain/stay';
import { isInvalidTransition, isNotImplemented, isOutcomeUnknown } from '../guest-api/errors';
import { cancelRequest, type CreateGuestRequestBody, createRequest } from '../guest-api/guest';
import { newIdempotencyKey, useIdempotencyKey } from '../guest-api/ids';
import { guestCache, KEYS, useRequestsQuery } from '../guest-api/queries';
import { formatDate, formatDay, formatMoney, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { Divider } from '../ui/Divider';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { NotYet } from '../ui/NotYet';
import { StaleNote } from '../ui/StaleNote';
import { type DotTone, StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';

type Kind = CreateGuestRequestBody['kind'];
type StayStage = GuestStay['stage'];
type Phase = 'idle' | 'sending' | 'sent' | 'pending' | 'not_available' | 'failed';

const TONE: Record<GuestRequest['status'], DotTone> = { submitted: 'amber', reviewing: 'amber', approved: 'ink', declined: 'ring', cancelled: 'ring' };
const FIELD = 'ark-focusable ark-t-display-18 border-b border-[var(--ark-divider-strong)] bg-transparent py-2';
const NOTE = 'ark-t-display-14 text-[var(--ark-text-subtle)]';
const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const BEFORE_LEAVING: readonly StayStage[] = ['pre_arrival', 'arrival_day', 'in_stay', 'departure_day'];

/** Validates a required stay date (`extra_cleaning` / `parking`) within `[checkInDate, checkOutDate]`. */
export function isValidStayRequestDate(date: string, checkInDate: string, checkOutDate: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= checkInDate && date <= checkOutDate;
}

/** Pluralizes night count (`1 night` vs `2 nights` across en/de/it/fr). */
export function formatRequestNights(nights: number, t: ReturnType<typeof useT>): string {
  return t(nights === 1 ? 'requests.night.one' : 'requests.night.other', { n: nights });
}

/**
 * What the guest may ask for, by where they are in the stay (presentation only: the server checks
 * and decides every request; prices are proposals until approved).
 */
const KINDS: readonly { kind: Kind; stages: readonly StayStage[] }[] = [
  { kind: 'early_checkin', stages: ['pre_arrival', 'arrival_day'] },
  { kind: 'late_checkout', stages: BEFORE_LEAVING },
  { kind: 'extend_stay', stages: BEFORE_LEAVING },
  { kind: 'extra_cleaning', stages: ['pre_arrival', 'arrival_day', 'in_stay'] },
  { kind: 'item_request', stages: BEFORE_LEAVING },
  { kind: 'parking', stages: BEFORE_LEAVING },
  { kind: 'other', stages: [...BEFORE_LEAVING, 'post_stay'] },
];
const isKind = (v: string | null): v is Kind => KINDS.some((k) => k.kind === v);

/** GET/POST /v1/guest/requests and POST /v1/guest/requests/{id}/cancel. */
export default function Requests() {
  const t = useT();
  const { stay } = useStay();
  const [params] = useSearchParams();
  const list = useRequestsQuery();
  const kinds = KINDS.filter((k) => k.stages.includes(stay.stage)).map((k) => k.kind);
  const wanted = params.get('kind');
  const [open, setOpen] = useState<Kind | null>(isKind(wanted) ? wanted : null);
  const requests = [...(list.data ?? [])].sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));

  return (
    <div className="flex flex-col gap-2">
      <h1 className="ark-t-display-40">{t('requests.title')}</h1>
      <p className={`${NOTE} mb-6`}>{t('requests.intro')}</p>

      {kinds.length === 0 ? (
        <p className={NOTE}>{t('requests.noneAvailable')}</p>
      ) : (
        <ul>
          {kinds.map((kind) => {
            const isOpenKind = open === kind;
            return (
              <li key={kind}>
                <Divider />
                <div className="py-5">
                  <div className="flex items-baseline justify-between gap-4">
                    <h2 className="ark-t-display-18">
                      <button
                        type="button"
                        className="ark-focusable rounded-sm text-left"
                        aria-expanded={isOpenKind}
                        aria-controls={`req-${kind}`}
                        onClick={() => setOpen(isOpenKind ? null : kind)}
                      >
                        {t(`requests.kind.${kind}`)}
                      </button>
                    </h2>
                    <TextLink onClick={() => setOpen(isOpenKind ? null : kind)}>{t(isOpenKind ? 'requests.hide' : 'requests.open')}</TextLink>
                  </div>
                  {isOpenKind && (
                    <div id={`req-${kind}`} className="mt-4">
                      <RequestForm kind={kind} />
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
          ) : isNotImplemented(list.error) ? (
            <NotYet />
          ) : (
            <ErrorState message={t('requests.loadError')} onRetry={() => void list.refresh()} />
          )
        ) : requests.length === 0 ? (
          <p className={NOTE}>{t('requests.empty')}</p>
        ) : (
          <ul className="flex flex-col">
            {requests.map((r) => (
              <RequestRow key={r.id} r={r} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RequestRow({ r }: { r: GuestRequest }) {
  const t = useT();
  const { stay, base } = useStay();
  const key = useRef<string | null>(null);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'failed' | 'changed' | 'not_available'>('idle');
  const cancellable = r.status === 'submitted' || r.status === 'reviewing';
  const cancel = () => {
    if (phase === 'busy') return;
    key.current ??= newIdempotencyKey(); // one withdrawal = one key, reused on retry
    setPhase('busy');
    cancelRequest(r.id, key.current).then(
      (updated) => {
        key.current = null;
        setPhase('idle');
        const current = guestCache.get<GuestRequest[]>(KEYS.requests).data;
        if (current) guestCache.setData(KEYS.requests, current.map((x) => (x.id === updated.id ? updated : x)));
        void guestCache.invalidate(KEYS.requests);
      },
      (e: unknown) => {
        if (isInvalidTransition(e)) {
          key.current = null;
          setPhase('changed');
          void guestCache.invalidate(KEYS.requests);
        } else setPhase(isNotImplemented(e) ? 'not_available' : 'failed');
      },
    );
  };
  const details = [
    r.details.requestedTime,
    r.details.requestedDate ? formatDay(r.details.requestedDate) : null,
    r.details.nights ? formatRequestNights(r.details.nights, t) : null,
  ].filter(Boolean);

  return (
    <li className="flex gap-3 border-b border-[var(--ark-divider)] py-4 last:border-b-0">
      <StatusDot tone={TONE[r.status]} size={9} className="mt-[7px]" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="ark-t-display-16">
          {t(`requests.kind.${r.kind}`)}
          {details.length > 0 ? ` · ${details.join(' · ')}` : ''}
        </span>
        {r.details.text && <span className="ark-t-display-14">{r.details.text}</span>}
        <span className={NOTE}>
          {t(`requests.status.${r.status}`)} · {formatDate(r.decidedAt ?? r.submittedAt, WHEN, stay.timeZone)}
          {r.caseId && (
            <>
              {' · '}
              <TextLink to={`${base}/issues/${encodeURIComponent(r.caseId)}`} muted>
                {t('issues.caseId', { id: r.caseId })}
              </TextLink>
            </>
          )}
        </span>
        {r.quote && (
          <span className={NOTE}>
            {r.status === 'approved'
              ? t('requests.quote.final', { price: formatMoney(r.quote.amountMinor, r.quote.currency) })
              : t('requests.quote.proposed', { price: formatMoney(r.quote.amountMinor, r.quote.currency) })}
          </span>
        )}
        {cancellable && (
          <span className="ark-t-display-14 mt-1">
            <TextLink onClick={cancel} disabled={phase === 'busy'}>
              {phase === 'busy' ? t('requests.cancelling') : t('requests.cancel')}
            </TextLink>
          </span>
        )}
        {phase === 'failed' && (
          <span role="alert" className="ark-t-display-14">
            {t('requests.cancelError')}
          </span>
        )}
        {phase === 'changed' && (
          <span role="status" className="ark-t-display-14">
            {t('requests.changed')}
          </span>
        )}
        {phase === 'not_available' && (
          <span role="alert" className="ark-t-display-14">
            {t('requests.notYet')}
          </span>
        )}
      </span>
    </li>
  );
}

function RequestForm({ kind }: { kind: Kind }) {
  const t = useT();
  const id = useId();
  const { stay } = useStay();
  const keys = useIdempotencyKey();
  const checkIn = stay.checkIn.date;
  const checkOut = stay.checkOut.date;
  const base = kind === 'late_checkout' ? stay.checkOut.time : kind === 'early_checkin' ? stay.checkIn.time : null;
  const times = base ? (kind === 'late_checkout' ? [1, 2, 3] : [-1, -2, -3]).flatMap((h) => shiftTime(base, h) ?? []) : [];
  const [time, setTime] = useState(times[0] ?? '');
  const [date, setDate] = useState('');
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const dateRequired = kind === 'extra_cleaning' || kind === 'parking';
  const validStayDate = isValidStayRequestDate(date, checkIn, checkOut);
  const textRequired = kind === 'item_request' || kind === 'other';
  const note = text.trim().slice(0, 1000);

  const body = ((): CreateGuestRequestBody | null => {
    switch (kind) {
      case 'late_checkout':
      case 'early_checkin':
        return /^\d{2}:\d{2}$/.test(time) ? { kind, requestedTime: time } : null;
      case 'extend_stay': {
        const nights = date ? nightsBetween(checkOut, date) : 0;
        return nights >= 1 && nights <= 30 ? { kind, requestedDate: date, nights } : null;
      }
      case 'extra_cleaning':
      case 'parking':
        return validStayDate ? { kind, requestedDate: date, ...(note ? { text: note } : {}) } : null;
      case 'item_request':
      case 'other':
        return note ? { kind, text: note } : null;
    }
  })();

  const send = () => {
    setTouched(true);
    if (!body || phase === 'sending') return;
    // Same request again (e.g. after a timeout) = same Idempotency-Key: the server replays it.
    const key = keys.keyFor(JSON.stringify(body));
    setPhase('sending');
    createRequest(body, key).then(
      (created) => {
        keys.reset();
        setPhase('sent');
        setText('');
        setDate('');
        const current = guestCache.get<GuestRequest[]>(KEYS.requests).data;
        if (current && !current.some((x) => x.id === created.id)) guestCache.setData(KEYS.requests, [created, ...current]);
        void guestCache.invalidate(KEYS.requests);
      },
      (e: unknown) => setPhase(isNotImplemented(e) ? 'not_available' : isOutcomeUnknown(e) ? 'pending' : 'failed'),
    );
  };

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {kind === 'extend_stay' ? (
        <label className="flex flex-col gap-1" htmlFor={`${id}-date`}>
          <span className={NOTE}>{t('requests.extend.until', { date: formatDay(checkOut) })}</span>
          <input id={`${id}-date`} type="date" required className={FIELD} min={nextDay(checkOut)} max={nextDay(checkOut, 30)} value={date} onChange={(e) => setDate(e.target.value)} />
          <span className={NOTE}>{t('requests.extend.range')}</span>
        </label>
      ) : kind === 'late_checkout' || kind === 'early_checkin' ? (
        times.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className={NOTE}>{t(kind === 'late_checkout' ? 'requests.late.question' : 'requests.early.question', { time: base ?? '' })}</legend>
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
        )
      ) : (
        <>
          {dateRequired && (
            <label className="flex flex-col gap-1" htmlFor={`${id}-date`}>
              <span className={NOTE}>{t('requests.date')}</span>
              <input
                id={`${id}-date`}
                type="date"
                required
                className={FIELD}
                min={checkIn}
                max={checkOut}
                value={date}
                aria-invalid={touched && !validStayDate}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          )}
          {dateRequired && touched && !validStayDate && (
            <p role="alert" className="ark-t-display-14">
              {t('requests.date.required')}
            </p>
          )}
          <label className="flex flex-col gap-1" htmlFor={`${id}-text`}>
            <span className={NOTE}>{t(kind === 'item_request' ? 'requests.text.item_request' : kind === 'other' ? 'requests.text.other' : 'requests.text.optional')}</span>
            <textarea id={`${id}-text`} rows={2} maxLength={1000} className={`${FIELD} resize-y`} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {textRequired && touched && !note && (
            <p role="alert" className="ark-t-display-14">
              {t('requests.text.required')}
            </p>
          )}
        </>
      )}
      <p className={NOTE}>{t('requests.confirmNote')}</p>
      {phase === 'sent' && (
        <p role="status" className="ark-t-display-14">
          {t('requests.sent')}
        </p>
      )}
      {phase === 'pending' && (
        <p role="alert" className="ark-t-display-14">
          {t('requests.pending')}
        </p>
      )}
      {phase === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t('requests.error')}
        </p>
      )}
      {phase === 'not_available' && <NotYet message={t('requests.notYet')} />}
      <div>
        <Button type="submit" disabled={phase === 'sending' || (!body && !textRequired)}>
          {phase === 'sending' ? t('requests.sending') : t('requests.send')}
        </Button>
      </div>
    </form>
  );
}
