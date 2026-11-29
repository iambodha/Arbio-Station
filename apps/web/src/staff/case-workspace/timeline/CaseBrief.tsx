import { ConfidenceBar } from '../../ui/chips';
import { CitedText } from '../evidence/citations';

const ago = (iso: string, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export function CaseBrief({ brief, briefAt, confidence, known }: { brief: string; briefAt: string | null; confidence: number | null; known: ReadonlySet<string> }) {
  return (
    <section className="border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5" aria-label="Station brief">
      <div className="mb-2 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]">
        <span>Station brief · {briefAt ? ago(briefAt) : 'not generated'} · confidence</span><ConfidenceBar value={confidence} />
      </div>
      <p className="m-0 text-[15px] leading-[1.5]"><CitedText text={brief} known={known} /></p>
    </section>
  );
}
