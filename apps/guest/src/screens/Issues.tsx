import type { GuestTicket } from '@arbio-station/api-client';
import { EmptyState, ErrorState, Loading, StatusDot, TextLink } from '@arbio-station/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { byUpdated, isOpen, stageOf } from '../domain/stage';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { StaleNote } from '../ui/StaleNote';

export default function Issues() {
  const t = useT();
  const { tickets } = useStay();
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const all = tickets.data?.tickets ?? [];
  const shown = byUpdated(all.filter((c) => isOpen(c) === (show === 'open')));
  const tab = (v: typeof show) => (
    <button
      type="button"
      aria-pressed={show === v}
      onClick={() => setShow(v)}
      className={`ark-focusable rounded-sm ${show === v ? 'underline underline-offset-4' : 'text-[var(--ark-text-subtle)]'}`}
    >
      {t(`issues.filter.${v}`)}
    </button>
  );

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40">{t('issues.title')}</h1>
      <div className="ark-t-display-16 mt-10 flex items-center gap-5" role="group" aria-label={t('issues.filter.label')}>
        {tab('open')}
        {tab('resolved')}
        <TextLink to="new" className="ml-auto">
          {t('issues.report')}
        </TextLink>
      </div>
      {tickets.data && <StaleNote error={tickets.error} />}

      {!tickets.data ? (
        tickets.loading ? (
          <Loading />
        ) : (
          <ErrorState message={t('issues.error')} onRetry={() => void tickets.refresh()} />
        )
      ) : shown.length === 0 ? (
        <EmptyState title={t(`issues.empty.${show}`)} />
      ) : (
        <ul className="mt-4 flex flex-col">
          {shown.map((c) => (
            <Row key={c.ticketId} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ c }: { c: GuestTicket }) {
  const t = useT();
  const stage = stageOf(c);
  const yourTurn = !!c.question && c.question.answers.length > 0 && isOpen(c);
  const tone = yourTurn ? 'lime' : stage === 'resolved' ? 'ink' : 'amber';
  const next = yourTurn ? t('issues.yourAnswer') : (c.nextStep ?? c.timeWindow?.text ?? null);
  return (
    <li className="border-b border-[var(--ark-divider)] last:border-b-0">
      <Link to={encodeURIComponent(c.ticketId)} className="ark-focusable flex gap-3 py-4">
        <StatusDot tone={tone} size={9} className="mt-[7px]" label={t(`shell.stage.${stage}`)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="ark-t-display-16">{c.headline}</span>
          <span className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
            {t(`shell.stage.${stage}`)}
            {next ? ` · ${next}` : ''}
          </span>
          <span className="ark-t-mono-11uc mt-1 text-[var(--ark-text-subtle)]">{t('issues.ticketId', { id: c.number ? `C-${c.number}` : c.ticketId })}</span>
        </span>
      </Link>
    </li>
  );
}
