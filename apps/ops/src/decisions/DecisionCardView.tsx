import { useState } from 'react';
import { Link } from 'react-router';
import type { DecisionRequest } from '@arbio-station/api-client';
import type { DecisionCard } from '@arbio-station/tickets';
import { dateTime, label, teamLabel } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import { btn, btnPrimary, btnQuiet, field, PriorityChip, Spinner } from '../ui/chips';
import type { CardResult } from './decide';

const approverText = (t: T, a: DecisionCard['requiredApprover']) => {
  switch (a.kind) {
    case 'none':
      return t('decisions.approverAnyone');
    case 'team':
      return teamLabel(t, a.team);
    case 'team_lead':
      return t('decisions.approverLead', { team: teamLabel(t, a.team) });
    case 'finops_and_senior':
      return t('decisions.approverFinops');
  }
};

export function ResultLine({ result }: { result: CardResult }) {
  const t = useT();
  if (!result.ok) return <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{result.message}</p>;
  return (
    <div role="status" className="text-[13px]">
      <p className="m-0 font-medium">{t('decisions.done')}</p>
      {result.denials.map((d) => (
        <p key={d.rule} className="m-0 text-[var(--ark-amber)]">
          {t('decisions.denied', { rule: d.rule, reason: d.reason })}
        </p>
      ))}
    </div>
  );
}

/** One decision card: read, then confirm in one tap (or pick an alternative, or reject with a reason). */
export function DecisionCardView({ card: c, selected, onToggle, result, onDecide, showTicketLink = true }: {
  card: DecisionCard;
  selected?: boolean;
  onToggle?: () => void;
  result?: CardResult;
  onDecide(d: DecisionRequest): Promise<void>;
  showTicketLink?: boolean;
}) {
  const t = useT();
  const loc = useLocale();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const go = (d: DecisionRequest) => {
    setBusy(true);
    void onDecide(d).finally(() => setBusy(false));
  };
  const overdue = c.deadline ? Date.parse(c.deadline) < Date.now() : false;
  const consequences = [...new Set([...c.consequences, ...c.recommended.consequences])];

  return (
    <article aria-label={c.title} className="overflow-hidden rounded-[14px] border-[1.5px] border-[var(--ark-text-default)]">
      <div className="flex items-start gap-2.5 bg-[color-mix(in_srgb,var(--ark-brand)_45%,transparent)] px-3.5 py-3 [html[data-theme=dark]_&]:bg-[color-mix(in_srgb,var(--ark-brand)_14%,transparent)]">
        {onToggle && (
          <input type="checkbox" checked={!!selected} onChange={onToggle} aria-label={t('decisions.select', { title: c.title })} className="ark-focusable mt-1 size-4 accent-[var(--ark-text-default)]" />
        )}
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[15px] font-medium">{c.title}</h3>
          <div className="mt-[3px] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <PriorityChip p={c.priority} />
            <span className={overdue ? 'text-[var(--ark-red)]' : ''}>{t('decisions.deadline', { when: dateTime(c.deadline, loc) })}</span>
            <span>{t('decisions.decides', { who: approverText(t, c.requiredApprover) })}</span>
            {showTicketLink && (
              <Link className="ark-focusable font-mono underline underline-offset-4" to={`/tickets/${encodeURIComponent(c.ticketId)}`}>
                {c.ticketId}
              </Link>
            )}
          </div>
        </div>
      </div>
      <div className="border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5 text-[13px] leading-[1.5]">
        <p className="m-0 text-[var(--ark-text-subtle)]">{c.summary}</p>
        <p className="m-0 mt-1.5">
          <span className="text-[var(--ark-text-subtle)]">{t('decisions.recommended')} </span>
          <b className="font-medium">{c.recommended.label}</b>
          <span className="ml-1.5 font-mono text-[10px] uppercase text-[var(--ark-text-subtle)]">{label(t, 'tier', c.recommended.tier)}</span>
        </p>
        {c.reasons.length > 0 && (
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0">
            {c.reasons.map((r) => (
              <li key={r.code}>
                {t('decisions.why', { text: r.text })}
                {r.sources.length > 0 && <span className="ml-1 font-mono text-[10px] text-[var(--ark-text-subtle)]">{r.sources.map((s) => `${s.file}${s.id ? ` ${s.id}` : ''}`).join(', ')}</span>}
              </li>
            ))}
          </ul>
        )}
        {consequences.length > 0 && (
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0 text-[var(--ark-text-subtle)]">
            {consequences.map((x) => (
              <li key={x}>{t('decisions.then', { text: x })}</li>
            ))}
          </ul>
        )}
      </div>
      {more && (
        <ul className="m-0 flex list-none flex-col gap-2 border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5 text-[13px]">
          {c.alternatives.map((a) => (
            <li key={a.id} className="flex flex-col gap-0.5">
              <button type="button" disabled={busy} className={`${btn} self-start`} onClick={() => go({ cardId: c.id, outcome: 'choose_alternative', optionId: a.id })}>
                {a.label}
              </button>
              {a.consequences.map((x) => (
                <span key={x} className="text-[var(--ark-text-subtle)]">{t('decisions.then', { text: x })}</span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {rejecting && (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) go({ cardId: c.id, outcome: 'reject', reason: reason.trim() });
          }}
        >
          <input required aria-label={t('decisions.rejectReason')} placeholder={t('decisions.rejectReason')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} className={`${field} min-w-[14rem] flex-1`} />
          <button type="submit" className={btn} disabled={busy || !reason.trim()}>{t('decisions.sendReject')}</button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ark-divider-medium)] px-3.5 py-2.5">
        <button type="button" disabled={busy} onClick={() => go({ cardId: c.id, outcome: 'confirm' })} className={btnPrimary}>
          {busy && <Spinner />}
          {t('decisions.confirm')}
        </button>
        {c.alternatives.length > 0 && (
          <button type="button" className={btn} aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {more ? t('decisions.hideAlternatives') : t('decisions.alternatives', { n: c.alternatives.length })}
          </button>
        )}
        <button type="button" className={btnQuiet} aria-expanded={rejecting} onClick={() => setRejecting((r) => !r)}>
          {t('decisions.reject')}
        </button>
      </div>
      {result && <div className="border-t border-[var(--ark-divider-medium)] px-3.5 py-2"><ResultLine result={result} /></div>}
    </article>
  );
}
