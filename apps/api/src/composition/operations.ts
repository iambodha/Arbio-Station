import { createHash, randomBytes } from 'node:crypto';
import {
  type AgentRun,
  type AgentRunSummary,
  type Case,
  type ConversationId,
  type ConversationTurn,
  DeviceIdSchema,
  type RequestContext,
  type Resolution,
  type TenantId,
} from '@arbio-station/contracts';
import {
  availabilityAt,
  defaultConfig,
  type OperationsEvent,
  type OperationsSnapshot,
  TEAM_AVAILABILITY,
} from '@arbio-station/tickets';
import { and, eq, inArray } from 'drizzle-orm';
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
  workerContext,
} from '../composition.js';
import { createContextService } from '../context/index.js';
import { ConversationService } from '../conversations/index.js';
import { CorrelationService } from '../correlation/index.js';
import { createSecretScrubber } from '../data/import/runtime-secrets.js';
import {
  type AccessSecretCipher,
  accessSecretCipherFromEnv,
  createAccessSecretCipher,
} from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import { devices, properties, reservations, units } from '../db/evidence-schema.js';
import { createHistoryService, type HistoryService } from '../history/index.js';
import { createLlmGateway, createLlmGatewayFromEnv, type LlmGateway } from '../llm/index.js';
import type { AuthorizationInput } from '../policy/index.js';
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
  readonly historyService: HistoryService;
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

const parseBudgetFromNotes = (notes: readonly unknown[]): number | null => {
  for (const rawNote of notes) {
    const note =
      typeof rawNote === 'string'
        ? rawNote
        : Array.isArray(rawNote)
          ? rawNote.filter((x): x is string => typeof x === 'string').join(' ')
          : null;
    if (!note) continue;
    const m =
      /(?:up to|budget[^.\n]{0,40}?|under)\s*(?:EUR|€)\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:EUR|€)\s*(?:without asking|budget|limit)/i.exec(
        note,
      );
    const raw = m?.[1] ?? m?.[2];
    if (raw) {
      const n = Number(raw.replace(',', '.'));
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
};

const defaultPolicyFacts =
  (deps: AppDeps, now: () => string): NonNullable<CaseServiceOptions['policyFacts']> =>
  async (ctx: RequestContext, c: Case, txDb?: Db): Promise<AuthorizationInput['facts']> => {
    const db = txDb ?? deps.db;
    const reservationId = c.scope.reservationIds[0] ?? null;
    let unitId = c.scope.unitIds[0] ?? null;
    let propertyId = c.scope.propertyId ?? null;
    let buildingId = c.scope.buildingId ?? null;

    if (!unitId && reservationId && typeof deps.pack?.reservation === 'function') {
      unitId = deps.pack.reservation(reservationId)?.unitResourceId ?? null;
    }
    const resolvedUnit =
      unitId && typeof deps.pack?.resolveUnit === 'function'
        ? deps.pack.resolveUnit(unitId)
        : undefined;
    if (resolvedUnit) {
      propertyId ??= resolvedUnit.property.resourceId;
      buildingId ??= resolvedUnit.building.resourceId;
    }

    const dbUnit =
      unitId && !resolvedUnit
        ? (
            await db
              .select({
                propertyId: units.propertyId,
                buildingId: units.buildingId,
                timeZone: units.timeZone,
                operationalNotes: units.operationalNotes,
              })
              .from(units)
              .where(and(eq(units.tenantId, ctx.tenantId), eq(units.id, unitId)))
              .limit(1)
          )[0]
        : undefined;
    if (dbUnit) {
      propertyId ??= dbUnit.propertyId;
      buildingId ??= dbUnit.buildingId;
    }

    const nodeIds = [...new Set([propertyId, buildingId].filter((x): x is string => Boolean(x)))];
    const dbProps =
      nodeIds.length > 0 && !resolvedUnit
        ? await db
            .select({
              id: properties.id,
              countryCode: properties.countryCode,
              cityName: properties.cityName,
              timeZone: properties.timeZone,
              operationalNotes: properties.operationalNotes,
            })
            .from(properties)
            .where(and(eq(properties.tenantId, ctx.tenantId), inArray(properties.id, nodeIds)))
        : [];

    const packLayer =
      (propertyId && typeof deps.pack?.layer === 'function'
        ? deps.pack.layer(propertyId)
        : undefined) ??
      (buildingId && typeof deps.pack?.layer === 'function'
        ? deps.pack.layer(buildingId)
        : undefined);

    let regionTeam: string;
    if (resolvedUnit?.region?.propertyManagementTeam) {
      regionTeam = resolvedUnit.region.propertyManagementTeam;
    } else if (
      dbUnit?.timeZone === 'Europe/Vienna' ||
      dbProps.some(
        (p) =>
          p.countryCode === 'AT' ||
          p.timeZone === 'Europe/Vienna' ||
          /vienna|wien/i.test(p.cityName ?? ''),
      ) ||
      packLayer?.profile?.address?.country === 'AT' ||
      /vienna|wien/i.test(packLayer?.profile?.address?.city ?? '')
    ) {
      regionTeam = 'property_management_at';
    } else if (
      dbUnit?.timeZone === 'Europe/Berlin' ||
      dbProps.some(
        (p) =>
          p.countryCode === 'DE' ||
          p.timeZone === 'Europe/Berlin' ||
          /berlin|munich|münchen/i.test(p.cityName ?? ''),
      ) ||
      packLayer?.profile?.address?.country === 'DE'
    ) {
      regionTeam = 'property_management_de';
    } else {
      regionTeam =
        c.owner.team === 'property_management_at'
          ? 'property_management_at'
          : 'property_management_de';
    }

    const configBudget = propertyId
      ? defaultConfig.ownerConsent.budgetByPropertyId[propertyId]
      : undefined;
    const notesBudget = parseBudgetFromNotes([
      resolvedUnit?.unit.profile.operationalNotes,
      resolvedUnit?.building.profile?.operationalNotes,
      resolvedUnit?.property.profile?.operationalNotes,
      packLayer?.profile?.operationalNotes,
      dbUnit?.operationalNotes,
      ...dbProps.map((p) => p.operationalNotes),
    ]);
    const ownerBudgetEur =
      configBudget ?? notesBudget ?? defaultConfig.ownerConsent.defaultBudgetEur;

    const guestExperienceOnDuty =
      Boolean(deps.env?.demoMode) ||
      availabilityAt(TEAM_AVAILABILITY.guest_experience, new Date(now())) !== 'off';

    return {
      regionTeam,
      ownerBudgetEur,
      guestExperienceOnDuty,
    };
  };

const recordCaseResolutionInHistory = async (
  db: Db,
  history: HistoryService,
  ctx: RequestContext,
  snapshot: OperationsSnapshot,
  resolution: Resolution,
): Promise<void> => {
  if (resolution.verdict !== 'resolved') return;
  const problem =
    snapshot.problems.find((p) => p.id === resolution.problemId) ?? snapshot.problems[0];
  if (!problem) return;

  const rawResId = problem.reservationId ?? snapshot.case.scope.reservationIds[0] ?? null;
  const rawUnitId = problem.unitId ?? snapshot.case.scope.unitIds[0] ?? null;
  const rawBuildingId =
    problem.fingerprint.location.buildingId ?? snapshot.case.scope.buildingId ?? null;
  const rawPropertyId = problem.propertyId ?? snapshot.case.scope.propertyId ?? null;
  const rawDeviceId =
    problem.fingerprint.object.kind === 'device' &&
    DeviceIdSchema.safeParse(problem.fingerprint.object.ref).success
      ? problem.fingerprint.object.ref
      : null;

  const propIds = [
    ...new Set([rawBuildingId, rawPropertyId].filter((x): x is string => Boolean(x))),
  ];
  const [resRows, unitRows, propRows, devRows] = await Promise.all([
    rawResId
      ? db
          .select({ id: reservations.id })
          .from(reservations)
          .where(and(eq(reservations.tenantId, ctx.tenantId), eq(reservations.id, rawResId)))
          .limit(1)
      : Promise.resolve([]),
    rawUnitId
      ? db
          .select({ id: units.id })
          .from(units)
          .where(and(eq(units.tenantId, ctx.tenantId), eq(units.id, rawUnitId)))
          .limit(1)
      : Promise.resolve([]),
    propIds.length > 0
      ? db
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.tenantId, ctx.tenantId), inArray(properties.id, propIds)))
      : Promise.resolve([]),
    rawDeviceId
      ? db
          .select({ id: devices.id })
          .from(devices)
          .where(and(eq(devices.tenantId, ctx.tenantId), eq(devices.id, rawDeviceId)))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const existingPropIds = new Set(propRows.map((p) => p.id));

  await history.recordResolution(workerContext(ctx), {
    resolution,
    signature: {
      category: problem.fingerprint.category,
      objectLabel: problem.fingerprint.object.label,
      symptom: problem.fingerprint.symptom,
    },
    scope: {
      reservationId: resRows[0]?.id ?? null,
      unitId: unitRows[0]?.id ?? null,
      buildingId: rawBuildingId && existingPropIds.has(rawBuildingId) ? rawBuildingId : null,
      propertyId: rawPropertyId && existingPropIds.has(rawPropertyId) ? rawPropertyId : null,
      deviceId: devRows[0]?.id ?? null,
    },
    attemptedActions: snapshot.actions
      .filter((a) => !a.problemId || a.problemId === problem.id)
      .map((a) => `${a.toolId} (${a.state})`),
  });
};

/**
 * Publishes committed events to the hub: onEvents (inside the transaction) collects them per
 * call, and they go out only after execute() returned, i.e. after the commit.
 */
const publishingCases = (
  options: CaseServiceOptions,
  hub: CaseEventHub,
  onCommitted?: (ctx: RequestContext, records: readonly OperationsEvent[]) => Promise<void>,
): CaseService => {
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
      const committed = pending.get(call) ?? [];
      await onCommitted?.(call, committed);
      hub.publish(
        call.tenantId,
        caseId,
        committed.map((r) => r.event),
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
  let historyRef: HistoryService | null = null;
  const cases = publishingCases(
    {
      db: deps.db,
      ...(deps.pack ? { pack: deps.pack } : {}),
      now,
      ...(o.eventId ? { eventId: o.eventId } : {}),
      tool: o.tool ?? toolOf,
      policyFacts: o.policyFacts ?? defaultPolicyFacts(deps, now),
    },
    events,
    async (ctx, records) => {
      if (!historyRef) return;
      for (const r of records) {
        if (r.event.type === 'verification.completed') {
          try {
            await recordCaseResolutionInHistory(
              deps.db,
              historyRef,
              ctx,
              r.snapshot,
              r.event.data.resolution,
            );
          } catch (err) {
            deps.logger?.warn?.('failed to record historical resolution', {
              caseId: r.snapshot.case.id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    },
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
  // secrets, and fail closed in non-demo production if the deployment has not configured its key.
  const isTestOrDemo =
    Boolean(deps.env?.demoMode) || (deps.env?.nodeEnv ?? process.env.NODE_ENV) === 'test';
  const fallbackCipher = isTestOrDemo ? createAccessSecretCipher(randomBytes(32)) : null;
  const resolveCipher = (): AccessSecretCipher =>
    o.cipher ?? cipherFromEnv() ?? fallbackCipher ?? accessSecretCipherFromEnv();
  const cipher: AccessSecretCipher = o.cipher ?? {
    get keyVersion() {
      return resolveCipher().keyVersion;
    },
    seal: (id, value) => resolveCipher().seal(id, value),
    open: (id, value) => resolveCipher().open(id, value),
    fingerprint: (tenantId, value) => resolveCipher().fingerprint(tenantId, value),
  };
  const history = createHistoryService({
    db: deps.db,
    cipher,
    now: () => deps.clock.now(),
    caseAnchors,
  });
  historyRef = history;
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
    historyService: history,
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
