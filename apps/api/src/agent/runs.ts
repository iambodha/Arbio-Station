import {
  type ActionId,
  type ActorRef,
  type AgentRun,
  type AgentRunPurpose,
  AgentRunSchema,
  type AgentRunStep,
  AgentRunStepSchema,
  type AgentStreamEvent,
  AgentStreamEventSchema,
  actorRefOf,
  type ConversationId,
  type DomainEvent,
  type EvidenceItem,
  hasScopes,
  type RequestContext,
  RunCompletedEventSchema,
  RunFailedEventSchema,
  type RunId,
  RunStartedEventSchema,
} from '@arbio-station/contracts';
import { type LlmGateway, LlmGatewayError } from '../llm/index.js';
import { redactString } from '../logging/redact.js';
import type { ContextAssembler } from './assembler.js';
import {
  BudgetExhaustedError,
  createBudgetTracker,
  DEFAULT_BUDGET,
  type RunBudget,
} from './budget.js';
import { type CopilotAnswer, runCopilot } from './copilot.js';
import { AgentError } from './errors.js';
import {
  assembleForRun,
  attemptStep,
  clip,
  type ExecEnv,
  type FrameDraft,
  toEvidenceItems,
} from './exec.js';
import { type IdGen, randomIds } from './ids.js';
import type { InterpretResult, TurnInterpreter } from './interpret.js';
import type { CentralPlanner, PlanResult, PlanTrigger } from './planner.js';
import type { ActionProposalPort, RunEventSink, SnapshotSubject } from './ports.js';
import { RULES_PLANNER_ID } from './rules-planner.js';
import { createInMemoryRunStore, type RunStore } from './run-store.js';
import { redactTrace, sanitizeText } from './sanitize.js';
import type { ContextSnapshot, SnapshotRole } from './snapshot.js';

export interface StartRunRequest {
  readonly subject: SnapshotSubject;
  readonly conversationId?: ConversationId | null;
  readonly purpose: AgentRunPurpose;
  readonly trigger: PlanTrigger;
  /** Snapshot role (default `agent`; copilot uses `staff`). Capped by ctx scopes. */
  readonly role?: SnapshotRole;
  readonly budget?: Partial<RunBudget>;
  /** Set for a copilot turn: answer the question instead of producing a case plan. */
  readonly copilot?: {
    readonly conversationId: ConversationId;
    readonly question: string;
    readonly previous: readonly { readonly speaker: string; readonly text: string }[];
  };
}

export interface RunResult {
  readonly run: AgentRun;
  readonly steps: readonly AgentRunStep[];
  readonly snapshot: ContextSnapshot | null;
  readonly interpretation: InterpretResult | null;
  readonly plan: PlanResult | null;
  readonly copilot: CopilotAnswer | null;
}

export interface RunHandle {
  readonly runId: RunId;
  /** The run as it was when it started (status `running`). */
  readonly started: AgentRun;
  /** Resolves when the run reaches a terminal status (never rejects). */
  readonly done: Promise<RunResult>;
}

export interface AgentRunView {
  readonly run: AgentRun;
  readonly steps: AgentRunStep[];
  readonly evidence: EvidenceItem[];
}

export interface AgentRunService {
  startRun(ctx: RequestContext, req: StartRunRequest): Promise<RunHandle>;
  getRun(ctx: RequestContext, runId: string): Promise<AgentRunView>;
  listRuns(ctx: RequestContext, filter?: { readonly caseId?: string | null }): Promise<AgentRun[]>;
  /** Frames after `cursor` (exclusive), then live frames until the run ends. */
  streamRun(
    ctx: RequestContext,
    runId: string,
    cursor?: string | null,
  ): AsyncIterable<AgentStreamEvent>;
  cancelRun(ctx: RequestContext, runId: string): Promise<AgentRun>;
}

export interface RunServiceDeps {
  readonly assembler: ContextAssembler;
  readonly planner: CentralPlanner;
  readonly interpreter: TurnInterpreter;
  readonly gateway: LlmGateway;
  readonly store?: RunStore;
  readonly events?: RunEventSink;
  readonly actions?: ActionProposalPort;
  readonly ids?: IdGen;
  readonly now?: () => Date;
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

/**
 * Agent runs (O-002): one run = one planner (or copilot) invocation with a full, contract-typed
 * trace (AgentRun + AgentRunStep) and an AgentStreamEvent stream. Proposals are handed to the
 * tools/policy port; nothing here executes an action.
 */
export const createAgentRunService = (deps: RunServiceDeps): AgentRunService => {
  const store = deps.store ?? createInMemoryRunStore();
  const ids = deps.ids ?? randomIds;
  const nowDate = deps.now ?? (() => new Date());
  const now = () => nowDate().toISOString();
  const controllers = new Map<string, AbortController>();
  const frameSeq = new Map<string, number>();
  const eventSeq = new Map<string, number>();

  const publish = async (ctx: RequestContext, event: DomainEvent) => {
    if (!deps.events) return;
    try {
      await deps.events.publish(ctx, event);
    } catch {
      // The run trace is still in the run store; event delivery is retried by W1's outbox.
    }
  };

  const runEvent = (
    ctx: RequestContext,
    run: AgentRun,
    type: 'started' | 'completed' | 'failed',
  ) => {
    const seq = (eventSeq.get(run.id) ?? 0) + 1;
    eventSeq.set(run.id, seq);
    const actor: ActorRef = { kind: 'agent', id: run.id, displayName: 'Station' };
    const base = {
      id: ids('evt'),
      schemaVersion: 1 as const,
      occurredAt: now(),
      tenantId: run.tenantId,
      streamId: run.id,
      seq,
      actor,
      correlationId: ctx.correlationId,
      causationId: null,
    };
    if (type === 'started') {
      return RunStartedEventSchema.parse({
        ...base,
        type: 'run.started',
        data: {
          runId: run.id,
          purpose: run.purpose,
          caseId: run.caseId,
          conversationId: run.conversationId,
          plannerId: run.plannerId,
        },
      });
    }
    if (type === 'completed') {
      return RunCompletedEventSchema.parse({
        ...base,
        type: 'run.completed',
        data: {
          runId: run.id,
          caseId: run.caseId,
          summary: run.outcome.summary,
          proposedActionIds: run.outcome.proposedActionIds,
          confidence: run.outcome.plan?.confidence ?? null,
          degraded: run.degraded,
        },
      });
    }
    return RunFailedEventSchema.parse({
      ...base,
      type: 'run.failed',
      data: {
        runId: run.id,
        caseId: run.caseId,
        error: run.outcome.error ?? { code: 'unknown', message: 'unknown failure' },
        degraded: run.degraded,
      },
    });
  };

  const appendFrame = async (runId: string, f: FrameDraft) => {
    const n = (frameSeq.get(runId) ?? 0) + 1;
    frameSeq.set(runId, n);
    const frame = AgentStreamEventSchema.parse({
      ...f,
      id: `${runId}:${String(n).padStart(6, '0')}`,
      occurredAt: now(),
    });
    await store.appendFrame(runId, frame);
  };

  const executePlan = async (
    env: ExecEnv,
    req: StartRunRequest,
    run: AgentRun,
  ): Promise<Omit<RunResult, 'run' | 'steps'>> => {
    const snapshot = await assembleForRun(env, deps.assembler, {
      subject: req.subject,
      role: req.role ?? 'agent',
      purpose: req.purpose,
      query: req.trigger.turn?.text ?? req.trigger.instruction ?? null,
    });
    await store.setEvidence(run.id, toEvidenceItems(snapshot));
    let interpretation: InterpretResult | null = null;
    let trigger = req.trigger;
    if (trigger.turn && !trigger.interpretation) {
      interpretation = await deps.interpreter.interpretTurn(
        snapshot,
        {
          turnId: trigger.turn.turnId,
          text: trigger.turn.text,
          language: trigger.turn.language,
          observedAt: trigger.turn.observedAt ?? now(),
        },
        { budget: env.budget, signal: env.signal },
      );
      for (const a of interpretation.attempts) {
        await attemptStep(env, a, 'interpret turn', interpretation.promptTemplateId);
      }
      await env.step(
        'message',
        clip(
          `Interpreted turn (${interpretation.interpreterId}${interpretation.degraded ? ', degraded' : ''}): ${interpretation.problems.map((p) => `${p.object.label ?? p.category} ${p.status}`).join('; ') || 'no problems'}; intents ${interpretation.intents.map((i) => i.kind).join(', ')}; urgency ${interpretation.urgency}`,
          1000,
        ),
        {
          detail: {
            interpreterId: interpretation.interpreterId,
            degraded: interpretation.degraded,
            language: interpretation.language,
            urgency: interpretation.urgency,
            problems: interpretation.problems.map((p) => ({
              ref: p.ref,
              category: p.category,
              object: p.object.label,
              symptom: p.symptom,
              status: p.status,
              safetyRisk: p.safetyRisk,
            })),
            intents: interpretation.intents.map((i) => i.kind),
          },
        },
      );
      trigger = { ...trigger, interpretation };
    }
    const result = await deps.planner.plan(snapshot, trigger, env.budget, { signal: env.signal });
    for (const a of result.attempts) await attemptStep(env, a, 'plan', result.promptTemplateId);
    env.patch({
      plannerId: result.plannerId,
      degraded: result.degraded,
      degradedReason: result.degradedReason,
      model: result.model,
      promptTemplateId: result.promptTemplateId,
    });
    if (result.degraded) {
      await env.step(
        'error',
        clip(
          `LLM planner unavailable → ${RULES_PLANNER_ID} (degraded): ${result.degradedReason}`,
          1000,
        ),
        {
          detail: { degradedReason: result.degradedReason },
        },
      );
    }
    if (result.budgetExhausted) {
      await env.step(
        'budget',
        `Budget exhausted (${result.budgetExhausted}); handing off to a human`,
        {
          detail: { dimension: result.budgetExhausted, usage: { ...env.budget.usage() } },
        },
      );
    }
    for (const d of result.report.dropped) {
      await env.step('tool_proposed', clip(`Dropped ${d.toolId}: ${d.reason}`, 1000), {
        refs: { toolId: catalogueTool(d.toolId) },
        detail: { dropped: true, reason: d.reason },
      });
    }
    const proposedActionIds: ActionId[] = [];
    for (const intent of result.plan.proposedActions) {
      env.budget.check();
      let actionId: ActionId | null = null;
      if (deps.actions && snapshot.case) {
        const r = await deps.actions.propose(env.ctx, {
          caseId: snapshot.case.id,
          problemId: snapshot.subject.problemId,
          runId: run.id,
          intent,
        });
        actionId = r.actionId;
        proposedActionIds.push(actionId);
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
      await env.step(
        'tool_proposed',
        clip(`Proposed ${intent.toolId}: ${intent.rationale}`, 1000),
        {
          refs: {
            toolId: intent.toolId,
            evidenceIds: intent.evidenceIds,
            actionIds: actionId ? [actionId] : [],
          },
          detail: { expectedOutcome: intent.expectedOutcome, recorded: actionId !== null },
        },
      );
    }
    if (result.plan.evidenceNeeded.length > 0) {
      await env.step(
        'clarification',
        clip(
          `Evidence needed: ${result.plan.evidenceNeeded.map((e) => e.question).join(' | ')}`,
          1000,
        ),
      );
    }
    if (result.plan.guestReply) {
      await env.step(
        'message',
        clip(`Drafted guest reply (${result.plan.guestReply.language})`, 1000),
        {
          detail: { length: result.plan.guestReply.text.length },
        },
      );
    }
    run.outcome.proposedActionIds = proposedActionIds;
    return { snapshot, interpretation, plan: result, copilot: null };
  };

  const summaryOf = (r: Omit<RunResult, 'run' | 'steps'>): string | null => {
    if (r.copilot) return clip(r.copilot.answer, 2000);
    const plan = r.plan?.plan;
    if (!plan) return null;
    const parts = [
      plan.problemUpdate?.summary,
      plan.proposedActions.length > 0
        ? `Proposed: ${plan.proposedActions.map((a) => a.toolId).join(', ')}.`
        : null,
      plan.humanReason
        ? `Needs human (${plan.humanReason}): ${plan.humanReasonDetail ?? ''}`
        : null,
    ].filter((s): s is string => typeof s === 'string' && s.length > 0);
    return parts.length > 0 ? clip(parts.join(' '), 2000) : null;
  };

  return {
    async startRun(ctx, req) {
      if (!hasScopes(ctx, ['agent:run'])) {
        throw new AgentError('FORBIDDEN', 'agent:run scope required');
      }
      const runId = ids('run') as RunId;
      const budgetLimits: RunBudget = { ...DEFAULT_BUDGET, ...req.budget };
      const budget = createBudgetTracker(budgetLimits);
      const planned = deps.gateway.modelFor(req.copilot ? 'copilot_answer' : 'plan');
      const subjectCase = 'caseId' in req.subject && req.subject.caseId ? req.subject.caseId : null;
      const run: AgentRun = AgentRunSchema.parse({
        id: runId,
        tenantId: ctx.tenantId,
        caseId: subjectCase,
        conversationId: req.copilot?.conversationId ?? req.conversationId ?? null,
        purpose: req.purpose,
        trigger: { kind: req.trigger.kind, ref: req.trigger.ref },
        status: 'running',
        plannerId: planned ? `llm:${planned.provider}/${planned.model}` : RULES_PLANNER_ID,
        degraded: !planned,
        degradedReason: planned
          ? null
          : redactString(deps.gateway.status.reason ?? 'llm unavailable'),
        model: null,
        promptTemplateId: null,
        policyVersion: null,
        contextSnapshotId: null,
        budget: budgetLimits,
        usage: budget.usageForRun(),
        instruction: req.trigger.instruction
          ? clip(sanitizeText(req.trigger.instruction).text, 4000)
          : null,
        requestedBy: actorRefOf(ctx.actor),
        createdAt: now(),
        startedAt: now(),
        finishedAt: null,
        outcome: { summary: null, plan: null, proposedActionIds: [], error: null },
      });
      await store.save(run);
      await appendFrame(runId, { type: 'run.started', data: { run } });
      await publish(ctx, runEvent(ctx, run, 'started'));
      const controller = new AbortController();
      controllers.set(runId, controller);
      let stepSeq = 0;
      const current: AgentRun = structuredClone(run);
      const env: ExecEnv = {
        ctx,
        runId,
        budget,
        signal: controller.signal,
        gateway: deps.gateway,
        ids,
        now,
        async step(kind, summary, opts = {}) {
          stepSeq++;
          const step = AgentRunStepSchema.parse({
            seq: stepSeq,
            kind,
            startedAt: now(),
            durationMs: opts.durationMs ?? null,
            summary: clip(redactString(summary), 1000) || kind,
            refs: {
              evidenceIds: opts.refs?.evidenceIds ?? [],
              sourceIds: opts.refs?.sourceIds ?? [],
              actionIds: opts.refs?.actionIds ?? [],
              toolId: opts.refs?.toolId ?? null,
            },
            detail: redactTrace(opts.detail ?? null),
          });
          await store.appendStep(runId, step);
          await appendFrame(runId, { type: 'run.step', data: { runId, step } });
        },
        frame: (f) => appendFrame(runId, f),
        patch(p) {
          Object.assign(current, p);
          if (current.degradedReason) current.degradedReason = redactString(current.degradedReason);
        },
      };

      const finish = async (
        status: AgentRun['status'],
        result: Omit<RunResult, 'run' | 'steps'>,
        error: { code: string; message: string } | null,
        override: { plan: AgentRun['outcome']['plan']; summary: string } | null = null,
      ): Promise<RunResult> => {
        controllers.delete(runId);
        const final = AgentRunSchema.parse({
          ...current,
          status,
          contextSnapshotId: result.snapshot?.id ?? null,
          usage: budget.usageForRun(),
          finishedAt: now(),
          outcome: {
            summary: override?.summary ?? (status === 'completed' ? summaryOf(result) : null),
            plan: override?.plan ?? result.plan?.plan ?? null,
            proposedActionIds: [
              ...current.outcome.proposedActionIds,
              ...(result.copilot?.proposedActionIds ?? []),
            ],
            error,
          },
        });
        await store.save(final);
        const frameType = status === 'completed' ? 'run.completed' : 'run.failed';
        await appendFrame(runId, { type: frameType, data: { run: final } });
        await publish(ctx, runEvent(ctx, final, status === 'completed' ? 'completed' : 'failed'));
        return { run: final, steps: await store.steps(runId), ...result };
      };

      const empty = { snapshot: null, interpretation: null, plan: null, copilot: null };
      const done = (async (): Promise<RunResult> => {
        try {
          const result = req.copilot
            ? await runCopilot(env, deps.assembler, store, {
                subject: req.subject,
                purpose: req.purpose,
                question: req.copilot.question,
                previous: req.copilot.previous,
                conversationId: req.copilot.conversationId,
                actions: deps.actions ?? null,
              }).then((r) => {
                if (r.degraded) {
                  env.patch({
                    plannerId: RULES_PLANNER_ID,
                    degraded: true,
                    degradedReason: r.degradedReason,
                  });
                } else if (r.model) {
                  env.patch({
                    plannerId: `llm:${r.model.provider}/${r.model.model}`,
                    degraded: false,
                    degradedReason: null,
                    model: r.model,
                    promptTemplateId: r.promptTemplateId,
                  });
                }
                return { snapshot: r.snapshot, interpretation: null, plan: null, copilot: r };
              })
            : await executePlan(env, req, current);
          return await finish('completed', result, null);
        } catch (e) {
          if (controller.signal.aborted || (e instanceof LlmGatewayError && e.code === 'aborted')) {
            return finish('cancelled', empty, { code: 'cancelled', message: 'run cancelled' });
          }
          if (e instanceof BudgetExhaustedError) {
            await env.step('budget', `Budget exhausted (${e.dimension}); run stopped`, {
              detail: { dimension: e.dimension },
            });
            return finish('completed', empty, null, {
              plan: budgetHandoffPlan(e.dimension),
              summary: `Needs human (budget_exhausted): ${e.dimension} budget reached.`,
            });
          }
          const message = clip(redactString(e instanceof Error ? e.message : String(e)), 1000);
          await env.step('error', `Run failed: ${message}`);
          return finish('failed', empty, { code: 'internal_error', message });
        }
      })();
      return { runId, started: run, done };
    },

    async getRun(ctx, runId) {
      if (!hasScopes(ctx, ['agent:read']))
        throw new AgentError('FORBIDDEN', 'agent:read scope required');
      const run = await store.get(ctx.tenantId, runId);
      if (!run) throw new AgentError('NOT_FOUND', 'run not found');
      return { run, steps: await store.steps(runId), evidence: await store.evidence(runId) };
    },

    async listRuns(ctx, filter = {}) {
      if (!hasScopes(ctx, ['agent:read']))
        throw new AgentError('FORBIDDEN', 'agent:read scope required');
      return store.list(ctx.tenantId, filter);
    },

    streamRun(ctx, runId, cursor = null) {
      return {
        [Symbol.asyncIterator]: async function* () {
          if (!hasScopes(ctx, ['agent:read']))
            throw new AgentError('FORBIDDEN', 'agent:read scope required');
          const run = await store.get(ctx.tenantId, runId);
          if (!run) throw new AgentError('NOT_FOUND', 'run not found');
          const queue: AgentStreamEvent[] = [];
          let wake: (() => void) | null = null;
          const unsubscribe = store.subscribe(runId, (f) => {
            queue.push(f);
            wake?.();
          });
          try {
            const seen = new Set<string>();
            const backlog = await store.frames(runId);
            const start = cursor ? backlog.findIndex((f) => f.id === cursor) + 1 : 0;
            for (const f of backlog.slice(start)) {
              seen.add(f.id);
              yield f;
              if (f.type === 'run.completed' || f.type === 'run.failed') return;
            }
            for (const f of backlog) seen.add(f.id);
            while (true) {
              while (queue.length > 0) {
                const f = queue.shift() as AgentStreamEvent;
                if (seen.has(f.id)) continue;
                seen.add(f.id);
                if (cursor && f.id <= cursor) continue;
                yield f;
                if (f.type === 'run.completed' || f.type === 'run.failed') return;
              }
              await new Promise<void>((r) => {
                wake = r;
              });
              wake = null;
            }
          } finally {
            unsubscribe();
          }
        },
      };
    },

    async cancelRun(ctx, runId) {
      if (!hasScopes(ctx, ['agent:run']))
        throw new AgentError('FORBIDDEN', 'agent:run scope required');
      const run = await store.get(ctx.tenantId, runId);
      if (!run) throw new AgentError('NOT_FOUND', 'run not found');
      if (TERMINAL.has(run.status))
        throw new AgentError('CONFLICT', `run is already ${run.status}`);
      controllers.get(runId)?.abort();
      return run;
    },
  };
};

const catalogueTool = (toolId: string): string | null =>
  /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(toolId) ? toolId : null;

const budgetHandoffPlan = (dimension: string): AgentRun['outcome']['plan'] => ({
  problemUpdate: null,
  evidenceNeeded: [],
  proposedActions: [],
  followups: [],
  confidence: 0,
  humanReason: 'budget_exhausted',
  humanReasonDetail: `The agent run stopped: its ${dimension.replace('_', ' ')} budget is used up.`,
  guestReply: null,
});
