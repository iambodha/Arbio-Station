import type { GuestCase } from '@arbio-station/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import { byUpdated, isOpen, toneOf } from '../domain/stage';
import { isNotImplemented } from '../guest-api/errors';
import { useCasesQuery } from '../guest-api/queries';
import { useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Loading } from '../ui/Loading';
import { NotYet } from '../ui/NotYet';
import { StaleNote } from '../ui/StaleNote';
import { StatusDot } from '../ui/StatusDot';
import { TextLink } from '../ui/TextLink';

/** GET /v1/guest/cases (shared cache, polled). Ids are shown and linked verbatim. */
export default function Issues() {
  const t = useT();
  const { base } = useStay();
  const cases = useCasesQuery();
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const all = cases.data ?? [];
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
        <TextLink to={`${base}/issues/new`} className="ml-auto">
          {t('issues.report')}
        </TextLink>
      </div>
      {cases.data && <StaleNote error={cases.error} />}

      {!cases.data ? (
        cases.loading ? (
          <Loading />
        ) : isNotImplemented(cases.error) ? (
          <NotYet />
        ) : (
          <ErrorState message={t('issues.error')} onRetry={() => void cases.refresh()} />
        )
      ) : shown.length === 0 ? (
        <EmptyState title={t(`issues.empty.${show}`)} />
      ) : (
        <ul className="mt-4 flex flex-col">
          {shown.map((c) => (
            <Row key={c.caseId} c={c} base={base} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ c, base }: { c: GuestCase; base: string }) {
  const t = useT();
  const yourTurn = isOpen(c) && c.needsGuestAction;
  const next = yourTurn ? t('issues.yourAnswer') : c.nextStep || c.timeWindow?.text || null;
  return (
    <li className="border-b border-[var(--ark-divider)] last:border-b-0">
      <Link to={`${base}/issues/${encodeURIComponent(c.caseId)}`} className="ark-focusable flex gap-3 py-4">
        <StatusDot tone={toneOf(c)} size={9} className="mt-[7px]" label={t(`issues.status.${c.status}`)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="ark-t-display-16">{c.headline}</span>
          <span className="ark-t-display-14 mt-0.5 text-[var(--ark-text-subtle)]">
            {t(`issues.status.${c.status}`)}
            {next ? ` · ${next}` : ''}
          </span>
          <span className="ark-t-mono-11uc mt-1 text-[var(--ark-text-subtle)]">
            {c.topic} · {t('issues.caseId', { id: c.caseId })}
          </span>
        </span>
      </Link>
    </li>
  );
}
