import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/i18n';

/** "Copy" text button; says "Copied" for a moment, or "Couldn't copy" when the clipboard refuses. */
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = () => {
    const done = (s: 'done' | 'failed') => {
      setState(s);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 1500);
    };
    if (!navigator.clipboard) return done('failed');
    navigator.clipboard.writeText(value).then(
      () => done('done'),
      () => done('failed'),
    );
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={label ? `${t('shell.copy')}: ${label}` : undefined}
      className="ark-focusable ark-t-display-14 shrink-0 rounded-sm underline decoration-[var(--ark-divider-strong)] underline-offset-4 hover:decoration-current"
    >
      <span aria-live="polite">{state === 'done' ? t('shell.copied') : state === 'failed' ? t('shell.copyFailed') : t('shell.copy')}</span>
    </button>
  );
}
