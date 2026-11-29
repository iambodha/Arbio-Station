import { StatusDot, TextLink } from '@arbio-station/ui';
import { lazy, Suspense, useState } from 'react';
import { useNavigate } from 'react-router';
import { answerQuestion, useAnswered } from '../api/answers';
import { dayPart } from '../domain/dayPart';
import { byUpdated, isOpen, needsAnswer } from '../domain/stage';
import { nightOf, stayDay } from '../domain/stay';
import { formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { AnswerBlock } from '../ui/AnswerBlock';
import { ChatLine } from '../ui/ChatLine';
import { isActiveRequest, REQUEST_TONE } from '../ui/requestTone';
import { BackupCode } from './home/BackupCode';

// Talk to Station opens right here when the guest taps the mic (loaded on demand).
const Station = lazy(() => import('./Station'));

export default function Home() {
  const [voiceHere, setVoiceHere] = useState(false);
  const t = useT();
  const nav = useNavigate();
  const { stay, reservationId, tickets, requests } = useStay();
  const base = `/s/${reservationId}`;
  const go = (to: string) => nav(`${base}/${to}`);
  const tz = stay.unit.timeZone;
  const now = new Date();
  const list = tickets.data?.tickets ?? [];
  const ask = needsAnswer(list);
  const answered = useAnswered(ask);
  const latest = byUpdated(list.filter(isOpen))[0];
  const status = stay.stay.status;
  const night = nightOf(stay, now);
  // The newest request Arbio is still working on, else one settled in the last 24 h.
  const recent = [...(requests.data?.requests ?? [])].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const request = recent.find(isActiveRequest) ?? recent.find((r) => now.getTime() - Date.parse(r.updatedAt) < 86_400_000);

  const subtitle =
    status === 'in_house'
      ? night
        ? t('home.sub.during', { n: night.current, total: night.total, unit: stay.unit.name })
        : stay.unit.name
      : status === 'upcoming'
        ? t('home.sub.pre', { date: formatDay(stayDay(stay.stay.checkIn, tz)), unit: stay.unit.name })
        : t('home.sub.post', { unit: stay.unit.name });


  return (
    <div className="my-auto flex flex-col gap-10">
      <div className="flex flex-col gap-3 sm:items-center sm:text-center">
        <h1 className="ark-t-display-40">{t(`home.greeting.${dayPart(now, tz)}`, { name: stay.guest.firstName })}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">{subtitle}</p>
        {status !== 'departed' && (
          <p className="ark-t-display-16">
            <TextLink to={`${base}/stay`} className="text-[var(--ark-text-default)]">
              {t(status === 'upcoming' ? 'home.link.howToGetIn' : 'home.link.stay')}
            </TextLink>
          </p>
        )}
      </div>

      {ask?.question ? (
        <AnswerBlock
          variant="pill"
          prompt={ask.question.text}
          options={ask.question.answers.map((a) => ({ id: a.intent, label: a.label }))}
          answeredLabel={answered}
          onMore={() => go(`issues/${encodeURIComponent(ask.ticketId)}`)}
          onAnswer={(intent) => {
            const a = ask.question?.answers.find((x) => x.intent === intent);
            return a ? answerQuestion(ask, a).then(() => tickets.refresh()) : undefined;
          }}
        />
      ) : (
        latest && (
          <p className="ark-t-display-14 flex items-center gap-2.5 text-[var(--ark-text-subtle)] sm:justify-center">
            <StatusDot tone="amber" halo />
            <TextLink to={`${base}/issues/${encodeURIComponent(latest.ticketId)}`} muted>
              {latest.nextStep ? `${latest.headline} · ${latest.nextStep}` : latest.headline}
            </TextLink>
          </p>
        )
      )}
      {request && (
        <p className="ark-t-display-14 flex items-center gap-2.5 text-[var(--ark-text-subtle)] sm:justify-center">
          <StatusDot tone={REQUEST_TONE[request.status]} halo={isActiveRequest(request)} />
          <TextLink to={`${base}/requests?id=${encodeURIComponent(request.requestId)}`} muted>
            {`${request.title ?? t(`requests.kind.${request.kind}`)} · ${request.statusText ?? t(`requests.status.${request.status}`)}`}
          </TextLink>
        </p>
      )}
      {tickets.error != null && !tickets.data && (
        <p role="alert" className="ark-t-display-14 text-[var(--ark-text-subtle)] sm:text-center">
          {t('home.ticketsError')} <TextLink onClick={() => void tickets.refresh()}>{t('shell.error.retry')}</TextLink>
        </p>
      )}

      {tickets.data?.backupCodeReady && <BackupCode />}

      {voiceHere ? (
        <Suspense fallback={null}>
          <Station embedded autoTalk />
        </Suspense>
      ) : (
        <ChatLine
          placeholder={t('home.placeholder')}
          onSubmit={(text) => go(`station?q=${encodeURIComponent(text)}`)}
          onPhoto={() => go('issues/new')}
          onMic={() => setVoiceHere(true)}
          suggestions={[
            { label: t('home.chip.problem'), onClick: () => go('issues/new') },
            ...(status !== 'departed' ? [{ label: t('home.chip.lateCheckout'), onClick: () => go('requests?kind=guest_requests_late_checkout') }] : []),
            { label: t('home.chip.guide'), onClick: () => go('guide') },
          ]}
        />
      )}
    </div>
  );
}
