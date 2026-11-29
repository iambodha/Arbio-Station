import type { ProblemCategory } from '@arbio-station/contracts';
import { Phone } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { invalidateCases } from '../guest-api/queries';
import { newConversationRef, newTurnDraft, sendTurn, type TurnDraft, type TurnOutcome } from '../guest-api/turns';
import { getLocale, useT } from '../i18n/i18n';
import { useStay } from '../StayContext';
import { Button } from '../ui/Button';
import { hasDedicatedArbioPhone, NotYet, telHref } from '../ui/NotYet';
import { TextLink } from '../ui/TextLink';
import { isTurnOutcomePending } from './ReportProblem';

/** What to do first in each situation (fixed safety advice, the same for every stay). */
const SITUATIONS: [id: string, category: ProblemCategory, steps: number][] = [
  ['gas', 'safety', 3],
  ['fire', 'safety', 3],
  ['flooding', 'water', 3],
  ['medical', 'safety', 2],
  ['locked', 'access', 2],
];
const INPUT = 'ark-t-display-16 w-full border-b-[1.5px] border-[var(--ark-text-default)] bg-transparent py-2 outline-none placeholder:text-[var(--ark-text-subtle)]';

/**
 * Safety first: 112, then the stay's emergency line (GuestStay.support.emergencyPhone, if any),
 * then "Tell Arbio" as one conversation turn with report.urgency = 'emergency'. Never claims that
 * anyone was dispatched.
 */
export default function Emergency() {
  const t = useT();
  const id = useId();
  const { stay, base } = useStay();
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<TurnOutcome | null>(null);
  const [conversation] = useState(() => newConversationRef(getLocale()));
  const draft = useRef<TurnDraft | null>(null);
  const phone = stay.support.emergencyPhone;
  const showPhone = hasDedicatedArbioPhone(phone);
  const pending = isTurnOutcomePending(outcome);
  const confirmed = outcome?.kind === 'accepted' && !pending;
  // Link only to a case id the API returned.
  const ackCase = confirmed ? outcome.ack.caseIds[0] : undefined;

  const send = (d: TurnDraft) => {
    setBusy(true);
    void sendTurn(conversation, d).then((o) => {
      setBusy(false);
      setOutcome(o);
      if (o.kind === 'accepted' && o.ack.processing !== 'failed') void invalidateCases();
      if (o.kind === 'not_available' || o.kind === 'failed') draft.current = null;
    });
  };
  const tell = () => {
    if (busy) return;
    const s = SITUATIONS.find(([sid]) => sid === open);
    // The guest's own words when they wrote some; otherwise the situation they picked, in their language.
    const words = text.trim() ? text : t('report.emergency.case', { what: s ? t(`report.emergency.${s[0]}`) : t('report.emergency.unknown') });
    draft.current ??= newTurnDraft({ text: words, report: { categoryHint: s?.[1] ?? 'safety', urgency: 'emergency' } });
    send(draft.current);
  };

  return (
    <div className="flex flex-col">
      <h1 className="ark-t-display-40 text-red">{t('report.emergency.title')}</h1>
      <p className="ark-t-display-16 mt-3">{t('report.emergency.intro')}</p>
      <a href="tel:112" className="ark-btn ark-btn-pill ark-btn-lg ark-btn-full ark-focusable mt-6 gap-2 bg-red text-[var(--ark-dark-100)]">
        <Phone aria-hidden size={18} />
        {t('report.emergency.call')}
      </a>

      {showPhone && (
        <section className="mt-8 flex flex-col gap-2" aria-labelledby={`${id}-line`}>
          <h2 id={`${id}-line`} className="ark-t-mono-11uc text-[var(--ark-text-subtle)]">
            {t('report.emergency.phone')}
          </h2>
          <a href={telHref(phone)} className="ark-focusable ark-t-display-18 rounded-sm font-mono underline underline-offset-4">
            {phone}
          </a>
        </section>
      )}

      <ul className="mt-8 flex flex-col">
        {SITUATIONS.map(([sid, , n]) => (
          <li key={sid} className="border-b border-[var(--ark-divider)] last:border-b-0">
            <details
              open={open === sid}
              onToggle={(e) => {
                if (e.currentTarget.open) setOpen(sid);
                else if (open === sid) setOpen(null);
              }}
            >
              <summary className="ark-focusable ark-t-display-18 cursor-pointer rounded-sm py-4">{t(`report.emergency.${sid}`)}</summary>
              <ol className="ark-t-display-16 flex list-decimal flex-col gap-2 pb-5 pl-6">
                {Array.from({ length: n }, (_, i) => (
                  <li key={i}>{t(`report.emergency.${sid}.${i + 1}`)}</li>
                ))}
              </ol>
            </details>
          </li>
        ))}
      </ul>

      <p className="ark-t-display-14 mt-8 text-[var(--ark-text-subtle)]">{t('report.emergency.tellHelp')}</p>
      {confirmed ? (
        <p role="status" className="ark-t-display-16 mt-3">
          {t('report.emergency.sent')}{' '}
          {ackCase && <TextLink to={`${base}/issues/${encodeURIComponent(ackCase)}`}>{t('report.result.open')}</TextLink>}
        </p>
      ) : outcome?.kind === 'not_available' ? (
        <NotYet message={t('report.emergency.notYet')} />
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <label htmlFor={`${id}-text`} className="ark-t-display-14">
            {t('report.emergency.describe')}
          </label>
          <textarea
            id={`${id}-text`}
            rows={2}
            maxLength={2000}
            value={text}
            disabled={pending}
            onChange={(e) => setText(e.target.value)}
            className={`${INPUT} resize-y`}
          />
          {pending && (
            <p role="alert" className="ark-t-display-14">
              {t('report.emergency.pending')}
            </p>
          )}
          {outcome?.kind === 'failed' && (
            <p role="alert" className="ark-t-display-14">
              {t('report.error')}
            </p>
          )}
          <div>
            <Button onClick={tell} disabled={busy}>
              {busy ? t('report.sending') : pending ? t('report.result.retry') : t('report.emergency.tell')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
