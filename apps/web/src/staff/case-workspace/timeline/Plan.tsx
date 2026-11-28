import type { PlanStep } from '../../types';
import { hhmm } from './Timeline';

export function Plan({ steps }: { steps: PlanStep[] }) {
  return (
    <section className="border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5" aria-label="Plan">
      <h2 className="mb-2 font-mono text-[11px] font-normal uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]">Plan</h2>
      <ol className="m-0 list-none p-0">
        {steps.map(s => (
          <li key={s.id} aria-current={s.status === 'current' ? 'step' : undefined} className={`flex items-center gap-2.5 py-[5px] ${s.status === 'current' ? 'font-medium' : ''}`}>
            <span aria-hidden className={`grid h-4 w-4 flex-none place-items-center rounded-full border-[1.5px] text-[10px] ${
              s.status === 'done' ? 'border-transparent bg-[var(--ark-text-default)] text-[var(--ark-background-default)]'
              : s.status === 'current' ? 'border-[var(--ark-red)]' : 'border-[var(--ark-divider-strong)]'}`}>{s.status === 'done' ? '✓' : ''}</span>
            <span className="sr-only">{s.status}: </span>{s.label}
            <span className="ml-auto text-xs text-[var(--ark-text-subtle)]">{s.note ?? (s.at && <span className="font-mono">{hhmm(s.at)}</span>)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
