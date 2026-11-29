import { parseTicketNumber } from './numbers.js';
import type {
  ActionView,
  Attachment,
  Channel,
  ConversationSummary,
  EvidenceItem,
  GuestContext,
  SubticketView,
  TicketCommand,
  TicketDetail,
  TicketRow,
  TicketView,
} from '@arbio-station/api-client/contracts';
import {
  type Case,
  type CaseEvent,
  type CaseStatus,
  CaseStatusSchema,
  type DecisionCard,
  isTerminal,
  NEVER_EXECUTABLE_ACTIONS,
  type PmsAdapter,
  PRIORITY_RANK,
  PrioritySchema,
  STATUS_TRANSITIONS,
  type StaffActor,
  TeamIdSchema,
} from '@arbio-station/tickets';
import { z } from 'zod';
import type { AttachmentRow } from '../db/product.js';
import { type ActorNames, timelineOf } from './timeline.js';

export const TICKET_VIEWS = [
  'all',
  'mine',
  'my_team',
  'urgent',
  'waiting_on_guest',
  'overdue',
] as const;

const list = <T extends z.ZodType>(item: T) => z.array(item).max(50).optional();

/** GET /tickets query (arrays as repeated keys). Unknown keys are refused. */
export const TicketQuerySchema = z.strictObject({
  view: z.enum(TICKET_VIEWS).optional(),
  status: list(CaseStatusSchema),
  priority: list(PrioritySchema),
  team: list(TeamIdSchema),
  assignee: list(z.string().min(1).max(200)),
  buildingId: z.string().max(100).optional(),
  unitId: z.string().max(100).optional(),
  reservationId: z.string().max(100).optional(),
  q: z.string().trim().max(200).optional(),
  includeClosed: z.enum(['true', 'false']).optional(),
  sort: z.enum(['priority', 'dueAt', 'updatedAt', 'createdAt']).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  cursor: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/** Query string → TicketQuery input (repeated keys become arrays for the list filters). */
export const parseTicketQuery = (
  queries: Record<string, string[]>,
): z.infer<typeof TicketQuerySchema> => {
  const LISTS = new Set(['status', 'priority', 'team', 'assignee']);
  const raw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(queries)) raw[k] = LISTS.has(k) ? v : v.at(-1);
  return TicketQuerySchema.parse(raw);
};

export interface RowContext {
  readonly data: PmsAdapter;
  readonly now: Date;
  readonly names: ActorNames;
  readonly channels: ReadonlyMap<string, Channel>;
  /** Cards the caller may decide, per root ticket id. */
  readonly pendingByTicket: ReadonlyMap<string, number>;
  /** Human ticket numbers (#1042), see numbers.ts. */
  readonly numbers?: ReadonlyMap<string, number>;
}

export const channelOf = (c: Case, ctx: RowContext): Channel =>
  ctx.channels.get(c.id) ??
  (c.origin.kind === 'staff'
    ? 'staff'
    : c.origin.kind === 'detector'
      ? 'system'
      : c.linkedConversationIds.some((id) => id.startsWith('app-report:'))
        ? 'guest_app'
        : 'voice');

const assigneeOf = (staffId: string | null, ctx: RowContext) =>
  staffId ? { staffId, name: ctx.names.staff(staffId) ?? staffId } : null;

const guestNameOf = (c: Case, data: PmsAdapter): string | null => {
  const id = c.affectedReservations[0]?.reservationId ?? c.refs.reservationIds[0];
  return id ? (data.reservation(id)?.guest.fullName ?? null) : null;
};

export const ticketRowOf = (c: Case, ctx: RowContext): TicketRow => {
  const unitId = c.refs.unitIds[0] ?? null;
  return {
    ticketId: c.id,
    number: ctx.numbers?.get(c.id),
    kind: c.ticketKind,
    title: c.title,
    category: c.category,
    status: c.status,
    priority: c.priority,
    priorityReasons: c.priorityReasons,
    owningTeam: c.owningTeam,
    assignee: assigneeOf(c.assignee, ctx),
    nextActor: c.nextActor,
    dueAt: c.dueAt ? new Date(c.dueAt).toISOString() : null,
    overdue: isOverdue(c, ctx.now),
    unitId,
    unitName: unitId ? (ctx.data.resolveUnit(unitId)?.name ?? null) : null,
    buildingId: c.refs.buildingId,
    reservationId: c.refs.reservationIds[0] ?? null,
    guestName: guestNameOf(c, ctx.data),
    channel: channelOf(c, ctx),
    openChildren: c.children.filter((ch) => ch.open).length,
    pendingDecisions: ctx.pendingByTicket.get(c.id) ?? 0,
    createdAt: new Date(c.createdAt).toISOString(),
    updatedAt: new Date(c.updatedAt).toISOString(),
  };
};

const isOverdue = (c: Case, now: Date): boolean =>
  !isTerminal(c.status) &&
  c.status !== 'resolved_pending_guest_notice' &&
  c.dueAt !== null &&
  Date.parse(c.dueAt) < now.getTime();

const inView = (view: TicketView, c: Case, me: StaffActor, now: Date): boolean => {
  switch (view) {
    case 'all':
      return true;
    case 'mine':
      return c.assignee === me.staffId || c.subtickets.some((t) => t.assignee === me.staffId);
    case 'my_team':
      return c.owningTeam === me.team;
    case 'urgent':
      return c.priority === 'urgent';
    case 'waiting_on_guest':
      return c.status === 'waiting_on_guest';
    case 'overdue':
      return isOverdue(c, now);
  }
};

const encodeCursor = (offset: number) => Buffer.from(`o:${offset}`).toString('base64url');
const decodeCursor = (cursor: string | undefined): number => {
  if (!cursor) return 0;
  const m = /^o:(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  return m?.[1] ? Number(m[1]) : 0;
};

const HIDDEN_BY_DEFAULT: readonly CaseStatus[] = ['closed', 'cancelled', 'merged'];

export const listTickets = (
  tickets: readonly Case[],
  query: z.infer<typeof TicketQuerySchema>,
  me: StaffActor,
  ctx: RowContext,
) => {
  const roots = tickets.filter((t) => t.ticketKind === 'incident' || t.ticketKind === 'case');
  const includeClosed = query.includeClosed === 'true' || (query.status?.length ?? 0) > 0;
  const visible = roots.filter((t) => includeClosed || !HIDDEN_BY_DEFAULT.includes(t.status));
  const viewCounts = Object.fromEntries(
    TICKET_VIEWS.map((v) => [v, visible.filter((t) => inView(v, t, me, ctx.now)).length]),
  ) as Record<TicketView, number>;
  const q = query.q?.toLowerCase();
  const wanted = query.q ? parseTicketNumber(query.q) : null;
  const matches = (c: Case): boolean => {
    if (query.view && !inView(query.view, c, me, ctx.now)) return false;
    if (query.status?.length && !query.status.includes(c.status)) return false;
    if (query.priority?.length && !query.priority.includes(c.priority)) return false;
    if (query.team?.length && !query.team.includes(c.owningTeam)) return false;
    if (query.assignee?.length) {
      const ok = query.assignee.some((a) =>
        a === 'unassigned' ? c.assignee === null : c.assignee === a,
      );
      if (!ok) return false;
    }
    if (query.buildingId && c.refs.buildingId !== query.buildingId) return false;
    if (query.unitId && !c.refs.unitIds.includes(query.unitId)) return false;
    if (query.reservationId && !c.refs.reservationIds.includes(query.reservationId)) return false;
    if (wanted !== null) {
      if (ctx.numbers?.get(c.id) !== wanted) return false;
    } else if (q) {
      const unitId = c.refs.unitIds[0];
      const hay = [
        c.id,
        c.title,
        c.facts?.summary ?? '',
        guestNameOf(c, ctx.data) ?? '',
        unitId ? (ctx.data.resolveUnit(unitId)?.name ?? '') : '',
      ]
        .join('\n')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };
  const sort = query.sort ?? 'priority';
  const dir = query.dir === 'asc' ? 1 : query.dir === 'desc' ? -1 : sort === 'priority' ? -1 : 1;
  const due = (c: Case) => (c.dueAt ? Date.parse(c.dueAt) : Number.POSITIVE_INFINITY);
  const filtered = visible.filter(matches).sort((a, b) => {
    let d = 0;
    if (sort === 'priority') {
      d = (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) * dir;
      if (d === 0) d = due(a) - due(b);
    } else if (sort === 'dueAt') d = (due(a) - due(b)) * dir;
    else if (sort === 'updatedAt') d = (Date.parse(a.updatedAt) - Date.parse(b.updatedAt)) * dir;
    else d = (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * dir;
    return d !== 0 && Number.isFinite(d) ? d : a.id.localeCompare(b.id);
  });
  const offset = decodeCursor(query.cursor);
  const limit = query.limit ?? 50;
  const page = filtered.slice(offset, offset + limit);
  return {
    data: page.map((c) => ticketRowOf(c, ctx)),
    meta: {
      nextCursor: offset + limit < filtered.length ? encodeCursor(offset + limit) : null,
      total: filtered.length,
      viewCounts,
    },
  };
};

/** Status values the caller may move this ticket to now (the status menu). */
export const allowedStatusesOf = (c: Case): CaseStatus[] => {
  if (c.status === 'cancelled' || c.status === 'merged') return [];
  const out = new Set<CaseStatus>(
    STATUS_TRANSITIONS[c.status].filter((s) => s !== 'merged' && s !== 'awaiting_approval'),
  );
  if (c.actions.some((a) => a.state === 'proposed' && a.tier !== 'safe_auto')) {
    if (STATUS_TRANSITIONS[c.status].includes('awaiting_approval')) out.add('awaiting_approval');
  }
  if (c.status === 'resolved_pending_guest_notice') out.add('closed');
  return [...out];
};

export const allowedCommandsOf = (c: Case, me: StaffActor): TicketCommand[] => {
  if (c.status === 'cancelled' || c.status === 'merged') return ['note'];
  const lead = me.roles.includes('lead');
  const out: TicketCommand[] = ['note'];
  const terminal = isTerminal(c.status);
  if (!terminal) {
    if (c.owningTeam === me.team && c.assignee !== me.staffId) out.push('claim');
    if (c.assignee !== null && (c.assignee === me.staffId || lead)) out.push('release');
    if (!c.pendingHandover) out.push('handover');
    const h = c.pendingHandover;
    if (h && (h.toTeam === me.team || h.toAssignee === me.staffId || lead)) {
      out.push('accept', 'decline');
    }
    if (c.ticketKind === 'case' && c.parentId === null && c.scope !== 'building') {
      out.push('escalate');
    }
  }
  if (allowedStatusesOf(c).length > 0) out.push('status');
  if (c.status === 'resolved_pending_guest_notice') out.push('close');
  return out;
};

const actionViewOf = (a: Case['actions'][number]): ActionView => ({
  actionId: a.id,
  type: a.type,
  label: a.type.replaceAll('_', ' '),
  state: a.state,
  tier: a.tier,
  amountEur: a.amount?.amount ?? null,
  proposedAt: new Date(a.proposedAt).toISOString(),
  decidedAt: a.decidedAt ? new Date(a.decidedAt).toISOString() : null,
  executedAt: a.executedAt ? new Date(a.executedAt).toISOString() : null,
  executable:
    !NEVER_EXECUTABLE_ACTIONS.includes(a.type) &&
    a.type !== 'release_backup_code' &&
    a.tier === 'human_only' &&
    a.state === 'approved',
});

export const attachmentOf = (row: AttachmentRow, names: ActorNames): Attachment => ({
  attachmentId: row.attachmentId,
  ticketId: row.ticketId,
  kind: row.kind,
  contentType: row.contentType,
  sizeBytes: row.sizeBytes,
  fileName: row.fileName,
  url: `/attachments/${row.attachmentId}`,
  uploadedBy:
    row.uploaderType === 'staff'
      ? { type: 'staff', id: row.uploaderId, name: names.staff(row.uploaderId) ?? row.uploaderId }
      : { type: 'guest', id: row.uploaderId, name: names.guest(row.uploaderId) ?? 'Guest' },
  uploadedAt: row.uploadedAt.toISOString(),
});

const EVIDENCE_KIND: Readonly<Record<string, EvidenceItem['kind']>> = {
  'reservations.json': 'reservation',
  'units.json': 'unit',
  'properties.json': 'unit',
  'knowledge.json': 'knowledge',
  'cleaning_and_repairs.json': 'job',
  'smart_locks.json': 'lock',
  'emails.json': 'email',
  'conversations.json': 'conversation',
};

/** Evidence: the sources proposals rest on, the conversations and the attachments. */
const evidenceOf = (
  c: Case,
  conversations: readonly ConversationSummary[],
  files: readonly Attachment[],
): EvidenceItem[] => {
  const out = new Map<string, EvidenceItem>();
  for (const p of c.proposals) {
    for (const s of [...p.sources, ...p.reasons.flatMap((r) => r.sources)]) {
      const kind = EVIDENCE_KIND[s.file];
      // Secrets never come from sources: lock and key box sources are named, not quoted.
      if (!kind) continue;
      const key = `${s.file}:${s.id}`;
      if (!out.has(key)) {
        out.set(key, { id: key, kind, title: `${s.file} ${s.id}`, excerpt: s.note, ref: s.id });
      }
    }
  }
  for (const conv of conversations) {
    out.set(`conversation:${conv.conversationId}`, {
      id: `conversation:${conv.conversationId}`,
      kind: 'conversation',
      title: `${conv.channel === 'voice' ? 'Voice' : 'Chat'} conversation`,
      excerpt: conv.summary,
      ref: conv.conversationId,
    });
  }
  for (const f of files) {
    out.set(`attachment:${f.attachmentId}`, {
      id: `attachment:${f.attachmentId}`,
      kind: 'attachment',
      title: f.fileName ?? (f.kind === 'photo' ? 'Photo' : 'File'),
      excerpt: null,
      ref: f.attachmentId,
    });
  }
  return [...out.values()];
};

const guestContextOf = (data: PmsAdapter, reservationId: string): GuestContext | null => {
  const r = data.reservation(reservationId);
  if (!r) return null;
  const g = r.guest as typeof r.guest & { email?: unknown; phone?: unknown };
  const ref = (r as { channelReservationId?: unknown }).channelReservationId;
  return {
    reservationId,
    bookingRef: typeof ref === 'string' ? ref : null,
    guestName: g.fullName,
    language: g.preferredLanguage,
    checkIn: r.arrivalDate,
    checkOut: r.departureDate,
    unitId: r.unitResourceId,
    unitName: data.resolveUnit(r.unitResourceId)?.name ?? r.listingName,
    buildingId: data.buildingIdOf(r.unitResourceId) ?? null,
    email: typeof g.email === 'string' ? g.email : null,
    phone: typeof g.phone === 'string' ? g.phone : null,
  };
};

export const ticketDetailOf = (input: {
  readonly ticket: Case;
  readonly events: readonly CaseEvent[];
  readonly me: StaffActor;
  readonly ctx: RowContext;
  readonly cards: readonly DecisionCard[];
  readonly conversations: readonly ConversationSummary[];
  readonly attachments: readonly Attachment[];
}): TicketDetail => {
  const { ticket: c, ctx } = input;
  const children: SubticketView[] = c.subtickets.map((t) => ({
    ticketId: t.id,
    title: t.description,
    status: t.status,
    priority: t.priority,
    owningTeam: t.owningTeam,
    assignee: assigneeOf(t.assignee, ctx),
    dueAt: t.dueAt ? new Date(t.dueAt).toISOString() : null,
    nextActor: t.nextActor,
  }));
  return {
    row: ticketRowOf(c, ctx),
    summary: c.facts?.summary ?? c.title,
    parentId: c.parentId,
    children,
    actions: c.actions.map(actionViewOf),
    decisions: input.cards,
    evidence: evidenceOf(c, input.conversations, input.attachments),
    timeline: timelineOf(input.events, c, ctx.names, { data: ctx.data, now: ctx.now }),
    conversations: input.conversations,
    attachments: input.attachments,
    guests: c.affectedReservations
      .map((r) => guestContextOf(ctx.data, r.reservationId))
      .filter((g): g is GuestContext => g !== null),
    allowedStatuses: allowedStatusesOf(c),
    allowedCommands: allowedCommandsOf(c, input.me),
  };
};
