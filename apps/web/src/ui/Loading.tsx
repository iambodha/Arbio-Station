import { useT } from '../i18n/i18n';

export function Loading({ label }: { label?: string }) {
  const t = useT();
  return <p role="status" aria-live="polite" className="ark-t-display-14 py-10 text-center text-[var(--ark-text-subtle)]">{label ?? t('shell.loading')}</p>;
}
