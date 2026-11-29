import { ticketNumbers } from '../product/numbers.js';
import {
  ActionTypeSchema,
  autonomySuggestionPlain,
  ruleSuggestionPlain,
  type CommandInput,
  type LearningCommandInput,
  type Result,
  type StaffActor,
  TeamIdSchema,
} from '@arbio-station/tickets';
import { Hono } from 'hono';
import { z } from 'zod';
import { type AppContext, type AppEnv, staffActorOf } from '../context.js';
import {
  getBuildingView,
  getTicketTreeRow,
  listApprovalsWaiting,
  listBuildingViews,
  listTeamQueue,
  listTicketChildren,
  type TicketTreeRow,
} from '../db/read-models.js';
import { ApiError } from '../errors.js';
import { apiErrorOf, assertAllowed } from './errors.js';
import type { StationHolder } from './holder.js';
import { DecisionRequestSchema, type IntakeResult } from './station.js';

const IdSchema = z.string().min(1).max(200);
const ReasonSchema = z.string().trim().min(1).max(1000);

/** The result value, or the DomainError as a typed API error. */
export const unwrap = <T>(r: Result<T, Parameters<typeof apiErrorOf>[0]>): T => {
  if (!r.ok) throw apiErrorOf(r.error);
  return r.value;
};

/** The exact signed body (set by the webhook signature middleware), as JSON. */
const signedJson = (c: AppContext): unknown => {
  const raw = c.get('rawBody');
  if (typeof raw !== 'string') throw new ApiError(400, 'BAD_REQUEST', 'Signed body missing');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

/** JSON body, or {} when the request has none (commands without fields). */
const jsonBody = async (c: AppContext): Promise<unknown> => {
  const text = await c.req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Body is not valid JSON');
  }
};

/** The intake answer plus the ticket's human number (#1042), which the guest is told. */
const intakeResponse = async (c: AppContext, holder: StationHolder, r: IntakeResult) => {
  const ticketNumber = r.ticketId ? (ticketNumbers(await holder.current().tickets()).get(r.ticketId) ?? null) : null;
  return c.json({ ...r, ticketNumber }, r.duplicate ? 200 : 202);
};

/**
 * POST /intake/guest-case | /intake/intent | /intake/external-event. Mounted behind the HMAC
 * webhook guard: only the exact signed body is read. Idempotent per extractionId / intentId /
 * eventId (a repeat answers 200 with duplicate: true).
 */
export const intakeRoutes = (holder: StationHolder): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();
  routes.post('/intent', async (c) =>
    intakeResponse(c, holder, unwrap(await holder.current().intakeIntent(signedJson(c)))),
  );
  routes.post('/external-event', async (c) =>
    intakeResponse(c, holder, unwrap(await holder.current().intakeExternalEvent(signedJson(c)))),
  );
  return routes;
};

const childSummary = (r: TicketTreeRow) => ({
  ticketId: r.ticketId,
  kind: r.kind,
  title: r.title,
  status: r.status,
  priority: r.priority,
  owningTeam: r.owningTeam,
  assignee: r.assignee,
  dueAt: r.dueAt,
  nextActor: r.nextActor,
});

const HandoverBodySchema = z.strictObject({
  toTeam: TeamIdSchema,
  toAssignee: IdSchema.optional(),
  reason: ReasonSchema,
});
const ReasonBodySchema = z.strictObject({ reason: ReasonSchema });
const EmptyBodySchema = z.strictObject({});
const DecisionsBodySchema = z.union([
  DecisionRequestSchema,
  z.strictObject({ decisions: z.array(DecisionRequestSchema).min(1).max(50) }),
]);

/**
 * Staff routes (mounted behind requireStaff: 2FA-verified sessions only).
 * - GET /inbox                     decision cards for my team and role, most urgent first
 * - POST /decisions                one decision, or { decisions: [...] } for several cards
 * - GET /queue                     my team's queue (read table)
 * - GET /tickets/:id               ticket (incident, case or subticket) with children, nextActor
 * - POST /tickets/:id/claim | release | handover | accept | decline | escalate
 * - GET /buildings, GET /buildings/:id
 */
export const staffRoutes = (holder: StationHolder): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();

  routes.get('/inbox', async (c) => {
    const cards = await holder.current().inbox(staffActorOf(c));
    return c.json({ cards });
  });

  routes.post('/decisions', async (c) => {
    const body = DecisionsBodySchema.parse(await jsonBody(c));
    const requests = 'decisions' in body ? body.decisions : [body];
    const results = await holder.current().decide(staffActorOf(c), requests);
    const status = results.every((r) => r.ok) ? 200 : results.some((r) => r.ok) ? 207 : 422;
    return c.json({ results }, status);
  });

  routes.get('/queue', async (c) => {
    const actor = staffActorOf(c);
    return c.json({ team: actor.team, entries: await listTeamQueue(holder.db(), actor.team) });
  });

  // "Waiting for approval" (read table): cards my team approves; a lead sees every team's.
  routes.get('/approvals', async (c) => {
    const actor = staffActorOf(c);
    const cards = await listApprovalsWaiting(
      holder.db(),
      actor.roles.includes('lead') ? {} : { teams: [actor.team] },
    );
    return c.json({ cards });
  });

  // Learning: stats and suggestions for leads; only a lead approves rules or promotes autonomy.
  const requireLead = (c: AppContext): StaffActor => {
    const actor = staffActorOf(c);
    if (!actor.roles.includes('lead')) throw new ApiError(403, 'FORBIDDEN', 'Requires role: lead');
    return actor;
  };
  const learning = async (c: AppContext, command: LearningCommandInput) => {
    const r = unwrap(await holder.current().learningCommand(command));
    const denied = r.events.find((e) => e.type === 'LearningPolicyEvaluated' && !e.payload.allowed);
    if (denied && denied.type === 'LearningPolicyEvaluated') {
      throw new ApiError(403, 'POLICY_DENIED', `${denied.payload.rule}: ${denied.payload.reason}`);
    }
    return c.json({ events: r.events.map((e) => e.type) });
  };
  routes.get('/learning', async (c) => {
    requireLead(c);
    const state = await holder.current().learningState();
    return c.json({
      version: state.version,
      stats: state.stats,
      suggestions: state.suggestions.map((s) => ({ ...s, plain: ruleSuggestionPlain(s) })),
      autonomySuggestions: state.autonomySuggestions.map((a) => ({
        ...a,
        plain: autonomySuggestionPlain(a),
      })),
      policyVersions: state.policyVersions,
      promoted: state.promoted,
    });
  });
  routes.post('/learning/rules/:id/approve', async (c) => {
    const actor = requireLead(c);
    const body = z.strictObject({ reason: ReasonSchema.optional() }).parse(await jsonBody(c));
    return learning(c, {
      type: 'ApproveRuleSuggestion',
      actor,
      suggestionId: IdSchema.parse(c.req.param('id')),
      ...(body.reason ? { reason: body.reason } : {}),
    });
  });
  routes.post('/learning/rules/:id/reject', async (c) => {
    const actor = requireLead(c);
    const body = ReasonBodySchema.parse(await jsonBody(c));
    return learning(c, {
      type: 'RejectRuleSuggestion',
      actor,
      suggestionId: IdSchema.parse(c.req.param('id')),
      reason: body.reason,
    });
  });
  routes.post('/learning/autonomy/:id/dismiss', async (c) => {
    const actor = requireLead(c);
    const body = ReasonBodySchema.parse(await jsonBody(c));
    return learning(c, {
      type: 'DismissAutonomySuggestion',
      actor,
      suggestionId: IdSchema.parse(c.req.param('id')),
      reason: body.reason,
    });
  });
  routes.post('/learning/promote', async (c) => {
    const actor = requireLead(c);
    const body = z
      .strictObject({ actionType: ActionTypeSchema, reason: ReasonSchema })
      .parse(await jsonBody(c));
    return learning(c, { type: 'PromoteActionType', actor, ...body });
  });

  routes.get('/tickets/:id', async (c) => {
    const id = IdSchema.parse(c.req.param('id'));
    const row = await getTicketTreeRow(holder.db(), id);
    if (!row) throw new ApiError(404, 'NOT_FOUND', `No ticket ${id}`);
    const children = await listTicketChildren(holder.db(), id);
    return c.json({
      ticketId: row.ticketId,
      kind: row.kind,
      parentId: row.parentId,
      nextActor: row.nextActor,
      ticket: row.snapshot,
      children: children.map(childSummary),
    });
  });

  /** One ticket command: body schema → command; policy denials answer 403 POLICY_DENIED. */
  const command =
    <S extends z.ZodType>(
      schema: S,
      build: (args: {
        readonly ticketId: string;
        readonly caseId: string;
        readonly actor: StaffActor;
        readonly body: z.infer<S>;
        /** A validated route parameter (e.g. actionId). */
        readonly param: (name: string) => string;
      }) => CommandInput,
    ) =>
    async (c: AppContext) => {
      const ticketId = IdSchema.parse(c.req.param('id'));
      const body = schema.parse(await jsonBody(c));
      const actor = staffActorOf(c);
      const events = unwrap(
        await holder
          .current()
          .ticketCommand(ticketId, (caseId) =>
            build({ ticketId, caseId, actor, body, param: (n) => IdSchema.parse(c.req.param(n)) }),
          ),
      );
      assertAllowed(events);
      const row = await getTicketTreeRow(holder.db(), ticketId);
      return c.json({
        ticketId,
        nextActor: row?.nextActor ?? null,
        events: events.map((e) => e.type),
      });
    };

  routes.post(
    '/tickets/:id/claim',
    command(EmptyBodySchema, ({ ticketId, caseId, actor }) => ({
      type: 'ClaimTicket',
      caseId,
      actor,
      ticketId,
    })),
  );
  routes.post(
    '/tickets/:id/release',
    command(ReasonBodySchema, ({ ticketId, caseId, actor, body }) => ({
      type: 'ReleaseTicket',
      caseId,
      actor,
      ticketId,
      reason: body.reason,
    })),
  );
  routes.post(
    '/tickets/:id/handover',
    command(HandoverBodySchema, ({ ticketId, caseId, actor, body }) => ({
      type: 'HandOverTicket',
      caseId,
      actor,
      ticketId,
      toTeam: body.toTeam,
      ...(body.toAssignee ? { toAssignee: body.toAssignee } : {}),
      reason: body.reason,
    })),
  );
  routes.post(
    '/tickets/:id/accept',
    command(EmptyBodySchema, ({ ticketId, caseId, actor }) => ({
      type: 'AcceptHandover',
      caseId,
      actor,
      ticketId,
    })),
  );
  routes.post(
    '/tickets/:id/decline',
    command(ReasonBodySchema, ({ ticketId, caseId, actor, body }) => ({
      type: 'DeclineHandover',
      caseId,
      actor,
      ticketId,
      reason: body.reason,
    })),
  );
  // A person executes an approved human_only action (one_tap ones run once approved).
  routes.post(
    '/tickets/:id/actions/:actionId/execute',
    command(
      z.strictObject({ result: z.string().trim().min(1).max(1000).optional() }),
      ({ caseId, actor, body, param }) => ({
        type: 'ExecuteAction',
        caseId,
        actor,
        actionId: param('actionId'),
        ...(body.result ? { result: body.result } : {}),
      }),
    ),
  );
  routes.post('/tickets/:id/escalate', async (c) => {
    const id = IdSchema.parse(c.req.param('id'));
    EmptyBodySchema.parse(await jsonBody(c));
    const link = unwrap(await holder.current().escalateToIncident(id, staffActorOf(c)));
    return c.json(link);
  });

  routes.get('/buildings', async (c) =>
    c.json({ buildings: await listBuildingViews(holder.db()) }),
  );
  routes.get('/buildings/:id', async (c) => {
    const id = IdSchema.parse(c.req.param('id'));
    const view = await getBuildingView(holder.db(), id);
    if (!view) throw new ApiError(404, 'NOT_FOUND', `No building ${id}`);
    return c.json(view);
  });

  return routes;
};
