import {
  type ActionId,
  type AgentRun,
  type AgentRunPurpose,
  type AgentRunStep,
  type AgentStreamEvent,
  type EvidenceItem,
  EvidenceItemSchema,
  type RequestContext,
  type RunId,
  type ToolCallIntent,
} from '@arbio-station/contracts';
import type { LlmAttempt, LlmGateway } from '../llm/index.js';
import { redactString } from '../logging/redact.js';
import { raceAbort, throwIfAborted } from './abort.js';
import type { AssembleHooks, ContextAssembler } from './assembler.js';
import type { BudgetTracker } from './budget.js';
import type { IdGen } from './ids.js';
import type { GuardReport } from './plan-guard.js';
import type { ActionProposalPort, SnapshotSubject } from './ports.js';
import type { ContextSnapshot, SnapshotRole } from './snapshot.js';

/** Everything an executor needs to record a run (shared by plan and copilot runs). */
export interface ExecEnv {
  readonly ctx: RequestContext;
  readonly runId: RunId;
  readonly budget: BudgetTracker;
  readonly signal: AbortSignal;
  readonly gateway: LlmGateway;
  readonly ids: IdGen;
  readonly now: () => string;
  step(
    kind: AgentRunStep['kind'],
    summary: string,
    opts?: {
      readonly refs?: Partial<AgentRunStep['refs']>;
      readonly detail?: Record<string, unknown> | null;
      readonly durationMs?: number | null;
    },
  ): Promise<void>;
  frame(frame: FrameDraft): Promise<void>;
  /** A proposal was recorded by the tools/policy port (kept even if the run stops right after). */
  onProposed(actionId: ActionId): void;
  patch(
    p: Partial<
      Pick<AgentRun, 'plannerId' | 'degraded' | 'degradedReason' | 'model' | 'promptTemplateId'>
    >,
  ): void;
}

/** A stream frame before the run service stamps the envelope (`eventEnvelope()`) and `occurredAt`. */
export type FrameDraft = AgentStreamEvent extends infer F
  ? F extends AgentStreamEvent
    ? Omit<F, 'id' | 'eventId' | 'resource' | 'action' | 'occurredAt'>
    : never
  : never;

export const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export const attemptStep = (
  env: ExecEnv,
  a: LlmAttempt,
  purpose: string,
  template: string | null,
) =>
  env.step(
    'model_call',
    clip(
      `${purpose}: ${a.provider}/${a.model} ${a.ok ? 'ok' : `failed (${a.errorCode})`}${a.fallback ? ' [fallback provider]' : ''}`,
      1000,
    ),
    {
      durationMs: a.latencyMs,
      detail: {
        provider: a.provider,
        model: a.model,
        promptTemplateId: template,
        ok: a.ok,
        errorCode: a.errorCode,
        ...(a.errorDetail ? { errorDetail: a.errorDetail } : {}),
        fallback: a.fallback,
        inputTokens: a.usage.inputTokens,
        outputTokens: a.usage.outputTokens,
        costMicrosUsd: a.costMicros,
        latencyMs: a.latencyMs,
      },
    },
  );

export const toEvidenceItems = (s: ContextSnapshot): EvidenceItem[] =>
  s.evidence.map((e) => ({
    evidenceId: e.evidenceId,
    sourceId: e.sourceId,
    sourceType: e.sourceType,
    kind: EvidenceItemSchema.shape.kind.safeParse(e.kind).data ?? 'other',
    title: e.title,
    excerpt: e.excerpt,
    relevanceReason: e.relevanceReason,
    score: null,
    rank: e.rank,
    visibility: e.visibility,
    sourceTimestamp: e.sourceTimestamp,
    verifiedOutcome: e.verifiedOutcome,
  }));

/** Assemble with budget accounting and one retrieval trace step per lookup. */
export const assembleForRun = async (
  env: ExecEnv,
  assembler: ContextAssembler,
  req: {
    subject: SnapshotSubject;
    role: SnapshotRole;
    purpose: AgentRunPurpose;
    query: string | null;
  },
): Promise<ContextSnapshot> => {
  const lookups: { op: string; count: number; latencyMs: number }[] = [];
  const hooks: AssembleHooks = {
    beforeLookup: () => {
      env.budget.beforeToolCall();
      env.budget.recordToolCall();
    },
    onLookup: (t) => lookups.push(t),
    signal: env.signal,
  };
  const started = Date.now();
  const snapshot = await raceAbort(assembler.assembleContext(env.ctx, req, hooks), env.signal);
  throwIfAborted(env.signal);
  env.budget.check();
  for (const l of lookups) {
    await env.step('retrieval', `Looked up ${l.op}: ${l.count} result(s)`, {
      durationMs: l.latencyMs,
      detail: { op: l.op, count: l.count },
    });
  }
  await env.step(
    'context_assembled',
    clip(
      `Context ${snapshot.id}: ${snapshot.evidence.length} evidence, ${snapshot.history.length} history, ${snapshot.problems.length} problem(s), role ${snapshot.role}`,
      1000,
    ),
    {
      durationMs: Date.now() - started,
      refs: {
        evidenceIds: snapshot.evidence.map((e) => e.evidenceId),
        sourceIds: [
          ...new Set([
            ...snapshot.evidence.map((e) => e.sourceId),
            ...snapshot.history.map((h) => h.sourceId),
          ]),
        ],
      },
      detail: {
        contextSnapshotId: snapshot.id,
        role: snapshot.role,
        redactions: snapshot.stats.redactions,
        quarantined: snapshot.stats.quarantined,
        droppedByVisibility: snapshot.stats.droppedByVisibility,
        contradictions: snapshot.contradictions.map((c) => c.key),
      },
    },
  );
  return snapshot;
};

export const catalogueTool = (toolId: string): string | null =>
  /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(toolId) ? toolId : null;

/** Trace the intents the guard dropped (planner runs and copilot alike). */
export const recordDropped = async (env: ExecEnv, dropped: GuardReport['dropped']) => {
  for (const d of dropped) {
    await env.step('tool_proposed', clip(`Dropped ${d.toolId}: ${d.reason}`, 1000), {
      refs: { toolId: catalogueTool(d.toolId) },
      detail: { dropped: true, reason: d.reason },
    });
  }
};

/**
 * THE proposal path (A-006): planner runs and copilot runs hand guarded intents to the
 * tools/policy port here, and only here. Before each proposal the run is re-checked: a
 * cancelled run proposes nothing more, an expired / over-budget run stops with
 * BudgetExhaustedError. Nothing is executed; the policy engine decides what happens next.
 */
export const proposeIntents = async (
  env: ExecEnv,
  actions: ActionProposalPort | null | undefined,
  snapshot: ContextSnapshot,
  intents: readonly ToolCallIntent[],
  label: string,
): Promise<ActionId[]> => {
  const proposed: ActionId[] = [];
  for (const intent of intents) {
    throwIfAborted(env.signal);
    env.budget.check();
    let actionId: ActionId | null = null;
    if (actions && snapshot.case) {
      actionId = (
        await actions.propose(env.ctx, {
          caseId: snapshot.case.id,
          problemId: snapshot.subject.problemId,
          runId: env.runId,
          intent,
        })
      ).actionId;
      proposed.push(actionId);
      env.onProposed(actionId);
      await env.frame({
        type: 'action.proposed',
        data: {
          actionId,
          caseId: snapshot.case.id,
          toolId: intent.toolId,
          inputPreview: clip(redactString(JSON.stringify(intent.input)), 1000),
        },
      });
    }
    await env.step('tool_proposed', clip(`${label} ${intent.toolId}: ${intent.rationale}`, 1000), {
      refs: {
        toolId: intent.toolId,
        evidenceIds: intent.evidenceIds,
        actionIds: actionId ? [actionId] : [],
      },
      detail: { expectedOutcome: intent.expectedOutcome, recorded: actionId !== null },
    });
  }
  return proposed;
};
