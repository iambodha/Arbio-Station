import { useId, useState } from 'react';
import { useParams } from 'react-router';
import { clients } from '../clients';
import type { GuestAction, GuestCaseView } from '../clients/types';
import { useCaseStream } from '../clients/useCaseStream';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { StageList } from '../ui/StageList';
import { TextLink } from '../ui/TextLink';

const WHEN = { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

export default function IssueDetail() {
  const t = useT();
  const { caseId } = useParams();
  const { stay, reservationId } = useStay();
  const { cases, loading, error, refresh } = useCaseStream(reservationId);
  const [sendError, setSendError] = useState(false);
  const [picker, setPicker] = useState(false);
  const [retry, setRetry] = useState(0); // remounts AnswerBlock so its double-tap guard resets after a failure or a cancel
  const c = cases.find(x => x.id === caseId);

  if (loading) return <Loading />;
  if (error) return <ErrorState onRetry={refresh} />;
  if (!c) return <EmptyState title={t('issues.detail.notFound')} action={<TextLink to={`/s/${reservationId}/issues`}>{t('issues.back')}</TextLink>} />;

  const q = c.question && !c.question.answeredOptionId ? c.question : null;
  const send = (p: Promise<unknown>) => { setSendError(false); p.then(refresh, () => { setSendError(true); setRetry(r => r + 1); }); };
  const act = (a: Omit<GuestAction, 'questionId'>) => q && send(clients.tickets.submitGuestAction(c.id, { questionId: q.id, ...a }));
  // Entry needs a window: an 'other' option (or our "Other time" link) opens the time picker instead of answering.
  const wantsWindow = q && (q.kind === 'allow_entry' || q.kind === 'pick_slot');
  const onAnswer = (optionId: string) => {
    if (wantsWindow && q.options.find(o => o.id === optionId)?.kind === 'other') setPicker(true);
    else act({ optionId });
  };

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

      <div className="mt-10">
        <StageList key={retry} stage={c.stage} updates={c.updates} question={c.question} onAnswer={onAnswer} />
      </div>

      {wantsWindow && !picker && !q.options.some(o => o.kind === 'other') && (
        <TextLink className="ark-t-display-14 mt-4 self-start" onClick={() => setPicker(true)}>{t('issues.window.open')}</TextLink>
      )}
      {wantsWindow && picker && <WindowPicker c={c} onCancel={() => { setPicker(false); setRetry(r => r + 1); }} onSend={(from, to) => {
        // No 'other' option: the offered slots were not accepted, so send the window with the decline (nobody enters without consent).
        const opt = q.options.find(o => o.kind === 'other') ?? q.options.find(o => o.kind === 'decline');
        if (opt) act({ optionId: opt.id, window: { from, to }, note: t('issues.window.note', { from, to }) });
        setPicker(false);
      }} />}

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

      {c.stage === 'resolved' && <Reopen c={c} onDone={p => send(p)} />}
    </div>
  );
}

function WindowPicker({ c, onCancel, onSend }: { c: GuestCaseView; onCancel(): void; onSend(from: string, to: string): void }) {
  const t = useT();
  const id = useId();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const valid = from && to && from < to;
  const input = 'ark-t-display-18 ark-focusable border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2';
  return (
    <form className="mt-6 flex flex-col gap-4" aria-label={t('issues.window.title')} onSubmit={e => { e.preventDefault(); if (valid) onSend(from, to); }}>
      <p className="ark-t-display-16">{t('issues.window.title')}</p>
      <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('issues.window.help', { title: c.title })}</p>
      <div className="flex items-end gap-4">
        <label className="flex flex-col gap-1" htmlFor={`${id}-f`}>
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.window.from')}</span>
          <input id={`${id}-f`} type="time" required value={from} onChange={e => setFrom(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1" htmlFor={`${id}-t`}>
          <span className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.window.to')}</span>
          <input id={`${id}-t`} type="time" required value={to} onChange={e => setTo(e.target.value)} className={input} />
        </label>
      </div>
      {from && to && !valid && <p role="alert" className="ark-t-display-14">{t('issues.window.order')}</p>}
      <div className="flex items-center gap-5">
        <Button type="submit" disabled={!valid}>{t('issues.window.send')}</Button>
        <TextLink onClick={onCancel}>{t('issues.window.cancel')}</TextLink>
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
