import { createHash } from 'node:crypto';
import {
  type ActionId,
  type ActorRef,
  actorRefOf,
  type Case,
  type CaseId,
  type Conversation,
  type ConversationCapabilities,
  type ConversationId,
  type ConversationScope,
  type ConversationStreamEvent,
  ConversationStreamEventSchema,
  type ConversationTurn,
  eventEnvelope,
  type Handoff,
  hasScopes,
  type RequestContext,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { IdGen, IntelligenceService, RunResult, TurnInterpretation } from '../agent/index.js';
import type { GuestTokens } from '../auth/guest-token.js';
import type { CaseService } from '../cases/index.js';
import { guestCaseOf } from '../cases/projections.js';
import type { createTurnIntake } from '../composition.js';
import { readStay, workerContext } from '../composition.js';
import type { SecretScrubber } from '../data/import/runtime-secrets.js';
import type { Db } from '../db/client.js';
import {
  conversations as evidenceConversations,
  conversationTurns as evidenceTurns,
} from '../db/evidence-schema.js';
import { ProblemError } from '../errors.js';
import { CONFIRM_OPTIONS, type GuestLine, guestLine, lineLanguage } from './messages.js';
import {
  conversationCases,
  conversationDeliveries,
  conversationEvents,
  conversationSessions,
  conversationTurnReceipts,
  type PendingProposal,
  type TurnProcessing,
} from './schema.js';
import { scrubTurnText } from './scrub.js';
import type {
  ConversationCreated,
  ConversationStatus,
  CreateConversationRequest,
  DeliveryEventsAck,
  EndConversationRequest,
  IdentityChallengeRequest,
  IdentityChallengeResult,
  RecordDeliveryEventsRequest,
  RequestHandoffRequest,
  SubmitTurnRequest,
  TurnAck,
} from './types.js';

/**
 * The conversations module (S2 central contract): one conversation model for voice, web chat and
 * the staff copilot. Voice and web are only channels: they send RAW final turns here and render
 * what comes back. Interpretation (W2 interpretTurn), correlation and case writes (W3a, via the
 * composition root's turn intake) and the ONE planner run happen centrally, after the turn is
 * durably stored. Scope is derived from the credential (guest token → reservation), never from
 * the request body (V-008).
 */

type TurnIntake = ReturnType<typeof createTurnIntake>;
type SessionRow = typeof conversationSessions.$inferSelect;

/**
 * A requested handoff on a still-active conversation is a degraded pending-report marker
 * (#recordDegraded); real handoffs move the conversation to `handed_off`.
 */
const isDegraded = (s: Pick<SessionRow, 'status' | 'handoff'>): boolean =>
  s.handoff?.state === 'requested' &&
  s.status === 'active' &&
  (s.handoff.reason === 'provider_outage' || s.handoff.reason === 'low_confidence');

export interface ConversationServiceDeps {
  readonly db: Db;
  readonly cases: CaseService;
  readonly intelligence: IntelligenceService;
  readonly intake: TurnIntake;
  readonly ids: IdGen;
  readonly now: () => string;
  /** Verifies guest-link tokens for the identity challenge. */
  readonly guestTokens?: Pick<GuestTokens, 'verify'>;
  /** W1 runtime secret scrubber (vault-backed); without one a pattern-only scrub is used. */
  readonly scrubber?: SecretScrubber | null;
  /** Logs processing failures (never turn text). */
  readonly onError?: (message: string, fields: Record<string, unknown>) => void;
}

/** One live listener per open SSE stream. */
type Listener = (frame: ConversationStreamEvent) => void;

const MAX_IDENTITY_ATTEMPTS = 5;
const FALLBACK_TIME_ZONE = 'Europe/Berlin';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/** Canonical JSON (sorted keys): the same body always hashes the same. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

const notFound = () => new ProblemError('not_found', 404, 'Conversation not found');

const isElevatedStaff = (ctx: RequestContext): boolean =>
  ctx.actor.kind === 'staff' &&
  ctx.actor.roles.some((r) => r === 'senior' || r === 'manager' || r === 'admin');

const CAPABILITIES = {
  verified: {
    discloseStayDetails: true,
    discloseAccessDetails: false,
    requestActions: true,
    requestBackupAccess: true,
  },
  unverified: {
    discloseStayDetails: false,
    discloseAccessDetails: false,
    requestActions: false,
    requestBackupAccess: false,
  },
  staff: {
    discloseStayDetails: true,
    discloseAccessDetails: false,
    requestActions: true,
    requestBackupAccess: false,
  },
} as const satisfies Record<string, ConversationCapabilities>;

/** A closed yes/no answer to the confirm-before-case question (never free interpretation). */
const CONSENT: Readonly<Record<'yes' | 'no', RegExp>> = {
  yes: /^(?:yes|yeah|yep|sure|ok(?:ay)?|please(?: do)?|ja|gerne|bitte|sì|si|certo|oui|d'accord)\b/iu,
  no: /^(?:no|nope|not now|nein|jetzt nicht|non ora|non|pas maintenant)\b/iu,
};

const consentOf = (text: string, language: string): 'yes' | 'no' | null => {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/u, '');
  const [yes, no] = CONFIRM_OPTIONS[lineLanguage(language)] ?? CONFIRM_OPTIONS.en ?? ['', ''];
  if (t === yes.toLowerCase() || CONSENT.yes.test(t)) return 'yes';
  if (t === no.toLowerCase() || CONSENT.no.test(t)) return 'no';
  return null;
};

interface Processed {
  readonly caseIds: string[];
  readonly problemIds: string[];
  readonly runId: string | null;
  readonly line: GuestLine | null;
  /** A question that replaces the line (correlation clarification). */
  readonly question: string | null;
  readonly processing: TurnProcessing;
}

const NOTHING: Processed = {
  caseIds: [],
  problemIds: [],
  runId: null,
  line: null,
  question: null,
  processing: 'done',
};

export class ConversationService {
  readonly #deps: ConversationServiceDeps;
  readonly #listeners = new Map<string, Set<Listener>>();
  /** Serializes writes per conversation inside this process (seq allocation, receipts). */
  readonly #locks = new Map<string, Promise<unknown>>();
  readonly #inflight = new Set<Promise<unknown>>();
  readonly #activeRuns = new Map<string, string>();
  readonly #identityAttempts = new Map<string, number>();

  constructor(deps: ConversationServiceDeps) {
    this.#deps = deps;
  }

  /** Resolves once every background planner run started by this service has settled (tests). */
  async idle(): Promise<void> {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  // ------------------------------------------------------------------------------------------
  // Open / read
  // ------------------------------------------------------------------------------------------

  async create(ctx: RequestContext, body: CreateConversationRequest): Promise<ConversationCreated> {
    const { db, now, ids } = this.#deps;
    const at = now();
    const actor = ctx.actor;
    const id = ids('cnv') as ConversationId;
    let scope: ConversationScope = {
      verification: 'unverified',
      guestVerification: null,
      reservationId: null,
      unitId: null,
      propertyId: null,
      guestId: null,
      caseId: null,
      expiresAt: null,
    };
    let capabilities: ConversationCapabilities = CAPABILITIES.unverified;
    let evidenceReservation: string | null = null;
    let evidenceUnit: string | null = null;
    if (actor.kind === 'guest') {
      if (body.channel !== 'voice' && body.channel !== 'web_chat')
        throw new ProblemError('forbidden', 403, 'Guests open voice or web chat conversations');
      if (body.caseId) throw new ProblemError('validation_failed', 400, 'caseId is staff only');
      const stay = await readStay(db, ctx, { reservationId: actor.reservationId, unitId: null });
      scope = {
        ...scope,
        verification: 'verified',
        guestVerification: actor.verification,
        reservationId: actor.reservationId as ConversationScope['reservationId'],
        unitId: stay.unit?.id ?? null,
        propertyId: stay.unit?.propertyId ?? null,
        guestId: stay.reservation?.guestId ?? null,
      };
      capabilities = CAPABILITIES.verified;
      evidenceReservation = stay.reservation?.id ?? null;
      evidenceUnit = stay.unit?.id ?? null;
    } else if (actor.kind === 'staff') {
      if (body.channel !== 'staff_copilot' || !body.caseId)
        throw new ProblemError('validation_failed', 400, 'Staff open case-bound staff_copilot');
      await this.#cases(() => this.#deps.cases.snapshot(ctx, body.caseId as string));
      scope = { ...scope, verification: 'staff', caseId: body.caseId };
      capabilities = CAPABILITIES.staff;
    } else if (actor.kind === 'service') {
      if (body.channel === 'staff_copilot')
        throw new ProblemError('forbidden', 403, 'staff_copilot needs a staff session');
    } else {
      throw new ProblemError('forbidden', 403, 'This principal cannot open conversations');
    }
    const conversation: Conversation = {
      id,
      tenantId: ctx.tenantId,
      channel: body.channel,
      status: 'active',
      scope,
      language: body.language ?? null,
      provider: body.provider ?? null,
      startedBy: actorRefOf(actor),
      startedAt: at,
      lastTurnAt: null,
      endedAt: null,
      endReason: null,
      caseIds: body.caseId ? [body.caseId] : [],
      turnCount: 0,
    };
    await db.transaction(async (tx) => {
      await tx.insert(evidenceConversations).values({
        tenantId: ctx.tenantId,
        sourceLineage: lineage(id),
        id,
        channel: body.channel,
        channelDetail: body.provider?.name ?? null,
        status: 'active',
        reservationId: evidenceReservation,
        unitId: evidenceUnit,
        guestId: null,
        language: body.language ?? null,
        startedAt: new Date(at),
      });
      await tx.insert(conversationSessions).values({
        tenantId: ctx.tenantId,
        conversationId: id,
        status: 'active',
        reservationId: scope.reservationId,
        conversation,
        capabilities,
        startedByKey: keyOf(ctx),
        confirmBeforeCase: body.confirmBeforeCase ? 1 : 0,
        pending: null,
        handoff: null,
        createdAt: at,
        updatedAt: at,
      });
    });
    return { conversation, capabilities, eventsCursor: '0' };
  }

  async get(ctx: RequestContext, conversationId: string): Promise<Conversation> {
    return (await this.#session(ctx, conversationId)).conversation;
  }

  /** Staff search (listConversations). Newest first; offset cursor. */
  async list(
    ctx: RequestContext,
    q: {
      readonly caseId?: string;
      readonly reservationId?: string;
      readonly channel?: string;
      readonly status?: string;
      readonly cursor?: string;
      readonly limit?: number;
    },
  ): Promise<{
    data: Conversation[];
    meta: { nextCursor: string | null; limit: number; hasMore: boolean };
  }> {
    if (ctx.actor.kind !== 'staff' || !hasScopes(ctx, ['conversations:read']))
      throw new ProblemError('forbidden', 403, 'Staff only');
    const limit = q.limit ?? 50;
    const offset = q.cursor ? Number(/^o(\d{1,9})$/.exec(q.cursor)?.[1] ?? Number.NaN) : 0;
    if (!Number.isInteger(offset)) throw new ProblemError('cursor_invalid', 400, 'Invalid cursor');
    const where = [eq(conversationSessions.tenantId, ctx.tenantId)];
    if (q.reservationId) where.push(eq(conversationSessions.reservationId, q.reservationId));
    if (q.status) where.push(eq(conversationSessions.status, q.status));
    if (q.caseId) {
      if ((await this.#visibleCaseIds(ctx, [q.caseId])).size === 0)
        return { data: [], meta: { nextCursor: null, limit, hasMore: false } };
      const linked = await this.#deps.db
        .select({ id: conversationCases.conversationId })
        .from(conversationCases)
        .where(
          and(eq(conversationCases.tenantId, ctx.tenantId), eq(conversationCases.caseId, q.caseId)),
        );
      if (linked.length === 0)
        return { data: [], meta: { nextCursor: null, limit, hasMore: false } };
      where.push(
        inArray(
          conversationSessions.conversationId,
          linked.map((l) => l.id),
        ),
      );
    }
    if (isElevatedStaff(ctx) && !q.channel) {
      const rows = await this.#deps.db
        .select({ conversation: conversationSessions.conversation })
        .from(conversationSessions)
        .where(and(...where))
        .orderBy(desc(conversationSessions.createdAt), desc(conversationSessions.conversationId))
        .limit(limit + 1)
        .offset(offset);
      const data = rows.map((r) => r.conversation).slice(0, limit);
      const hasMore = rows.length > limit;
      return { data, meta: { nextCursor: hasMore ? `o${offset + limit}` : null, limit, hasMore } };
    }
    const rows = await this.#deps.db
      .select({
        conversation: conversationSessions.conversation,
        startedByKey: conversationSessions.startedByKey,
      })
      .from(conversationSessions)
      .where(and(...where))
      .orderBy(desc(conversationSessions.createdAt), desc(conversationSessions.conversationId));
    const me = keyOf(ctx);
    const visible = isElevatedStaff(ctx)
      ? null
      : await this.#visibleCaseIds(
          ctx,
          rows.flatMap((r) => (r.startedByKey !== me ? r.conversation.caseIds : [])),
        );
    const filtered = rows
      .filter(
        (r) =>
          (!q.channel || r.conversation.channel === q.channel) &&
          (visible === null ||
            r.startedByKey === me ||
            r.conversation.caseIds.length === 0 ||
            r.conversation.caseIds.some((id) => visible.has(id))),
      )
      .map((r) => r.conversation);
    const data = filtered.slice(offset, offset + limit);
    const hasMore = filtered.length > offset + limit;
    return { data, meta: { nextCursor: hasMore ? `o${offset + limit}` : null, limit, hasMore } };
  }

  async listTurns(
    ctx: RequestContext,
    conversationId: string,
    q: { readonly includeRevisions?: boolean; readonly cursor?: string; readonly limit?: number },
  ): Promise<{
    data: ConversationTurn[];
    meta: { nextCursor: string | null; limit: number; hasMore: boolean };
  }> {
    await this.#session(ctx, conversationId);
    const turns = await this.#turns(ctx.tenantId, [conversationId], q.includeRevisions ?? false);
    const limit = q.limit ?? 50;
    const offset = q.cursor ? Number(/^o(\d{1,9})$/.exec(q.cursor)?.[1] ?? Number.NaN) : 0;
    if (!Number.isInteger(offset)) throw new ProblemError('cursor_invalid', 400, 'Invalid cursor');
    const data = turns.slice(offset, offset + limit);
    const hasMore = offset + limit < turns.length;
    return { data, meta: { nextCursor: hasMore ? `o${offset + limit}` : null, limit, hasMore } };
  }

  async status(ctx: RequestContext, conversationId: string): Promise<ConversationStatus> {
    const s = await this.#session(ctx, conversationId);
    const worker = workerContext(ctx);
    const cases = [];
    for (const caseId of s.conversation.caseIds) {
      const snap = await this.#readCase(worker, caseId);
      if (snap) cases.push(guestCaseOf(snap));
    }
    const runId = this.#activeRuns.get(this.#key(ctx.tenantId, conversationId)) ?? null;
    return {
      conversation: s.conversation,
      capabilities: s.capabilities,
      cases,
      activeRun: runId ? { runId: runId as never, status: 'running' } : null,
      pendingActions: [],
      handoff: s.handoff,
      cursor: String(await this.#lastSeq(ctx.tenantId, conversationId)),
    };
  }

  /** Guest-safe stream replay: frames after `cursor` (a seq), oldest first. */
  async replay(
    ctx: RequestContext,
    conversationId: string,
    cursor: string | undefined,
    through?: number,
  ): Promise<ConversationStreamEvent[]> {
    const after = cursor === undefined ? 0 : Number(cursor);
    if (!Number.isSafeInteger(after) || after < 0)
      throw new ProblemError('cursor_invalid', 400, 'Invalid stream cursor');
    const rows = await this.#deps.db
      .select({ frame: conversationEvents.frame })
      .from(conversationEvents)
      .where(
        and(
          eq(conversationEvents.tenantId, ctx.tenantId),
          eq(conversationEvents.conversationId, conversationId),
          sql`${conversationEvents.seq} > ${after}`,
          ...(through === undefined ? [] : [sql`${conversationEvents.seq} <= ${through}`]),
        ),
      )
      .orderBy(asc(conversationEvents.seq))
      .limit(1000);
    return rows.map((r) => r.frame);
  }

  /** Drain the durable snapshot in pages before the subscribed live handoff. */
  async *replayBacklog(ctx: RequestContext, conversationId: string, cursor: string | undefined) {
    const through = await this.#lastSeq(ctx.tenantId, conversationId);
    let after = cursor;
    while (true) {
      const page = await this.replay(ctx, conversationId, after, through);
      for (const frame of page) yield frame;
      const last = page.at(-1);
      if (!last || page.length < 1000) return;
      after = last.id;
    }
  }

  /** Access check for a stream (call before replay/subscribe). */
  async assertReadable(ctx: RequestContext, conversationId: string): Promise<void> {
    await this.#session(ctx, conversationId);
  }

  subscribe(ctx: RequestContext, conversationId: string, listener: Listener): () => void {
    const key = this.#key(ctx.tenantId, conversationId);
    const set = this.#listeners.get(key) ?? new Set();
    set.add(listener);
    this.#listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.#listeners.delete(key);
    };
  }

  /**
   * The transcript of the conversations linked to a case (staff workspace). The caller has
   * already checked case access with its own context.
   */
  async forCase(
    ctx: RequestContext,
    caseId: string,
  ): Promise<{ conversations: Conversation[]; turns: ConversationTurn[] }> {
    if (ctx.actor.kind !== 'staff' && ctx.actor.kind !== 'agent' && ctx.actor.kind !== 'system')
      return { conversations: [], turns: [] };
    const links = await this.#deps.db
      .select({ id: conversationCases.conversationId })
      .from(conversationCases)
      .where(
        and(eq(conversationCases.tenantId, ctx.tenantId), eq(conversationCases.caseId, caseId)),
      );
    if (links.length === 0) return { conversations: [], turns: [] };
    const ids = links.map((l) => l.id);
    const rows = await this.#deps.db
      .select({ conversation: conversationSessions.conversation })
      .from(conversationSessions)
      .where(
        and(
          eq(conversationSessions.tenantId, ctx.tenantId),
          inArray(conversationSessions.conversationId, ids),
        ),
      );
    return {
      conversations: rows.map((r) => r.conversation),
      turns: await this.#turns(ctx.tenantId, ids, false),
    };
  }

  // ------------------------------------------------------------------------------------------
  // Turns
  // ------------------------------------------------------------------------------------------

  /**
   * Durably stores one turn revision and processes it centrally. Returns the TurnAck for the
   * 202. Idempotency-Key must be "<turnId>:<revision>"; the same key and body replays the stored
   * ack (duplicate = true) and never re-runs work, unless central processing had failed, in
   * which case the replay retries it (the client was told "pending", never "submitted").
   */
  async submitTurn(
    ctx: RequestContext,
    conversationId: string,
    body: SubmitTurnRequest,
    idempotencyKey: string,
  ): Promise<TurnAck> {
    if (idempotencyKey !== `${body.turnId}:${body.revision}`)
      throw new ProblemError(
        'validation_failed',
        400,
        'Idempotency-Key must be "<turnId>:<revision>"',
      );
    if (body.signal && body.speaker !== 'guest')
      throw new ProblemError('validation_failed', 400, 'Only guest turns carry a signal');
    const speakerAllowed =
      ctx.actor.kind === 'guest'
        ? body.speaker === 'guest'
        : ctx.actor.kind === 'staff'
          ? body.speaker === 'staff'
          : ctx.actor.kind === 'service'
            ? body.speaker !== 'staff'
            : false;
    if (!speakerAllowed)
      throw new ProblemError(
        'forbidden',
        403,
        `This credential cannot submit ${body.speaker} turns`,
      );
    const bodyHash = sha256(canonical(body));
    return this.#locked(ctx.tenantId, conversationId, async () => {
      const session = await this.#session(ctx, conversationId);
      const existing = await this.#receipt(
        ctx.tenantId,
        conversationId,
        body.turnId,
        body.revision,
      );
      if (existing) {
        if (existing.bodyHash !== bodyHash)
          throw new ProblemError(
            'idempotency_key_reused',
            422,
            'This turn revision was accepted with a different body',
          );
        if (existing.ack && existing.processing !== 'failed')
          return { ...existing.ack, duplicate: true };
        // Stored, but central processing failed (or never finished): retry it now.
        return this.#process(ctx, session, existing.turn, true);
      }
      if (session.status !== 'active')
        throw new ProblemError('conversation_closed', 409, 'The conversation has ended');
      if (body.speaker === 'guest' && session.conversation.scope.verification === 'unverified')
        throw new ProblemError('identity_not_verified', 403, 'Verify the caller first');
      const revisions = await this.#deps.db
        .select({ revision: conversationTurnReceipts.revision })
        .from(conversationTurnReceipts)
        .where(
          and(
            eq(conversationTurnReceipts.tenantId, ctx.tenantId),
            eq(conversationTurnReceipts.conversationId, conversationId),
            eq(conversationTurnReceipts.turnId, body.turnId),
          ),
        );
      const latest = Math.max(0, ...revisions.map((r) => r.revision));
      if (body.revision <= latest)
        throw new ProblemError(
          'turn_revision_conflict',
          409,
          `Revision ${body.revision} is not newer than ${latest}`,
        );
      const turn = await this.#store(ctx, session, body, bodyHash, latest || null);
      return this.#process(ctx, session, turn, false);
    });
  }

  /** Stores the scrubbed turn as evidence (W1) plus its receipt, in one transaction. */
  async #store(
    ctx: RequestContext,
    session: SessionRow,
    body: SubmitTurnRequest,
    bodyHash: string,
    previousRevision: number | null,
  ): Promise<ConversationTurn> {
    const { db, now } = this.#deps;
    const acceptedAt = now();
    const scope = session.conversation.scope;
    return db.transaction(async (tx) => {
      const scrubbed = await scrubTurnText(
        tx,
        this.#deps.scrubber ?? null,
        ctx.tenantId,
        {
          table: 'conversation_turns',
          recordId: `${body.turnId}:${body.revision}`,
          reservationId: scope.reservationId,
          unitId: scope.unitId,
          timeZone: FALLBACK_TIME_ZONE,
        },
        { original: body.text.original, translation: body.text.translation?.text ?? null },
      );
      const turn: ConversationTurn = {
        id: body.turnId,
        conversationId: session.conversationId as ConversationId,
        revision: body.revision,
        speaker: body.speaker,
        speakerRef: speakerRefOf(ctx, body.speaker),
        text: {
          original: scrubbed.original,
          language: body.text.language ?? null,
          translation:
            body.text.translation && scrubbed.translation
              ? {
                  text: scrubbed.translation,
                  language: body.text.translation.language,
                  provider: body.text.translation.provider ?? null,
                }
              : null,
        },
        final: body.final,
        signal: body.signal ?? null,
        about: { caseId: body.about?.caseId ?? null, problemId: body.about?.problemId ?? null },
        observedAt: body.observedAt,
        acceptedAt,
        audio: body.audio
          ? {
              startMs: body.audio.startMs,
              endMs: body.audio.endMs,
              attachmentId: body.audio.attachmentId ?? null,
            }
          : null,
        asr: body.asr
          ? {
              provider: body.asr.provider,
              model: body.asr.model ?? null,
              confidence: body.asr.confidence ?? null,
            }
          : null,
        supersedesRevision: body.supersedesRevision ?? previousRevision,
        supersededByRevision: null,
        attachmentIds: [...(body.attachmentIds ?? [])],
      };
      await tx.insert(evidenceTurns).values({
        tenantId: ctx.tenantId,
        sourceLineage: lineage(`${session.conversationId}/${turn.id}/${turn.revision}`),
        id: turn.id,
        revision: turn.revision,
        conversationId: session.conversationId,
        ordinal: session.conversation.turnCount,
        speaker: turn.speaker,
        speakerName: null,
        isAutomation: turn.speaker === 'assistant',
        textOriginal: turn.text.original,
        language: turn.text.language,
        translation: turn.text.translation,
        final: turn.final,
        observedAt: new Date(turn.observedAt),
        acceptedAt: new Date(acceptedAt),
      });
      await tx.insert(conversationTurnReceipts).values({
        tenantId: ctx.tenantId,
        conversationId: session.conversationId,
        turnId: turn.id,
        revision: turn.revision,
        bodyHash,
        turn,
        ack: null,
        processing: 'none',
        acceptedAt,
      });
      if (previousRevision) {
        const [prev] = await tx
          .select({ turn: conversationTurnReceipts.turn })
          .from(conversationTurnReceipts)
          .where(
            and(
              eq(conversationTurnReceipts.tenantId, ctx.tenantId),
              eq(conversationTurnReceipts.conversationId, session.conversationId),
              eq(conversationTurnReceipts.turnId, turn.id),
              eq(conversationTurnReceipts.revision, previousRevision),
            ),
          );
        if (prev)
          await tx
            .update(conversationTurnReceipts)
            .set({ turn: { ...prev.turn, supersededByRevision: turn.revision } })
            .where(
              and(
                eq(conversationTurnReceipts.tenantId, ctx.tenantId),
                eq(conversationTurnReceipts.conversationId, session.conversationId),
                eq(conversationTurnReceipts.turnId, turn.id),
                eq(conversationTurnReceipts.revision, previousRevision),
              ),
            );
      }
      const conversation: Conversation = {
        ...session.conversation,
        lastTurnAt: acceptedAt,
        turnCount: session.conversation.turnCount + (previousRevision ? 0 : 1),
      };
      await tx
        .update(conversationSessions)
        .set({ conversation, updatedAt: acceptedAt })
        .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
      await tx
        .update(evidenceConversations)
        .set({ lastTurnAt: new Date(acceptedAt) })
        .where(
          and(
            eq(evidenceConversations.tenantId, ctx.tenantId),
            eq(evidenceConversations.id, session.conversationId),
          ),
        );
      return turn;
    });
  }

  /** Central processing of a stored turn → ack (stored on the receipt) + stream frames. */
  async #process(
    ctx: RequestContext,
    session: SessionRow,
    turn: ConversationTurn,
    retry: boolean,
  ): Promise<TurnAck> {
    const tenantId = ctx.tenantId;
    const language = turn.text.language ?? session.conversation.language ?? 'en';
    // The turn is durable: say so first (replays and retries are not new events).
    if (!retry) {
      await this.#emit(tenantId, session.conversationId, 'turn.accepted', {
        conversationId: session.conversationId,
        turnId: turn.id,
        revision: turn.revision,
        duplicate: false,
        caseIds: turn.about.caseId ? [turn.about.caseId] : [],
        problemIds: turn.about.problemId ? [turn.about.problemId] : [],
      });
    }
    let outcome: Processed = NOTHING;
    if (turn.final && turn.speaker === 'guest' && session.capabilities.requestActions) {
      try {
        outcome = await this.#interpretAndIntake(ctx, session, turn, language);
      } catch (error) {
        this.#deps.onError?.('conversation turn processing failed', {
          conversationId: session.conversationId,
          turnId: turn.id,
          revision: turn.revision,
          error: error instanceof Error ? error.name : 'unknown',
          // Service error messages name scopes/states, never turn text.
          detail: error instanceof Error ? error.message.slice(0, 200) : null,
        });
        outcome = { ...NOTHING, line: 'saved_not_passed', processing: 'failed' };
        // Never a dead end: the stream shows it as pending, staff see a requested handoff, and
        // resubmitting the same turn retries processing. The conversation stays open.
        await this.#recordDegraded(
          ctx,
          session,
          'provider_outage',
          turn.id,
          guestLine('saved_not_passed', language).text,
        ).catch((e: unknown) =>
          this.#deps.onError?.('conversation degraded handoff failed', {
            conversationId: session.conversationId,
            turnId: turn.id,
            error: e instanceof Error ? e.name : 'unknown',
          }),
        );
      }
      // A case now exists: settle a pending-report handoff recorded earlier (failure or clarify).
      if (outcome.caseIds.length > 0 && isDegraded(session))
        await this.#settleDegradedHandoff(ctx, session);
    }
    const acknowledgement = outcome.question
      ? { text: outcome.question, language: lineLanguage(language) }
      : outcome.line
        ? guestLine(outcome.line, language)
        : null;
    if (acknowledgement) await this.#recordAssistant(ctx, session, acknowledgement);
    const ack: TurnAck = {
      accepted: true,
      processing: outcome.processing,
      conversationId: session.conversationId as ConversationId,
      turnId: turn.id,
      revision: turn.revision,
      duplicate: retry,
      acceptedAt: turn.acceptedAt,
      runId: outcome.runId as TurnAck['runId'],
      caseIds: outcome.caseIds as CaseId[],
      problemIds: outcome.problemIds as TurnAck['problemIds'],
      nextCursor: String(await this.#lastSeq(tenantId, session.conversationId)),
      acknowledgement: acknowledgement as TurnAck['acknowledgement'],
    };
    await this.#deps.db
      .update(conversationTurnReceipts)
      .set({ ack, processing: outcome.processing })
      .where(
        and(
          eq(conversationTurnReceipts.tenantId, tenantId),
          eq(conversationTurnReceipts.conversationId, session.conversationId),
          eq(conversationTurnReceipts.turnId, turn.id),
          eq(conversationTurnReceipts.revision, turn.revision),
        ),
      );
    return ack;
  }

  async #interpretAndIntake(
    ctx: RequestContext,
    session: SessionRow,
    turn: ConversationTurn,
    language: string,
  ): Promise<Processed> {
    const { intelligence, intake } = this.#deps;
    const worker = workerContext(ctx);
    const scope = session.conversation.scope;
    if (turn.signal) return this.#signal(ctx, session, turn);
    if (!scope.reservationId) return NOTHING;

    // confirm-before-case: a closed answer to the pending question decides it.
    let source = turn;
    if (session.pending) {
      const consent = consentOf(turn.text.original, language);
      if (consent) {
        await this.#setPending(ctx.tenantId, session.conversationId, null);
        if (consent === 'no') return { ...NOTHING, line: 'case_declined' };
        const held = await this.#receipt(
          ctx.tenantId,
          session.conversationId,
          session.pending.turnId,
          session.pending.revision,
        );
        if (held) source = held.turn;
      }
    }
    const about = await this.#aboutCase(worker, scope.reservationId, turn.about.caseId);
    const snapshot = await intelligence.assembleContext(
      worker,
      about
        ? {
            caseId: about as CaseId,
            problemId: (turn.about.problemId ?? null) as never,
            role: 'agent',
            purpose: 'plan',
            query: source.text.original,
          }
        : {
            reservationId: scope.reservationId,
            role: 'agent',
            purpose: 'plan',
            query: source.text.original,
          },
    );
    const interpretation = await intelligence.interpretTurn(snapshot, {
      turnId: source.id,
      text: source.text.original,
      language: source.text.language,
      observedAt: source.observedAt,
    });
    const urgent =
      interpretation.urgency === 'emergency' || interpretation.problems.some((p) => p.safetyRisk);
    const reports = interpretation.problems.some(
      (p) => p.status === 'reported' || p.status === 'requested',
    );
    if (session.confirmBeforeCase && source === turn && reports && !urgent) {
      await this.#setPending(ctx.tenantId, session.conversationId, {
        turnId: turn.id,
        revision: turn.revision,
        askedAt: this.#deps.now(),
      });
      const question = guestLine('confirm_case', language);
      await this.#emit(ctx.tenantId, session.conversationId, 'clarification.required', {
        runId: null,
        turnId: turn.id,
        question: question.text,
        options: [...(CONFIRM_OPTIONS[question.language] ?? CONFIRM_OPTIONS.en ?? [])],
        caseId: null,
      });
      return { ...NOTHING, question: question.text };
    }
    // A verified guest always has a unit via the reservation: fill a missing location from the
    // stay before correlation decides it must clarify.
    const unitId = snapshot.stay?.unitId ?? scope.unitId ?? null;
    const buildingId = snapshot.stay?.buildingId ?? null;
    const located: TurnInterpretation = {
      ...interpretation,
      problems: interpretation.problems.map((p) => {
        const loc = p.fingerprint.location;
        if (loc.unitId || loc.buildingId || (!unitId && !buildingId)) return p;
        return {
          ...p,
          fingerprint: {
            ...p.fingerprint,
            location: {
              ...loc,
              unitId: unitId as typeof loc.unitId,
              buildingId: buildingId as typeof loc.buildingId,
            },
          },
        };
      }),
    };
    const outcomes = await intake.intake(worker, snapshot, located);
    const linked = new Map<string, string | null>();
    let clarify: string | null = null;
    for (const o of outcomes) {
      const caseId = o.opened?.id ?? o.correlation.caseId;
      if (caseId && o.correlation.decision !== 'clarify')
        linked.set(caseId, o.opened?.primaryProblemId ?? o.correlation.problemId);
      else if (o.correlation.clarificationRequired) clarify ??= o.correlation.explanation.summary;
    }
    if (linked.size === 0 && clarify) {
      // Correlation's explanation is staff-facing; the guest gets a closed, safe question.
      const question = guestLine('confirm_case', language);
      await this.#emit(ctx.tenantId, session.conversationId, 'clarification.required', {
        runId: null,
        turnId: turn.id,
        question: question.text,
        options: [...(CONFIRM_OPTIONS[question.language] ?? CONFIRM_OPTIONS.en ?? [])],
        caseId: about ? (about as CaseId) : null,
      });
      // Nothing was written: record the pending report on the conversation so staff can see it.
      await this.#recordDegraded(ctx, session, 'low_confidence', turn.id, question.text);
      return { ...NOTHING, question: question.text };
    }
    return this.#linkAndPlan(ctx, session, source, interpretation, linked);
  }

  /** A structured guest signal about a NAMED case (UI button / voice with case ids, M-3). */
  async #signal(
    ctx: RequestContext,
    session: SessionRow,
    turn: ConversationTurn,
  ): Promise<Processed> {
    const signal = turn.signal;
    if (!signal) return NOTHING;
    const worker = workerContext(ctx);
    const reservationId = session.conversation.scope.reservationId;
    const caseId = await this.#aboutCase(worker, reservationId, signal.caseId);
    if (!caseId) throw new ProblemError('not_found', 404, 'Case not found');
    if (signal.kind === 'request_human') {
      await this.#handoff(ctx, session, { reason: 'guest_request' }, caseId, turn.id);
      return { ...NOTHING, caseIds: [caseId], line: 'handoff_requested' };
    }
    const snapshot = await this.#deps.intelligence.assembleContext(worker, {
      caseId: caseId as CaseId,
      problemId: (signal.problemId ?? null) as never,
      role: 'agent',
      purpose: 'plan',
      query: turn.text.original,
    });
    const interpretation = await this.#deps.intelligence.interpretTurn(snapshot, {
      turnId: turn.id,
      text: turn.text.original,
      language: turn.text.language,
      observedAt: turn.observedAt,
    });
    const linked = new Map<string, string | null>([[caseId, signal.problemId]]);
    const planned = await this.#linkAndPlan(ctx, session, turn, interpretation, linked);
    return { ...planned, line: 'signal_received' };
  }

  /** Links the cases to the conversation, emits case.linked and starts one planner run each. */
  async #linkAndPlan(
    ctx: RequestContext,
    session: SessionRow,
    turn: ConversationTurn,
    interpretation: TurnInterpretation,
    linked: ReadonlyMap<string, string | null>,
  ): Promise<Processed> {
    if (linked.size === 0) return NOTHING;
    const worker = workerContext(ctx);
    const { db, now } = this.#deps;
    const at = now();
    const caseIds = [...linked.keys()];
    const problemIds = [...linked.values()].filter((p): p is string => !!p);
    const fresh = caseIds.filter((id) => !session.conversation.caseIds.includes(id as CaseId));
    if (fresh.length > 0) {
      await db
        .insert(conversationCases)
        .values(
          fresh.map((caseId) => ({
            tenantId: ctx.tenantId,
            conversationId: session.conversationId,
            caseId,
            problemId: linked.get(caseId) ?? null,
            linkedAt: at,
          })),
        )
        .onConflictDoNothing();
      const [current] = await db
        .select({ conversation: conversationSessions.conversation })
        .from(conversationSessions)
        .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
      const base = current?.conversation ?? session.conversation;
      await db
        .update(conversationSessions)
        .set({
          conversation: { ...base, caseIds: [...base.caseIds, ...(fresh as CaseId[])] },
          updatedAt: at,
        })
        .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
    }
    for (const caseId of caseIds) {
      const c = await this.#readCase(worker, caseId);
      if (!c) continue;
      await this.#emit(ctx.tenantId, session.conversationId, 'case.linked', {
        caseId,
        problemId: linked.get(caseId) ?? null,
        guestCase: guestCaseOf(c),
      });
    }
    let firstRun: string | null = null;
    for (const caseId of caseIds) {
      const handle = await this.#startRun(worker, {
        subject: { caseId: caseId as CaseId },
        conversationId: session.conversationId as ConversationId,
        purpose: 'plan',
        trigger: {
          kind: 'turn_accepted',
          ref: turn.id,
          turn: {
            turnId: turn.id,
            text: turn.text.original,
            language: turn.text.language,
            observedAt: turn.observedAt,
          },
          interpretation,
        },
      });
      if (!handle) continue;
      firstRun ??= handle.runId;
      const key = this.#key(ctx.tenantId, session.conversationId);
      this.#activeRuns.set(key, handle.runId);
      await this.#emit(ctx.tenantId, session.conversationId, 'run.started', {
        runId: handle.runId,
      });
      const settled = handle.done
        .then((result) => this.#runSettled(ctx, session, caseId, result, turn.id))
        .catch((error: unknown) =>
          this.#deps.onError?.('conversation run follow-up failed', {
            conversationId: session.conversationId,
            runId: handle.runId,
            error: error instanceof Error ? error.name : 'unknown',
          }),
        )
        .finally(() => {
          if (this.#activeRuns.get(key) === handle.runId) this.#activeRuns.delete(key);
          this.#inflight.delete(settled);
        });
      this.#inflight.add(settled);
    }
    return {
      caseIds,
      problemIds,
      runId: firstRun,
      line: 'passed_to_team',
      question: null,
      processing: 'done',
    };
  }

  /**
   * Starts the planner for a case. A refused start is logged, not fatal: the case is open and in
   * the operations sheet (its next event is an agent step the job worker will pick up), so
   * "passed to the team" stays true.
   */
  async #startRun(
    worker: RequestContext,
    req: Parameters<IntelligenceService['startRun']>[1],
  ): Promise<Awaited<ReturnType<IntelligenceService['startRun']>> | null> {
    try {
      return await this.#deps.intelligence.startRun(worker, req);
    } catch (error) {
      this.#deps.onError?.('planner run not started', {
        caseId: 'caseId' in req.subject ? req.subject.caseId : null,
        detail: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
      });
      return null;
    }
  }

  /** After a planner run: guest-safe progress frames only (no tool ids, inputs or evidence). */
  async #runSettled(
    ctx: RequestContext,
    session: SessionRow,
    caseId: string,
    result: RunResult,
    sourceTurnId: ConversationTurn['id'],
  ): Promise<void> {
    const { tenantId } = ctx;
    const id = session.conversationId;
    const runId = result.run.id;
    const worker = workerContext(ctx);
    if (result.run.status !== 'completed') {
      await this.#emit(tenantId, id, 'run.failed', {
        sourceTurnId,
        runId,
        degraded: result.run.degraded,
        // The case exists already; the team still has it. Nothing new to tell the guest.
        guestMessage: null,
      });
      return;
    }
    // The planner (or its guard) wants a person: the case moves to needs_human with its reason.
    const plan = result.plan?.plan;
    if (plan?.humanReason)
      await this.#escalate(ctx, caseId, plan.humanReason, this.#deps.now(), {
        code: 'agent_requested_human',
        description: 'The agent handed this case to a person',
        detail: plan.humanReasonDetail ?? `The agent asked for a person (${plan.humanReason}).`,
      });
    const proposed = new Set<string>(result.run.outcome.proposedActionIds);
    let snapshot: Awaited<ReturnType<CaseService['snapshot']>> | null = null;
    try {
      snapshot = await this.#deps.cases.snapshot(worker, caseId);
    } catch (e) {
      if (!(e instanceof OperationsError)) throw e;
    }
    const waiting = (snapshot?.actions ?? []).filter(
      (a) => proposed.has(a.id) && a.state === 'awaiting_approval',
    );
    const language = session.conversation.language ?? 'en';
    for (const action of waiting) {
      await this.#emit(tenantId, id, 'approval.required', {
        caseId,
        actionId: action.id as ActionId,
        guestSummary: guestLine('colleague_reviewing', language).text,
      });
    }
    await this.#emit(tenantId, id, 'run.completed', { runId });
    if (snapshot) {
      await this.#emit(tenantId, id, 'case.updated', {
        caseId,
        guestCase: guestCaseOf(snapshot.case),
      });
    }
    if (waiting.length > 0) {
      const line = guestLine('colleague_reviewing', language);
      const turnId = this.#deps.ids('trn');
      await this.#emit(tenantId, id, 'response.final', {
        sourceTurnId,
        runId,
        turnId,
        text: line.text,
        language: line.language,
        cards: [],
        sourceIds: [],
      });
    }
  }

  // ------------------------------------------------------------------------------------------
  // Identity, attachments, delivery, handoff, end
  // ------------------------------------------------------------------------------------------

  async completeIdentity(
    ctx: RequestContext,
    conversationId: string,
    body: IdentityChallengeRequest,
  ): Promise<IdentityChallengeResult> {
    const session = await this.#session(ctx, conversationId);
    const key = this.#key(ctx.tenantId, conversationId);
    const attempts = this.#identityAttempts.get(key) ?? 0;
    const scope = session.conversation.scope;
    const result = (
      verified: boolean,
      next: ConversationScope,
      failureReason: IdentityChallengeResult['failureReason'],
    ): IdentityChallengeResult => ({
      verified,
      scope: next,
      capabilities: verified ? CAPABILITIES.verified : session.capabilities,
      attemptsRemaining: Math.max(0, MAX_IDENTITY_ATTEMPTS - attempts - (verified ? 0 : 1)),
      failureReason,
    });
    if (attempts >= MAX_IDENTITY_ATTEMPTS) return result(false, scope, 'locked');
    if (body.method !== 'guest_link')
      throw new ProblemError(
        'not_implemented',
        501,
        'Booking-reference verification needs the reservation directory adapter (not wired yet)',
      );
    let reservationId: string | null = null;
    try {
      const claims = await this.#deps.guestTokens?.verify(body.token);
      reservationId = claims && claims.tenantId === ctx.tenantId ? claims.reservationId : null;
    } catch {
      reservationId = null;
    }
    if (!reservationId || (scope.reservationId && scope.reservationId !== reservationId)) {
      this.#identityAttempts.set(key, attempts + 1);
      return result(false, scope, 'no_match');
    }
    const worker = workerContext(ctx);
    const stay = await readStay(
      this.#deps.db,
      { ...worker, scopes: [...worker.scopes, 'reservations:read'] },
      { reservationId, unitId: null },
    );
    const next: ConversationScope = {
      ...scope,
      verification: 'verified',
      guestVerification: 'guest_link',
      reservationId: reservationId as ConversationScope['reservationId'],
      unitId: stay.unit?.id ?? null,
      propertyId: stay.unit?.propertyId ?? null,
      guestId: stay.reservation?.guestId ?? null,
    };
    const at = this.#deps.now();
    await this.#deps.db
      .update(conversationSessions)
      .set({
        reservationId,
        capabilities: CAPABILITIES.verified,
        conversation: { ...session.conversation, scope: next },
        updatedAt: at,
      })
      .where(this.#sessionWhere(ctx.tenantId, conversationId));
    this.#identityAttempts.delete(key);
    await this.#emit(ctx.tenantId, conversationId, 'identity.verified', {
      scope: next,
      capabilities: CAPABILITIES.verified,
    });
    return result(true, next, null);
  }

  async recordDeliveries(
    ctx: RequestContext,
    conversationId: string,
    body: RecordDeliveryEventsRequest,
  ): Promise<DeliveryEventsAck> {
    await this.#session(ctx, conversationId);
    const at = this.#deps.now();
    let accepted = 0;
    for (const delivery of body.events) {
      const inserted = await this.#deps.db
        .insert(conversationDeliveries)
        .values({
          tenantId: ctx.tenantId,
          conversationId,
          utteranceId: delivery.utteranceId,
          state: delivery.state,
          delivery,
          recordedAt: at,
        })
        .onConflictDoNothing()
        .returning({ id: conversationDeliveries.utteranceId });
      accepted += inserted.length;
    }
    return { accepted, duplicates: body.events.length - accepted };
  }

  async requestHandoff(
    ctx: RequestContext,
    conversationId: string,
    body: RequestHandoffRequest,
  ): Promise<Handoff> {
    const session = await this.#session(ctx, conversationId);
    // A degraded (pending-report) handoff is not a real one: upgrade it, never return it as such.
    if (session.handoff?.state === 'requested' && !isDegraded(session)) return session.handoff;
    return this.#handoff(ctx, session, body, session.conversation.caseIds[0] ?? null);
  }

  async #handoff(
    ctx: RequestContext,
    session: SessionRow,
    body: Pick<RequestHandoffRequest, 'reason'>,
    caseId: string | null,
    sourceTurnId?: ConversationTurn['id'],
    opts: { keepActive?: boolean; message?: string } = {},
  ): Promise<Handoff> {
    const at = this.#deps.now();
    const handoff: Handoff = {
      id: this.#deps.ids('hnd') as Handoff['id'],
      conversationId: session.conversationId as ConversationId,
      state: 'requested',
      reason: body.reason,
      requestedAt: at,
      expectedBy: null,
      caseId: (caseId as CaseId | null) ?? null,
    };
    await this.#deps.db
      .update(conversationSessions)
      .set(
        opts.keepActive
          ? { handoff, updatedAt: at }
          : {
              status: 'handed_off',
              handoff,
              conversation: { ...session.conversation, status: 'handed_off' },
              updatedAt: at,
            },
      )
      .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
    if (caseId) await this.#escalate(ctx, caseId, body.reason, at);
    const language = session.conversation.language ?? 'en';
    await this.#emit(ctx.tenantId, session.conversationId, 'handoff.required', {
      ...(sourceTurnId ? { sourceTurnId } : {}),
      handoff,
      guestMessage: opts.message ?? guestLine('handoff_requested', language).text,
    });
    return handoff;
  }

  async #settleDegradedHandoff(ctx: RequestContext, session: SessionRow): Promise<void> {
    const [row] = await this.#deps.db
      .select({ handoff: conversationSessions.handoff })
      .from(conversationSessions)
      .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
    const h = row?.handoff;
    // Only the degraded handoff recorded by #recordDegraded (matched by id): a real one is kept.
    if (!h || h.id !== session.handoff?.id || !isDegraded({ ...session, ...row })) return;
    await this.#deps.db
      .update(conversationSessions)
      .set({ handoff: { ...h, state: 'cancelled' } })
      .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
  }

  /** Pending-report marker; never replaces a handoff that is already requested (real or not). */
  async #recordDegraded(
    ctx: RequestContext,
    session: SessionRow,
    reason: 'provider_outage' | 'low_confidence',
    turnId: ConversationTurn['id'],
    message: string,
  ): Promise<void> {
    const [row] = await this.#deps.db
      .select({ handoff: conversationSessions.handoff })
      .from(conversationSessions)
      .where(this.#sessionWhere(ctx.tenantId, session.conversationId));
    if (row?.handoff?.state === 'requested') return;
    await this.#handoff(ctx, session, { reason }, null, turnId, { keepActive: true, message });
  }

  /** The case goes to a human (escalation with the handoff reason), if its state allows it. */
  async #escalate(
    ctx: RequestContext,
    caseId: string,
    reason: Handoff['reason'],
    at: string,
    why: { readonly code: string; readonly description: string; readonly detail: string } = {
      code: 'guest_requested_human',
      description: 'The guest asked for a person',
      detail: 'The guest asked for a person during a conversation.',
    },
  ) {
    const worker = workerContext(ctx);
    try {
      const s = await this.#deps.cases.snapshot(worker, caseId);
      if (s.case.state === 'needs_human' || ['resolved', 'cancelled'].includes(s.case.state))
        return;
      await this.#deps.cases.execute(
        worker,
        caseId,
        {
          type: 'transition',
          to: 'needs_human',
          reason: why.code,
          nextEvent: {
            kind: 'human_action',
            description: why.description,
            dueAt: new Date(Date.parse(at) + 15 * 60_000).toISOString(),
            followupId: null,
          },
          waitingOn: null,
          escalation: {
            reason,
            detail: why.detail,
            raisedBy: actorRefOf(ctx.actor),
            raisedAt: at,
            routeToTeam: s.case.owner.team,
            evidenceIds: [],
          },
          cancellation: null,
        },
        { ifMatch: s.case.version },
      );
    } catch (error) {
      // The handoff itself is recorded; a refused transition is logged, never hidden as success.
      this.#deps.onError?.('handoff escalation refused', {
        caseId,
        error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
      });
    }
  }

  async end(
    ctx: RequestContext,
    conversationId: string,
    body: EndConversationRequest,
  ): Promise<Conversation> {
    return this.#locked(ctx.tenantId, conversationId, async () => {
      const session = await this.#session(ctx, conversationId);
      if (session.status === 'ended') return session.conversation;
      const at = this.#deps.now();
      const conversation: Conversation = {
        ...session.conversation,
        status: 'ended',
        endedAt: at,
        endReason: body.reason,
      };
      await this.#deps.db
        .update(conversationSessions)
        .set({ status: 'ended', conversation, updatedAt: at })
        .where(this.#sessionWhere(ctx.tenantId, conversationId));
      await this.#deps.db
        .update(evidenceConversations)
        .set({ status: 'ended' })
        .where(
          and(
            eq(evidenceConversations.tenantId, ctx.tenantId),
            eq(evidenceConversations.id, conversationId),
          ),
        );
      // Ending a call never resolves a case.
      await this.#emit(ctx.tenantId, conversationId, 'conversation.ended', { reason: body.reason });
      return conversation;
    });
  }

  // ------------------------------------------------------------------------------------------
  // Internals
  // ------------------------------------------------------------------------------------------

  #key(tenantId: string, conversationId: string) {
    return `${tenantId}/${conversationId}`;
  }

  #sessionWhere(tenantId: string, conversationId: string) {
    return and(
      eq(conversationSessions.tenantId, tenantId),
      eq(conversationSessions.conversationId, conversationId),
    );
  }

  async #locked<T>(tenantId: string, conversationId: string, fn: () => Promise<T>): Promise<T> {
    const key = this.#key(tenantId, conversationId);
    const previous = this.#locks.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.#locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.#locks.get(key) === tail) this.#locks.delete(key);
    }
  }

  async #cases<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof OperationsError && (e.code === 'not_found' || e.code === 'forbidden'))
        throw new ProblemError('not_found', 404, 'Case not found');
      throw e;
    }
  }

  async #visibleCaseIds(ctx: RequestContext, caseIds: readonly string[]): Promise<Set<string>> {
    if (caseIds.length === 0) return new Set();
    const scoped = hasScopes(ctx, ['cases:read'])
      ? ctx
      : { ...ctx, scopes: [...ctx.scopes, 'cases:read' as const] };
    return this.#deps.cases.visibleCaseIds(scoped, caseIds);
  }

  /** The session if ctx may use it; anything else is "not found" (never a scope leak). */
  async #session(ctx: RequestContext, conversationId: string): Promise<SessionRow> {
    const [row] = await this.#deps.db
      .select()
      .from(conversationSessions)
      .where(this.#sessionWhere(ctx.tenantId, conversationId))
      .limit(1);
    if (!row) throw notFound();
    const a = ctx.actor;
    const allowed =
      a.kind === 'guest'
        ? row.reservationId !== null && row.reservationId === a.reservationId
        : a.kind === 'staff'
          ? hasScopes(ctx, ['conversations:read'])
          : a.kind === 'service'
            ? row.startedByKey === keyOf(ctx)
            : a.kind === 'agent' || a.kind === 'system';
    if (!allowed) throw notFound();
    if (
      a.kind === 'staff' &&
      !isElevatedStaff(ctx) &&
      row.startedByKey !== keyOf(ctx) &&
      row.conversation.caseIds.length > 0 &&
      (await this.#visibleCaseIds(ctx, row.conversation.caseIds)).size === 0
    ) {
      throw notFound();
    }
    return row;
  }

  async #receipt(tenantId: string, conversationId: string, turnId: string, revision: number) {
    const [row] = await this.#deps.db
      .select()
      .from(conversationTurnReceipts)
      .where(
        and(
          eq(conversationTurnReceipts.tenantId, tenantId),
          eq(conversationTurnReceipts.conversationId, conversationId),
          eq(conversationTurnReceipts.turnId, turnId),
          eq(conversationTurnReceipts.revision, revision),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async #turns(
    tenantId: string,
    conversationIds: readonly string[],
    includeRevisions: boolean,
  ): Promise<ConversationTurn[]> {
    const rows = await this.#deps.db
      .select({ turn: conversationTurnReceipts.turn })
      .from(conversationTurnReceipts)
      .where(
        and(
          eq(conversationTurnReceipts.tenantId, tenantId),
          inArray(conversationTurnReceipts.conversationId, [...conversationIds]),
        ),
      )
      .orderBy(asc(conversationTurnReceipts.acceptedAt), asc(conversationTurnReceipts.revision));
    const turns = rows.map((r) => r.turn);
    return includeRevisions ? turns : turns.filter((t) => t.supersededByRevision === null);
  }

  async #setPending(tenantId: string, conversationId: string, pending: PendingProposal | null) {
    await this.#deps.db
      .update(conversationSessions)
      .set({ pending, updatedAt: this.#deps.now() })
      .where(this.#sessionWhere(tenantId, conversationId));
  }

  /** A case id the guest's reservation owns (hint or signal), else null. */
  async #aboutCase(
    worker: RequestContext,
    reservationId: string | null,
    caseId: string | null,
  ): Promise<string | null> {
    if (!caseId || !reservationId) return null;
    const c = await this.#readCase(worker, caseId);
    return c?.scope.reservationIds.includes(reservationId as never) ? caseId : null;
  }

  async #readCase(worker: RequestContext, caseId: string): Promise<Case | null> {
    try {
      return (await this.#deps.cases.snapshot(worker, caseId)).case;
    } catch (e) {
      if (e instanceof OperationsError && (e.code === 'not_found' || e.code === 'forbidden'))
        return null;
      throw e;
    }
  }

  async #lastSeq(tenantId: string, conversationId: string): Promise<number> {
    const [row] = await this.#deps.db
      .select({ seq: sql<number>`coalesce(max(${conversationEvents.seq}), 0)` })
      .from(conversationEvents)
      .where(
        and(
          eq(conversationEvents.tenantId, tenantId),
          eq(conversationEvents.conversationId, conversationId),
        ),
      );
    return Number(row?.seq ?? 0);
  }

  /** What Station said back, on the record (speaker assistant, never a model's free text). */
  async #recordAssistant(
    ctx: RequestContext,
    session: SessionRow,
    line: { text: string; language: string },
  ) {
    const at = this.#deps.now();
    const id = this.#deps.ids('trn') as ConversationTurn['id'];
    const turn: ConversationTurn = {
      id,
      conversationId: session.conversationId as ConversationId,
      revision: 1,
      speaker: 'assistant',
      speakerRef: { kind: 'system', id: 'conversations', displayName: 'Station' },
      text: { original: line.text, language: line.language, translation: null },
      final: true,
      signal: null,
      about: { caseId: null, problemId: null },
      observedAt: at,
      acceptedAt: at,
      audio: null,
      asr: null,
      supersedesRevision: null,
      supersededByRevision: null,
      attachmentIds: [],
    };
    await this.#deps.db.transaction(async (tx) => {
      await tx.insert(evidenceTurns).values({
        tenantId: ctx.tenantId,
        sourceLineage: lineage(`${session.conversationId}/${id}/1`),
        id,
        revision: 1,
        conversationId: session.conversationId,
        ordinal: session.conversation.turnCount + 1,
        speaker: 'assistant',
        speakerName: 'Station',
        isAutomation: true,
        textOriginal: line.text,
        language: line.language,
        translation: null,
        final: true,
        observedAt: new Date(at),
        acceptedAt: new Date(at),
      });
      await tx.insert(conversationTurnReceipts).values({
        tenantId: ctx.tenantId,
        conversationId: session.conversationId,
        turnId: id,
        revision: 1,
        bodyHash: sha256(canonical(turn)),
        turn,
        ack: null,
        processing: 'done',
        acceptedAt: at,
      });
    });
  }

  /** Appends a guest-safe frame (seq = next cursor) and publishes it after the commit. */
  async #emit<T extends ConversationStreamEvent['type']>(
    tenantId: string,
    conversationId: string,
    type: T,
    data: Extract<ConversationStreamEvent, { type: T }>['data'],
  ): Promise<ConversationStreamEvent> {
    const occurredAt = this.#deps.now();
    for (let attempt = 0; ; attempt++) {
      const seq = (await this.#lastSeq(tenantId, conversationId)) + 1;
      const frame = ConversationStreamEventSchema.parse({
        ...eventEnvelope(String(seq), type),
        occurredAt,
        data,
      });
      try {
        await this.#deps.db.insert(conversationEvents).values({
          tenantId,
          conversationId,
          seq,
          type,
          frame,
          occurredAt,
        });
      } catch (error) {
        // A concurrent writer took this seq (another process): take the next one.
        if (attempt < 5) continue;
        throw error;
      }
      for (const listener of this.#listeners.get(this.#key(tenantId, conversationId)) ?? []) {
        try {
          listener(frame);
        } catch {
          // One broken stream must not stop the others.
        }
      }
      return frame;
    }
  }
}

const lineage = (recordId: string) => ({
  sourceSystem: 'station' as const,
  sourceFile: null,
  sourceRecordId: recordId,
  sourcePath: null,
  snapshotAt: null,
  importBatchId: null,
  contentSha256: sha256(recordId),
});

/** Who may use a conversation besides its scope: the credential that opened it. */
const keyOf = (ctx: RequestContext): string => {
  const a = ctx.actor;
  switch (a.kind) {
    case 'guest':
      return `guest:${a.reservationId}`;
    case 'staff':
      return `staff:${a.staffId}`;
    case 'service':
      return `service:${a.serviceId}`;
    default:
      return `${a.kind}`;
  }
};

const speakerRefOf = (ctx: RequestContext, speaker: SubmitTurnRequest['speaker']): ActorRef =>
  speaker === 'assistant'
    ? { kind: 'system', id: 'voice', displayName: 'Station voice' }
    : actorRefOf(ctx.actor);
