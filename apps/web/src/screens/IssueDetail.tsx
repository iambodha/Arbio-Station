import type { GuestCase, GuestCaseDetail } from '@arbio-station/contracts';
import { type ReactNode, useId, useState } from 'react';
import { useParams } from 'react-router';
import { isOpen } from '../domain/stage';
import { isInvalidTransition, isNotFound, isNotImplemented, isOutcomeUnknown } from '../guest-api/errors';
import { invalidateCases, useCaseQuery } from '../guest-api/queries';
import { type ReplyKind, useReplySender } from '../guest-api/replies';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { NotYet } from '../ui/NotYet';
import { StageList } from '../ui/StageList';
import { StaleNote } from '../ui/StaleNote';
import { TextLink } from '../ui/TextLink';

const WHEN: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const INPUT = 'ark-t-display-16 w-full border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)]';
const ON_LIME = 'text-[var(--ark-dark-100)]';

/** Formats `timeWindow` so `until` is always visible alongside `text` when both are present. */
export function formatTimeWindowDisplay(
  timeWindow: NonNullable<GuestCase['timeWindow']>,
  timeZone: string,
  t: ReturnType<typeof useT>,
): { prefix: string | null; timeLabel: string } {
  const hasValidTime = Boolean(timeWindow.until && !Number.isNaN(Date.parse(timeWindow.until)));
  const formattedUntil = hasValidTime ? formatDate(timeWindow.until, WHEN, timeZone) : '';
  const text = timeWindow.text.trim();
  if (!text) {
    return { prefix: null, timeLabel: formattedUntil ? t('issues.by', { when: formattedUntil }) : timeWindow.until };
  }
  if (!formattedUntil || text.includes(formattedUntil)) {
    return { prefix: null, timeLabel: text };
  }
  return { prefix: text, timeLabel: formattedUntil };
}

/**
 * GET /v1/guest/cases/{caseId}: exactly this id. A 404 is "not found", never another case (G-003).
 * Stages, timeline, tips and allowed replies are rendered as the server sends them.
 */
export default function IssueDetail() {
  const t = useT();
  const { caseId = '' } = useParams();
  const { stay, base } = useStay();
  const detail = useCaseQuery(caseId);
  const back = (
    <TextLink to={`${base}/issues`} muted className="ark-t-display-14 self-start">
      ‹ {t('issues.title')}
    </TextLink>
  );

  // Belt and braces: an answer for a different id is treated as "not found", never shown.
  const data = detail.data && detail.data.case.caseId === caseId ? detail.data : undefined;
  if (!data) {
    if (detail.loading) return <Loading />;
    const notFound = isNotFound(detail.error) || detail.data !== undefined;
    return (
      <div className="flex flex-col">
        {back}
        {notFound ? (
          <EmptyState title={t('issues.detail.notFound')} body={t('issues.detail.notFoundBody')} action={<TextLink to={`${base}/issues`}>{t('issues.detail.back')}</TextLink>} />
        ) : isNotImplemented(detail.error) ? (
          <NotYet />
        ) : (
          <ErrorState message={t('issues.detail.error')} onRetry={() => void detail.refresh()} />
        )}
      </div>
    );
  }
  return <Detail d={data} back={back} stale={detail.error} timeZone={stay.timeZone} />;
}

function Detail({ d, back, stale, timeZone }: { d: GuestCaseDetail; back: ReactNode; stale: unknown; timeZone: string }) {
  const t = useT();
  const c = d.case;
  const replies = c.allowedReplies.length > 0 ? <Replies c={c} /> : null;
  const timeline = [...d.timeline].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const tw = c.timeWindow ? formatTimeWindowDisplay(c.timeWindow, timeZone, t) : null;

  return (
    <div className="flex flex-col">
      {back}
      <h1 className="ark-t-display-40 mt-4">{c.headline}</h1>
      <p className="ark-t-mono-11uc mt-3 text-[var(--ark-text-subtle)]">
        {t('issues.caseId', { id: c.caseId })} · {c.topic} · {t(`issues.status.${c.status}`)}
      </p>
      {(c.nextStep || c.timeWindow) && (
        <p className="ark-t-display-16 mt-4">
          {c.nextStep}
          {c.timeWindow && tw && (
            <>
              {c.nextStep ? ' · ' : ''}
              {tw.prefix ? `${tw.prefix} · ` : ''}
              <time dateTime={c.timeWindow.until}>{tw.timeLabel}</time>
            </>
          )}
        </p>
      )}
      <StaleNote error={stale} />

      <div className="mt-10">
        <StageList stages={d.stages} timeZone={timeZone} answer={c.needsGuestAction && isOpen(c) ? replies : null} />
      </div>
      {!(c.needsGuestAction && isOpen(c)) && replies && (
        <section className="mt-10 flex flex-col gap-3">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.reply.more')}</h2>
          {replies}
        </section>
      )}

      {timeline.length > 0 && (
        <section className="mt-10 flex flex-col gap-3">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.timeline')}</h2>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {timeline.map((e, i) => (
              <li key={`${e.at}:${i}`} className="ark-t-display-14">
                <span className="text-[var(--ark-text-subtle)]">
                  <time dateTime={e.at}>{formatDate(e.at, WHEN, timeZone)}</time> · {t(`issues.timeline.${e.kind}`)}
                </span>
                <p className="ark-t-display-16 mt-0.5">{e.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {d.tips.length > 0 && (
        <section className="mt-10 flex flex-col gap-2">
          <h2 className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">{t('issues.tips')}</h2>
          {d.tips.map((tip, i) => (
            <p key={`${i}:${tip}`} className="ark-t-display-14">
              {tip}
            </p>
          ))}
        </section>
      )}
    </div>
  );
}

type Phase = 'idle' | 'sending' | 'sent' | 'pending' | 'changed' | 'not_available' | 'failed';

/**
 * Buttons only for `case.allowedReplies`. 202 means "sent, we will update you" (never "fixed");
 * `processing === 'failed'` or timeout says "pending" and the retry sends the same request
 * (same Idempotency-Key); 409 invalid_transition refetches and says the case changed.
 */
function Replies({ c }: { c: GuestCase }) {
  const t = useT();
  const id = useId();
  const send = useReplySender(c.caseId);
  const [phase, setPhase] = useState<Phase>('idle');
  const [last, setLast] = useState<{ kind: ReplyKind; text?: string } | null>(null);
  const [sentAt, setSentAt] = useState<string | null>(null);
  const [addInfo, setAddInfo] = useState(false);
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const lime = c.needsGuestAction && isOpen(c);

  const submit = (kind: ReplyKind, note?: string) => {
    setLast(note ? { kind, text: note } : { kind });
    setPhase('sending');
    send(kind, note).then(
      (ack) => {
        if (ack.processing === 'failed') {
          setPhase('pending');
          return;
        }
        setPhase('sent');
        setSentAt(c.updatedAt);
        setAddInfo(false);
        setText('');
        void invalidateCases();
      },
      (e: unknown) => {
        if (isInvalidTransition(e)) {
          setPhase('changed');
          void invalidateCases();
        } else if (isNotImplemented(e)) setPhase('not_available');
        else if (isOutcomeUnknown(e)) setPhase('pending');
        else setPhase('failed');
      },
    );
  };
  const retry = () => {
    if (last && phase !== 'sending') submit(last.kind, last.text);
  };

  const status = (() => {
    switch (phase) {
      case 'sent':
        return t('issues.reply.sent');
      case 'pending':
        return t('issues.reply.pending');
      case 'changed':
        return t('issues.reply.changed');
      case 'not_available':
        return t('issues.reply.notYet');
      case 'failed':
        return t('issues.reply.error');
      default:
        return null;
    }
  })();
  const hideButtons = phase === 'sending' || (phase === 'sent' && sentAt === c.updatedAt);
  const linkCls = lime
    ? 'ark-focusable rounded-sm underline underline-offset-4 decoration-[color-mix(in_srgb,var(--ark-dark-100)_40%,transparent)] hover:decoration-current disabled:opacity-40'
    : 'ark-focusable rounded-sm underline underline-offset-4 decoration-[var(--ark-divider-strong)] hover:decoration-current disabled:opacity-40';

  const body = (
    <div className="flex flex-col gap-3">
      {lime && <p className="ark-t-display-16">{c.nextStep || t('issues.yourAnswer')}</p>}
      {!hideButtons && (
        <div className="ark-t-display-14 flex flex-wrap items-center gap-x-4 gap-y-2">
          {c.allowedReplies.map((kind) =>
            kind === 'add_info' ? (
              <button key={kind} type="button" className={linkCls} aria-expanded={addInfo} onClick={() => setAddInfo((v) => !v)}>
                {t('issues.reply.add_info')}
              </button>
            ) : (
              <button key={kind} type="button" className={linkCls} onClick={() => submit(kind)}>
                {t(`issues.reply.${kind}`)}
              </button>
            ),
          )}
        </div>
      )}
      {addInfo && !hideButtons && (
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            const note = text.trim();
            if (note) submit('add_info', note.slice(0, 2000));
          }}
        >
          <label htmlFor={`${id}-info`} className="ark-t-display-14">
            {t('issues.reply.addInfo.label')}
          </label>
          <textarea
            id={`${id}-info`}
            rows={2}
            maxLength={2000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('issues.reply.addInfo.placeholder')}
            aria-invalid={touched && !text.trim()}
            className={`${INPUT} resize-y`}
          />
          {touched && !text.trim() && (
            <p role="alert" className="ark-t-display-14">
              {t('issues.reply.addInfo.required')}
            </p>
          )}
          <div>
            <Button type="submit">{t('issues.reply.send')}</Button>
          </div>
        </form>
      )}
      {phase === 'sending' && (
        <p role="status" className="ark-t-display-14">
          {t('issues.reply.sending')}
        </p>
      )}
      {status && (
        <p role={phase === 'sent' ? 'status' : 'alert'} className="ark-t-display-14">
          {status}{' '}
          {(phase === 'pending' || phase === 'failed') && last && (
            <button type="button" className={linkCls} onClick={retry}>
              {t('issues.reply.retry')}
            </button>
          )}
        </p>
      )}
    </div>
  );

  if (!lime) return body;
  return (
    <div role="group" aria-label={t('issues.reply.title')} className={`flex flex-col gap-2 rounded-[18px] bg-lime px-5 py-4 ${ON_LIME}`}>
      {body}
    </div>
  );
}
