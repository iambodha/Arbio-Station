import type { TicketRow } from '@arbio-station/api-client';
import type { Priority } from '@arbio-station/tickets';
import type { AgentCard } from '../agent/api';
import { headlineOf } from '../decisions/cardText';
import { initials } from '../session/session';
import { label, nextActorText, teamLabel } from '../i18n/format';
import { useT, type T } from '../i18n/i18n';
import type { MessageKey } from '../i18n/en';
import type { SortKey } from './query';

/** "C-1042" (or a short id while the server has no number). */
export const ticketNo = (r: Pick<TicketRow, 'number' | 'ticketId'>): string => (r.number ? `C-${r.number}` : r.ticketId.slice(-6));

/** "just now", "12 min ago", "3 h ago", "2 days ago". */
export function ago(t: T, at: string, now: Date): string {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000));
  if (m < 1) return t('ago.now');
  if (m < 60) return t('ago.min', { n: m });
  const h = Math.round(m / 60);
  if (h < 48) return t('ago.h', { n: h });
  return t('ago.d', { n: Math.round(h / 24) });
}

const short = (iso: string, now: Date): string => {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

const muted = 'text-[var(--ark-text-subtle)]';
const cell = 'h-[38px] max-w-[260px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[var(--ark-divider)] px-2.5';
const FINISHED = new Set<string>(['resolved_pending_guest_notice', 'closed', 'cancelled', 'merged']);

// ---- Priority as P1–P4 -------------------------------------------------------------------
const P: Record<Priority, string> = { urgent: 'P1', high: 'P2', medium: 'P3', low: 'P4' };
const PRI: Record<Priority, string> = {
  urgent: 'bg-[var(--ark-red)] text-white',
  high: 'bg-[var(--ark-amber)] text-[var(--ark-dark-100)]',
  medium: 'bg-[var(--ark-background-tint)] text-[var(--ark-text-default)]',
  low: 'text-[var(--ark-text-subtle)] shadow-[inset_0_0_0_1px_var(--ark-divider-medium)]',
};
export function PriChip({ p }: { p: Priority }) {
  const t = useT();
  return (
    <span title={label(t, 'priority', p)} className={`inline-block rounded px-[5px] py-[2px] font-mono text-[11px] ${PRI[p]}`}>
      {P[p]}
    </span>
  );
}

// ---- AI state: what Station is doing with the ticket ---------------------------------------
export type AiState = 'needs_human' | 'investigating' | 'acting' | 'waiting_guest' | 'waiting_external' | 'verifying' | 'done';
const AI_DOT: Record<AiState, string> = {
  needs_human: 'bg-[var(--ark-red)]',
  investigating: 'bg-[#4a7fd6]',
  acting: 'bg-[#4a7fd6] rounded-full',
  waiting_guest: 'bg-[var(--ark-amber)] rounded-full',
  waiting_external: 'bg-[var(--ark-amber)]',
  verifying: 'bg-[#3fa66b] rounded-full',
  done: 'bg-[var(--ark-divider-strong)] rounded-full',
};

export function aiStateOf(r: TicketRow, card: AgentCard | undefined, needsMe: boolean): AiState {
  if (FINISHED.has(r.status)) return r.status === 'resolved_pending_guest_notice' ? 'verifying' : 'done';
  if (card || needsMe || r.status === 'awaiting_approval') return 'needs_human';
  if (r.status === 'waiting_on_guest') return 'waiting_guest';
  if (r.status === 'waiting_on_external') return 'waiting_external';
  if (r.status === 'fix_reported') return 'verifying';
  if (r.status === 'in_progress') return 'acting';
  return 'investigating';
}

function AiStateChip({ state, why }: { state: AiState; why: string | null }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <i aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-[2px] ${AI_DOT[state]}`} />
      {t(`ai.${state}` as MessageKey)}
      {why && <span className={muted}>· {why}</span>}
    </span>
  );
}

// ---- SLA as a countdown -------------------------------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');
function Sla({ dueAt, now }: { dueAt: string | null; now: Date }) {
  if (!dueAt) return <span className={muted}>—</span>;
  const ms = Date.parse(dueAt) - now.getTime();
  const mins = Math.floor(Math.abs(ms) / 60_000);
  const text = `${ms < 0 ? '-' : ''}${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  const tone = ms < 45 * 60_000 ? 'text-[var(--ark-red)]' : ms < 2 * 3_600_000 ? 'text-[var(--ark-amber)]' : '';
  return (
    <span title={new Date(dueAt).toLocaleString()} className={`font-mono tabular-nums ${tone}`}>
      {text}
    </span>
  );
}

/** Due within two hours, or overdue (the "SLA risk" view). */
export const atSlaRisk = (r: TicketRow, now: Date): boolean =>
  !FINISHED.has(r.status) && !!r.dueAt && Date.parse(r.dueAt) - now.getTime() < 2 * 3_600_000;

type Col = { key: string; label: MessageKey; sort?: SortKey };
const COLUMNS: Col[] = [
  { key: 'case', label: 'col.case' },
  { key: 'property', label: 'col.property' },
  { key: 'guest', label: 'col.guest' },
  { key: 'pri', label: 'col.pri', sort: 'priority' },
  { key: 'ai', label: 'col.ai' },
  { key: 'next', label: 'col.next' },
  { key: 'waiting', label: 'col.waiting' },
  { key: 'sla', label: 'col.sla', sort: 'dueAt' },
  { key: 'owner', label: 'col.owner' },
  { key: 'ch', label: 'col.ch' },
  { key: 'updated', label: 'col.updated', sort: 'updatedAt' },
];

/** Who the ticket waits on now: a person, a team, the guest, an outside party. */
function waitingOn(t: T, r: TicketRow, names: ReadonlyMap<string, string>): string | null {
  const a = r.nextActor;
  if (!a) return null;
  if (a.kind === 'person') return names.get(a.id) ?? nextActorText(t, a, names);
  if (a.kind === 'team') return teamLabel(t, a.id);
  if (a.kind === 'guest') return t('who.guest');
  if (a.kind === 'external_party') return a.id;
  return nextActorText(t, a, names);
}

/**
 * The operations sheet: one dense row per ticket; Pri, SLA and Updated sort on the server.
 * Click or Enter opens the ticket.
 */
export function TicketTable({
  rows,
  cards,
  needsOf,
  selectedId,
  cursorId,
  sort,
  dir,
  now,
  names,
  onOpen,
  onSort,
}: {
  rows: readonly TicketRow[];
  cards: ReadonlyMap<string, AgentCard>;
  needsOf(r: TicketRow): boolean;
  selectedId: string | null;
  cursorId: string | null;
  sort: SortKey | null;
  dir: 'asc' | 'desc';
  now: Date;
  names: ReadonlyMap<string, string>;
  onOpen(id: string): void;
  onSort(key: SortKey): void;
}) {
  const t = useT();
  return (
    <table aria-label={t('sheet.tableLabel')} className="w-full min-w-[1180px] border-separate border-spacing-0 text-[13px]">
      <thead>
        <tr>
          {COLUMNS.map((c) => {
            const sorted = !!c.sort && c.sort === sort;
            return (
              <th
                key={c.key}
                scope="col"
                aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className="sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--ark-divider)] bg-[var(--ark-background)] px-2.5 py-2 text-left font-normal"
              >
                {c.sort ? (
                  <button type="button" onClick={() => onSort(c.sort as SortKey)} className={`ark-focusable font-mono text-[11px] uppercase tracking-[0.02em] ${sorted ? 'text-[var(--ark-text-default)]' : muted}`}>
                    {t(c.label)}
                    {sorted ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  <span className={`font-mono text-[11px] uppercase tracking-[0.02em] ${muted}`}>{t(c.label)}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sel = r.ticketId === selectedId || r.ticketId === cursorId;
          const card = cards.get(r.ticketId);
          const finished = FINISHED.has(r.status);
          const needs = !finished && needsOf(r);
          const state = aiStateOf(r, card, needs);
          const why = state === 'needs_human' ? (card ? t('ai.why.approval') : r.assignee ? t('ai.why.assigned') : null) : null;
          const raw = finished ? null : card ? headlineOf(card) : r.nextActor?.reason?.trim() || null;
          // "Pick up: <the title>" says nothing new: keep only the verb.
          const next = raw?.includes(r.title) ? raw.replace(r.title, '').replace(/[\s:·-]+$/, '').trim() || null : raw;
          const bg = sel ? 'bg-[color-mix(in_srgb,var(--ark-brand)_35%,transparent)]' : 'group-hover:bg-[var(--ark-background-tint)]';
          const td = `${cell} ${bg}`;
          return (
            <tr key={r.ticketId} data-ticket={r.ticketId} aria-current={sel ? 'true' : undefined} onClick={() => onOpen(r.ticketId)} className="group cursor-pointer">
              <td className={`${td} ${sel ? 'shadow-[inset_3px_0_0_var(--ark-text-default)]' : ''}`} title={r.title}>
                <small className={`mr-2 font-mono text-[11px] ${muted}`}>{ticketNo(r)}</small>
                <b className="font-medium">{r.title}</b>
              </td>
              <td className={td}>{r.unitName ?? '—'}</td>
              <td className={`${td} ${muted}`} title={r.guestName ?? undefined}>
                {r.guestName ? initials(r.guestName) : '—'}
              </td>
              <td className={td}>
                <PriChip p={r.priority} />
              </td>
              <td className={td}>
                <AiStateChip state={state} why={why} />
              </td>
              <td className={td} title={next ?? undefined}>
                {next ?? <span className={muted}>—</span>}
              </td>
              <td className={`${td} ${muted}`}>{finished ? '—' : (waitingOn(t, r, names) ?? '—')}</td>
              <td className={td}>{finished ? <span className={muted}>—</span> : <Sla dueAt={r.dueAt} now={now} />}</td>
              <td className={td} title={r.assignee?.name ?? (r.owningTeam ? teamLabel(t, r.owningTeam) : undefined)}>
                {r.assignee ? initials(names.get(r.assignee.staffId) ?? r.assignee.name) : <span className={muted}>—</span>}
              </td>
              <td className={`${td} ${muted}`}>{label(t, 'channel', r.channel)}</td>
              <td className={`${td} font-mono text-[11px] ${muted}`} title={new Date(r.updatedAt).toLocaleString()}>
                {short(r.updatedAt, now)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
