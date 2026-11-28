import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { clients } from '../clients';
import type { Notice } from '../clients/types';
import { useCaseStream } from '../clients/useCaseStream';
import { now } from '../domain/clock';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { AnswerBlock } from '../ui/AnswerBlock';
import { ChatLine } from '../ui/ChatLine';
import { StatusDot } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';
import { BackupCode } from './home/BackupCode';
import { CodeChangeAlert } from './home/CodeChangeAlert';
import { dayPart } from './home/dayPart';
import { homeSlot } from './home/homeSlot';

export default function Home() {
  const t = useT();
  const nav = useNavigate();
  const { stay, reservationId } = useStay();
  const base = `/s/${reservationId}`;
  const { cases, refresh } = useCaseStream(reservationId);
  const [notices, setNotices] = useState<Notice[]>([]);

  useEffect(() => {
    let live = true;
    clients.notices.listForReservation(reservationId).then(n => { if (live) setNotices(n); }, () => undefined);
    return () => { live = false; };
  }, [reservationId]);

  const part = dayPart(now(), stay.timeZone);
  const slot = homeSlot(cases, notices);
  const go = (to: string) => nav(`${base}/${to}`);
  const lifecycle = stay.lifecycle;

  const hasOpenHeating = cases.some(c => c.category === 'heating-hot-water' && c.stage !== 'resolved');
  const chips: { label: string; to: string }[] =
    lifecycle === 'during_stay'
      ? [
          ...(hasOpenHeating ? [] : [{ label: t('home.chip.heating'), to: 'issues/new?category=heating-hot-water' }]),
          { label: t('home.chip.lateCheckout'), to: 'requests?kind=late_checkout' },
          { label: t('home.chip.fuseBox'), to: 'guide#technical' },
          { label: t('home.chip.extend'), to: 'requests?kind=extend' },
        ].slice(0, 3)
      : lifecycle === 'pre_arrival'
        ? [
            { label: t('home.chip.getIn'), to: 'stay' },
            { label: t('home.chip.earlyCheckin'), to: 'requests?kind=early_checkin' },
            { label: t('home.chip.luggage'), to: 'requests?kind=luggage' },
          ]
        : [
            { label: t('home.chip.invoice'), to: 'requests?kind=invoice' },
            { label: t('home.chip.leftBehind'), to: `station?q=${encodeURIComponent(t('home.chip.leftBehind.text'))}` },
            { label: t('home.chip.problem'), to: 'issues/new' },
          ];

  const linkLabel = lifecycle === 'pre_arrival' ? t('home.link.howToGetIn') : t('home.link.codeWifi');
  const subtitle =
    lifecycle === 'during_stay'
      ? (stay.night ? t('home.sub.during', { n: stay.night.current, total: stay.night.total, unit: stay.unitName }) : stay.unitName)
      : lifecycle === 'pre_arrival'
        ? t('home.sub.pre', { date: formatDate(stay.arrival, { weekday: 'short', day: 'numeric', month: 'short' }, stay.timeZone) })
        : t('home.sub.post', { unit: stay.unitName });

  return (
    <div className="my-auto flex flex-col gap-10">
      <div className="flex flex-col gap-3 sm:items-center sm:text-center">
        <h1 className="ark-t-display-40">{t(`home.greeting.${part}`, { name: stay.guestFirstName })}</h1>
        <p className="ark-t-display-16 text-[var(--ark-text-subtle)]">
          {subtitle}
          {lifecycle !== 'post_checkout' && <>{' · '}<TextLink to={`${base}/stay`} className="text-[var(--ark-text-default)]">{linkLabel}</TextLink></>}
        </p>
      </div>

      {slot?.kind === 'answer' && (
        <AnswerBlock
          variant="pill" question={slot.question}
          onMore={() => go(`issues/${slot.caseId}`)}
          onAnswer={optionId => clients.tickets.submitGuestAction(slot.caseId, { questionId: slot.question.id, optionId }).then(refresh)}
        />
      )}
      {slot?.kind === 'stage' && (
        <p className="ark-t-display-14 flex items-center justify-center gap-2.5 text-[var(--ark-text-subtle)] sm:justify-center">
          <StatusDot tone="amber" halo />
          <TextLink to={`${base}/issues/${slot.caseId}`} muted>{slot.text}</TextLink>
        </p>
      )}
      {slot?.kind === 'notice' && (
        <p className="ark-t-display-14 flex items-center gap-2.5 text-[var(--ark-text-subtle)] sm:justify-center">
          <StatusDot tone={slot.notice.severity === 'safety' ? 'red' : 'amber'} halo />
          <TextLink to={`${base}/issues`} muted>{slot.notice.title}</TextLink>
        </p>
      )}

      <BackupCode reservationId={reservationId} />
      <CodeChangeAlert className="sm:items-center" />

      <ChatLine
        placeholder={t('home.placeholder')}
        onSubmit={text => go(`station?q=${encodeURIComponent(text)}`)}
        onPhoto={() => go('issues/new')}
        onMic={() => go('station?voice=1')}
        suggestions={chips.map(c => ({ label: c.label, onClick: () => go(c.to) }))}
      />
    </div>
  );
}
