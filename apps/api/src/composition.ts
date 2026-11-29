import {
  type ActionId,
  type Case,
  type CaseId,
  CaseSchema,
  GuestIdSchema,
  hasScopes,
  LanguageTagSchema,
  type ProblemCategory,
  ProblemSchema,
  type Property,
  PropertySchema,
  type RequestContext,
  type Reservation,
  ReservationSchema,
  type Scope,
  TOOL_CATALOGUE,
  type ToolDef,
  type Unit,
  UnitSchema,
} from '@arbio-station/contracts';
import { OperationsError, type OperationsSnapshot } from '@arbio-station/tickets';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  type ActionProposalPort,
  type CaseReadPort,
  type ContextPort,
  type ContextSnapshot,
  createIntelligenceService,
  type HistoryPort,
  type IdGen,
  type IntelligenceService,
  type InterpretedProblem,
  looksLikeInjection,
  type RunStore,
  randomIds,
  type StayRecord,
  sanitizeText,
  type TurnInterpretation,
} from './agent/index.js';
import { CaseService, type CaseServiceOptions } from './cases/index.js';
import { caseProblems } from './cases/schema.js';
import {
  type CaseAnchorResolver,
  type CaseAuthorizer,
  type ContextService,
  createContextService,
} from './context/index.js';
import { type CorrelationResult, CorrelationService } from './correlation/index.js';
import type { AccessSecretCipher } from './db/access-secrets.js';
import type { Db } from './db/client.js';
import { properties, reservations, units } from './db/evidence-schema.js';
import { createHistoryService, type HistoryService } from './history/index.js';
import type { LlmGateway } from './llm/index.js';
import { scopesFor } from './policy/index.js';
import { actionProposalPort, ToolService, toolInputValidator, toolOf } from './tools/index.js';

/**
 * Composition root of the case core: the real W1 evidence services (context + history) and the
 * W3a operations services (cases, correlation, policy) behind W2's intelligence ports. One place
 * decides who reads what as whom:
 * - every intelligence read is model-bound, so W1 is queried as the agent principal (ai_eligible
 *   sources only, never `restricted`), whoever triggered the run;
 * - the agent proposes; the policy engine (CaseService authorize_action, run as the job runner)
 *   decides auto / needs_approval / forbidden. Nothing here executes an action.
 */

const MINUTE = 60_000;

/** Is the error a "not visible to you" answer of the cases module (→ null, never a leak)? */
const hidden = (e: unknown) =>
  e instanceof OperationsError && (e.code === 'not_found' || e.code === 'forbidden');

const readSnapshot = async (
  cases: CaseService,
  ctx: RequestContext,
  caseId: string,
): Promise<OperationsSnapshot | null> => {
  try {
    return await cases.snapshot(ctx, caseId);
  } catch (e) {
    if (hidden(e)) return null;
    throw e;
  }
};

/** The job-runner principal of the caller's tenant (intake, correlation, policy decisions). */
export const workerContext = (ctx: Pick<RequestContext, 'tenantId' | 'correlationId'>) => {
  const actor = { kind: 'system', component: 'job_runner' } as const;
  return {
    tenantId: ctx.tenantId,
    actor,
    scopes: scopesFor(actor),
    correlationId: ctx.correlationId,
  } satisfies RequestContext;
};

const VIEW_AGENT = {
  kind: 'agent',
  agentId: 'station',
  plannerId: 'context',
  runId: 'run_modelview0',
} as const;
const AGENT_SCOPES: readonly Scope[] = scopesFor(VIEW_AGENT);

/**
 * The model-bound read view of a non-guest caller: the agent audience (ai_eligible only, never
 * `restricted`), with no scope the caller did not have. Callers gate case access with their own
 * ctx first; the view only narrows what W1 returns.
 */
const modelView = (ctx: RequestContext): RequestContext =>
  ctx.actor.kind === 'guest' || ctx.actor.kind === 'agent'
    ? ctx
    : { ...ctx, actor: VIEW_AGENT, scopes: ctx.scopes.filter((s) => AGENT_SCOPES.includes(s)) };

// ----------------------------------------------------------------------------------------------
// Tools: the typed registry is W3b's. Until it lands, ToolDefs come from the contract catalogue
// (tier, side effect); inputs are structured objects whose reservationId the policy checks.
// ----------------------------------------------------------------------------------------------

const CatalogueInputSchema = z.looseObject({ reservationId: z.string().optional() });

export const catalogueToolDef = (toolId: string): ToolDef | undefined => {
  const entry = TOOL_CATALOGUE.find((t) => t.toolId === toolId);
  if (!entry) return undefined;
  return {
    id: entry.toolId,
    version: 1,
    title: entry.toolId,
    description: `Catalogue tool ${entry.toolId} (provisional definition until the W3b registry).`,
    capability: entry.capability,
    inputSchema: CatalogueInputSchema,
    resultSchema: z.looseObject({}),
    requiredScopes: ['actions:propose'],
    sideEffect: entry.sideEffect,
    timeoutMs: 30_000,
    retryClass: entry.sideEffect === 'non_idempotent' ? 'reconcile_then_retry' : 'safe_retry',
    automationTier: entry.defaultTier,
    idempotencyKeyOf: (_input, actionId) => actionId,
  };
};

// ----------------------------------------------------------------------------------------------
// Case port + case resolvers for W1 (tenant- and actor-aware, fail closed)
// ----------------------------------------------------------------------------------------------

export const createCaseReadPort = (db: Db, cases: CaseService): CaseReadPort => ({
  async loadCase(ctx, ref) {
    let caseId: string | null = 'caseId' in ref ? ref.caseId : null;
    if ('problemId' in ref) {
      const [row] = await db
        .select({ caseId: caseProblems.caseId })
        .from(caseProblems)
        .where(
          and(eq(caseProblems.tenantId, ctx.tenantId), eq(caseProblems.problemId, ref.problemId)),
        )
        .limit(1);
      caseId = row?.caseId ?? null;
    }
    const s = caseId ? await readSnapshot(cases, ctx, caseId) : null;
    if (!s) return null;
    // Live conversation turns are owned by the conversations module (not wired yet).
    return {
      case: s.case,
      problems: s.problems,
      actions: s.actions,
      incident: null,
      recentTurns: [],
    };
  },
});

/** W1 case resolver backed by CaseService: the records a case is about, for ctx only. */
export const caseAnchorsFrom =
  (cases: CaseService): CaseAnchorResolver =>
  async (ctx, caseId) => {
    const s = ctx.actor.kind === 'guest' ? null : await readSnapshot(cases, ctx, caseId);
    if (!s) return null;
    const c = s.case;
    return {
      text: [
        c.title,
        ...s.problems.map((p) => `${p.fingerprint.object.label ?? ''} ${p.fingerprint.symptom}`),
      ]
        .join(' ')
        .trim(),
      reservationIds: c.scope.reservationIds,
      unitIds: c.scope.unitIds,
      buildingIds: c.scope.buildingId ? [c.scope.buildingId] : [],
      propertyIds: c.scope.propertyId ? [c.scope.propertyId] : [],
    };
  };

/** W1 `getSource().linkedCaseIds` authorizer: only cases ctx may open itself. */
export const authorizedCaseIdsFrom =
  (cases: CaseService): CaseAuthorizer =>
  async (ctx, caseIds) => {
    const visible: string[] = [];
    for (const id of caseIds) {
      try {
        await (ctx.actor.kind === 'guest' ? cases.guestCase(ctx, id) : cases.snapshot(ctx, id));
        visible.push(id);
      } catch (e) {
        if (!hidden(e)) throw e;
      }
    }
    return visible;
  };

// ----------------------------------------------------------------------------------------------
// Context + history ports over W1
// ----------------------------------------------------------------------------------------------

const RESERVATION_STATUS: Readonly<Record<string, Reservation['status']>> = {
  pre_checkin: 'confirmed',
  confirmed: 'confirmed',
  during_stay: 'checked_in',
  completed: 'checked_out',
  cancelled: 'cancelled',
};

/** Stay records from the W1 tables, in contract shape. A guest only ever reads their own stay. */
export const readStay = async (
  db: Db,
  ctx: RequestContext,
  ref: { readonly reservationId: string | null; readonly unitId: string | null },
): Promise<StayRecord> => {
  const empty: StayRecord = { reservation: null, unit: null, property: null, building: null };
  const guest = ctx.actor.kind === 'guest';
  if (ctx.actor.kind === 'guest') {
    if (ref.reservationId !== ctx.actor.reservationId || !hasScopes(ctx, ['guest:stay:read']))
      return empty;
  } else if (!hasScopes(ctx, ['reservations:read'])) return empty;
  const t = ctx.tenantId;
  const [r] = ref.reservationId
    ? await db
        .select()
        .from(reservations)
        .where(and(eq(reservations.tenantId, t), eq(reservations.id, ref.reservationId)))
        .limit(1)
    : [];
  const unitId = r?.unitId ?? (guest ? null : ref.unitId);
  const [u] = unitId
    ? await db
        .select()
        .from(units)
        .where(and(eq(units.tenantId, t), eq(units.id, unitId)))
        .limit(1)
    : [];
  const nodes = u
    ? await db
        .select()
        .from(properties)
        .where(
          and(eq(properties.tenantId, t), inArray(properties.id, [u.propertyId, u.buildingId])),
        )
    : [];
  const node = (id: string | undefined): Property | null => {
    const p = nodes.find((n) => n.id === id);
    return p
      ? PropertySchema.parse({
          id: p.id,
          tenantId: t,
          layer: p.layer,
          parentId: p.parentId,
          name: p.name,
          address: null,
          timeZone: p.timeZone,
          updatedAt: null,
        })
      : null;
  };
  const unit: Unit | null = u
    ? UnitSchema.parse({
        id: u.id,
        tenantId: t,
        propertyId: u.propertyId,
        buildingId: u.buildingId,
        name: u.name.slice(0, 200),
        unitType: u.unitType.slice(0, 64),
        locationInBuilding: u.locationInBuilding?.slice(0, 200) ?? null,
        maxOccupancy: u.maxOccupancy,
        bedrooms: u.bedrooms,
        timeZone: u.timeZone,
      })
    : null;
  const reservation: Reservation | null =
    r && u
      ? ReservationSchema.parse({
          id: r.id,
          tenantId: t,
          guestId: GuestIdSchema.safeParse(r.guestId).data ?? null,
          unitId: u.id,
          propertyId: u.propertyId,
          buildingId: u.buildingId,
          status: RESERVATION_STATUS[r.lifecycleState] ?? 'confirmed',
          checkIn: { date: r.arrivalDate, time: r.checkInTime, at: r.checkInAt.toISOString() },
          checkOut: { date: r.departureDate, time: r.checkOutTime, at: r.checkOutAt.toISOString() },
          timeZone: r.timeZone,
          channel: (r.channelName || 'direct').slice(0, 64),
          bookingReference: guest ? null : (r.channelReservationId?.slice(0, 100) ?? null),
          party: { adults: r.adults, children: r.children, infants: r.infants },
          language: LanguageTagSchema.safeParse(r.language).data ?? null,
          updatedAt: r.createdAt.toISOString(),
        })
      : null;
  return { reservation, unit, property: node(u?.propertyId), building: node(u?.buildingId) };
};

export const createContextPort = (
  db: Db,
  context: ContextService,
  cases: CaseService,
): ContextPort => ({
  stay: (ctx, ref) => readStay(db, ctx, ref),
  async rankEvidence(ctx, q) {
    const view = modelView(ctx);
    if (view.actor.kind !== 'guest' && !hasScopes(view, ['evidence:read'])) return [];
    // Case-anchored ranking only for a case the caller may open with its own ctx.
    if (q.caseId && !(await readSnapshot(cases, ctx, q.caseId))) return [];
    const one = (id: string | null) => (id ? [id] : []);
    const query = {
      text: q.text || null,
      anchors: {
        reservationIds: one(q.reservationId),
        unitIds: one(q.unitId),
        propertyIds: one(q.propertyId),
      },
      ...(q.sourceTypes ? { sourceTypes: q.sourceTypes } : {}),
    };
    const page = await context.rankEvidence(
      view,
      q.caseId ? { caseId: q.caseId, query } : { query },
      { limit: q.limit },
    );
    return page.data;
  },
});

export const createHistoryPort = (history: HistoryService): HistoryPort => {
  const allowed = (ctx: RequestContext) =>
    ctx.actor.kind !== 'guest' && hasScopes(modelView(ctx), ['history:read']);
  return {
    async searchResolutions(ctx, q) {
      if (!allowed(ctx)) return [];
      const page = await history.searchResolutions(modelView(ctx), {
        q: q.text,
        ...(q.category ? { category: q.category } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.unitId ? { unitId: q.unitId } : {}),
        limit: q.limit,
      });
      return page.data;
    },
    async searchConversations(ctx, q) {
      if (!allowed(ctx)) return [];
      const page = await history.searchConversations(modelView(ctx), {
        q: q.text,
        ...(q.unitId ? { unitId: q.unitId } : {}),
        limit: q.limit,
      });
      return page.data;
    },
  };
};

// ----------------------------------------------------------------------------------------------
// Proposals → policy (A-006)
// ----------------------------------------------------------------------------------------------

export interface ProposalOutcome {
  readonly actionId: ActionId;
  readonly caseId: string;
  readonly toolId: string;
  readonly decision: 'auto' | 'needs_approval' | 'forbidden';
}

/**
 * The agent's proposal path: `propose_action` as the agent of the run (the action's proposer),
 * then `authorize_action` as the job runner, i.e. the policy engine records its verdict
 * (policy.evaluated, approval card, or rejection) on the case. Never executes.
 */
export const createActionProposalPort = (deps: {
  readonly cases: CaseService;
  readonly ids: IdGen;
  readonly now: () => string;
  readonly onDecision?: (outcome: ProposalOutcome) => void;
}): ActionProposalPort => ({
  async propose(ctx, p) {
    const agent = {
      kind: 'agent',
      agentId: 'station',
      plannerId: 'central',
      runId: p.runId,
    } as const;
    const agentCtx = {
      tenantId: ctx.tenantId,
      actor: agent,
      scopes: scopesFor(agent),
      correlationId: ctx.correlationId,
    } satisfies RequestContext;
    const policy = workerContext(ctx);
    const entry = TOOL_CATALOGUE.find((t) => t.toolId === p.intent.toolId);
    const current = await deps.cases.snapshot(policy, p.caseId);
    const now = deps.now();
    const actionId = deps.ids('act') as ActionId;
    const proposed = await deps.cases.execute(
      agentCtx,
      p.caseId,
      {
        type: 'propose_action',
        action: {
          id: actionId,
          tenantId: ctx.tenantId,
          caseId: p.caseId,
          problemId: p.problemId ?? current.case.primaryProblemId,
          toolId: p.intent.toolId,
          toolVersion: 1,
          input: p.intent.input,
          inputPreview: JSON.stringify(p.intent.input).slice(0, 1000),
          state: 'proposed',
          automationTier: entry?.defaultTier ?? 'human_only',
          policy: null,
          approvalId: null,
          proposedBy: { kind: 'agent', id: p.runId, displayName: 'Station' },
          runId: p.runId,
          rationale: p.intent.rationale,
          evidenceIds: [...p.intent.evidenceIds],
          idempotencyKey: `action:${actionId}`,
          attempts: 0,
          lastExecutionId: null,
          proof: null,
          failure: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      { ifMatch: current.case.version },
    );
    await deps.cases.execute(
      policy,
      p.caseId,
      { type: 'authorize_action', actionId },
      { ifMatch: proposed.case.version },
    );
    const decided = (await deps.cases.snapshot(policy, p.caseId)).actions.find(
      (a) => a.id === actionId,
    );
    deps.onDecision?.({
      actionId,
      caseId: p.caseId,
      toolId: p.intent.toolId,
      decision: decided?.policy?.decision ?? 'forbidden',
    });
    return { actionId };
  },
});

// ----------------------------------------------------------------------------------------------
// Turn intake: interpretation → correlation → case writes (one problem per mention)
// ----------------------------------------------------------------------------------------------

export interface IntakeOutcome {
  readonly mention: InterpretedProblem;
  readonly correlation: CorrelationResult;
  /** The case opened for a new problem (null: same problem, or a clarification is needed). */
  readonly opened: Case | null;
}

const SIGNAL_INTENT = {
  reported: 'report_problem',
  requested: 'report_problem',
  still_broken: 'still_broken',
  resolved: 'confirm_fixed',
} as const;

const priorityOf = (p: InterpretedProblem, urgency: TurnInterpretation['urgency']) =>
  p.safetyRisk || urgency === 'emergency'
    ? 'urgent'
    : urgency === 'high'
      ? 'high'
      : urgency === 'low'
        ? 'low'
        : 'medium';

export interface TurnIntakeOptions {
  readonly cases: CaseService;
  readonly correlation: CorrelationService;
  readonly now: () => string;
  /** Team that owns new guest-reported cases (tenant routing config; default guest comms). */
  readonly teamFor?: (category: ProblemCategory) => string;
  readonly agentMode?: Case['agentMode'];
}

/**
 * Correlates every problem mention of an interpreted guest turn and opens a case for each new
 * problem. State-changing claims ("wifi is back") without a named problem come back from
 * correlation as `clarify` and write nothing, so they can never touch another open case.
 */
export const createTurnIntake = (o: TurnIntakeOptions) => ({
  async intake(
    ctx: RequestContext,
    snapshot: ContextSnapshot,
    interpretation: TurnInterpretation,
  ): Promise<IntakeOutcome[]> {
    const reservationId = snapshot.subject.reservationId ?? snapshot.stay?.reservationId ?? null;
    const worker = workerContext(ctx);
    const outcomes: IntakeOutcome[] = [];
    for (const mention of interpretation.problems) {
      const correlation = await o.correlation.correlate(worker, {
        intent: SIGNAL_INTENT[mention.status],
        reservationId,
        caseId: snapshot.subject.caseId,
        problemId: snapshot.subject.caseId ? snapshot.subject.problemId : null,
        fingerprint: mention.fingerprint,
        evidenceIds: [],
      });
      let opened: Case | null = null;
      if (
        (correlation.decision === 'new_problem' || correlation.decision === 'related') &&
        correlation.caseId &&
        correlation.problemId
      ) {
        const written = await o.cases.execute(
          worker,
          correlation.caseId,
          openCommand(o, worker, snapshot, interpretation, mention, correlation),
          { ifMatch: 0 },
        );
        opened = written.case;
      }
      outcomes.push({ mention, correlation, opened });
    }
    return outcomes;
  },
});

/** The guest's own first sentence (trimmed, ≤120 chars, no trailing clutter), if the quote has one. */
export const guestTitleOf = (quote: string): string | null => {
  const first = quote.trim().split(/(?<=[.!?])\s|\n/)[0] ?? '';
  const clean = first
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(/[\s.,;:!?\-–—…]+$/u, '')
    .trim();
  if (!clean) return null;
  // Guest text is untrusted: secrets/codes masked, instruction-like text never becomes a title.
  const safe = sanitizeText(clean);
  if (safe.redacted || looksLikeInjection(clean)) return null;
  return safe.text.charAt(0).toUpperCase() + safe.text.slice(1);
};

const openCommand = (
  o: TurnIntakeOptions,
  ctx: RequestContext,
  snapshot: ContextSnapshot,
  interpretation: TurnInterpretation,
  m: InterpretedProblem,
  r: CorrelationResult,
) => {
  const now = o.now();
  const caseId = r.caseId as CaseId;
  const stay = snapshot.stay;
  const title =
    guestTitleOf(m.quote) ?? `${m.object.label ?? m.category}: ${m.symptom}`.slice(0, 200);
  const reservationId = snapshot.subject.reservationId ?? stay?.reservationId ?? null;
  const problem = ProblemSchema.parse({
    id: r.problemId,
    tenantId: ctx.tenantId,
    caseId,
    status: 'active',
    title,
    fingerprint: m.fingerprint,
    facts: {
      summary: (m.quote || title).slice(0, 2000),
      symptoms: [m.symptom],
      selfHelpTried: [],
      guestImpact: m.safetyRisk ? 'blocking' : 'major',
      vulnerableGuests: m.vulnerableGuests,
      safetyRisk: m.safetyRisk,
    },
    reservationId,
    unitId: stay?.unitId ?? null,
    propertyId: stay?.propertyId ?? null,
    incidentId: null,
    duplicateOfProblemId: null,
    verifierId: `${m.category}@1`,
    resolutionId: null,
    reportCount: 1,
    firstReportedAt: m.fingerprint.observedFrom,
    lastReportedAt: m.fingerprint.observedFrom,
    createdAt: now,
    updatedAt: now,
  });
  const c = CaseSchema.parse({
    id: caseId,
    tenantId: ctx.tenantId,
    title,
    state: 'new',
    priority: priorityOf(m, interpretation.urgency),
    category: m.category,
    primaryProblemId: problem.id,
    problemIds: [problem.id],
    incidentId: null,
    scope: {
      reservationIds: reservationId ? [reservationId] : [],
      unitIds: stay?.unitId ? [stay.unitId] : [],
      buildingId: stay?.buildingId ?? null,
      propertyId: stay?.propertyId ?? null,
    },
    owner: { team: o.teamFor?.(m.category) ?? 'guest_comm_de_at', assigneeStaffId: null },
    pendingHandover: null,
    agentMode: o.agentMode ?? 'assist',
    waitingOn: null,
    escalation: null,
    nextEvent: {
      kind: 'agent_step',
      description: 'Plan the next step for this problem',
      dueAt: new Date(Date.parse(now) + 5 * MINUTE).toISOString(),
      followupId: null,
    },
    sla: { dueAt: null, risk: 'on_track' },
    conversationIds: [],
    cancellation: null,
    resolutionId: null,
    legacyTicketId: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
  return { type: 'open' as const, case: c, problem };
};

// ----------------------------------------------------------------------------------------------
// The root
// ----------------------------------------------------------------------------------------------

export interface CompositionDeps {
  readonly db: Db;
  /**
   * The vault cipher (W1 history writes). null: no ACCESS_SECRETS_KEY configured, so the history
   * port answers nothing (the planner runs without past resolutions) instead of failing.
   */
  readonly cipher: AccessSecretCipher;
  /** Defaults to the env gateway (degraded rules mode without keys). */
  readonly gateway?: LlmGateway;
  readonly now?: () => Date;
  readonly ids?: IdGen;
  readonly cases?: Omit<CaseServiceOptions, 'db' | 'now' | 'tool'>;
  /** An existing case service to share (the /v1 one publishes committed events to SSE). */
  readonly caseService?: CaseService;
  /** Where agent runs and their frames live (the /v1 run frame log). */
  readonly runStore?: RunStore;
  /** Test/integration overrides of the W1 ports. */
  readonly context?: ContextPort;
  readonly history?: HistoryPort;
  /** Replaces the policy proposal port (tests). */
  readonly actions?: ActionProposalPort;
  readonly intake?: Pick<TurnIntakeOptions, 'teamFor' | 'agentMode'>;
  readonly onDecision?: (outcome: ProposalOutcome) => void;
}

export interface Composition {
  readonly cases: CaseService;
  readonly correlation: CorrelationService;
  readonly context: ContextService;
  /** null without a vault cipher (no ACCESS_SECRETS_KEY). */
  readonly history: HistoryService | null;
  readonly ports: {
    readonly cases: CaseReadPort;
    readonly context: ContextPort;
    readonly history: HistoryPort;
    readonly actions: ActionProposalPort;
  };
  readonly intelligence: IntelligenceService;
  readonly intake: ReturnType<typeof createTurnIntake>;
}

export const composeCaseCore = (deps: CompositionDeps): Composition => {
  const nowDate = deps.now ?? (() => new Date());
  const now = () => nowDate().toISOString();
  const ids = deps.ids ?? randomIds;
  const cases = new CaseService({ ...deps.cases, db: deps.db, now, tool: toolOf });
  const tools = new ToolService(cases, now);
  const caseAnchors = caseAnchorsFrom(cases);
  const context = createContextService({
    db: deps.db,
    now: nowDate,
    caseAnchors,
    authorizedCaseIds: authorizedCaseIdsFrom(cases),
  });
  const history = deps.cipher
    ? createHistoryService({ db: deps.db, cipher: deps.cipher, now: nowDate, caseAnchors })
    : null;
  const correlation = new CorrelationService(
    {
      problems: (ctx, reservationId) => cases.problems(ctx, reservationId),
      // Incidents are not persisted yet (W3a): no incident candidates, nothing to save.
      incidents: async () => [],
      saveIncident: async () => {
        throw new OperationsError('validation_failed', 'Incident persistence is not wired yet');
      },
    },
    now,
  );
  const realActions = actionProposalPort(tools);
  const actions: ActionProposalPort = {
    async propose(ctx, proposal) {
      const result = await realActions.propose(ctx, proposal);
      if (deps.onDecision) {
        const { action } = await tools.find(workerContext(ctx), result.actionId);
        deps.onDecision({
          actionId: action.id,
          caseId: action.caseId,
          toolId: action.toolId,
          decision:
            action.state === 'authorized'
              ? 'auto'
              : action.state === 'awaiting_approval'
                ? 'needs_approval'
                : 'forbidden',
        });
      }
      return result;
    },
  };
  const ports = {
    cases: createCaseReadPort(deps.db, cases),
    context: createContextPort(deps.db, context, cases),
    history: history
      ? createHistoryPort(history)
      : { searchResolutions: async () => [], searchConversations: async () => [] },
    actions,
  };
  const intelligence = createIntelligenceService({
    ...ports,
    validator: toolInputValidator,
    ...(deps.gateway ? { gateway: deps.gateway } : {}),
    ...(deps.runStore ? { store: deps.runStore } : {}),
    ids,
    now: nowDate,
  });
  const intake = createTurnIntake({ cases, correlation, now, ...deps.intake });
  return { cases, correlation, context, history, ports, intelligence, intake };
};
