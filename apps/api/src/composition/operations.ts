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
import {
  type ActionProposalPort,
  type ContextPort,
  type CopilotTurnStore,
  createIntelligenceService,
  createPostgresCopilotTurns,
  createPostgresRunStore,
  type DurableRunStore,
  type HistoryPort,
  type IdGen,
  type IntelligenceService,
  randomIds,
} from '../agent/index.js';
import type { AppDeps } from '../app.js';
import { PACK_TENANT_ID } from '../auth/tenant.js';
import { CaseService, type CaseServiceCommand, type CaseServiceOptions } from '../cases/index.js';
import {
  authorizedCaseIdsFrom,
  caseAnchorsFrom,
  createCaseReadPort,
  createContextPort,
  createHistoryPort,
  createTurnIntake,
} from '../composition.js';
import { createContextService } from '../context/index.js';
import { ConversationService } from '../conversations/index.js';
import { CorrelationService } from '../correlation/index.js';
import { createSecretScrubber } from '../data/import/runtime-secrets.js';
import { type AccessSecretCipher, accessSecretCipherFromEnv } from '../db/access-secrets.js';
import { createHistoryService } from '../history/index.js';
import { createLlmGateway, createLlmGatewayFromEnv, type LlmGateway } from '../llm/index.js';
import { actionProposalPort, ToolService, toolInputValidator, toolOf } from '../tools/index.js';
import { type CaseEventHub, createCaseEventHub } from './case-events.js';
import { policyScopesFor, requestContextOf } from './context.js';
import { createRunFrameLog, type RunFrameLog } from './run-frames.js';

/**
 * The tenant of system jobs and service clients (requests take theirs from the credential:
 * composition/context.ts tenantOfPrincipal): the data pack's tenant, W1's scheme.
 */
export const DEFAULT_TENANT_ID: TenantId = PACK_TENANT_ID;

/** Overrides for the /v1 operations composition. */
export interface OperationsOptions {
  /** Tenant of system jobs / service clients only. Default: DEFAULT_TENANT_ID. */
  readonly systemTenantId?: TenantId;
  /** Default: from the process environment; in NODE_ENV=test always "no LLM" (never a paid call). */
  readonly gateway?: LlmGateway;
  readonly ids?: IdGen;
  readonly eventId?: () => string;
  readonly tool?: CaseServiceOptions['tool'];
  readonly policyFacts?: CaseServiceOptions['policyFacts'];
  /** Defaults to W1's context/history services on the same authorized case service. */
  readonly context?: ContextPort;
  readonly history?: HistoryPort;
  /** Vault cipher for history writes; otherwise resolved from the environment when used. */
  readonly cipher?: AccessSecretCipher;
  /** Defaults to the real ToolService proposal port (records proposals, never executes). */
  readonly actions?: ActionProposalPort;
  /** Default: Postgres (agent_runs / agent_run_frames on deps.db). */
  readonly runStore?: DurableRunStore;
  /** Restart recovery of runs lost with their process (see DurableRunStore.interruptOrphans). */
  readonly runRecovery?: {
    /** Grace after a run's wall-clock budget. Default 30 s. */
    readonly graceMs?: number;
    /** Sweep interval for streams left waiting on a lost run; 0 = off. Default 30 s. */
    readonly intervalMs?: number;
  };
}

/** The case copilot transcript (staff_copilot conversation per staff member and case). */
export interface CopilotTranscripts extends CopilotTurnStore {
  conversationIdOf(tenantId: TenantId, staffId: string, caseId: string): ConversationId;
}

export interface OperationsServices {
  /** Tenant of system jobs / service clients (never of a staff or guest request). */
  readonly systemTenantId: TenantId;
  readonly cases: CaseService;
  readonly tools: ToolService;
  readonly contextService: ReturnType<typeof createContextService>;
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

const createTranscripts = (turns: CopilotTurnStore): CopilotTranscripts => ({
  ...turns,
  conversationIdOf: (tenantId, staffId, caseId) =>
    `cnv_${createHash('sha256').update(`${tenantId}:${staffId}:${caseId}`).digest('hex').slice(0, 32)}` as ConversationId,
});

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
  const systemTenantId = o.systemTenantId ?? DEFAULT_TENANT_ID;
  const now = () => (deps.station?.demoClock() ?? deps.clock).now().toISOString();
  const events = createCaseEventHub();
  const cases = publishingCases(
    {
      db: deps.db,
      now,
      ...(o.eventId ? { eventId: o.eventId } : {}),
      tool: o.tool ?? toolOf,
      policyFacts: o.policyFacts ?? (async (_ctx, c) => ({ regionTeam: c.owner.team })),
    },
    events,
  );
  const tools = new ToolService(cases, now);
  const caseAnchors = caseAnchorsFrom(cases);
  const context = createContextService({
    db: deps.db,
    now: () => deps.clock.now(),
    caseAnchors,
    authorizedCaseIds: authorizedCaseIdsFrom(cases),
  });
  // Reads need no vault key. Resolve it only for a history write that seals/fingerprints
  // secrets, and fail closed if the deployment has not configured its key.
  const cipher: AccessSecretCipher = o.cipher ?? {
    get keyVersion() {
      return accessSecretCipherFromEnv().keyVersion;
    },
    seal: (id, value) => accessSecretCipherFromEnv().seal(id, value),
    open: (id, value) => accessSecretCipherFromEnv().open(id, value),
    fingerprint: (tenantId, value) => accessSecretCipherFromEnv().fingerprint(tenantId, value),
  };
  const history = createHistoryService({
    db: deps.db,
    cipher,
    now: () => deps.clock.now(),
    caseAnchors,
  });
  const copilot = createTranscripts(createPostgresCopilotTurns(deps.db));
  const runs = createRunFrameLog(o.runStore ?? createPostgresRunStore(deps.db), {
    now: () => deps.clock.now(),
    graceMs: o.runRecovery?.graceMs ?? 30_000,
    // The copilot's answer is on the transcript before its frame is acknowledged.
    onFrame: async (run, frame) => {
      if (frame.type === 'copilot.message')
        await copilot.add(run.tenantId, frame.data.turn as ConversationTurn, run.id);
    },
  });
  // Runs lost with a previous process end as failed/interrupted: at boot and periodically
  // (streams waiting on such a run then see its terminal frame).
  const sweep = () => void runs.recover().catch(() => undefined);
  sweep();
  const intervalMs = o.runRecovery?.intervalMs ?? 30_000;
  if (intervalMs > 0) setInterval(sweep, intervalMs).unref();
  const gateway =
    o.gateway ??
    (deps.env.nodeEnv === 'test'
      ? createLlmGateway({ primary: null, unavailableReason: 'no LLM in tests' })
      : createLlmGatewayFromEnv(process.env));
  const intelligence = createIntelligenceService({
    cases: createCaseReadPort(deps.db, cases),
    context: o.context ?? createContextPort(deps.db, context, cases),
    history: o.history ?? createHistoryPort(history),
    gateway,
    now: () => deps.clock.now(),
    store: runs.store,
    ...(o.ids ? { ids: o.ids } : {}),
    validator: toolInputValidator,
    actions: o.actions ?? actionProposalPort(tools),
  });
  const correlation = new CorrelationService(
    {
      problems: (ctx, reservationId) => cases.problems(ctx, reservationId),
      incidents: async () => [],
      saveIncident: async () => {
        throw new Error('Incident persistence is not wired yet');
      },
    },
    now,
  );
  const intake = createTurnIntake({ cases, correlation, now });
  const vault = cipherFromEnv();
  const scopes = deps.authorization?.scopesFor ?? policyScopesFor;
  const conversations = new ConversationService({
    db: deps.db,
    cases,
    intelligence,
    intake,
    ids: o.ids ?? randomIds,
    now,
    guestTokens: deps.guestTokens,
    scrubber: vault ? createSecretScrubber({ cipher: vault, now: () => deps.clock.now() }) : null,
    onError: (message, fields) => deps.logger.warn(message, fields),
  });
  return {
    systemTenantId,
    cases,
    tools,
    contextService: context,
    events,
    intelligence,
    runs,
    copilot,
    conversations,
    now,
    context: (res) => requestContextOf(res, systemTenantId, scopes),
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
