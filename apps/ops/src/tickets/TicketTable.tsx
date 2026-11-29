import type { TicketRow } from '@arbio-station/api-client';
import { Link } from 'react-router';
import type { AgentCard } from '../agent/api';
import { StationMark } from '../agent/StationMark';
import { headlineOf } from '../decisions/cardText';
import { label, relDue, stamp } from '../i18n/format';
import type { MessageKey } from '../i18n/en';
import { useLocale, useT } from '../i18n/i18n';
import { PriorityChip, StatusChip } from '../ui/chips';
import type { SortKey } from './query';
import { ownerText, ticketLine } from './rows';

const muted = 'text-[var(--ark-text-subtle)]';
const FINISHED = new Set<string>(['resolved_pending_guest_notice', 'closed', 'cancelled', 'merged']);

type Col = { key: MessageKey; sort?: SortKey; className: string; wideOnly?: boolean };
const COLUMNS: Col[] = [
  { key: 'col.number', className: 'w-[84px]' },
  { key: 'col.ticket', className: '' },
  { key: 'col.type', className: 'w-[150px] max-[1280px]:hidden', wideOnly: true },
  { key: 'col.priority', sort: 'priority', className: 'w-[104px]' },
  { key: 'col.status', className: 'w-[160px] max-[1100px]:hidden', wideOnly: true },
  { key: 'col.who', className: 'w-[170px] max-[900px]:hidden', wideOnly: true },
  { key: 'col.created', sort: 'createdAt', className: 'w-[110px] max-[1400px]:hidden', wideOnly: true },
  { key: 'col.due', sort: 'dueAt', className: 'w-[120px]' },
];

/** "#1042" (or a short id while the server has no number). */
export const ticketNo = (r: Pick<TicketRow, 'number' | 'ticketId'>): string => (r.number ? `#${r.number}` : r.ticketId.slice(-6));

function Created({ at, now }: { at: string; now: Date }) {
  const t = useT();
  const loc = useLocale();
  return (
    <span className="flex flex-col leading-tight" title={new Date(at).toLocaleString()}>
      <span className="whitespace-nowrap tabular-nums">{stamp(at, loc, now)}</span>
      <span className={`whitespace-nowrap text-[12px] ${muted}`}>{ago(t, at, now)}</span>
    </span>
  );
}

/** "just now", "12 min ago", "3 h ago", "2 days ago". */
export function ago(t: ReturnType<typeof useT>, at: string, now: Date): string {
  const m = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000));
  if (m < 1) return t('ago.now');
  if (m < 60) return t('ago.min', { n: m });
  const h = Math.round(m / 60);
  if (h < 48) return t('ago.h', { n: h });
  return t('ago.d', { n: Math.round(h / 24) });
}

function Due({ dueAt, now }: { dueAt: string | null; now: Date }) {
  const t = useT();
  const loc = useLocale();
  if (!dueAt) return <span className={muted}>—</span>;
  const r = relDue(t, dueAt, now);
  return (
    <span className="flex flex-col leading-tight" title={new Date(dueAt).toLocaleString()}>
      <span className={`whitespace-nowrap tabular-nums ${r.overdue ? 'text-[var(--ark-red)]' : ''}`}>{stamp(dueAt, loc, now)}</span>
      <span className={`whitespace-nowrap text-[12px] ${r.overdue ? 'text-[var(--ark-red)]' : muted}`}>{r.text}</span>
    </span>
  );
}

function Who({ r, needs, me, names }: { r: TicketRow; needs: boolean; me: string; names: ReadonlyMap<string, string> }) {
  const t = useT();
  if (needs)
    return (
      <span className="inline-flex items-center rounded-full bg-[var(--ark-brand)] px-2.5 py-[3px] text-[12px] font-medium text-[var(--ark-dark-100)]">
        {t('who.needsYou')}
      </span>
    );
  const text = ownerText(t, r, me, names);
  const station = !r.assignee && !r.nextActor && !r.owningTeam;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${station ? muted : ''}`}>
      {station && <StationMark size={14} />}
      <span className="truncate">{text}</span>
    </span>
  );
}

/**
 * The tickets as a sortable sheet (the database look). `compact` hides Status and Who when a
 * ticket is open in the side panel.
 */
export function TicketTable({
  rows,
  cards,
  needsOf,
  selectedId,
  cursorId,
  compact,
  sort,
  dir,
  now,
  me,
  names,
  hrefOf,
  onOpen,
  onSort,
}: {
  rows: readonly TicketRow[];
  cards: ReadonlyMap<string, AgentCard>;
  needsOf(r: TicketRow): boolean;
  selectedId: string | null;
  cursorId: string | null;
  compact: boolean;
  sort: SortKey | null;
  dir: 'asc' | 'desc';
  now: Date;
  me: string;
  names: ReadonlyMap<string, string>;
  hrefOf(id: string): string;
  onOpen(id: string): void;
  onSort(key: SortKey): void;
}) {
  const t = useT();
  const cols = COLUMNS.filter((c) => !(compact && c.wideOnly));
  const cell = 'border-b border-[var(--ark-divider)] px-3 py-3 align-middle';
  return (
    <table aria-label={t('sheet.tableLabel')} className="w-full table-fixed border-separate border-spacing-0 text-[14px]">
      <thead>
        <tr>
          {cols.map((c, i) => {
            const sorted = !!c.sort && c.sort === sort;
            return (
              <th
                key={c.key}
                scope="col"
                aria-sort={sorted ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={`sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--ark-divider-medium)] bg-[var(--ark-background)] py-2.5 text-left font-normal ${i === 0 ? 'pl-5 pr-3' : 'px-3'} ${c.className}`}
              >
                {c.sort ? (
                  <button type="button" onClick={() => onSort(c.sort as SortKey)} className={`ark-focusable ark-t-mono-11uc rounded-sm ${sorted ? 'text-[var(--ark-text-default)]' : muted} hover:text-[var(--ark-text-default)]`}>
                    {t(c.key)}
                    {sorted ? (dir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  <span className={`ark-t-mono-11uc ${muted}`}>{t(c.key)}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sel = r.ticketId === selectedId;
          const cur = !sel && r.ticketId === cursorId;
          const finished = FINISHED.has(r.status);
          const needs = !finished && needsOf(r);
          const card = cards.get(r.ticketId);
          const bg = sel
            ? 'bg-[var(--ark-background-tint)]'
            : cur
              ? 'bg-[color-mix(in_srgb,var(--ark-background-tint)_60%,transparent)]'
              : 'group-hover:bg-[var(--ark-background-tint)]';
          const td = `${cell} ${bg} transition-colors`;
          const line = ticketLine(r);
          return (
            <tr key={r.ticketId} data-ticket={r.ticketId} aria-current={sel ? 'true' : undefined} className="group cursor-pointer" onClick={() => onOpen(r.ticketId)}>
              {cols.map((c) => {
                switch (c.key) {
                  case 'col.number':
                    return (
                      <td key={c.key} className={`${td} relative pl-5 font-mono text-[12px] tabular-nums ${muted} ${c.className}`}>
                        {(needs || sel) && <i aria-hidden className={`absolute inset-y-2 left-0 w-[3px] rounded-r-full ${sel ? 'bg-[var(--ark-text-default)]' : 'bg-[var(--ark-brand)]'}`} />}
                        {ticketNo(r)}
                      </td>
                    );
                  case 'col.ticket':
                    return (
                      <td key={c.key} className={td}>
                        <Link to={hrefOf(r.ticketId)} className="ark-focusable block truncate rounded-sm" onClick={(e) => e.stopPropagation()}>
                          <span className={needs ? 'font-medium' : ''}>{r.title}</span>
                        </Link>
                        <span className={`mt-0.5 block truncate text-[12px] ${muted}`}>
                          {line}
                          {card && (
                            <>
                              {line && ' · '}
                              <span className="text-[var(--ark-text-default)]">{t('row.suggests', { headline: headlineOf(card) })}</span>
                            </>
                          )}
                        </span>
                      </td>
                    );
                  case 'col.type':
                    return (
                      <td key={c.key} className={`${td} text-[13px] ${c.className}`}>
                        <span className="block truncate">{label(t, 'category', r.category)}</span>
                        <span className={`block truncate text-[12px] ${muted}`}>{label(t, 'channel', r.channel)}</span>
                      </td>
                    );
                  case 'col.priority':
                    return (
                      <td key={c.key} className={`${td} ${c.className}`}>
                        <PriorityChip p={r.priority} />
                      </td>
                    );
                  case 'col.status':
                    return (
                      <td key={c.key} className={`${td} text-[13px] ${c.className}`}>
                        <StatusChip s={r.status} />
                      </td>
                    );
                  case 'col.who':
                    return (
                      <td key={c.key} className={`${td} text-[13px] ${c.className}`}>
                        <Who r={r} needs={needs} me={me} names={names} />
                      </td>
                    );
                  case 'col.created':
                    return (
                      <td key={c.key} className={`${td} text-[13px] ${c.className}`}>
                        <Created at={r.createdAt} now={now} />
                      </td>
                    );
                  default:
                    return (
                      <td key={c.key} className={`${td} text-[13px] ${c.className}`}>
                        <Due dueAt={finished ? null : r.dueAt} now={now} />
                      </td>
                    );
                }
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
