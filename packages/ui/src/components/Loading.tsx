import { useUiStrings } from '../strings';

export function Loading({ label }: { label?: string }) {
  const s = useUiStrings();
  return <p role="status" aria-live="polite" className="ark-t-display-14 py-10 text-center text-[var(--ark-text-subtle)]">{label ?? s.loading}</p>;
}
