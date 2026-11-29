import { useEffect, useMemo, useState } from 'react';
import { onFocusEvidence } from '../focus';
import type { EvidenceSource } from '../../types';
import { SourceViewer } from './SourceViewer';

const label = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).replaceAll('_', ' ');
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function EvidencePanel({ evidence }: { evidence: EvidenceSource[] }) {
  const sorted = useMemo(() => [...evidence].sort((a, b) => a.rank !== undefined && b.rank !== undefined ? a.rank - b.rank : (b.score ?? -Infinity) - (a.score ?? -Infinity)), [evidence]);
  const [open, setOpen] = useState<EvidenceSource | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let raf = 0;
    const off = onFocusEvidence((id) => {
      setFlash(id);
      clearTimeout(timer);
      timer = setTimeout(() => setFlash(null), 1400);
      // Deferred: below 1100px the panel only becomes visible after the tab switch renders.
      raf = requestAnimationFrame(() => {
        const el = document.getElementById(`ev-${id}`);
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
      });
    });
    return () => { off(); clearTimeout(timer); cancelAnimationFrame(raf); };
  }, []);

  return (
    <aside aria-label="Evidence" className="overflow-auto">
      <div className="sticky top-0 z-[1] flex items-center justify-between border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-3.5 py-2.5">
        <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-[var(--ark-text-subtle)]">Evidence · ranked</span>
        <span className="text-[12px] text-[var(--ark-text-subtle)]">{`${sorted.length} sources`}</span>
      </div>
      {sorted.map((e) => (
        <article
          key={e.id} id={`ev-${e.id}`} tabIndex={-1}
          className={`relative mx-2.5 my-2 rounded-[10px] border px-3 py-2.5 transition-[box-shadow,border-color] hover:border-[var(--ark-divider-strong)] focus-within:outline-2 focus-within:outline-[var(--ark-text-default)] motion-reduce:transition-none ${
            flash === e.id ? 'border-[var(--ark-text-default)] shadow-[0_0_0_3px_var(--ark-brand)]' : 'border-[var(--ark-divider)]'}`}
        >
          {/* Overlay button keeps the card text readable to screen readers (a role=button parent would hide it). */}
          <button type="button" aria-label={`Open source ${e.id}: ${e.title}`} onClick={() => setOpen(e)}
            className="absolute inset-0 cursor-pointer rounded-[10px] focus:outline-none" />
          <div className="mb-1 flex items-center justify-between">
            <span className="rounded border border-[var(--ark-divider-medium)] px-1.5 py-[2px] font-mono text-[10px] uppercase tracking-[0.03em] text-[var(--ark-text-subtle)]">{`${e.id} · ${label(e.type)}`}</span>
            <span className="font-mono text-[11px]">{e.score?.toFixed(2) ?? 'Unknown'}</span>
          </div>
          <div className="text-xs">Recorded: {e.recordedAt ?? 'Unknown'}</div>
          <h4 className="m-0 mb-1 text-[13px] font-medium">{e.title}</h4>
          <p className="m-0 text-[12px] leading-[1.4] text-[var(--ark-text-subtle)]">{e.excerpt}</p>
          <div className="mt-1.5 text-[11px] text-[var(--ark-text-subtle)]">{`Why: ${e.relevanceReason}`}</div>
        </article>
      ))}
      {open && <SourceViewer sourceId={open.sourceId} relevance={`${open.score?.toFixed(2) ?? 'Unknown'} · ${open.relevanceReason}`} onClose={() => setOpen(null)} />}
    </aside>
  );
}
