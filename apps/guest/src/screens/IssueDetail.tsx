import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams } from 'react-router';
import { clients } from '../clients';
import type { GuestAction, GuestCaseView } from '../clients/types';
import { useCaseStream } from '../clients/useCaseStream';
import { now } from '../domain/clock';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StageList } from '../ui/StageList';
import { TextLink } from '../ui/TextLink';
import { stayDays } from './issues/stayDays';

const WHEN = { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
type Win = { day: string; from: string; to: string };
const dayLabel = (day: string) => formatDate(`${day}T12:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short' }, 'UTC');
// The proposed window is not stored by the ticket client, so keep it per question ('arbio.*' is cleared by Reset demo).
const winKey = (questionId: string) => `arbio.window.${questionId}`;
const loadWin = (questionId: string): Win | null => { try { return JSON.parse(localStorage.getItem(winKey(questionId)) ?? 'null') as Win | null; } catch { return null; } };
const saveWin = (questionId: string, w: Win) => { try { localStorage.setItem(winKey(questionId), JSON.stringify(w)); } catch { /* storage blocked */ } };

export default function IssueDetail() {
  const t = useT();
  const { caseId } = useParams();
  const { stay, reservationId } = useStay();
  const { cases, loading, error, refresh } = useCaseStream(reservationId);
  const [sendError, setSendError] = useState(false);
  const [picker, setPicker] = useState(false);
  const [win, setWin] = useState<Win>({ day: '', from: '', to: '' });
  const [retry, setRetry] = useState(0); // remounts AnswerBlock so its double-tap guard resets after a failure or a cancel
  const listRef = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  // ponytail: portals the picker into AnswerBlock's lime block (ui/ is shared, no children slot). Upgrade: a slot prop on StageList/AnswerBlock.
  useLayoutEffect(() => { setSlot(picker ? listRef.current?.querySelector('[aria-current="step"] [role="group"]') ?? null : null); }, [picker, retry]);
  const c = cases.find(x => x.id === caseId);

  if (loading) return <Loading />;
  if (error) return <ErrorState onRetry={refresh} />;
  if (!c) return <EmptyState title={t('issues.detail.notFound')} action={<TextLink to={`/s/${reservationId}/issues`}>{t('issues.back')}</TextLink>} />;

  const q = c.question && !c.question.answeredOptionId ? c.question : null;
  const answeredOther = c.question?.options.find(o => o.id === c.question?.answeredOptionId)?.kind === 'other' ? c.question : null;
  const suggested = answeredOther && loadWin(answeredOther.id);
  const send = (p: Promise<unknown>) => {
    setSendError(false);
    return p.then(() => { refresh(); return true; }, () => { setSendError(true); setRetry(r => r + 1); return false; });
  };
  const act = (a: Omit<GuestAction, 'questionId'>) => (q ? send(clients.tickets.submitGuestAction(c.id, { questionId: q.id, ...a })) : Promise.resolve(false));
  const otherOption = q && (q.kind === 'allow_entry' || q.kind === 'pick_slot') ? q.options.find(o => o.kind === 'other') : undefined;
  const onAnswer = (optionId: string) => {
    if (otherOption?.id === optionId) setPicker(true);
    else void act({ optionId });
  };
  const sendWindow = () => {
    if (!q || !otherOption) return;
    const w = win;
    void act({ optionId: otherOption.id, window: { from: w.from, to: w.to }, note: t('issues.window.note', { day: dayLabel(w.day), from: w.from, to: w.to }) })
      .then(ok => { if (ok) { saveWin(q.id, w); setPicker(false); } }); // on failure the picker stays open with its values
  };
  const pickerForm = picker && otherOption && (
    <WindowPicker days={stayDays(stay, now())} win={win} onChange={setWin} onSend={sendWindow}
      onCancel={() => { setPicker(false); setRetry(r => r + 1); }} />
  );

  return (
    <div className="flex flex-col">
      <TextLink to={`/s/${reservationId}/issues`} muted className="ark-t-display-14 self-start">‹ {t('issues.title')}</TextLink>
      <h1 className="ark-t-display-40 mt-4">{c.title}</h1>
      <p className="ark-t-display-16 mt-2 text-[var(--ark-text-subtle)]">{c.ownerLabel}</p>
      {c.nextMoment && (
        <p className="ark-t-display-16 mt-4">
          {c.nextMoment.text}
          {c.nextMoment.at && <> · <time dateTime={c.nextMoment.at}>{t('issues.by', { when: formatDate(c.nextMoment.at, WHEN, stay.timeZone) })}</time></>}
        </p>
      )}
      {answeredOther && (
        <p className="ark-t-display-16 mt-4">
          {suggested ? t('issues.window.suggested', { day: dayLabel(suggested.day), from: suggested.from, to: suggested.to }) : t('issues.window.suggestedNoTime')}
        </p>
      )}

      <div ref={listRef} className="mt-10">
        {/* After an "Other time" answer we show our own line above instead of "You answered: Other time". */}
        <StageList key={retry} stage={c.stage} updates={c.updates} question={answeredOther ? null : c.question} onAnswer={onAnswer} />
      </div>
      {pickerForm && (slot ? createPortal(pickerForm, slot) : <div className="mt-4 rounded-[18px] bg-lime px-5 py-4 text-[var(--ark-dark-100)]">{pickerForm}</div>)}

      {sendError && <p role="alert" className="ark-t-display-14 mt-4">{t('issues.sendError')}</p>}

      {c.photos.length > 0 && (
        <section className="mt-10">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.photos')}</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {c.photos.map(p => (
              <li key={p.id}>
                {p.kind === 'video'
                  ? <video src={p.url} controls className="h-24 w-24 rounded-md object-cover" aria-label={p.name} />
                  : <a href={p.url} target="_blank" rel="noreferrer" className="ark-focusable block"><img src={p.url} alt={p.name} className="h-24 w-24 rounded-md object-cover" /></a>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {c.stage === 'resolved' && <Reopen c={c} onDone={p => void send(p)} />}
    </div>
  );
}

// Lives on lime (fixed ink, light colour scheme in both themes).
function WindowPicker({ days, win, onChange, onSend, onCancel }: { days: string[]; win: Win; onChange(w: Win): void; onSend(): void; onCancel(): void }) {
  const t = useT();
  const id = useId();
  const w = { ...win, day: win.day || days[0] || '' };
  const valid = w.day && w.from && w.to && w.from < w.to;
  const field = 'ark-t-display-16 ark-focusable border-b-[1.5px] border-[var(--ark-dark-100)] bg-transparent py-1.5 [color-scheme:light]';
  const label = 'ark-t-mono-11uc opacity-70';
  return (
    <form className="mt-4 flex flex-col gap-3 border-t border-[rgba(18,18,18,0.15)] pt-4" aria-label={t('issues.window.title')}
      onSubmit={e => { e.preventDefault(); if (valid) onSend(); }}>
      <p className="ark-t-display-16">{t('issues.window.title')}</p>
      <p className="ark-t-display-14 opacity-70">{t('issues.window.help')}</p>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <label className="flex flex-col gap-1" htmlFor={`${id}-d`}>
          <span className={label}>{t('issues.window.day')}</span>
          <select id={`${id}-d`} required value={w.day} onChange={e => onChange({ ...w, day: e.target.value })} className={field}>
            {days.map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${id}-f`}>
          <span className={label}>{t('issues.window.from')}</span>
          <input id={`${id}-f`} type="time" required value={w.from} onChange={e => onChange({ ...w, from: e.target.value })} className={field} />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${id}-t`}>
          <span className={label}>{t('issues.window.to')}</span>
          <input id={`${id}-t`} type="time" required value={w.to} onChange={e => onChange({ ...w, to: e.target.value })} className={field} />
        </label>
      </div>
      {w.from && w.to && w.from >= w.to && <p role="alert" className="ark-t-display-14">{t('issues.window.order')}</p>}
      <div className="ark-t-display-14 flex items-center gap-4">
        <button type="submit" disabled={!valid}
          className="ark-btn ark-btn-pill ark-focusable min-h-9 bg-[var(--ark-dark-100)] px-4 py-2 text-xs text-[var(--ark-light-100)] disabled:opacity-40">
          {t('issues.window.send')}
        </button>
        <button type="button" onClick={onCancel} className="ark-focusable rounded-sm underline underline-offset-4 decoration-[rgba(18,18,18,0.35)] hover:decoration-current">
          {t('issues.window.cancel')}
        </button>
      </div>
    </form>
  );
}


function Reopen({ c, onDone }: { c: GuestCaseView; onDone(p: Promise<unknown>): void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  if (!open) return <TextLink className="ark-t-display-14 mt-10 self-start" onClick={() => setOpen(true)}>{t('issues.reopen.open')}</TextLink>;
  return (
    <form className="mt-10 flex flex-col gap-4" onSubmit={e => { e.preventDefault(); onDone(clients.tickets.reopenCase(c.id, note.trim())); setOpen(false); }}>
      <label className="ark-t-display-16" htmlFor="reopen-note">{t('issues.reopen.label')}</label>
      <input id="reopen-note" value={note} onChange={e => setNote(e.target.value)} placeholder={t('issues.reopen.placeholder')}
        className="ark-t-display-16 border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)]" />
      <div><Button type="submit">{t('issues.reopen.send')}</Button></div>
    </form>
  );
}
