import { createHash } from 'node:crypto';
import type {
  AgentRun,
  AgentRunSummary,
  ConversationId,
  ConversationTurn,
  RequestContext,
  TenantId,
} from '@arbio-station/contracts';
import type { OperationsEvent } from '@arbio-station/tickets';
import type { Response } from 'express';
import type {
  ActionProposalPort,
  ContextPort,
  HistoryPort,
  IdGen,
  IntelligenceService,
} from '../agent/index.js';
import { randomIds } from '../agent/index.js';
import type { AppDeps } from '../app.js';
import { CaseService, type CaseServiceCommand, type CaseServiceOptions } from '../cases/index.js';
import { catalogueToolDef, composeCaseCore } from '../composition.js';
import { ConversationService } from '../conversations/index.js';
import { createSecretScrubber } from '../data/import/runtime-secrets.js';
import { type AccessSecretCipher, accessSecretCipherFromEnv } from '../db/access-secrets.js';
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
  /** Overrides of the W1 ports. Default: the real context/history services (composition.ts). */
  readonly context?: ContextPort;
  readonly history?: HistoryPort;
  /**
   * The proposal path. Default: the composition root's policy port (propose_action as the run's
   * agent, then authorize_action by the policy engine; nothing executes).
   * TODO(W3b): tools.proposeAction.
   */
  readonly actions?: ActionProposalPort;
  /** Vault cipher. Default: ACCESS_SECRETS_KEY from the environment, else none (no history). */
  readonly cipher?: AccessSecretCipher | null;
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
  /** Live conversations (voice / web chat): turns → central interpretation → cases → planner. */
  readonly conversations: ConversationService;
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

/** The vault cipher from the environment, or null when ACCESS_SECRETS_KEY is not configured. */
const cipherFromEnv = (): AccessSecretCipher | null => {
  try {
    return accessSecretCipherFromEnv();
  } catch {
    return null;
  }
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
      tool: o.tool ?? catalogueToolDef,
      ...(o.eventId ? { eventId: o.eventId } : {}),
    },
    events,
  );
  const runs = createRunFrameLog();
  const gateway =
    o.gateway ??
    (deps.env.nodeEnv === 'test'
      ? createLlmGateway({ primary: null, unavailableReason: 'no LLM in tests' })
      : createLlmGatewayFromEnv(process.env));
  const cipher = o.cipher === undefined ? cipherFromEnv() : o.cipher;
  // The ONE composition root: W1 evidence ports, W3a cases/correlation/policy, W2 intelligence.
  const core = composeCaseCore({
    db: deps.db,
    cipher,
    gateway,
    now: () => deps.clock.now(),
    caseService: cases,
    runStore: runs.store,
    ...(o.ids ? { ids: o.ids } : {}),
    ...(o.context ? { context: o.context } : {}),
    ...(o.history ? { history: o.history } : {}),
    ...(o.actions ? { actions: o.actions } : {}),
  });
  const intelligence = core.intelligence;
  const scopes = deps.authorization?.scopesFor ?? policyScopesFor;
  const conversations = new ConversationService({
    db: deps.db,
    cases,
    intelligence,
    intake: core.intake,
    ids: o.ids ?? randomIds,
    now,
    guestTokens: deps.guestTokens,
    scrubber: cipher ? createSecretScrubber({ cipher, now: () => deps.clock.now() }) : null,
    onError: (message, fields) => deps.logger.warn(message, fields),
  });
  return {
    tenantId,
    cases,
    events,
    intelligence,
    runs,
    copilot: createTranscripts(runs),
    conversations,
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
