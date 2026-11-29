import type {
  AgentRunPurpose,
  CaseId,
  ConversationId,
  RequestContext,
  TurnId,
} from '@arbio-station/contracts';
import { createLlmGatewayFromEnv, type LlmGateway, type LlmGatewayStatus } from '../llm/index.js';
import { createContextAssembler } from './assembler.js';
import {
  type BudgetTracker,
  createBudgetTracker,
  DEFAULT_BUDGET,
  type RunBudget,
} from './budget.js';
import { AgentError } from './errors.js';
import { type AnswerGuestInput, answerGuest, type GuestAnswer } from './guest-answer.js';
import type { IdGen } from './ids.js';
import {
  createTurnInterpreter,
  type InterpretResult,
  type InterpretTurnInput,
} from './interpret.js';
import { createCentralPlanner, type PlanResult, type PlanTrigger } from './planner.js';
import type {
  ActionProposalPort,
  CaseReadPort,
  ContextPort,
  HistoryPort,
  RunEventSink,
  SnapshotSubject,
  ToolInputValidator,
} from './ports.js';
import type { RunStore } from './run-store.js';
import { type AgentRunService, createAgentRunService, type RunHandle } from './runs.js';
import type { ContextSnapshot, SnapshotRole } from './snapshot.js';

export interface IntelligenceDeps {
  readonly cases: CaseReadPort;
  readonly context: ContextPort;
  readonly history: HistoryPort;
  /** Defaults to `createLlmGatewayFromEnv(process.env)` (degraded rules mode without keys). */
  readonly gateway?: LlmGateway;
  readonly validator?: ToolInputValidator;
  readonly actions?: ActionProposalPort;
  readonly events?: RunEventSink;
  readonly store?: RunStore;
  readonly ids?: IdGen;
  readonly now?: () => Date;
  readonly confidenceThreshold?: number;
}

export type AssembleContextRequest = SnapshotSubject & {
  readonly role: SnapshotRole;
  readonly purpose: AgentRunPurpose;
  readonly query?: string | null;
};

export interface CopilotMessageRequest {
  /** The staff member's staff_copilot conversation for this case (owned by `conversations`). */
  readonly conversationId: ConversationId;
  readonly clientMessageId: TurnId;
  readonly text: string;
  readonly previous?: readonly { readonly speaker: string; readonly text: string }[];
}

export interface CopilotMessageHandle {
  readonly conversationId: ConversationId;
  readonly turnId: TurnId;
  readonly runId: RunHandle['runId'];
  readonly cursor: string;
  readonly done: RunHandle['done'];
}

/**
 * Public service of the intelligence layer (ADR 0001: the ONE planner). Framework-agnostic:
 * every function takes the RequestContext; the HTTP routes (agent/routes.ts, after the Express
 * port) and the job worker call these.
 */
export interface IntelligenceService extends AgentRunService {
  /** LLM availability for the "degraded" badge (A-003). */
  readonly llm: LlmGatewayStatus;
  assembleContext(ctx: RequestContext, req: AssembleContextRequest): Promise<ContextSnapshot>;
  plan(
    snapshot: ContextSnapshot,
    trigger: PlanTrigger,
    budget?: Partial<RunBudget> | BudgetTracker,
  ): Promise<PlanResult>;
  interpretTurn(snapshot: ContextSnapshot, turn: InterpretTurnInput): Promise<InterpretResult>;
  answerGuest(ctx: RequestContext, input: AnswerGuestInput): Promise<GuestAnswer>;
  postCopilotMessage(
    ctx: RequestContext,
    caseId: CaseId,
    req: CopilotMessageRequest,
  ): Promise<CopilotMessageHandle>;
}

const subjectOf = (req: AssembleContextRequest): SnapshotSubject => {
  if ('caseId' in req && req.caseId)
    return { caseId: req.caseId, problemId: req.problemId ?? null };
  if ('problemId' in req && req.problemId) return { problemId: req.problemId };
  if ('reservationId' in req && req.reservationId) return { reservationId: req.reservationId };
  throw new AgentError('VALIDATION_FAILED', 'caseId, problemId or reservationId is required');
};

export const createIntelligenceService = (deps: IntelligenceDeps): IntelligenceService => {
  const gateway = deps.gateway ?? createLlmGatewayFromEnv(process.env);
  const assembler = createContextAssembler({
    cases: deps.cases,
    context: deps.context,
    history: deps.history,
  });
  const planner = createCentralPlanner({
    gateway,
    ...(deps.validator ? { validator: deps.validator } : {}),
    ...(deps.confidenceThreshold !== undefined
      ? { confidenceThreshold: deps.confidenceThreshold }
      : {}),
  });
  const interpreter = createTurnInterpreter({ gateway });
  const runs = createAgentRunService({
    assembler,
    planner,
    interpreter,
    gateway,
    ...(deps.store ? { store: deps.store } : {}),
    ...(deps.events ? { events: deps.events } : {}),
    ...(deps.actions ? { actions: deps.actions } : {}),
    ...(deps.ids ? { ids: deps.ids } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  return {
    ...runs,
    llm: gateway.status,
    assembleContext: (ctx, req) =>
      assembler.assembleContext(ctx, {
        subject: subjectOf(req),
        role: req.role,
        purpose: req.purpose,
        query: req.query ?? null,
      }),
    plan: (snapshot, trigger, budget) =>
      planner.plan(
        snapshot,
        trigger,
        budget && 'beforeModelCall' in budget
          ? budget
          : createBudgetTracker({ ...DEFAULT_BUDGET, ...(budget as Partial<RunBudget>) }),
      ),
    interpretTurn: (snapshot, turn) => interpreter.interpretTurn(snapshot, turn),
    async answerGuest(ctx, input) {
      if (ctx.actor.kind === 'guest' && ctx.actor.reservationId !== input.reservationId) {
        throw new AgentError('FORBIDDEN', 'Reservation outside guest scope');
      }
      const snapshot = await assembler.assembleContext(ctx, {
        subject: { reservationId: input.reservationId },
        role: 'guest',
        purpose: 'answer_question',
        query: input.question,
      });
      return answerGuest(gateway, snapshot, input.question, { language: input.language });
    },
    async postCopilotMessage(ctx, caseId, req) {
      if (ctx.actor.kind !== 'staff') {
        throw new AgentError('FORBIDDEN', 'the case copilot is for staff');
      }
      const handle = await runs.startRun(ctx, {
        subject: { caseId },
        purpose: 'answer_question',
        role: 'staff',
        trigger: { kind: 'copilot_message', ref: req.clientMessageId, instruction: null },
        copilot: {
          conversationId: req.conversationId,
          question: req.text,
          previous: req.previous ?? [],
        },
      });
      return {
        conversationId: req.conversationId,
        turnId: req.clientMessageId,
        runId: handle.runId,
        cursor: `${handle.runId}:000001`,
        done: handle.done,
      };
    },
  };
};
