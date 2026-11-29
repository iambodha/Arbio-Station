import { ApiClientError, type GuestTicketDetail } from '@arbio-station/api-client';
import { Button, EmptyState, ErrorState, Loading, TextLink } from '@arbio-station/ui';
import { type ReactNode, useCallback, useId, useState } from 'react';
import { useParams } from 'react-router';
import { answerQuestion, useAnswered } from '../api/answers';
import { guestApi, newIntentId } from '../api/guest';
import { usePoll } from '../api/poll';
import { isOpen, stageOf } from '../domain/stage';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { AnswerBlock } from '../ui/AnswerBlock';
import { AuthedImage } from '../ui/AuthedImage';
import { StageList } from '../ui/StageList';
import { StaleNote } from '../ui/StaleNote';

const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** One issue with live status: GET /guest/tickets/:id every 10 s while the page is visible. */
export default function IssueDetail() {
  const t = useT();
  const { ticketId = '' } = useParams();
  const { stay, reservationId, tickets } = useStay();
  const detail = usePoll(useCallback(() => guestApi().ticket(ticketId), [ticketId]), `ticket:${ticketId}`, { intervalMs: 10_000 });
  const back = (
    <TextLink to={`/s/${reservationId}/issues`} muted className="ark-t-display-14 self-start">
      ‹ {t('issues.title')}
    </TextLink>
  );

  if (!detail.data) {
    if (detail.loading) return <Loading />;
    const notFound = detail.error instanceof ApiClientError && detail.error.status === 404;
    return (
      <div className="flex flex-col">
        {back}
        {notFound ? (
          <EmptyState title={t('issues.detail.notFound')} />
        ) : (
          <ErrorState message={t('issues.detail.error')} onRetry={() => void detail.refresh()} />
        )}
      </div>
    );
  }
  return (
    <Detail
      c={detail.data}
      back={back}
      stale={detail.error}
      timeZone={stay.unit.timeZone}
      onChanged={() => {
        void detail.refresh();
        void tickets.refresh();
      }}
    />
  );
}

function Detail({ c, back, stale, timeZone, onChanged }: { c: GuestTicketDetail; back: ReactNode; stale: unknown; timeZone: string; onChanged(): void }) {
  const t = useT();
  const stage = stageOf(c);
  const answered = useAnswered(c);
  const q = c.question && c.question.answers.length > 0 && isOpen(c) ? c.question : null;

  return (
    <div className="flex flex-col">
      {back}
      <h1 className="ark-t-display-40 mt-4">{c.headline}</h1>
      <p className="ark-t-mono-11uc mt-3 text-[var(--ark-text-subtle)]">
        {t('issues.ticketId', { id: c.number ? `C-${c.number}` : c.ticketId })} · {t(`report.category.${c.category}`)}
      </p>
      {(c.nextStep || c.timeWindow) && (
        <p className="ark-t-display-16 mt-4">
          {c.nextStep}
          {c.timeWindow && (
            <>
              {c.nextStep ? ' · ' : ''}
              <time dateTime={c.timeWindow.until}>{t('issues.by', { when: formatDate(c.timeWindow.until, WHEN, timeZone) })}</time>
            </>
          )}
        </p>
      )}
      <StaleNote error={stale} />

      <div className="mt-10">
        <StageList
          stage={stage}
          history={c.history}
          timeZone={timeZone}
          answer={
            q && (
              <AnswerBlock
                variant="block"
                prompt={q.text}
                options={q.answers.map((a) => ({ id: a.intent, label: a.label }))}
                answeredLabel={answered}
                onAnswer={(intent) => {
                  const a = q.answers.find((x) => x.intent === intent);
                  return a ? answerQuestion(c, a).then(onChanged) : undefined;
                }}
              />
            )
          }
        />
      </div>

      {c.tips.length > 0 && (
        <section className="mt-10 flex flex-col gap-2">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.tips')}</h2>
          {c.tips.map((tip) => (
            <p key={tip} className="ark-t-display-14">
              {tip}
            </p>
          ))}
        </section>
      )}

      {c.attachments.length > 0 && (
        <section className="mt-10">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.photos')}</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {c.attachments.map((p, i) => (
              <li key={p.attachmentId}>
                <AuthedImage url={p.url} alt={p.fileName ?? t('issues.photo', { n: i + 1 })} className="h-24 w-24 rounded-md" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {stage === 'resolved' && <Reopen ticketId={c.ticketId} onDone={onChanged} />}
    </div>
  );
}

/** "Still not working?" → guest_reports_still_broken on this ticket. */
function Reopen({ ticketId, onDone }: { ticketId: string; onDone(): void }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'failed'>('idle');
  if (state === 'sent')
    return (
      <p role="status" className="ark-t-display-14 mt-10">
        {t('issues.reopen.sent')}
      </p>
    );
  if (!open)
    return (
      <TextLink className="ark-t-display-14 mt-10 self-start" onClick={() => setOpen(true)}>
        {t('issues.reopen.open')}
      </TextLink>
    );
  const send = () => {
    setState('busy');
    const text = note.trim().slice(0, 1000);
    guestApi()
      .intent({ intentId: newIntentId(), kind: 'guest_reports_still_broken', ticketId, ...(text ? { details: { text } } : {}) })
      .then(
        () => {
          setState('sent');
          onDone();
        },
        () => setState('failed'),
      );
  };
  return (
    <form
      className="mt-10 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (state !== 'busy') send();
      }}
    >
      <label className="ark-t-display-16" htmlFor={id}>
        {t('issues.reopen.label')}
      </label>
      <input
        id={id}
        value={note}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t('issues.reopen.placeholder')}
        className="ark-t-display-16 border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)]"
      />
      {state === 'failed' && (
        <p role="alert" className="ark-t-display-14">
          {t('issues.sendError')}
        </p>
      )}
      <div>
        <Button type="submit" disabled={state === 'busy'}>
          {state === 'busy' ? t('report.sending') : t('issues.reopen.send')}
        </Button>
      </div>
    </form>
  );
}
