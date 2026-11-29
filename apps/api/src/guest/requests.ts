import { createHash, randomBytes } from 'node:crypto';
import {
  type CreateGuestRequestRequestSchema,
  type GuestRequest,
  GuestRequestSchema,
  type ProblemCategory,
  type RequestContext,
} from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { CaseService } from '../cases/index.js';
import type { Db } from '../db/client.js';
import { canonicalJson } from '../store/canonical-json.js';
import { guestCase } from './cases.js';
import type { GuestConversationPort } from './conversation-port.js';
import { GuestError } from './errors.js';
import { guestRequests } from './schema.js';
import { requireGuestScope } from './session.js';
import { type StayFacts, stageOf } from './stay.js';

/**
 * Stay requests (late check-out, extension, ...). The request record is durable here; the decision
 * belongs to the operations core: the request is handed to the central pipeline as a guest turn
 * (when the conversations module is wired), and once a case exists its status follows the
 * policy/approval state of the matching PMS action. Prices are proposals until approved.
 */

export type CreateGuestRequestBody = z.infer<typeof CreateGuestRequestRequestSchema>;
type Row = typeof guestRequests.$inferSelect;

/** The PMS tool whose approval decides a request kind (others are decided by a person). */
export const REQUEST_TOOL: Partial<Record<GuestRequest['kind'], string>> = {
  late_checkout: 'pms.approve_late_checkout',
  early_checkin: 'pms.approve_early_checkin',
  extend_stay: 'pms.extend_stay',
};

const REQUIRED: Record<GuestRequest['kind'], keyof CreateGuestRequestBody | null> = {
  late_checkout: 'requestedTime',
  early_checkin: 'requestedTime',
  extend_stay: 'nights',
  extra_cleaning: null,
  item_request: 'text',
  parking: null,
  other: 'text',
};

const REQUEST_CATEGORY: Record<GuestRequest['kind'], ProblemCategory> = {
  late_checkout: 'stay_change',
  early_checkin: 'stay_change',
  extend_stay: 'stay_change',
  extra_cleaning: 'cleaning',
  item_request: 'item_request',
  parking: 'parking',
  other: 'other',
};

const SUMMARY: Record<GuestRequest['kind'], string> = {
  late_checkout: 'Stay request: late check-out',
  early_checkin: 'Stay request: early check-in',
  extend_stay: 'Stay request: extend my stay',
  extra_cleaning: 'Stay request: extra cleaning',
  item_request: 'Stay request: an item for the apartment',
  parking: 'Stay request: parking',
  other: 'Stay request',
};

const unprocessable = (detail: string) => new GuestError('unprocessable', 422, detail);

/** Validates a request against the stay (who may ask what, when). No pricing or availability here. */
export const validateRequest = (
  body: CreateGuestRequestBody,
  facts: StayFacts,
  now: Date,
): void => {
  const needed = REQUIRED[body.kind];
  if (needed && body[needed] === undefined) {
    throw new GuestError('validation_failed', 400, `${needed} is required for ${body.kind}`);
  }
  const stage = stageOf(facts.reservation, now);
  if (stage === 'post_stay' && body.kind !== 'other') {
    throw unprocessable('Your stay has ended');
  }
  if (body.kind === 'early_checkin' && !['pre_arrival', 'arrival_day'].includes(stage)) {
    throw unprocessable('Early check-in can only be requested before you arrive');
  }
  if (
    body.requestedDate &&
    (body.requestedDate < facts.reservation.arrivalDate ||
      (body.kind !== 'extend_stay' && body.requestedDate > facts.reservation.departureDate))
  ) {
    throw unprocessable('The date must be within your stay');
  }
};

/** The request's status as the operations core decides it (a linked case's PMS action wins). */
export const requestView = (row: Row, snapshot: OperationsSnapshot | null): GuestRequest => {
  let status = row.status as GuestRequest['status'];
  let decidedAt = row.decidedAt?.toISOString() ?? null;
  const tool = REQUEST_TOOL[row.kind as GuestRequest['kind']];
  const action = tool
    ? snapshot?.actions
        .filter((a) => a.toolId === tool)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    : undefined;
  if (status !== 'cancelled' && action) {
    if (action.state === 'proposed' || action.state === 'awaiting_approval') status = 'reviewing';
    else if (['authorized', 'executing', 'confirmed'].includes(action.state)) {
      status = 'approved';
      decidedAt = action.updatedAt;
    } else if (action.state === 'rejected') {
      status = 'declined';
      decidedAt = action.updatedAt;
    }
  } else if (status === 'submitted' && snapshot) status = 'reviewing';
  return GuestRequestSchema.parse({
    id: row.id,
    kind: row.kind,
    status,
    details: row.details,
    quote: row.quote ?? null,
    caseId: row.caseId,
    submittedAt: row.submittedAt.toISOString(),
    decidedAt,
  });
};

export const listRequestRows = async (db: Db, ctx: RequestContext): Promise<Row[]> => {
  const actor = requireGuestScope(ctx, 'guest:requests:read');
  return db
    .select()
    .from(guestRequests)
    .where(
      and(
        eq(guestRequests.tenantId, ctx.tenantId),
        eq(guestRequests.reservationId, actor.reservationId),
      ),
    )
    .orderBy(desc(guestRequests.submittedAt), desc(guestRequests.id));
};

export const requestRow = async (db: Db, ctx: RequestContext, requestId: string): Promise<Row> => {
  const actor = requireGuestScope(ctx, 'guest:requests:read');
  const [row] = await db
    .select()
    .from(guestRequests)
    .where(
      and(
        eq(guestRequests.tenantId, ctx.tenantId),
        eq(guestRequests.reservationId, actor.reservationId),
        eq(guestRequests.id, requestId),
      ),
    )
    .limit(1);
  if (!row) throw new GuestError('not_found', 404, 'Request not found');
  return row;
};

const bodyHashOf = (body: CreateGuestRequestBody) =>
  createHash('sha256').update(canonicalJson(body)).digest('hex');

/**
 * Stores a request (idempotent per reservation + Idempotency-Key: same body replays the stored
 * request, a different body is 422 idempotency_key_reused), then hands it to the central pipeline.
 * A failed hand-off does not lose the request: it stays `submitted` and is visible to the guest.
 */
export const createRequest = async (
  deps: {
    readonly db: Db;
    readonly cases: CaseService;
    readonly now: Date;
    readonly conversations: GuestConversationPort | null;
    readonly onForwardError?: (error: unknown) => void;
  },
  ctx: RequestContext,
  facts: StayFacts,
  body: CreateGuestRequestBody,
  idempotencyKey: string,
): Promise<Row> => {
  const actor = requireGuestScope(ctx, 'guest:requests:write');
  const { db, now } = deps;
  const bodyHash = bodyHashOf(body);
  const [existing] = await db
    .select()
    .from(guestRequests)
    .where(
      and(
        eq(guestRequests.tenantId, ctx.tenantId),
        eq(guestRequests.reservationId, actor.reservationId),
        eq(guestRequests.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (existing) {
    if (existing.bodyHash !== bodyHash) {
      throw new GuestError(
        'idempotency_key_reused',
        422,
        'This Idempotency-Key was used for another request',
      );
    }
    if (existing.conversationId || existing.status === 'cancelled') return existing;
    return forwardRequest(deps, ctx, body, existing);
  }
  validateRequest(body, facts, now);
  const id = `req_${randomBytes(16).toString('hex')}`;
  const [row] = await db
    .insert(guestRequests)
    .values({
      tenantId: ctx.tenantId,
      id,
      reservationId: actor.reservationId,
      kind: body.kind,
      status: 'submitted',
      details: {
        requestedDate: body.requestedDate ?? null,
        requestedTime: body.requestedTime ?? null,
        nights: body.nights ?? null,
        text: body.text ?? null,
      },
      quote: null,
      caseId: null,
      conversationId: null,
      turnId: null,
      idempotencyKey,
      bodyHash,
      submittedAt: now,
      decidedAt: null,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    // A concurrent request with the same key won the insert: replay it.
    return createRequest(deps, ctx, facts, body, idempotencyKey);
  }
  return forwardRequest(deps, ctx, body, row);
};

/** Stable central key makes retrying a stored, unacknowledged request safe. */
const forwardRequest = async (
  deps: {
    readonly db: Db;
    readonly cases: CaseService;
    readonly now: Date;
    readonly conversations: GuestConversationPort | null;
    readonly onForwardError?: (error: unknown) => void;
  },
  ctx: RequestContext,
  body: CreateGuestRequestBody,
  row: Row,
): Promise<Row> => {
  if (!deps.conversations) return row;
  const { db, now } = deps;
  try {
    const parts = [
      SUMMARY[body.kind],
      body.requestedDate ? `date ${body.requestedDate}` : null,
      body.requestedTime ? `time ${body.requestedTime}` : null,
      body.nights ? `${body.nights} night(s)` : null,
    ].filter((p): p is string => p !== null);
    const ack = await deps.conversations.submitGuestTurn(
      ctx,
      {
        text: [parts.join(', '), body.text].filter(Boolean).join('\n').slice(0, 8000),
        observedAt: row.submittedAt.toISOString(),
        report: { categoryHint: REQUEST_CATEGORY[body.kind] },
      },
      `guest-request:${row.id}`,
    );
    if (ack.processing === 'failed') {
      throw new Error('Central turn processing failed');
    }
    // A multi-case turn is ambiguous. Never select a different guest's case or guess an id.
    let caseId: string | null = null;
    if (ack.caseIds.length === 1 && ack.caseIds[0]) {
      try {
        caseId = (await guestCase(deps.cases, ctx, ack.caseIds[0])).caseId;
      } catch (error) {
        if (!(error instanceof GuestError && error.type === 'not_found')) throw error;
      }
    }
    const [updated] = await db
      .update(guestRequests)
      .set({
        conversationId: ack.conversationId,
        turnId: ack.turnId,
        caseId,
        updatedAt: now,
      })
      .where(and(eq(guestRequests.tenantId, ctx.tenantId), eq(guestRequests.id, row.id)))
      .returning();
    return updated ?? row;
  } catch (error) {
    deps.onForwardError?.(error);
    return row;
  }
};

/** Withdraws a request that is not decided yet (idempotent for an already cancelled one). */
export const cancelRequest = async (
  deps: {
    readonly db: Db;
    readonly now: Date;
    readonly conversations: GuestConversationPort | null;
  },
  ctx: RequestContext,
  row: Row,
  current: GuestRequest,
): Promise<Row> => {
  requireGuestScope(ctx, 'guest:requests:write');
  if (current.status === 'cancelled') return row;
  if (current.status !== 'submitted' && current.status !== 'reviewing') {
    throw new GuestError(
      'invalid_transition',
      409,
      `A ${current.status} request cannot be withdrawn`,
    );
  }
  if (row.conversationId) {
    if (!deps.conversations) {
      throw new GuestError(
        'service_unavailable',
        503,
        'The central request service is unavailable',
      );
    }
    // A local status change alone cannot withdraw work already handed to the planner.
    // Retry the same cancellation turn if its ACK or the following local write is lost.
    try {
      const ack = await deps.conversations.submitGuestTurn(
        ctx,
        {
          text: `Please withdraw my stay request ${row.id}: ${SUMMARY[current.kind]}.`,
          observedAt: row.submittedAt.toISOString(),
          ...(row.caseId ? { about: { caseId: row.caseId } } : {}),
        },
        `guest-request:${row.id}:cancel`,
      );
      if (ack.processing === 'failed') {
        throw new Error('Central cancellation processing failed');
      }
    } catch {
      throw new GuestError('service_unavailable', 503, 'Withdrawal has not been acknowledged yet');
    }
  }
  const [updated] = await deps.db
    .update(guestRequests)
    .set({ status: 'cancelled', decidedAt: deps.now, updatedAt: deps.now })
    .where(
      and(
        eq(guestRequests.tenantId, ctx.tenantId),
        eq(guestRequests.reservationId, row.reservationId),
        eq(guestRequests.id, row.id),
      ),
    )
    .returning();
  return updated ?? row;
};
