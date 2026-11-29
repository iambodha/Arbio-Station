import { useEffect, useRef, useState } from 'react';
import type { DecisionRequest } from '@arbio-station/api-client';
import { ChevronDown, Sparkles } from 'lucide-react';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { teamLabel, timeOnly } from '../i18n/format';
import { useLocale, useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import { Menu, menuItem } from '../ui/Menu';
import { Spinner } from '../ui/chips';
import { alternativesOf, basedOnOf, headlineOf, whyOf } from './cardText';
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
  'ark-focusable inline-flex h-9 cursor-pointer items-center gap-2 rounded-full bg-[var(--ark-text-default)] px-5 text-[14px] font-medium text-[var(--ark-background)] focus-visible:shadow-[0_0_0_3px_var(--ark-brand)] disabled:cursor-not-allowed disabled:opacity-50';
export const cardBtn =
  'ark-focusable inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-[14px] text-[var(--ark-text-default)] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)] disabled:cursor-not-allowed disabled:opacity-50';
const quiet = 'ark-focusable rounded-sm text-[14px] text-[var(--ark-text-subtle)] hover:text-[var(--ark-text-default)]';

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

/** Who suggested it: the AI sparkle for the Gemini planner, Station's mark otherwise. */
export function SuggestedBy({ card }: { card: AgentCard }) {
  const t = useT();
  const ai = card.suggestedBy?.kind === 'ai';
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium" title={ai ? t('card.byAi') : card.suggestedBy?.kind === 'rules' ? t('card.byRules') : t('card.byStation')}>
      {ai ? <Sparkles size={14} aria-hidden className="text-[var(--ark-text-default)]" /> : <StationMark size={14} />}
      {t('card.suggests')}
    </span>
  );
}

/**
 * One decision, built for "read and confirm": who suggests it, the headline, one "why" line,
 * Confirm / Other option / Reject, and one quiet "Based on" line.
 */
export function DecisionCardView({ card: c, rejectTick = 0, result, onDecide }: {
  card: AgentCard;
  /** Bumped by the "x" key: opens the reject reason. */
  rejectTick?: number;
  result?: CardResult;
  onDecide(d: DecisionRequest): Promise<void>;
}) {
  const t = useT();
  const loc = useLocale();
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [showBasis, setShowBasis] = useState(false);
  const [reason, setReason] = useState('');
  const reasonRef = useRef<HTMLInputElement>(null);

  // Only a new press opens the reason (not the count the card was mounted with).
  const mountedTick = useRef(rejectTick);
  useEffect(() => {
    if (rejectTick !== mountedTick.current) setRejecting(true);
  }, [rejectTick]);
  useEffect(() => {
    if (rejecting) reasonRef.current?.focus();
  }, [rejecting]);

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
  const why = whyOf(c);
  const basisText = based.map((b) => b.label).join(', ');

  return (
    <article aria-label={headline} data-card={c.id} className="flex flex-col gap-3 py-5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--ark-text-subtle)]">
        <SuggestedBy card={c} />
        {c.deadline && <span className={overdue ? 'text-[var(--ark-red)]' : ''}>{t('card.decideBy', { when: timeOnly(c.deadline, loc) })}</span>}
        {approver && <span>{approver}</span>}
      </div>
      <div>
        <h3 className="ark-t-display-20 m-0 font-normal leading-[1.25] tracking-[-0.01em] text-balance">{headline}</h3>
        {why && why !== headline && <p className="m-0 mt-1.5 text-[14px] leading-[1.5] text-[var(--ark-text-subtle)]">{why}</p>}
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => go({ cardId: c.id, outcome: 'confirm' })} className={cardBtnPrimary}>
          {busy && <Spinner />}
          {t('card.confirm')}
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
        <button type="button" aria-expanded={rejecting} onClick={() => setRejecting((r) => !r)} className={`${quiet} ml-2`}>
          {t('card.reject')}
        </button>
      </div>

      {based.length > 0 && (
        <div className="text-[13px] text-[var(--ark-text-subtle)]">
          <button type="button" aria-expanded={showBasis} onClick={() => setShowBasis((v) => !v)} title={basisText} className="ark-focusable rounded-sm text-left hover:text-[var(--ark-text-default)]">
            {t('card.basedOnLine', { what: basisText })}
          </button>
          {showBasis && (
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0">
              {based.map((b) => (
                <li key={`${b.kind}:${b.label}`}>· {b.label}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {rejecting && (
        <form
          className="flex flex-col gap-2 rounded-[14px] bg-[var(--ark-background)] p-3"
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
              <button key={k} type="button" disabled={busy} className="ark-focusable rounded-full px-2.5 py-1 text-[13px] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)] hover:bg-[var(--ark-background-tint)]" onClick={() => reject(t(k))}>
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
              className="ark-focusable h-9 min-w-0 flex-1 rounded-full bg-[var(--ark-background-tint)] px-3.5 text-[14px] outline-none"
            />
            <button type="submit" className={cardBtn} disabled={busy || !reason.trim()}>{t('card.sendReject')}</button>
          </div>
        </form>
      )}
      {result && <ResultLine result={result} />}
    </article>
  );
}

/** The hero of a ticket: every open decision, stacked in one lime-tinted card. */
export function StationCards({ cards, results, rejectTick = 0, onDecide }: { cards: readonly AgentCard[]; results: ReadonlyMap<string, CardResult>; rejectTick?: number; onDecide(d: DecisionRequest): Promise<void> }) {
  const t = useT();
  return (
    <section aria-label={t('page.suggestion')} className="rounded-[20px] bg-[color-mix(in_srgb,var(--ark-brand)_22%,var(--ark-background))] px-5 py-5 sm:px-6">
      <div className="flex flex-col divide-y divide-[var(--ark-divider)]">
        {cards.map((c, i) => (
          <DecisionCardView key={c.id} card={c} result={results.get(c.id)} rejectTick={i === 0 ? rejectTick : 0} onDecide={onDecide} />
        ))}
      </div>
    </section>
  );
}
