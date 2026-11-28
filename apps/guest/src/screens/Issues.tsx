import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { clients } from '../clients';
import type { GuestCaseView, Notice } from '../clients/types';
import { getGuestToken } from '../clients/api/guestToken';
import { useCaseStream } from '../clients/useCaseStream';
import { DemoTag } from '../ui/DemoTag';
import { formatDate, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { EmptyState } from '@arbio-station/ui';
import { ErrorState } from '@arbio-station/ui';
import { Loading } from '@arbio-station/ui';
import { StatusDot } from '@arbio-station/ui';
import { TextLink } from '@arbio-station/ui';

const WHEN = { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
const TWO_HOURS = 2 * 3600_000;

export default function Issues() {
  const t = useT();
  const { stay, reservationId } = useStay();
  const { cases, loading, error, refresh } = useCaseStream(reservationId);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const when = (iso: string) => formatDate(iso, WHEN, stay.timeZone);

  useEffect(() => {
    let live = true;
    clients.notices.listForReservation(reservationId).then(n => { if (live) setNotices(n); }, () => {});
    return () => { live = false; };
  }, [reservationId]);

  const shown = cases.filter(c => (c.stage === 'resolved') === (show === 'resolved'))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const tab = (v: typeof show) => (
    <button type="button" aria-pressed={show === v} onClick={() => setShow(v)}
      className={`ark-focusable rounded-sm ${show === v ? 'underline underline-offset-4' : 'text-[var(--ark-text-subtle)]'}`}>
      {t(`issues.filter.${v}`)}
    </button>
  );

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">{t('issues.title')} {!getGuestToken(reservationId) && <DemoTag />}</h1>

      {notices.length > 0 && (
        <ul aria-label={t('issues.notices')} className="mt-8 flex flex-col gap-5">
          {notices.map(n => (
            <li key={n.id} className="flex gap-3">
              <StatusDot tone={n.severity === 'safety' ? 'red' : n.severity === 'disruption' ? 'amber' : 'ink'} className="mt-[7px]" />
              <div>
                <p className="ark-t-display-16">{n.title}</p>
                <p className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
                  {t(`issues.notice.scope.${n.scope}`)} · {n.expectedEnd
                    ? t('issues.notice.until', { when: when(n.expectedEnd) })
                    : t('issues.notice.noEnd', { when: when(new Date(Date.parse(n.updatedAt) + TWO_HOURS).toISOString()) })}
                </p>
                <p className="ark-t-display-14 mt-1">{n.whatToDo}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="ark-t-display-16 mt-10 flex items-center gap-5" role="group" aria-label={t('issues.filter.label')}>
        {tab('open')}{tab('resolved')}
        <TextLink to="new" className="ml-auto">{t('issues.report')}</TextLink>
      </div>

      {loading ? <Loading /> : error ? <ErrorState onRetry={refresh} /> : shown.length === 0
        ? <EmptyState title={t(`issues.empty.${show}`)} />
        : (
          <ul className="mt-4 flex flex-col">
            {shown.map(c => <Row key={c.id} c={c} when={when} />)}
          </ul>
        )}
    </div>
  );
}

function Row({ c, when }: { c: GuestCaseView; when(iso: string): string }) {
  const t = useT();
  const yourTurn = c.stage === 'waiting_on_you' && c.question && !c.question.answeredOptionId;
  const tone = yourTurn ? 'lime' : c.stage === 'resolved' ? 'ink' : 'amber';
  const next = c.nextMoment
    ? `${c.nextMoment.text}${c.nextMoment.at ? ` · ${t('issues.by', { when: when(c.nextMoment.at) })}` : ''}`
    : yourTurn ? t('issues.yourAnswer') : c.updates.at(-1)?.text;
  return (
    <li className="border-b border-[var(--ark-divider)] last:border-b-0">
      <Link to={c.id} className="ark-focusable flex gap-3 py-4">
        <StatusDot tone={tone} size={9} className="mt-[7px]" label={t(`shell.stage.${c.stage}`)} />
        <span className="flex flex-col">
          <span className="ark-t-display-16">{c.title}</span>
          <span className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">{t(`shell.stage.${c.stage}`)}{next ? ` · ${next}` : ''}</span>
        </span>
      </Link>
    </li>
  );
}
