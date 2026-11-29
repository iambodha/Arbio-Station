import {
  type CaseState,
  type DomainEvent,
  type GuestCase,
  type GuestCaseDetail,
  GuestCaseDetailSchema,
  type RequestContext,
} from '@arbio-station/contracts';
import {
  OperationsError,
  OperationsEventSchema,
  type OperationsSnapshot,
} from '@arbio-station/tickets';
import { and, asc, eq } from 'drizzle-orm';
import type { CaseService } from '../cases/index.js';
import { caseHistory } from '../cases/schema.js';
import type { Db } from '../db/client.js';
import { scopesFor } from '../policy/index.js';
import { GuestError } from './errors.js';
import { requireGuestScope } from './session.js';

/**
 * Guest cases: the CaseService is the only reader of case state. The guest's own credential
 * decides WHICH cases (CaseService.problems / guestCase check tenant + reservation scope); the
 * guest-safe detail is then built from closed templates only (no titles, notes, tool payloads,
 * vendor or staff names: G-005).
 */

/** Reads a case's domain events, oldest first. CaseService.events (routes-a) replaces the default. */
export type CaseEventsReader = (
  ctx: RequestContext,
  caseId: string,
) => Promise<readonly DomainEvent[]>;

/** Default reader over the case history table (same query as CaseService.events on routes-a). */
export const caseHistoryReader =
  (db: Db): CaseEventsReader =>
  async (ctx, caseId) => {
    const rows = await db
      .select({ record: caseHistory.record })
      .from(caseHistory)
      .where(and(eq(caseHistory.tenantId, ctx.tenantId), eq(caseHistory.caseId, caseId)))
      .orderBy(asc(caseHistory.seq))
      .limit(1000);
    return rows.map((r) => OperationsEventSchema.parse(r.record).event);
  };

/**
 * The internal read principal for guest projections: the platform job runner of the guest's
 * tenant. Only used AFTER the guest's own credential admitted the case id; its output is never
 * returned as is, only through the templates below.
 */
export const projectionReader = (ctx: RequestContext): RequestContext => {
  const actor = { kind: 'system', component: 'job_runner' } as const;
  return {
    tenantId: ctx.tenantId,
    actor,
    scopes: scopesFor(actor),
    correlationId: ctx.correlationId,
  };
};

const hidden = (e: unknown) =>
  e instanceof OperationsError && (e.code === 'not_found' || e.code === 'forbidden');

/** The guest's case ids (own reservation only), newest problem first. */
export const guestCaseIds = async (cases: CaseService, ctx: RequestContext): Promise<string[]> => {
  const actor = requireGuestScope(ctx, 'guest:cases:read');
  const problems = await cases.problems(ctx, actor.reservationId);
  const latest = new Map<string, string>();
  for (const p of problems) {
    const seen = latest.get(p.caseId);
    if (!seen || p.lastReportedAt > seen) latest.set(p.caseId, p.lastReportedAt);
  }
  return [...latest.entries()].sort((a, b) => b[1].localeCompare(a[1])).map(([id]) => id);
};

/** GuestCase for an exact id the guest may open; 404 for anything else (never another case). */
export const guestCase = async (
  cases: CaseService,
  ctx: RequestContext,
  caseId: string,
): Promise<GuestCase> => {
  requireGuestScope(ctx, 'guest:cases:read');
  try {
    return await cases.guestCase(ctx, caseId);
  } catch (e) {
    if (hidden(e)) throw new GuestError('not_found', 404, 'Case not found');
    throw e;
  }
};

/** Snapshots of the guest's cases (projection reader), for detail templates and policy gates. */
export const guestSnapshots = async (
  cases: CaseService,
  ctx: RequestContext,
  caseIds: readonly string[],
): Promise<OperationsSnapshot[]> => {
  const reader = projectionReader(ctx);
  const out: OperationsSnapshot[] = [];
  for (const id of caseIds) {
    await guestCase(cases, ctx, id);
    out.push(await cases.snapshot(reader, id));
  }
  return out;
};

// ----------------------------------------------------------------------------------------------
// Detail templates
// ----------------------------------------------------------------------------------------------

type StageKey = GuestCaseDetail['stages'][number]['key'];
const STAGES: readonly StageKey[] = ['received', 'diagnosing', 'fixing', 'checking', 'done'];
const STAGE_OF: Record<CaseState, StageKey> = {
  new: 'received',
  investigating: 'diagnosing',
  needs_human: 'diagnosing',
  executing: 'fixing',
  waiting: 'fixing',
  verifying: 'checking',
  resolved: 'done',
  failed: 'done',
  cancelled: 'done',
};
const STAGE_LABEL: Record<StageKey, string> = {
  received: 'Received',
  diagnosing: 'Looking into it',
  fixing: 'Fixing',
  checking: 'Checking it works',
  done: 'Done',
};

const STATE_TEXT: Partial<Record<CaseState, string>> = {
  investigating: 'We are looking into it.',
  needs_human: 'A member of our team is looking into it.',
  executing: 'We are working on a fix.',
  verifying: 'We think it is fixed. Please tell us whether it works again.',
  resolved: 'This is resolved.',
  failed: 'We could not fix this remotely. Our team will contact you.',
  cancelled: 'This case was closed.',
};

/** Closed templates per tool family, only for outcomes confirmed by a receipt/assertion. */
const CONFIRMED_ACTION_TEXT: readonly (readonly [RegExp, string])[] = [
  [/^maintenance\.|^vendor\./, 'A repair has been arranged.'],
  [/^cleaning\./, 'Cleaning has been arranged.'],
  [/^locks\.resend_access_code$/, 'We sent your access details again.'],
  [/^locks\.(release_backup_code|send_backup_key_code)$/, 'Your backup code has been released.'],
  [/^pms\./, 'Your booking has been updated.'],
];

type TimelineEntry = GuestCaseDetail['timeline'][number];

export const guestTimelineOf = (
  events: readonly DomainEvent[],
  snapshot: OperationsSnapshot,
): TimelineEntry[] => {
  const toolOf = new Map(snapshot.actions.map((a) => [a.id, a.toolId]));
  const out: TimelineEntry[] = [];
  const push = (at: string, kind: TimelineEntry['kind'], text: string) => {
    if (out.at(-1)?.text !== text) out.push({ at, kind, text });
  };
  for (const e of events) {
    if (e.type === 'case.opened') push(e.occurredAt, 'status', 'We received your report.');
    else if (e.type === 'case.state_changed') {
      const to = e.data.to;
      const text =
        to === 'waiting'
          ? e.data.waitingOn === 'guest'
            ? 'We need an answer from you.'
            : 'We are waiting for a partner to get back to us.'
          : STATE_TEXT[to];
      if (text) push(e.occurredAt, 'status', text);
    } else if (e.type === 'action.execution_confirmed') {
      const tool = toolOf.get(e.data.actionId) ?? '';
      const text = CONFIRMED_ACTION_TEXT.find(([re]) => re.test(tool))?.[1];
      if (text) push(e.occurredAt, 'status', text);
    }
  }
  return out;
};

export const guestStagesOf = (
  events: readonly DomainEvent[],
  snapshot: OperationsSnapshot,
): GuestCaseDetail['stages'] => {
  const c = snapshot.case;
  const reached = new Map<StageKey, string>([['received', c.createdAt]]);
  for (const e of events) {
    if (e.type === 'case.state_changed' && !reached.has(STAGE_OF[e.data.to])) {
      reached.set(STAGE_OF[e.data.to], e.occurredAt);
    }
  }
  const current = STAGES.indexOf(STAGE_OF[c.state]);
  const terminal = ['resolved', 'failed', 'cancelled'].includes(c.state);
  return STAGES.map((key, i) => ({
    key,
    state:
      i < current || (terminal && i === current) ? 'done' : i === current ? 'current' : 'upcoming',
    label:
      key === 'done' && terminal ? (c.state === 'resolved' ? 'Fixed' : 'Closed') : STAGE_LABEL[key],
    at: i <= current ? (reached.get(key) ?? null) : null,
  }));
};

export const guestCaseDetailOf = (
  view: GuestCase,
  events: readonly DomainEvent[],
  snapshot: OperationsSnapshot,
): GuestCaseDetail =>
  GuestCaseDetailSchema.parse({
    case: view,
    stages: guestStagesOf(events, snapshot),
    timeline: guestTimelineOf(events, snapshot),
    // Self-help tips come from the central planner (comms.share_self_help_tip) once it sends
    // guest-safe tips; no local tip rules here.
    tips: [],
  });
