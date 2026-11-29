import { StatusDot, TextLink } from '@arbio-station/ui';
import { useNavigate } from 'react-router';
import { answerQuestion, useAnswered } from '../api/answers';
import { dayPart } from '../domain/dayPart';
import { byUpdated, isOpen, needsAnswer } from '../domain/stage';
import { nightOf, stayDay } from '../domain/stay';
import { formatDay, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { AnswerBlock } from '../ui/AnswerBlock';
import { ChatLine } from '../ui/ChatLine';
import { CopyButton } from '../ui/CopyButton';
import { BackupCode } from './home/BackupCode';

export default function Home() {
  const t = useT();
  const nav = useNavigate();
  const { stay, reservationId, tickets } = useStay();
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

  const subtitle =
    status === 'in_house'
      ? night
        ? t('home.sub.during', { n: night.current, total: night.total, unit: stay.unit.name })
        : stay.unit.name
      : status === 'upcoming'
        ? t('home.sub.pre', { date: formatDay(stayDay(stay.stay.checkIn, tz)), unit: stay.unit.name })
        : t('home.sub.post', { unit: stay.unit.name });

  const checkOut = [formatDay(stayDay(stay.stay.checkOut, tz)), stay.stay.checkOutTime].filter(Boolean).join(', ');
  const wifi = stay.unit.wifi;

  return (
    <div className="my-auto flex flex-col gap-10">
      <div className="flex flex-col gap-3 sm:items-center sm:text-center">
        <h1 className="ark-t-display-40">{t(`home.greeting.${dayPart(now, tz)}`, { name: stay.guest.firstName })}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">
          {subtitle}
          {status !== 'departed' && (
            <>
              {' · '}
              <TextLink to={`${base}/stay`} className="text-[var(--ark-text-default)]">
                {t(status === 'upcoming' ? 'home.link.howToGetIn' : 'home.link.stay')}
              </TextLink>
            </>
          )}
        </p>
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
      {tickets.error != null && !tickets.data && (
        <p role="alert" className="ark-t-display-14 text-[var(--ark-text-subtle)] sm:text-center">
          {t('home.ticketsError')} <TextLink onClick={() => void tickets.refresh()}>{t('shell.error.retry')}</TextLink>
        </p>
      )}

      {tickets.data?.backupCodeReady && <BackupCode />}

      {status !== 'departed' && (
        <dl className="ark-t-display-14 flex flex-col gap-2 sm:mx-auto sm:min-w-[320px]">
          <div className="flex justify-between gap-6">
            <dt className="text-[var(--ark-text-subtle)]">{t('home.checkOut')}</dt>
            <dd>{checkOut}</dd>
          </div>
          {wifi && (
            <>
              <div className="flex justify-between gap-6">
                <dt className="text-[var(--ark-text-subtle)]">{t('home.wifi')}</dt>
                <dd className="break-all">{wifi.ssid}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-6">
                <dt className="text-[var(--ark-text-subtle)]">{t('home.wifiPassword')}</dt>
                <dd className="flex items-baseline gap-3">
                  <span className="font-mono break-all">{wifi.password}</span>
                  <CopyButton value={wifi.password} label={t('home.wifiPassword')} />
                </dd>
              </div>
            </>
          )}
        </dl>
      )}

      <ChatLine
        placeholder={t('home.placeholder')}
        onSubmit={(text) => go(`station?q=${encodeURIComponent(text)}`)}
        onPhoto={() => go('issues/new')}
        onMic={() => go('station?voice=1')}
        suggestions={[
          { label: t('home.chip.problem'), onClick: () => go('issues/new') },
          ...(status !== 'departed' ? [{ label: t('home.chip.lateCheckout'), onClick: () => go('requests?kind=guest_requests_late_checkout') }] : []),
          { label: t('home.chip.guide'), onClick: () => go('guide') },
        ]}
      />
    </div>
  );
}
