import type { GuestIntentInput, GuestRequest, GuestRequestDetails, GuestRequestItem, GuestRequestKind, GuestStay } from '@arbio-station/api-client';
import { Button, ErrorState, Loading, Sheet, StatusDot, TextLink } from '@arbio-station/ui';
import { useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { guestApi, newIntentId } from '../api/guest';
import { localDate, nightsBetween, stayDay } from '../domain/stay';
import { formatDate, formatDay, getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { REQUEST_TONE } from '../ui/requestTone';
import { StaleNote } from '../ui/StaleNote';

const NOTE = 'ark-t-display-14 text-[var(--ark-text-subtle)]';
const LABEL = 'ark-t-mono-11uc text-[var(--ark-text-subtle)]';
const FIELD = 'ark-focusable ark-t-display-18 border-b border-[var(--ark-divider-strong)] bg-transparent py-2';
const WHEN: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** "11:00" + hours → "13:00" (clamped to the same day). */
export function shiftTime(hhmm: string, hours: number): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]) + hours;
  if (h < 0 || h > 23) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

/** ymd + n days. */
function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysFrom(first: string, last: string, max = 14): string[] {
  const out: string[] = [];
  for (let d = first; d <= last && out.length < max; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Days an extra cleaning can go: after arrival, before departure, from today on. */
function cleaningDaysOf(stay: GuestStay, now: Date): string[] {
  const tz = stay.unit.timeZone;
  const today = localDate(now, tz);
  const arrival = stayDay(stay.stay.checkIn, tz);
  const departure = stayDay(stay.stay.checkOut, tz);
  const first = [addDays(arrival, 1), today].sort().at(-1) ?? today;
  return daysFrom(first, addDays(departure, -1));
}

/** One tile of the catalog: a request kind, and the item for "things for the flat". */
type Tile = { readonly id: string; readonly kind: GuestRequestKind; readonly item?: GuestRequestItem };
type Group = { readonly id: 'stay' | 'flat' | 'services'; readonly tiles: readonly Tile[] };

const ITEMS: readonly GuestRequestItem[] = ['baby_cot', 'high_chair', 'towels', 'bedding', 'other'];

/** What makes sense right now: nothing after departure, no early check-in once in house. */
export function catalogFor(stay: GuestStay, now: Date): Group[] {
  const status = stay.stay.status;
  if (status === 'departed') return [];
  const cleaningDays = cleaningDaysOf(stay, now);
  const yourStay: Tile[] = [
    { id: 'guest_requests_late_checkout', kind: 'guest_requests_late_checkout' },
    ...(status === 'upcoming' ? [{ id: 'guest_requests_early_checkin', kind: 'guest_requests_early_checkin' } as const] : []),
    { id: 'guest_requests_extension', kind: 'guest_requests_extension' },
  ];
  const flat: Tile[] = ITEMS.map((item) => ({ id: `item:${item}`, kind: 'guest_requests_item', item }));
  const services: Tile[] = [
    ...(cleaningDays.length > 0 ? [{ id: 'guest_requests_cleaning', kind: 'guest_requests_cleaning' } as const] : []),
    { id: 'guest_requests_parking', kind: 'guest_requests_parking' },
  ];
  return [
    { id: 'stay', tiles: yourStay },
    { id: 'flat', tiles: flat },
    { id: 'services', tiles: services },
  ];
}

const tileTitle = (t: ReturnType<typeof useT>, tile: Tile) =>
  tile.item ? t(`requests.item.${tile.item}`) : t(`requests.kind.${tile.kind}`);

function tileHint(t: ReturnType<typeof useT>, tile: Tile, stay: GuestStay): string {
  switch (tile.kind) {
    case 'guest_requests_late_checkout':
      return t('requests.hint.late', { time: stay.stay.checkOutTime ?? '' });
    case 'guest_requests_early_checkin':
      return t('requests.hint.early', { time: stay.stay.checkInTime ?? '' });
    case 'guest_requests_extension':
      return t('requests.hint.extension');
    case 'guest_requests_item':
      return t('requests.hint.item');
    case 'guest_requests_cleaning':
      return t('requests.hint.cleaning');
    case 'guest_requests_parking':
      return t('requests.hint.parking');
  }
}

/** Short summary of what was asked: "13:00", "+2 nights · Tue 1 Dec", "Baby cot". */
function detailsLine(t: ReturnType<typeof useT>, r: Pick<GuestRequest, 'kind' | 'details'>): string {
  const d = r.details;
  const parts: string[] = [];
  if (r.kind === 'guest_requests_item' && d.item) parts.push(t(`requests.item.${d.item}`));
  if (d.requestedTime) parts.push(d.requestedTime);
  if (r.kind === 'guest_requests_extension' && d.nights) parts.push(`+${d.nights}`);
  if (d.requestedDate) parts.push(formatDay(d.requestedDate));
  if (d.untilDate && d.untilDate !== d.requestedDate) parts.push(`– ${formatDay(d.untilDate)}`);
  return parts.join(' · ');
}

/** The Requests screen: the catalog (three groups of tiles), one sheet per request, and "Your requests". */
export default function Requests() {
  const t = useT();
  const { stay, requests } = useStay();
  const [params, setParams] = useSearchParams();
  const groups = catalogFor(stay, new Date());
  const tiles = groups.flatMap((g) => g.tiles);
  const [open, setOpen] = useState<Tile | null>(() => tiles.find((x) => x.id === params.get('kind')) ?? null);
  const focus = params.get('id');
  const list = [...(requests.data?.requests ?? [])].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const close = () => {
    setOpen(null);
    if (params.has('kind')) {
      params.delete('kind');
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <h1 className="ark-t-display-40">{t('requests.title')}</h1>
      <p className={`${NOTE} mb-6`}>{t('requests.intro')}</p>

      {groups.length === 0 ? (
        <p className={NOTE}>{t('requests.noneAvailable')}</p>
      ) : (
        groups.map((g) => (
          <section key={g.id} className="mb-6 flex flex-col gap-3" aria-labelledby={`group-${g.id}`}>
            <h2 id={`group-${g.id}`} className={LABEL}>
              {t(`requests.group.${g.id}`)}
            </h2>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {g.tiles.map((tile) => (
                <li key={tile.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(tile)}
                    className="ark-focusable flex w-full flex-col gap-1 rounded-2xl border border-[var(--ark-divider)] px-5 py-4 text-left transition-colors hover:border-[var(--ark-divider-strong)]"
                  >
                    <span className="ark-t-display-18">{tileTitle(t, tile)}</span>
                    <span className={NOTE}>{tileHint(t, tile, stay)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      <Sheet open={open !== null} onClose={close} title={open ? tileTitle(t, open) : ''}>
        {open && <RequestSheet key={open.id} tile={open} onClose={close} onSent={() => void requests.refresh()} />}
      </Sheet>

      <section className="mt-6 flex flex-col gap-2" aria-labelledby="my-requests">
        <h2 id="my-requests" className="ark-t-display-24">
          {t('requests.mine')}
        </h2>
        {requests.data && <StaleNote error={requests.error} />}
        {!requests.data ? (
          requests.loading ? (
            <Loading />
          ) : (
            <ErrorState message={t('requests.loadError')} onRetry={() => void requests.refresh()} />
          )
        ) : list.length === 0 ? (
          <p className={NOTE}>{t('requests.empty')}</p>
        ) : (
          <ul className="flex flex-col">
            {list.map((r) => (
              <RequestRow key={r.requestId} request={r} focused={focus === r.requestId} onSent={() => void requests.refresh()} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RequestRow({ request: r, focused, onSent }: { request: GuestRequest; focused: boolean; onSent(): void }) {
  const t = useT();
  const { stay } = useStay();
  const [steps, setSteps] = useState(focused);
  const [ref, setRef] = useState<HTMLLIElement | null>(null);
  useEffect(() => {
    if (focused && ref) ref.scrollIntoView({ block: 'center' });
  }, [focused, ref]);
  const summary = detailsLine(t, r);
  return (
    <li ref={setRef} className="flex gap-3 border-b border-[var(--ark-divider)] py-5 last:border-b-0">
      <StatusDot tone={REQUEST_TONE[r.status]} halo={r.status === 'received' || r.status === 'checking'} size={9} className="mt-[7px]" />
      <div className="flex flex-1 flex-col gap-1">
        <span className="ark-t-display-16">
          {r.title ?? t(`requests.kind.${r.kind}`)}
          {summary ? ` · ${summary}` : ''}
        </span>
        <span className="ark-t-display-14">{r.statusText ?? t(`requests.status.${r.status}`)}</span>
        {r.check && r.status !== 'approved' && r.status !== 'done' && r.check.text !== r.reason && <span className={NOTE}>{r.check.text}</span>}
        {r.alternative && <AlternativeButton alternative={r.alternative} onSent={onSent} />}
        <span className={LABEL}>
          {t(`requests.status.${r.status}`)} · {formatDate(r.updatedAt, WHEN, stay.unit.timeZone)}
          {r.ticketNumber ? ` · ${t('issues.ticketId', { id: `C-${r.ticketNumber}` })}` : ''}
        </span>
        {r.timeline && r.timeline.length > 0 && (
          <>
            <span className="ark-t-display-14">
              <TextLink muted onClick={() => setSteps(!steps)}>
                {t(steps ? 'requests.steps.hide' : 'requests.steps.show')}
              </TextLink>
            </span>
            {steps && <Timeline request={r} />}
          </>
        )}
      </div>
    </li>
  );
}

function Timeline({ request }: { request: GuestRequest }) {
  const { stay } = useStay();
  const steps = request.timeline ?? [];
  return (
    <ol className="mt-2 flex flex-col gap-3 border-l border-[var(--ark-divider)] pl-4">
      {steps.map((s, i) => (
        <li key={`${s.step}-${i}`} className="flex flex-col">
          <span className={LABEL}>{formatDate(s.at, WHEN, stay.unit.timeZone)}</span>
          <span className="ark-t-display-14">{s.text}</span>
        </li>
      ))}
    </ol>
  );
}

function AlternativeButton({ alternative, onSent, onAnswer }: { alternative: NonNullable<GuestRequest['alternative']>; onSent(): void; onAnswer?(r: GuestRequest | null): void }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [intentId] = useState(newIntentId);
  const send = () => {
    if (state === 'busy') return;
    setState('busy');
    guestApi()
      .intent({ intentId, kind: alternative.kind, details: { ...alternative.details } }, getLocale())
      .then(
        (res) => {
          setState('idle');
          onAnswer?.(res.request ?? null);
          onSent();
        },
        () => setState('failed'),
      );
  };
  return (
    <div className="mt-1 flex flex-col gap-1">
      <div>
        <Button variant="outline" onClick={send} disabled={state === 'busy'}>
          {state === 'busy' ? t('requests.sending') : alternative.label}
        </Button>
      </div>
      {state === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t('requests.error')}
        </p>
      )}
    </div>
  );
}

/** Chips that behave like radio buttons. */
function Chips<T extends string | number>({ legend, options, value, onChange, label }: { legend: string; options: readonly T[]; value: T | null; onChange(v: T): void; label(v: T): string }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className={`${NOTE} mb-3`}>{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = o === value;
          return (
            <button
              key={String(o)}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(o)}
              className={`ark-focusable ark-t-display-16 rounded-full border px-4 py-2 transition-colors ${
                on ? 'border-[var(--ark-text-default)] bg-[var(--ark-text-default)] text-[var(--ark-background)]' : 'border-[var(--ark-divider-strong)]'
              }`}
            >
              {label(o)}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** The sheet for one request: pickers, send, then Station's instant answer and the live status. */
function RequestSheet({ tile, onClose, onSent }: { tile: Tile; onClose(): void; onSent(): void }) {
  const t = useT();
  const id = useId();
  const { stay, requests } = useStay();
  const tz = stay.unit.timeZone;
  const today = localDate(new Date(), tz);
  const arrival = stayDay(stay.stay.checkIn, tz);
  const departure = stayDay(stay.stay.checkOut, tz);
  const [intentId, setIntentId] = useState(newIntentId);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [sent, setSent] = useState(false);
  const [answerId, setAnswerId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<GuestRequest | null>(null);

  // Pickers
  const checkOut = stay.stay.checkOutTime ?? '11:00';
  const checkIn = stay.stay.checkInTime ?? '15:00';
  const lateOptions = ['12:00', '13:00', '14:00'].filter((h) => h > checkOut);
  const earlyOptions = [-3, -2, -1].flatMap((h) => shiftTime(checkIn, h) ?? []);
  const [choice, setChoice] = useState<string | null>(null);
  const [otherTime, setOtherTime] = useState('');
  const [nights, setNights] = useState<number | null>(null);
  const [text, setText] = useState('');
  const cleaningDays = cleaningDaysOf(stay, new Date());
  const parkingDays = daysFrom([arrival, today].sort().at(-1) ?? today, departure, 31);
  const [day, setDay] = useState<string | null>(null);
  const [from, setFrom] = useState(parkingDays[0] ?? '');
  const [until, setUntil] = useState(parkingDays.at(-1) ?? '');

  const time = choice === 'other' ? (/^\d{2}:\d{2}$/.test(otherTime) ? otherTime : null) : choice;
  let details: GuestRequestDetails | null = null;
  let extraText: string | undefined;
  switch (tile.kind) {
    case 'guest_requests_late_checkout':
      details = time && time > checkOut ? { requestedTime: time } : null;
      break;
    case 'guest_requests_early_checkin':
      details = time && time < checkIn ? { requestedTime: time } : null;
      break;
    case 'guest_requests_extension':
      details = nights ? { requestedDate: addDays(departure, nights), nights } : null;
      break;
    case 'guest_requests_item':
      if (tile.item === 'other') {
        details = text.trim().length > 0 ? { item: 'other' } : null;
        extraText = text.trim();
      } else if (tile.item) {
        details = { item: tile.item };
      }
      break;
    case 'guest_requests_cleaning':
      details = day ? { requestedDate: day } : null;
      break;
    case 'guest_requests_parking':
      details = from && until && from <= until ? { requestedDate: from, untilDate: until } : null;
      break;
  }

  // Once answered, follow the live request (the Shell polls GET /guest/requests).
  const live = (answerId && requests.data?.requests.find((r) => r.requestId === answerId)) || answer;

  const send = () => {
    if (!details || state === 'busy') return;
    setState('busy');
    const body: GuestIntentInput = { intentId, kind: tile.kind, details: { ...details, ...(extraText ? { text: extraText.slice(0, 1000) } : {}) } };
    guestApi()
      .intent(body, getLocale())
      .then(
        (res) => {
          setState('idle');
          setAnswer(res.request ?? null);
          setAnswerId(res.request?.requestId ?? null);
          setSent(true);
          setIntentId(newIntentId());
          onSent();
        },
        () => setState('failed'),
      );
  };

  if (sent) {
    return <Answer request={live ?? null} onClose={onClose} onAlternative={(r) => { setAnswer(r); setAnswerId(r?.requestId ?? null); onSent(); }} />;
  }

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {tile.kind === 'guest_requests_late_checkout' && (
        <>
          <Chips<string>
            legend={t('requests.late.question', { time: checkOut })}
            options={[...lateOptions, 'other']}
            value={choice}
            onChange={setChoice}
            label={(v) => (v === 'other' ? t('requests.later') : v)}
          />
          {choice === 'other' && (
            <label className="flex flex-col gap-1" htmlFor={`${id}-time`}>
              <span className={NOTE}>{t('requests.time')}</span>
              <input id={`${id}-time`} type="time" className={FIELD} min={checkOut} value={otherTime} onChange={(e) => setOtherTime(e.target.value)} />
            </label>
          )}
        </>
      )}
      {tile.kind === 'guest_requests_early_checkin' && (
        <>
          <Chips<string>
            legend={t('requests.early.question', { time: checkIn })}
            options={[...earlyOptions, 'other']}
            value={choice}
            onChange={setChoice}
            label={(v) => (v === 'other' ? t('requests.otherTime') : v)}
          />
          {choice === 'other' && (
            <label className="flex flex-col gap-1" htmlFor={`${id}-time`}>
              <span className={NOTE}>{t('requests.time')}</span>
              <input id={`${id}-time`} type="time" className={FIELD} max={checkIn} value={otherTime} onChange={(e) => setOtherTime(e.target.value)} />
            </label>
          )}
        </>
      )}
      {tile.kind === 'guest_requests_extension' && (
        <>
          <Chips<number> legend={t('requests.extend.question', { date: formatDay(departure) })} options={[1, 2, 3, 4, 5, 6, 7]} value={nights} onChange={setNights} label={(n) => `+${n}`} />
          {nights && <p className="ark-t-display-16">{t('requests.extend.until', { date: formatDay(addDays(departure, nights)) })}</p>}
        </>
      )}
      {tile.kind === 'guest_requests_item' &&
        (tile.item === 'other' ? (
          <label className="flex flex-col gap-2" htmlFor={`${id}-text`}>
            <span className={NOTE}>{t('requests.item.otherQuestion')}</span>
            <textarea
              id={`${id}-text`}
              rows={3}
              maxLength={300}
              className="ark-focusable ark-t-display-16 rounded-xl border border-[var(--ark-divider-strong)] bg-transparent p-3"
              placeholder={t('requests.item.otherPlaceholder')}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        ) : (
          <p className="ark-t-display-16">{t('requests.item.question', { unit: stay.unit.name })}</p>
        ))}
      {tile.kind === 'guest_requests_cleaning' && (
        <Chips<string> legend={t('requests.cleaning.question')} options={cleaningDays} value={day} onChange={setDay} label={(d) => formatDay(d)} />
      )}
      {tile.kind === 'guest_requests_parking' && (
        <div className="flex flex-wrap gap-6">
          <label className="flex flex-col gap-1" htmlFor={`${id}-from`}>
            <span className={NOTE}>{t('requests.parking.from')}</span>
            <select id={`${id}-from`} className={FIELD} value={from} onChange={(e) => setFrom(e.target.value)}>
              {parkingDays.map((d) => (
                <option key={d} value={d}>
                  {formatDay(d)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1" htmlFor={`${id}-until`}>
            <span className={NOTE}>{t('requests.parking.until')}</span>
            <select id={`${id}-until`} className={FIELD} value={until} onChange={(e) => setUntil(e.target.value)}>
              {parkingDays
                .filter((d) => d >= from)
                .map((d) => (
                  <option key={d} value={d}>
                    {formatDay(d)}
                  </option>
                ))}
            </select>
          </label>
          {nightsBetween(from, until) < 0 && <span className={NOTE}>{t('requests.error')}</span>}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <p className={NOTE}>{t('requests.confirmNote')}</p>
        {tile.kind !== 'guest_requests_item' && <p className={NOTE}>{t('requests.fee')}</p>}
      </div>
      {state === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t('requests.error')}
        </p>
      )}
      <div>
        <Button type="submit" disabled={!details || state === 'busy'}>
          {state === 'busy' ? t('requests.sending') : t('requests.send')}
        </Button>
      </div>
    </form>
  );
}

/** Station's instant answer, then the live status and its steps. */
function Answer({ request, onClose, onAlternative }: { request: GuestRequest | null; onClose(): void; onAlternative(r: GuestRequest | null): void }) {
  const t = useT();
  if (!request) {
    return (
      <div className="flex flex-col gap-6">
        <p className="ark-t-display-18">{t('requests.status.received')}</p>
        <div>
          <Button onClick={onClose}>{t('requests.done')}</Button>
        </div>
      </div>
    );
  }
  const outcomeTone = request.check?.outcome === 'not_possible' ? 'ring' : request.check?.outcome === 'partly' ? 'amber' : REQUEST_TONE[request.status];
  return (
    <div className="flex flex-col gap-6" aria-live="polite">
      {request.check && (
        <section className="flex flex-col gap-2">
          <h3 className={LABEL}>{t('requests.answer')}</h3>
          <p className="ark-t-display-18 flex gap-3">
            <StatusDot tone={outcomeTone} size={9} className="mt-[9px]" />
            <span>{request.check.text}</span>
          </p>
          {request.check.feeNote && <p className={NOTE}>{request.check.feeNote}</p>}
        </section>
      )}
      {request.alternative && <AlternativeButton alternative={request.alternative} onSent={() => undefined} onAnswer={onAlternative} />}
      <section className="flex flex-col gap-2">
        <h3 className={LABEL}>{t(`requests.status.${request.status}`)}</h3>
        <p className="ark-t-display-16">{request.statusText ?? ''}</p>
        <Timeline request={request} />
      </section>
      <div>
        <Button onClick={onClose}>{t('requests.done')}</Button>
      </div>
    </div>
  );
}
