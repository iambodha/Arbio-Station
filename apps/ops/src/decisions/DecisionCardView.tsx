import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { DecisionRequest } from '@arbio-station/api-client';
import { ChevronDown } from 'lucide-react';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { teamLabel, timeOnly } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { Menu, menuItem } from '../ui/Menu';
import { Spinner } from '../ui/chips';
import { alternativesOf, basedOnOf, headlineOf, suggestedByOf, whyOf } from './cardText';
import type { CardResult } from './decide';

const approverText = (t: T, a: AgentCard['requiredApprover']): string | null => {
  switch (a.kind) {
    case 'none':
    case 'team':
      return null;
    case 'team_lead':
      return t('card.needsLead', { team: teamLabel(t, a.team) });
    case 'finops_and_senior':
      return t('card.needsFinops');
  }
};

const QUICK_REASONS: MessageKey[] = ['card.reasonWrong', 'card.reasonHandled', 'card.reasonNotNow'];

export const cardBtnPrimary =
  'ark-focusable inline-flex h-9 cursor-pointer items-center gap-2 rounded-full bg-[var(--ark-text-default)] px-5 text-[14px] font-medium text-[var(--ark-background)] disabled:cursor-not-allowed disabled:opacity-50';
export const cardBtn =
  'ark-focusable inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--ark-divider-strong)] px-4 text-[14px] disabled:cursor-not-allowed disabled:opacity-50';

export function ResultLine({ result }: { result: CardResult }) {
  const t = useT();
  if (!result.ok) return <p role="alert" className="m-0 text-[13px] text-[var(--ark-red)]">{result.message}</p>;
  return (
    <div role="status" className="text-[13px]">
      <p className="m-0">{t('decisions.done')}</p>
      {result.denials.map((d) => (
        <p key={d.rule} className="m-0 text-[var(--ark-amber)]">{t('decisions.denied', { reason: d.reason })}</p>
      ))}
    </div>
  );
}

export interface CardContext {
  readonly ticketTitle: string;
  readonly line: string | null;
}

/**
 * One decision, built for "read and confirm": a one-sentence headline, one "why" line, who
 * suggested it, what it is based on, then Confirm / Other option / Reject.
 */
export function DecisionCardView({ card: c, context, active = false, rejectTick = 0, result, onDecide }: {
  card: AgentCard;
  /** Ticket line above the headline (inbox). Left out on the ticket page. */
  context?: CardContext;
  active?: boolean;
  /** Bumped by the inbox's "x" key: opens the reject reason. */
  rejectTick?: number;
  result?: CardResult;
  onDecide(d: DecisionRequest): Promise<void>;
}) {
  const t = useT();
  const loc = useLocale();
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const reasonRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (rejectTick > 0) setRejecting(true);
  }, [rejectTick]);
  useEffect(() => {
    if (rejecting) reasonRef.current?.focus();
  }, [rejecting]);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [active]);

  const go = (d: DecisionRequest) => {
    setBusy(true);
    void onDecide(d).finally(() => setBusy(false));
  };
  const reject = (text: string) => {
    if (text.trim()) go({ cardId: c.id, outcome: 'reject', reason: text.trim() });
  };
  const overdue = c.deadline ? Date.parse(c.deadline) < Date.now() : false;
  const alts = alternativesOf(c);
  const based = basedOnOf(t, c);
  const approver = approverText(t, c.requiredApprover);
  const headline = headlineOf(c);

  return (
    <article
      ref={ref}
      aria-label={headline}
      data-card={c.id}
      className={`rounded-[20px] border bg-[var(--ark-background)] px-5 py-5 transition-shadow sm:px-6 ${active ? 'border-[var(--ark-text-default)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--ark-brand)_70%,transparent)]' : 'border-[var(--ark-divider-medium)]'}`}
    >
      {context && (
        <p className="m-0 mb-2 truncate text-[13px] text-[var(--ark-text-subtle)]">
          <Link to={`/tickets/${encodeURIComponent(c.ticketId)}`} state={{ from: '/' }} className="ark-focusable rounded-sm text-[var(--ark-text-default)] hover:underline">{context.ticketTitle}</Link>
          {context.line && <span> · {context.line}</span>}
        </p>
      )}
      <h3 className="ark-t-display-20 m-0 font-normal tracking-[-0.01em] text-balance">{headline}</h3>
      {whyOf(c) && whyOf(c) !== headline && <p className="ark-t-display-14 m-0 mt-2 text-[var(--ark-text-subtle)]">{whyOf(c)}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--ark-text-subtle)]">
        <span className="inline-flex items-center gap-1.5">
          <StationMark size={16} />
          {suggestedByOf(t, c)}
        </span>
        {c.deadline && <span className={overdue ? 'text-[var(--ark-red)]' : ''}>{t('card.decideBy', { when: timeOnly(c.deadline, loc) })}</span>}
        {approver && <span>{approver}</span>}
      </div>

      {based.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--ark-text-subtle)]">{t('card.basedOn')}</span>
          {based.map((b) => (
            <span key={`${b.kind}:${b.label}`} className="rounded-full bg-[var(--ark-background-tint)] px-2.5 py-[3px]">{b.label}</span>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => go({ cardId: c.id, outcome: 'confirm' })} className={cardBtnPrimary}>
          {busy && <Spinner />}
          {t('card.confirm')}
          {active && <kbd aria-hidden className="ml-0.5 rounded-[4px] border border-current px-1 font-mono text-[10px] opacity-60">↵</kbd>}
        </button>
        {alts.length > 0 && (
          <Menu
            label={t('card.otherOption')}
            align="left"
            width="w-[340px]"
            triggerClass={cardBtn}
            trigger={
              <>
                {t('card.otherOption')} <ChevronDown size={14} aria-hidden />
              </>
            }
          >
            {(close) =>
              alts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  className={menuItem}
                  onClick={() => {
                    close();
                    go({ cardId: c.id, outcome: 'choose_alternative', optionId: a.id });
                  }}
                >
                  {a.text}
                </button>
              ))
            }
          </Menu>
        )}
        <button
          type="button"
          aria-expanded={rejecting}
          onClick={() => setRejecting((r) => !r)}
          className="ark-focusable ml-1 rounded-sm text-[14px] text-[var(--ark-text-subtle)] underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:text-[var(--ark-text-default)]"
        >
          {t('card.reject')}
        </button>
      </div>

      {rejecting && (
        <form
          className="mt-3 flex flex-col gap-2 rounded-[14px] bg-[var(--ark-background-tint)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            reject(reason);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setRejecting(false);
            }
          }}
        >
          <label htmlFor={`reject-${c.id}`} className="text-[13px]">{t('card.rejectWhy')}</label>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REASONS.map((k) => (
              <button key={k} type="button" disabled={busy} className="ark-focusable rounded-full border border-[var(--ark-divider-medium)] bg-[var(--ark-background)] px-2.5 py-1 text-[12px]" onClick={() => reject(t(k))}>
                {t(k)}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              id={`reject-${c.id}`}
              ref={reasonRef}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              placeholder={t('card.rejectPlaceholder')}
              className="ark-focusable h-9 min-w-0 flex-1 rounded-full border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-3.5 text-[13px]"
            />
            <button type="submit" className={cardBtn} disabled={busy || !reason.trim()}>{t('card.sendReject')}</button>
          </div>
        </form>
      )}
      {result && <div className="mt-3"><ResultLine result={result} /></div>}
    </article>
  );
}
