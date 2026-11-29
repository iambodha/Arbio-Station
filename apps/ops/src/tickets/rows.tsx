import type { TicketRow } from '@arbio-station/api-client';
import type { Priority } from '@arbio-station/tickets';
import type { AgentCard } from '../agent/api';
import { headlineOf } from '../decisions/cardText';
import { label, nextActorText, shortName, stamp, teamLabel, timeOnly } from '../i18n/format';
import { useLocale, useT, type OpsLocale, type T } from '../i18n/i18n';
import { DONE, type Segment, WAITING } from './query';

const TERMINAL = new Set(['closed', 'cancelled', 'merged']);

/** "Hofgarten Classic 3 · Arjun S." */
export const ticketLine = (r: Pick<TicketRow, 'unitName' | 'guestName'>): string =>
  [r.unitName, r.guestName ? shortName(r.guestName) : null].filter(Boolean).join(' · ');

/** Needs you: a decision waits for you, or the ticket is assigned to you. */
export const needsYou = (r: TicketRow, me: string, decisionTickets: ReadonlySet<string>): boolean =>
  decisionTickets.has(r.ticketId) || r.assignee?.staffId === me;

export function inSegment(seg: Segment, r: TicketRow, me: string, decisionTickets: ReadonlySet<string>): boolean {
  switch (seg) {
    case 'needs_you':
      return needsYou(r, me, decisionTickets);
    case 'waiting':
      return WAITING.includes(r.status);
    case 'done':
      return DONE.includes(r.status);
    case 'on_it':
      return !TERMINAL.has(r.status) && !WAITING.includes(r.status) && !needsYou(r, me, decisionTickets);
    default:
      return true;
  }
}

const DOT: Record<Priority, string> = {
  urgent: 'bg-[var(--ark-red)]',
  high: 'bg-[var(--ark-amber)]',
  medium: 'bg-[var(--ark-text-default)]',
  low: 'border border-[var(--ark-divider-strong)]',
};

/** Priority as a dot: red urgent, amber high, ink medium, a ring for low. */
export function PriorityDot({ p }: { p: Priority }) {
  const t = useT();
  return (
    <i role="img" aria-label={label(t, 'priority', p)} title={label(t, 'priority', p)} className={`inline-block h-2 w-2 shrink-0 rounded-full ${DOT[p]}`} />
  );
}

/** "23:00" today, "Thu 18:40" otherwise; red when overdue. */
export function DueText({ dueAt, now, className = '' }: { dueAt: string | null; now: Date; className?: string }) {
  const loc = useLocale();
  if (!dueAt) return null;
  const overdue = Date.parse(dueAt) < now.getTime();
  return (
    <time dateTime={dueAt} title={new Date(dueAt).toLocaleString()} className={`shrink-0 whitespace-nowrap tabular-nums ${overdue ? 'text-[var(--ark-red)]' : 'text-[var(--ark-text-subtle)]'} ${className}`}>
      {stamp(dueAt, loc, now)}
    </time>
  );
}

/** Who is on it, as a name: you, a person, a team, the guest, or Station. */
export function ownerText(t: T, r: TicketRow, me: string, names: ReadonlyMap<string, string>): string {
  if (r.assignee) return r.assignee.staffId === me ? t('who.you') : r.assignee.name;
  const a = r.nextActor;
  if (a?.kind === 'person') return a.id === me ? t('who.you') : names.get(a.id) ?? nextActorText(t, a, names);
  if (a?.kind === 'team') return teamLabel(t, a.id);
  if (a?.kind === 'guest') return t('who.guest');
  if (a?.kind === 'external_party') return a.id;
  if (r.owningTeam) return teamLabel(t, r.owningTeam);
  return t('who.station');
}

/** The row's one-sentence state: Station's suggestion when it needs you, otherwise who is on it. */
export function stateLine(t: T, loc: OpsLocale, r: TicketRow, card: AgentCard | undefined, me: string, names: ReadonlyMap<string, string>): { text: string; needs: boolean } {
  if (card) return { text: t('row.suggests', { headline: headlineOf(card) }), needs: true };
  const who = ownerText(t, r, me, names);
  const a = r.nextActor;
  if (!a) return { text: who, needs: false };
  const what = a.reason?.trim();
  const by = a.dueAt ? t('row.by', { when: timeOnly(a.dueAt, loc) }) : '';
  return { text: [who, [what, by].filter(Boolean).join(' ')].filter(Boolean).join(' · '), needs: false };
}
