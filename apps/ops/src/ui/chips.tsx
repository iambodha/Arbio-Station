import type { CaseStatus, NextActor, Priority, SubticketStatus } from '@arbio-station/tickets';
import { label, nextActorText, sla, stamp } from '../i18n/format';
import { useLocale, useT } from '../i18n/i18n';

const PRI: Record<Priority, string> = {
  urgent: 'bg-[var(--ark-red)] text-white',
  high: 'bg-[var(--ark-amber)] text-[var(--ark-dark-100)]',
  medium: 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]',
  low: 'border border-[var(--ark-divider-strong)] text-[var(--ark-text-subtle)]',
};

export function PriorityChip({ p }: { p: Priority }) {
  const t = useT();
  return <span className={`inline-block whitespace-nowrap rounded px-[5px] py-[2px] font-mono text-[11px] uppercase ${PRI[p]}`}>{label(t, 'priority', p)}</span>;
}

// Shape + colour per group so it never relies on colour alone.
const STATUS_DOT: Record<string, string> = {
  open: 'bg-[var(--ark-red)]',
  in_progress: 'bg-[#4a7fd6] rounded-full',
  awaiting_approval: 'bg-[var(--ark-amber)]',
  waiting_on_guest: 'bg-[var(--ark-amber)] rounded-full',
  waiting_on_external: 'bg-[var(--ark-amber)] rounded-full',
  fix_reported: 'bg-[#3fa66b]',
  resolved_pending_guest_notice: 'bg-[#3fa66b] rounded-full',
  closed: 'bg-[var(--ark-divider-strong)] rounded-full',
  cancelled: 'bg-[var(--ark-divider-strong)]',
  merged: 'bg-[var(--ark-divider-strong)]',
  blocked: 'bg-[var(--ark-red)] rounded-full',
  done: 'bg-[var(--ark-divider-strong)] rounded-full',
};

export function StatusChip({ s }: { s: CaseStatus | SubticketStatus }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <i aria-hidden className={`inline-block h-2 w-2 rounded-[2px] ${STATUS_DOT[s] ?? 'bg-[var(--ark-divider-strong)]'}`} />
      {label(t, 'status', s)}
    </span>
  );
}

/** Who acts next (replaces the draft "AI state" chip). */
export function NextActorChip({ actor, names, withReason = false }: { actor: NextActor | null; names?: ReadonlyMap<string, string>; withReason?: boolean }) {
  const t = useT();
  if (!actor) return <span className="text-[var(--ark-text-subtle)]">—</span>;
  const tone = actor.kind === 'guest' ? 'bg-[var(--ark-brand)]' : actor.kind === 'external_party' ? 'bg-[var(--ark-amber)]' : 'bg-[var(--ark-text-default)]';
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <i aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${tone}`} />
      <span className="truncate">
        {nextActorText(t, actor, names)}
        {withReason && actor.reason && <span className="text-[var(--ark-text-subtle)]"> · {actor.reason}</span>}
      </span>
    </span>
  );
}

const SLA_COLOR = { none: '', amber: 'text-[var(--ark-amber)]', red: 'text-[var(--ark-red)]' } as const;

/** Due time as a clock time ("23:00", or "Mon 09:00" on another day) plus the time left or overdue. */
export function SlaCell({ dueAt, now }: { dueAt: string | null; now: Date }) {
  const t = useT();
  const loc = useLocale();
  const s = sla(dueAt, now);
  if (!dueAt || s.text === '—') return <span className="font-mono tabular-nums">—</span>;
  const left = Math.abs(Date.parse(dueAt) - now.getTime());
  const mins = Math.round(left / 60_000);
  const rel = mins < 60 ? t('time.minutes', { n: mins }) : mins < 1440 ? t('time.hours', { n: Math.round(mins / 60) }) : t('time.days', { n: Math.round(mins / 1440) });
  return (
    <span className={`whitespace-nowrap tabular-nums ${SLA_COLOR[s.tone]}`} title={new Date(dueAt).toLocaleString()}>
      <span className="font-mono">{stamp(dueAt, loc, now)}</span>
      <span className="text-[var(--ark-text-subtle)]"> · {s.overdue ? `${t('sla.overdue')} ${rel}` : `${t('sla.in')} ${rel}`}</span>
    </span>
  );
}

export function Spinner() {
  return <i aria-hidden className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-[var(--ark-divider-strong)] border-t-[var(--ark-text-default)] motion-reduce:animate-none" />;
}

export const btn =
  'ark-focusable inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--ark-divider-strong)] px-3 text-[13px] disabled:cursor-not-allowed disabled:opacity-50';
export const btnPrimary = `${btn} border-transparent bg-[var(--ark-text-default)] text-[var(--ark-background)]`;
export const btnQuiet = `${btn} border-transparent text-[var(--ark-text-subtle)]`;
export const field =
  'ark-focusable h-[32px] w-full rounded-md border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-2 text-[13px] text-[var(--ark-text-default)]';
export const textarea =
  'ark-focusable w-full rounded-md border border-[var(--ark-divider-strong)] bg-[var(--ark-background)] px-2 py-1.5 text-[13px] text-[var(--ark-text-default)]';
export const fieldLabel = 'flex flex-col gap-1 text-xs text-[var(--ark-text-subtle)]';
export const h2 = 'mb-2 font-mono text-[11px] font-normal uppercase tracking-[0.02em] text-[var(--ark-text-subtle)]';
export const section = 'border-b border-[var(--ark-divider-medium)] px-[18px] py-3.5';
