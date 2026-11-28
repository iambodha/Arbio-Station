import { useState } from 'react';
import type { ReactNode } from 'react';
import type { GuestQuestion } from '../clients/types';
import { useT } from '../i18n/i18n';

type Props = {
  question: GuestQuestion;
  /** May return a promise; if it rejects, the buttons unlock and a short error shows. */
  onAnswer(optionId: string): void | Promise<unknown>;
  /** pill = Home (one lime line), block = issue page (lime block with detail). */
  variant: 'pill' | 'block';
  /** Pill only: when set and there are more than two options, the secondary options collapse into one "Other options" link. */
  onMore?(): void;
  /** Block only: extra content inside the lime block, under the options (e.g. a time-window form). */
  children?: ReactNode;
};

// Lime is the same in light and dark, so everything on it is fixed ink.
const ON_LIME = 'text-[var(--ark-dark-100)]';
const LINK = 'ark-focusable rounded-sm underline underline-offset-4 decoration-[color-mix(in_srgb,var(--ark-dark-100)_40%,transparent)] hover:decoration-current disabled:opacity-40';
const PRIMARY = 'ark-btn ark-btn-pill ark-focusable min-h-9 bg-[var(--ark-dark-100)] px-4 py-2 text-xs text-[var(--ark-light-100)]';

/** The one place lime appears: we need the guest's answer. Taps are ignored after the first (no double answers). */
export function AnswerBlock({ question, onAnswer, variant, onMore, children }: Props) {
  const t = useT();
  const [sentFor, setSentFor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const busy = sentFor === question.id;
  const answer = (id: string) => {
    if (busy) return;
    setSentFor(question.id);
    setFailed(false);
    Promise.resolve(onAnswer(id)).catch(() => { setSentFor(null); setFailed(true); });
  };

  const answered = question.answeredOptionId && question.options.find(o => o.id === question.answeredOptionId);
  if (answered) return <p className="ark-t-display-14 text-[var(--ark-text-subtle)]">{t('shell.answer.answered', { option: answered.label })}</p>;

  const primary = question.options.find(o => o.primary) ?? question.options[0];
  const others = question.options.filter(o => o !== primary);
  const collapse = variant === 'pill' && onMore && question.options.length > 2;
  const proposed = question.proposed && <span className="ark-t-mono-11uc mr-2 opacity-60">{t('shell.answer.proposed')}</span>;

  const actions = (
    <div className="ark-t-display-14 flex flex-wrap items-center gap-x-4 gap-y-2">
      {failed && <p role="alert" className="basis-full">{t('shell.answer.error')}</p>}
      {primary && <button type="button" className={`${PRIMARY} ${variant === 'pill' ? 'sm:order-last' : ''}`} disabled={busy} onClick={() => answer(primary.id)}>{primary.label}</button>}
      {collapse
        ? <button type="button" className={LINK} disabled={busy} onClick={onMore}>{t('shell.answer.otherOptions')}</button>
        : others.map(o => <button key={o.id} type="button" className={LINK} disabled={busy} onClick={() => answer(o.id)}>{o.label}</button>)}
    </div>
  );

  if (variant === 'pill') return (
    <div role="group" aria-label={question.prompt} className={`ark-t-display-16 flex flex-col items-start gap-3 rounded-[18px] bg-lime p-4 sm:flex-row sm:items-center sm:gap-4 sm:rounded-full sm:py-2 sm:pr-2 sm:pl-6 ${ON_LIME}`}>
      <p className="flex-1">{proposed}{question.prompt}</p>
      {actions}
    </div>
  );

  return (
    <div role="group" aria-label={question.prompt} className={`flex flex-col gap-2 rounded-[18px] bg-lime px-5 py-4 ${ON_LIME}`}>
      <p className="ark-t-display-16">{proposed}{question.prompt}</p>
      {question.detail && <p className="ark-t-display-14 opacity-70">{question.detail}</p>}
      <div className="mt-2">{actions}</div>
      {children}
    </div>
  );
}
