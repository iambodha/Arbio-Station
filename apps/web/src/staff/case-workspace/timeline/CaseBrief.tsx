import { ConfidenceBar, formatShortTimestamp } from '../../ui/chips';
import { CitedText } from '../evidence/citations';

const EPOCH_DRIFT_MS = 24 * 3_600_000;
const ago = (iso: string, now = Date.now(), demo = false) => {
  const diff = now - Date.parse(iso);
  if (demo || Math.abs(diff) > EPOCH_DRIFT_MS) return formatShortTimestamp(iso);
  const m = Math.max(0, Math.round(diff / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export function CaseBrief({ brief, briefAt, confidence, known, demo = false }: { brief: string; briefAt: string | null; confidence: number | null; known: ReadonlySet<string>; demo?: boolean }) {
  return (
    <section className="border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5" aria-label="Station brief">
      <div className="mb-2 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]">
        <span>Station brief · {briefAt ? ago(briefAt, Date.now(), demo) : 'not generated'} · confidence</span><ConfidenceBar value={confidence} />
      </div>
      <p className="m-0 text-[15px] leading-[1.5]"><CitedText text={brief} known={known} /></p>
    </section>
  );
}
