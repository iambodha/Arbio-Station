import type { GuestCase, GuestStay } from '@arbio-station/contracts';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { dayPart } from '../domain/dayPart';
import { byUpdated, isOpen, needsAnswer } from '../domain/stage';
import { nightOf } from '../domain/stay';
import { GuestApiError, isInvalidTransition, isNotImplemented, isOutcomeUnknown } from '../guest-api/errors';
import { invalidateCases, useCasesQuery } from '../guest-api/queries';
import { useReplySender } from '../guest-api/replies';
import { formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { AnswerBlock } from '../ui/AnswerBlock';
import { ChatLine } from '../ui/ChatLine';
import { StaleNote } from '../ui/StaleNote';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';

type T = ReturnType<typeof useT>;

const ON_LIME = 'text-[var(--ark-dark-100)]';
const PILL_PRIMARY = 'ark-btn ark-btn-pill ark-focusable min-h-9 bg-[var(--ark-dark-100)] px-4 py-2 text-xs text-[var(--ark-light-100)]';

/**
 * Structured one-tap choices suitable for the Home pill.
 * Free-text replies (`add_info`) and escalation (`request_human`) live on the issue detail page,
 * so a case waiting on the guest (`status === 'waiting_for_you'` / `waitingOn === 'guest'`) links
 * directly to `/s/:id/issues/:caseId` with "Answer question" instead of "TALK TO A PERSON".
 */
export function homeQuickReplyKinds(c: GuestCase & { waitingOn?: string | null }): GuestCase['allowedReplies'] {
  if (c.waitingOn === 'guest') return [];
  return c.allowedReplies.filter((k) => k !== 'add_info' && k !== 'request_human');
}

function subtitle(stay: GuestStay, now: Date, t: T): string {
  const unit = stay.unit.name;
  switch (stay.stage) {
    case 'pre_arrival':
      return t('home.sub.pre_arrival', { date: formatDay(stay.checkIn.date), unit });
    case 'arrival_day':
      return t('home.sub.arrival_day', { time: stay.checkIn.time, unit });
    case 'in_stay': {
      const night = nightOf(stay, now);
      return night ? t('home.sub.in_stay', { n: night.current, total: night.total, unit }) : unit;
    }
    case 'departure_day':
      return t('home.sub.departure_day', { time: stay.checkOut.time });
    case 'post_stay':
      return t('home.sub.post_stay', { unit });
  }
}

/** Status first: greeting, one stay line, the case that needs the guest (lime), the chat line. */
export default function Home() {
  const t = useT();
  const nav = useNavigate();
  const { stay, base } = useStay();
  const cases = useCasesQuery();
  const go = (to: string) => nav(`${base}/${to}`);
  const now = new Date();
  const list = cases.data ?? [];
  const ask = needsAnswer(list);
  const latest = byUpdated(list.filter(isOpen))[0];
  const part = dayPart(now, stay.timeZone);
  const before = stay.stage === 'pre_arrival' || stay.stage === 'arrival_day';

  return (
    <div className="my-auto flex flex-col gap-10">
      <div className="flex flex-col gap-3 sm:items-center sm:text-center">
        <h1 className="ark-t-display-40">
          {stay.guestFirstName ? t(`home.greeting.${part}`, { name: stay.guestFirstName }) : t(`home.greetingAnon.${part}`)}
        </h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{subtitle(stay, now, t)}</p>
        {stay.stage !== 'post_stay' && (
          <p className="ark-t-display-16">
            <TextLink to={`${base}/stay`} className="text-[var(--ark-text-default)]">
              {t(before ? 'home.link.howToGetIn' : 'home.link.stay')}
            </TextLink>
          </p>
        )}
      </div>

      {ask ? (
        <CaseAnswer
          key={ask.caseId}
          c={ask}
          issueTo={`${base}/issues/${encodeURIComponent(ask.caseId)}`}
          onMore={() => go(`issues/${encodeURIComponent(ask.caseId)}`)}
        />
      ) : (
        latest && (
          <p className="ark-t-display-14 flex items-center gap-2.5 text-[var(--ark-text-subtle)] sm:justify-center">
            <StatusDot tone="amber" halo />
            <TextLink to={`${base}/issues/${encodeURIComponent(latest.caseId)}`} muted>
              {latest.nextStep ? `${latest.headline} · ${latest.nextStep}` : latest.headline}
            </TextLink>
          </p>
        )
      )}
      {cases.error != null && !cases.data && !isNotImplemented(cases.error) && (
        <p role="alert" className="ark-t-display-14 text-[var(--ark-text-subtle)] sm:text-center">
          {t('home.casesError')} <TextLink onClick={() => void cases.refresh()}>{t('shell.error.retry')}</TextLink>
        </p>
      )}
      {cases.data && <StaleNote error={cases.error} />}

      {stay.access.backupCodeAvailable && (
        <p className="ark-t-display-14 flex items-center gap-2.5 sm:justify-center">
          <StatusDot tone="lime" halo />
          <TextLink to={`${base}/stay`}>{t('home.backupAvailable')}</TextLink>
        </p>
      )}

      <ChatLine
        placeholder={t('home.placeholder')}
        onSubmit={(text) => go(`station?q=${encodeURIComponent(text)}`)}
        onPhoto={() => go('issues/new')}
        onMic={() => go('station?voice=1')}
        suggestions={[
          { label: t('home.chip.problem'), onClick: () => go('issues/new') },
          ...(stay.stage !== 'post_stay' ? [{ label: t('home.chip.lateCheckout'), onClick: () => go('requests?kind=late_checkout') }] : []),
          { label: t('home.chip.guide'), onClick: () => go('guide') },
        ]}
      />
    </div>
  );
}

/** The lime pill: the case's own allowed replies (written questions link directly to the issue). */
function CaseAnswer({ c, issueTo, onMore }: { c: GuestCase; issueTo: string; onMore(): void }) {
  const t = useT();
  const send = useReplySender(c.caseId);
  const [sentAt, setSentAt] = useState<string | null>(null);
  const quickKinds = homeQuickReplyKinds(c);
  const options = quickKinds.map((k) => ({ id: k, label: t(`issues.reply.${k}`) }));
  const hasMore = c.allowedReplies.some((k) => !quickKinds.includes(k));
  const prompt = c.nextStep || t('issues.yourAnswer');

  if (options.length === 0)
    return (
      <div
        role="group"
        aria-label={prompt}
        className={`ark-t-display-16 flex flex-col items-start gap-3 rounded-[18px] bg-lime p-4 sm:flex-row sm:items-center sm:gap-4 sm:rounded-full sm:py-2 sm:pr-2 sm:pl-6 ${ON_LIME}`}
      >
        <p className="flex-1">{prompt}</p>
        <Link to={issueTo} className={PILL_PRIMARY}>
          {t('home.answerQuestion')}
        </Link>
      </div>
    );

  const answer = (kind: string) => {
    const reply = c.allowedReplies.find((k) => k === kind);
    if (!reply) return;
    // A retry of the same answer sends the same body and key: the server replays, no second reply.
    return send(reply).then(
      (ack) => {
        if (ack.processing === 'failed') {
          throw new GuestApiError({ status: 0, type: 'timeout', operationId: 'replyToGuestCase' });
        }
        setSentAt(c.updatedAt);
        void invalidateCases();
      },
      (e: unknown) => {
        if (isInvalidTransition(e)) void invalidateCases();
        throw e;
      },
    );
  };

  return (
    <AnswerBlock
      variant="pill"
      prompt={c.nextStep || c.headline}
      options={options}
      sentLabel={sentAt === c.updatedAt ? t('issues.reply.sent') : null}
      errorText={(e) =>
        isNotImplemented(e)
          ? t('issues.reply.notYet')
          : isInvalidTransition(e)
            ? t('issues.reply.changed')
            : isOutcomeUnknown(e)
              ? t('issues.reply.pending')
              : t('issues.reply.error')
      }
      onAnswer={answer}
      {...(hasMore || options.length > 2 ? { onMore } : {})}
    />
  );
}
