import type { AiState, NeedsHumanReason, Priority, RuntimeMode } from '../types';

const PRI: Record<Priority, string> = {
  urgent: 'bg-[var(--ark-red)] text-white', high: 'bg-[var(--ark-amber)]', medium: 'bg-[var(--ark-background-tint)]', low: 'bg-[var(--ark-background-tint)]',
  P1: 'bg-[var(--ark-red)] text-white',
  P2: 'bg-[var(--ark-amber)] text-[var(--ark-dark-100)]',
  P3: 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]',
};
export function PriorityChip({ p }: { p: Priority }) {
  return <span className={`inline-block rounded px-[5px] py-[2px] font-mono text-[11px] ${PRI[p]}`}>{p}</span>;
}

// Shape + colour per state so it never relies on colour alone.
const AI_DOT: Record<AiState, string> = {
  unknown: 'bg-[var(--ark-text-muted)]',
  working: 'bg-[#4a7fd6]', waiting_on_tool: 'bg-[var(--ark-amber)]', awaiting_approval: 'bg-[var(--ark-amber)]', idle: 'bg-[var(--ark-divider-strong)]', paused_by_human: 'bg-[var(--ark-text-muted)]', degraded: 'bg-[var(--ark-red)]',
  needs_human: 'bg-[var(--ark-red)]',
  investigating: 'bg-[#4a7fd6]',
  acting: 'bg-[#4a7fd6] rounded-full',
  waiting_external: 'bg-[var(--ark-amber)]',
  verifying: 'bg-[#3fa66b] rounded-full',
  paused: 'bg-[var(--ark-text-muted)]',
  done: 'bg-[var(--ark-divider-strong)] rounded-full',
};
export function AiStateChip({ state, reason }: { state: AiState; reason?: NeedsHumanReason | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <i aria-hidden className={`inline-block h-2 w-2 rounded-[2px] ${AI_DOT[state]}`} />
      {state.replaceAll('_', ' ')}
      {reason && <span className="text-[var(--ark-text-subtle)]">· {reason.replaceAll('_', ' ')}</span>}
    </span>
  );
}

export function SimBadge({ mode }: { mode: RuntimeMode }) {
  if (mode === 'live') return null;
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded border border-dashed border-[var(--ark-divider-medium)] px-1.5 py-[2px] font-mono text-[10px] uppercase tracking-[0.03em] text-[var(--ark-text-subtle)]">
      {mode === 'simulation' ? 'SIMULATED' : 'SANDBOX'}
    </span>
  );
}

export type SlaTone = 'none' | 'amber' | 'red';
const pad = (n: number) => String(n).padStart(2, '0');
const DEMO_EPOCH_DRIFT_MS = 24 * 3_600_000;
const absDateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Berlin',
});
export function formatShortTimestamp(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : absDateFmt.format(d).replace(',', '');
}
export function formatSla(dueAt: string | null, now: Date, opts?: { demo?: boolean; slaRisk?: string }): { text: string; tone: SlaTone } {
  if (!dueAt) return { text: '—', tone: 'none' };
  const ms = Date.parse(dueAt) - now.getTime();
  if (Number.isNaN(ms)) return { text: dueAt, tone: 'none' };
  if (opts?.demo || Math.abs(ms) > DEMO_EPOCH_DRIFT_MS) {
    const tone: SlaTone = opts?.slaRisk === 'breached' ? 'red' : opts?.slaRisk === 'at_risk' ? 'amber' : 'none';
    return { text: formatShortTimestamp(dueAt), tone };
  }
  const mins = Math.floor(Math.abs(ms) / 60_000);
  const text = `${ms < 0 ? '-' : ''}${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  const tone: SlaTone = opts?.slaRisk === 'on_track' ? 'none' : ms < 45 * 60_000 ? 'red' : ms < 2 * 3_600_000 ? 'amber' : 'none';
  return { text, tone };
}
const SLA_COLOR: Record<SlaTone, string> = { none: '', amber: 'text-[var(--ark-amber)]', red: 'text-[var(--ark-red)]' };
export function SlaCell({ dueAt, now, demo, slaRisk }: { dueAt: string | null; now: Date; demo?: boolean; slaRisk?: string }) {
  const { text, tone } = formatSla(dueAt, now, { demo, slaRisk });
  return <span className={`font-mono tabular-nums ${SLA_COLOR[tone]}`}>{text}</span>;
}

export function ConfidenceBar({ value }: { value: number | null }) {
  if (value === null) return <span>Unknown</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="h-1 w-9 overflow-hidden rounded-sm bg-[var(--ark-background-tint)]">
        <i className="block h-full bg-[var(--ark-text-default)]" style={{ width: `${Math.round(value * 100)}%` }} />
      </span>
      <span className="font-mono text-[11px]">{value.toFixed(2)}</span>
    </span>
  );
}
