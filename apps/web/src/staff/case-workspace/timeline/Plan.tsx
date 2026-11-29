import type { PlanStep } from '../../types';
import { CitedText } from '../evidence/citations';
import { hhmm } from './Timeline';

export function Plan({ steps, summary, known = new Set() }: { steps: PlanStep[]; summary?: string | null; known?: ReadonlySet<string> }) {
  return (
    <section className="border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5" aria-label="Plan">
      <h2 className="mb-2 font-mono text-[11px] font-normal uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]">Plan</h2>
      {summary && <p className="m-0 mb-2 text-[13px] leading-[1.45] text-[var(--ark-text-subtle)]"><CitedText text={summary} known={known} /></p>}
      {steps.length === 0 ? (
        !summary && <p className="m-0 text-[13px] text-[var(--ark-text-subtle)]">No plan steps yet.</p>
      ) : (
        <ol className="m-0 list-none p-0">
          {steps.map(s => (
            <li key={s.id} aria-current={s.status === 'current' ? 'step' : undefined} className={`flex flex-wrap items-center gap-2.5 py-[5px] ${s.status === 'current' ? 'font-medium' : ''}`}>
              <span aria-hidden className={`grid h-4 w-4 flex-none place-items-center rounded-full border-[1.5px] text-[10px] ${
                s.status === 'done' ? 'border-transparent bg-[var(--ark-text-default)] text-[var(--ark-background)]'
                : s.status === 'current' ? 'border-[var(--ark-red)]' : 'border-[var(--ark-divider-strong)]'}`}>{s.status === 'done' ? '✓' : ''}</span>
              <span className="sr-only">{s.status}: </span>
              <span className="min-w-0 flex-1"><CitedText text={s.label} known={known} /></span>
              <span className="ml-auto text-xs text-[var(--ark-text-subtle)]">{s.note ?? (s.at && <span className="font-mono">{hhmm(s.at)}</span>)}</span>
              {s.detail && <span className="basis-full pl-6 text-xs font-normal text-[var(--ark-text-subtle)]">Expected outcome: {s.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
