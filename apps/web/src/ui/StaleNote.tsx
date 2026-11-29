import { useT } from '../i18n/i18n';

/** Polled data is on screen but the last refresh failed: say so instead of pretending it is live. */
export function StaleNote({ error }: { error: unknown }) {
  const t = useT();
  if (error == null) return null;
  return (
    <p role="status" className="ark-t-display-14 mt-4 text-[var(--ark-text-subtle)]">
      {t('shell.stale')}
    </p>
  );
}
