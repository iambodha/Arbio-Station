import type { ReactNode } from 'react';
import { useState } from 'react';
import { useT } from '../i18n/i18n';

export type AnswerOption = { id: string; label: string };
type Props = {
  prompt: string;
  options: readonly AnswerOption[];
  /** May return a promise; if it rejects, the buttons unlock and `errorText` (or a generic line) shows. */
  onAnswer(optionId: string): void | Promise<unknown>;
  /** The guest's answer was accepted (202): a quiet line instead of the buttons. Never "fixed". */
  sentLabel?: string | null;
  errorText?(error: unknown): string;
  /** pill = Home (one lime line), block = issue page (lime block). */
  variant: 'pill' | 'block';
  /** With more than two options the secondary ones collapse into one "Other options" link. */
  onMore?(): void;
  children?: ReactNode;
};

// Lime is the same in light and dark, so everything on it is fixed ink.
const ON_LIME = 'text-[var(--ark-dark-100)]';
const LINK =
  'ark-focusable rounded-sm underline underline-offset-4 decoration-[color-mix(in_srgb,var(--ark-dark-100)_40%,transparent)] hover:decoration-current disabled:opacity-40';
const PRIMARY = 'ark-btn ark-btn-pill ark-focusable min-h-9 bg-[var(--ark-dark-100)] px-4 py-2 text-xs text-[var(--ark-light-100)] disabled:opacity-40';

/** The one place lime appears: we need the guest's answer. Taps are ignored while one is in flight. */
export function AnswerBlock({ prompt, options, onAnswer, sentLabel, errorText, variant, onMore, children }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ e: unknown } | null>(null);
  const answer = (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    Promise.resolve(onAnswer(id)).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError({ e });
      },
    );
  };

  if (sentLabel)
    return (
      <p role="status" className="ark-t-display-14 text-[var(--ark-text-subtle)]">
        {sentLabel}
      </p>
    );

  const [primary, ...others] = options;
  const collapse = Boolean(onMore) && options.length > 2;
  const actions = (
    <div className="ark-t-display-14 flex flex-wrap items-center gap-x-4 gap-y-2">
      {error && (
        <p role="alert" className="basis-full">
          {errorText ? errorText(error.e) : t('shell.answer.error')}
        </p>
      )}
      {primary && (
        <button type="button" className={`${PRIMARY} ${variant === 'pill' ? 'sm:order-last' : ''}`} disabled={busy} onClick={() => answer(primary.id)}>
          {primary.label}
        </button>
      )}
      {collapse ? (
        <button type="button" className={LINK} disabled={busy} onClick={onMore}>
          {t('shell.answer.otherOptions')}
        </button>
      ) : (
        others.map((o) => (
          <button key={o.id} type="button" className={LINK} disabled={busy} onClick={() => answer(o.id)}>
            {o.label}
          </button>
        ))
      )}
      {!collapse && onMore && (
        <button type="button" className={LINK} disabled={busy} onClick={onMore}>
          {t('shell.answer.otherOptions')}
        </button>
      )}
    </div>
  );

  if (variant === 'pill')
    return (
      <div
        role="group"
        aria-label={prompt}
        className={`ark-t-display-16 flex flex-col items-start gap-3 rounded-[18px] bg-lime p-4 sm:flex-row sm:items-center sm:gap-4 sm:rounded-full sm:py-2 sm:pr-2 sm:pl-6 ${ON_LIME}`}
      >
        <p className="flex-1">{prompt}</p>
        {actions}
      </div>
    );

  return (
    <div role="group" aria-label={prompt} className={`flex flex-col gap-2 rounded-[18px] bg-lime px-5 py-4 ${ON_LIME}`}>
      <p className="ark-t-display-16">{prompt}</p>
      <div className="mt-2">{actions}</div>
      {children}
    </div>
  );
}
