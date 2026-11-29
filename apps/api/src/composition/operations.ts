import { createHash } from 'node:crypto';
import type {
  AgentRun,
  AgentRunSummary,
  ConversationId,
  ConversationTurn,
  RequestContext,
  TenantId,
} from '@arbio-station/contracts';
import { OperationsError, type OperationsEvent } from '@arbio-station/tickets';
import type { Response } from 'express';
import {
  type ActionProposalPort,
  type CaseReadPort,
  type ContextPort,
  createFakeContextPort,
  createFakeHistoryPort,
  createIntelligenceService,
  type HistoryPort,
  type IdGen,
  type IntelligenceService,
} from '../agent/index.js';
import type { AppDeps } from '../app.js';
import { CaseService, type CaseServiceCommand, type CaseServiceOptions } from '../cases/index.js';
import { createLlmGateway, createLlmGatewayFromEnv, type LlmGateway } from '../llm/index.js';
import { type CaseEventHub, createCaseEventHub } from './case-events.js';
import { policyScopesFor, requestContextOf } from './context.js';
import { createRunFrameLog, type RunFrameLog } from './run-frames.js';

/**
 * Single-tenant deployment: W1's tenant decision is `ten_` + the 32 hex digits of the data
 * pack's organisationId (data/import/ids.ts tenantIdFromOrganisationId).
 * TODO(W1): resolve the tenant from the credential / tenants table once W1 is integrated.
 */
export const DEFAULT_TENANT_ID: TenantId = 'ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f';

/** Overrides for the /v1 operations composition (tests, later the real W1/W3b ports). */
export interface OperationsOptions {
  readonly tenantId?: TenantId;
  /** Default: from the process environment; in NODE_ENV=test always "no LLM" (never a paid call). */
  readonly gateway?: LlmGateway;
  readonly ids?: IdGen;
  readonly eventId?: () => string;
  readonly tool?: CaseServiceOptions['tool'];
  /** TODO(W1): the real context/history services. Default: W2's empty in-memory fakes. */
  readonly context?: ContextPort;
  readonly history?: HistoryPort;
  /** TODO(W3b): tools.proposeAction. Default: none (the run records nothing as proposed). */
  readonly actions?: ActionProposalPort;
}

/** The case copilot transcript (staff_copilot conversation per staff member and case). */
export interface CopilotTranscripts {
  conversationIdOf(tenantId: TenantId, staffId: string, caseId: string): ConversationId;
  turns(conversationId: ConversationId): ConversationTurn[];
  add(turn: ConversationTurn): void;
  /** Replays of an accepted clientMessageId (key: conversationId + turnId). */
  readonly accepted: Map<string, { runId: string; cursor: string }>;
}

export interface OperationsServices {
  readonly tenantId: TenantId;
  readonly cases: CaseService;
  readonly events: CaseEventHub;
  readonly intelligence: IntelligenceService;
  readonly runs: RunFrameLog;
  readonly copilot: CopilotTranscripts;
  now(): string;
  /** RequestContext of an admitted /v1 request (see composition/context.ts). */
  context(res: Response): Promise<RequestContext>;
}

/**
 * Publishes committed events to the hub: onEvents (inside the transaction) collects them per
 * call, and they go out only after execute() returned, i.e. after the commit.
 */
const publishingCases = (options: CaseServiceOptions, hub: CaseEventHub): CaseService => {
  const pending = new WeakMap<RequestContext, OperationsEvent[]>();
  const cases = new CaseService({
    ...options,
    onEvents: async (tx, ctx, records) => {
      pending.set(ctx, [...(pending.get(ctx) ?? []), ...records]);
      await options.onEvents?.(tx, ctx, records);
    },
  });
  type Execute = (
    ctx: RequestContext,
    caseId: string,
    command: CaseServiceCommand,
    options: { readonly ifMatch: number },
  ) => ReturnType<CaseService['execute']>;
  const execute: Execute = cases.execute.bind(cases);
  const publishing: Execute = async (ctx, caseId, command, options) => {
    // A fresh context object per call keys the events collected by onEvents.
    const call = { ...ctx };
    try {
      const result = await execute(call, caseId, command, options);
      hub.publish(
        call.tenantId,
        caseId,
        (pending.get(call) ?? []).map((r) => r.event),
      );
      return result;
    } finally {
      pending.delete(call);
    }
  };
  cases.execute = publishing as CaseService['execute'];
  return cases;
};

const createTranscripts = (runs: RunFrameLog): CopilotTranscripts => {
  const conversations = new Map<string, ConversationTurn[]>();
  const add = (turn: ConversationTurn) => {
    const list = conversations.get(turn.conversationId) ?? [];
    if (!list.some((t) => t.id === turn.id)) list.push(turn);
    conversations.set(turn.conversationId, list);
  };
  runs.subscribe(({ frame }) => {
    if (frame.type === 'copilot.message') add(frame.data.turn);
  });
  return {
    conversationIdOf: (tenantId, staffId, caseId) =>
      `cnv_${createHash('sha256').update(`${tenantId}:${staffId}:${caseId}`).digest('hex').slice(0, 32)}` as ConversationId,
    turns: (id) => [...(conversations.get(id) ?? [])],
    add,
    accepted: new Map(),
  };
};

const build = (deps: AppDeps): OperationsServices => {
  const o = deps.operations ?? {};
  const tenantId = o.tenantId ?? DEFAULT_TENANT_ID;
  const now = () => deps.clock.now().toISOString();
  const events = createCaseEventHub();
  const cases = publishingCases(
    {
      db: deps.db,
      now,
      ...(o.eventId ? { eventId: o.eventId } : {}),
      ...(o.tool ? { tool: o.tool } : {}),
    },
    events,
  );
  // The planner reads cases through W3a's service (same tenant/team checks as the routes).
  const casePort: CaseReadPort = {
    async loadCase(ctx, ref) {
      try {
        const caseId =
          'caseId' in ref ? ref.caseId : (await cases.problem(ctx, ref.problemId)).caseId;
        const s = await cases.snapshot(ctx, caseId);
        return {
          case: s.case,
          problems: s.problems,
          actions: s.actions,
          incident: null,
          recentTurns: [],
        };
      } catch (error) {
        if (error instanceof OperationsError && ['not_found', 'forbidden'].includes(error.code))
          return null;
        throw error;
      }
    },
  };
  const runs = createRunFrameLog();
  const gateway =
    o.gateway ??
    (deps.env.nodeEnv === 'test'
      ? createLlmGateway({ primary: null, unavailableReason: 'no LLM in tests' })
      : createLlmGatewayFromEnv(process.env));
  const intelligence = createIntelligenceService({
    cases: casePort,
    // TODO(W1): replace W2's empty fakes with the context/history services.
    context: o.context ?? createFakeContextPort({}),
    history: o.history ?? createFakeHistoryPort({}),
    gateway,
    store: runs.store,
    now: () => deps.clock.now(),
    ...(o.ids ? { ids: o.ids } : {}),
    ...(o.actions ? { actions: o.actions } : {}),
  });
  const scopes = deps.authorization?.scopesFor ?? policyScopesFor;
  return {
    tenantId,
    cases,
    events,
    intelligence,
    runs,
    copilot: createTranscripts(runs),
    now,
    context: (res) => requestContextOf(res, tenantId, scopes),
  };
};

/** AgentRun → the contract's compact AgentRunSummary. */
export const runSummaryOf = (run: AgentRun): AgentRunSummary => ({
  runId: run.id,
  purpose: run.purpose,
  status: run.status,
  plannerId: run.plannerId,
  degraded: run.degraded,
  summary: run.outcome.summary,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
});

const built = new WeakMap<AppDeps, OperationsServices>();

/** The operations services of one app (built once per AppDeps, shared by every module router). */
export const operationsOf = (deps: AppDeps): OperationsServices => {
  let services = built.get(deps);
  if (!services) {
    services = build(deps);
    built.set(deps, services);
  }
  return services;
};
