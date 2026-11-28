import { useState } from 'react';
import type { StayRequest, StayRequestKind } from '../../clients/types';
import type { GuestStayView } from '../../domain/types';
import { formatDate, t } from '../../i18n/i18n';
import { Button } from '@arbio-station/ui';
import { DemoTag } from '../../ui/DemoTag';
import { TextLink } from '@arbio-station/ui';
import { parkingInstructionsVisible } from './catalog';

export type Actions = {
  busy: boolean;
  send(kind: StayRequestKind, payload: Record<string, unknown>): void;
  respond(id: string, r: 'accept' | 'decline' | 'pay'): void;
};

const field = 'ark-focusable ark-t-display-18 w-full border-b border-[var(--ark-divider-strong)] bg-transparent py-2 placeholder:text-[var(--ark-text-subtle)]';
const note = 'ark-t-display-14 text-[var(--ark-text-subtle)]';
const dayAfter = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);
const CHANNELS: [RegExp, string][] = [[/airbnb/i, 'https://www.airbnb.com/trips'], [/booking/i, 'https://secure.booking.com/mybooking.html']];

const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };

function Pay({ r, a, tz }: { r: StayRequest; a: Actions; tz: string }) {
  const until = typeof r.payload.holdUntil === 'string' ? r.payload.holdUntil : null;
  return (
    <div className="flex flex-col gap-3">
      {until && <p className="ark-t-display-14">{t('requests.parking.until', { time: formatDate(until, WHEN, tz) })}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button size="md" disabled={a.busy} onClick={() => a.respond(r.id, 'pay')}>{t('requests.pay')}</Button>
        <DemoTag /><span className={note}>{t('requests.demo.pay')}</span>
      </div>
    </div>
  );
}

/** Body shown under an open row. `r` is the latest request of this kind, if any. */
export function RowBody({ kind, stay, r, a }: { kind: StayRequestKind; stay: GuestStayView; r?: StayRequest; a: Actions }) {
  const [hours, setHours] = useState(1);
  const [to, setTo] = useState('');
  const [items, setItems] = useState<Record<string, number>>({ cot: 0, highchair: 0, towels: 0, bedding: 0 });
  const [inv, setInv] = useState({ company: '', address: '', vat: '' });
  const status = r?.status;
  const alternative = typeof r?.payload.alternative === 'string' ? r.payload.alternative : '';

  if (kind === 'change_booking') {
    const href = CHANNELS.find(([re]) => re.test(stay.channel))?.[1];
    const label = t('requests.change.link', { channel: stay.channel });
    return <div className="flex flex-col gap-3"><p className={note}>{t('requests.change.note')}</p>{href ? <p><TextLink href={href}>{label}</TextLink> <DemoTag /></p> : <p>{label}</p>}</div>;
  }

  if (r && status !== 'declined' && !(status === 'unavailable' && !alternative)) {
    // Already asked: show the answer and the next step.
    if (kind === 'parking' && parkingInstructionsVisible(r)) return <p className="ark-t-display-14">{t('requests.parking.instructions')}</p>;
    if (status === 'confirmed') return <p className={note}>{alternative
      ? t('requests.extend.moved', { name: alternative, date: formatDate(stay.departure, { day: 'numeric', month: 'short' }, stay.timeZone) })
      : t('requests.done')}</p>;
    if (status === 'awaiting_payment' || (status === 'available' && kind !== 'extend' && kind !== 'pet')) return <Pay r={r} a={a} tz={stay.timeZone} />;
    if (status === 'available') return <div><Button disabled={a.busy} onClick={() => a.respond(r.id, 'accept')}>{t('requests.confirm')}</Button></div>;
    if (status === 'unavailable') return (
      <div className="flex flex-col gap-3">
        <p className="ark-t-display-14">{t('requests.extend.alt', { name: alternative })}</p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Button disabled={a.busy} onClick={() => a.respond(r.id, 'accept')}>{t('requests.extend.take', { name: alternative })}</Button>
          <TextLink disabled={a.busy} onClick={() => a.respond(r.id, 'decline')}>{t('requests.extend.no')}</TextLink>
        </div>
      </div>
    );
    return <p className={note}>{r.detail}</p>;
  }

  const sendBtn = (payload: Record<string, unknown>, label = t('requests.send'), disabled = false) =>
    <div><Button disabled={a.busy || disabled} onClick={() => a.send(kind, payload)}>{label}</Button></div>;

  switch (kind) {
    case 'late_checkout':
      return (
        <div className="flex flex-col gap-4">
          <div role="radiogroup" className="flex gap-6">
            {[1, 2].map(h => (
              <label key={h} className="ark-t-display-18 flex cursor-pointer items-center gap-2">
                <input type="radio" name="hours" className="ark-focusable accent-[var(--ark-text-default)]" checked={hours === h} onChange={() => setHours(h)} />
                {t(`requests.hours${h}`)}
              </label>
            ))}
          </div>
          <p className={note}>{t('requests.cleaning')}</p>
          {sendBtn({ hours })}
        </div>
      );
    case 'early_checkin':
      return <div className="flex flex-col gap-4"><p className={note}>{t('requests.early.note')}</p>{sendBtn({})}</div>;
    case 'extend':
      return (
        <div className="flex flex-col gap-4">
          {status === 'unavailable' && <p className={note}>{t('requests.extend.gone')}</p>}
          <label className="flex flex-col gap-1"><span className={note}>{t('requests.extend.until')}</span>
            <input type="date" className={field} min={dayAfter(stay.departure)} value={to} onChange={e => setTo(e.target.value)} />
          </label>
          {sendBtn({ to }, undefined, !to)}
        </div>
      );
    case 'parking':
      return <div className="flex flex-col gap-4"><p className={note}>{t('requests.parking.note')}</p>{sendBtn({}, t('requests.parking.hold'))}</div>;
    case 'item': {
      const total = Object.values(items).reduce((x, y) => x + y, 0);
      return (
        <div className="flex flex-col gap-4">
          {Object.keys(items).map(k => (
            <div key={k} className="flex items-center justify-between">
              <span className="ark-t-display-18">{t(`requests.item.${k}`)}</span>
              <span className="flex items-center gap-4">
                <button type="button" className="ark-focusable h-9 w-9 rounded-full border border-[var(--ark-divider-strong)] disabled:opacity-40" aria-label={`${t('requests.item.less')}: ${t(`requests.item.${k}`)}`}
                  disabled={!items[k]} onClick={() => setItems({ ...items, [k]: (items[k] ?? 0) - 1 })}>−</button>
                <span className="ark-t-mono-14 w-4 text-center" aria-live="polite">{items[k]}</span>
                <button type="button" className="ark-focusable h-9 w-9 rounded-full border border-[var(--ark-divider-strong)]" aria-label={`${t('requests.item.more')}: ${t(`requests.item.${k}`)}`}
                  onClick={() => setItems({ ...items, [k]: (items[k] ?? 0) + 1 })}>+</button>
              </span>
            </div>
          ))}
          {sendBtn({ items }, undefined, !total)}
        </div>
      );
    }
    case 'pet':
      return (
        <div className="flex flex-col gap-4">
          <p className="ark-t-display-14"><span className={note}>{t('requests.pet.rulelabel')}: </span>{stay.houseRules.pets ?? t('requests.pet.rule')}</p>
          {status === 'declined' ? <p className="ark-t-display-14">{t('requests.pet.declined')}</p> : sendBtn({})}
        </div>
      );
    case 'luggage':
      return <div className="flex flex-col gap-4"><p className={note}>{t('requests.luggage.note')}</p>{sendBtn({}, t('requests.luggage.send'))}</div>;
    case 'invoice':
      return (
        <div className="flex flex-col gap-4">
          {(['company', 'address', 'vat'] as const).map(k => (
            <label key={k} className="flex flex-col gap-1"><span className={note}>{t(`requests.invoice.${k}`)}</span>
              <input className={field} value={inv[k]} onChange={e => setInv({ ...inv, [k]: e.target.value })} />
            </label>
          ))}
          {sendBtn({ ...inv }, undefined, !inv.company.trim())}
        </div>
      );
  }
}
