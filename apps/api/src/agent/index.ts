/**
 * Public interface of the intelligence layer (`agent` module, W2). Other modules import from
 * here only. See docs/architecture/ownership.md.
 */
export { RunCancelledError } from './abort.js';
export {
  type AssembleHooks,
  type AssembleRequest,
  type ContextAssembler,
  createContextAssembler,
  detectContradictions,
} from './assembler.js';
export {
  type BudgetDimension,
  BudgetExhaustedError,
  type BudgetTracker,
  createBudgetTracker,
  DEFAULT_BUDGET,
  type RunBudget,
} from './budget.js';
export { type CopilotAnswer, CopilotOutputSchema, rulesCopilotAnswer } from './copilot.js';
export { AgentError, type AgentErrorCode } from './errors.js';
export {
  createFakeCasePort,
  createFakeContextPort,
  createFakeHistoryPort,
  createRecordingActionPort,
  type FakeWorld,
} from './fakes.js';
export {
  type AnswerGuestInput,
  answerGuest,
  answerGuestRules,
  type GuestAnswer,
  type GuestAnswerOutput,
  GuestAnswerOutputSchema,
  GuestAnswerSchema,
  hasSecretLeak,
} from './guest-answer.js';
export { type IdGen, randomIds, sequentialIds } from './ids.js';
export {
  createTurnInterpreter,
  type InterpretResult,
  type InterpretTurnInput,
  mergeSafetyFloor,
  type TurnInterpreter,
} from './interpret.js';
export {
  INTENT_KINDS,
  type IntentKind,
  type InterpretedProblem,
  interpretTurnRules,
  type ProblemMention,
  type TurnIntent,
  type TurnInterpretation,
  type TurnInterpretationOutput,
  TurnInterpretationOutputSchema,
  TurnInterpretationSchema,
} from './interpretation.js';
export {
  type CopilotCitation,
  type CopilotTurn,
  type CopilotTurnMeta,
  type CopilotTurnStore,
  createPostgresCopilotTurns,
  createPostgresRunStore,
  type DurableRunStore,
  type InterruptedRun,
  type RunFrameFilter,
  runMatches,
} from './pg-store.js';
export {
  type Claim,
  ClaimSchema,
  type GuardOptions,
  type GuardReport,
  guardPlan,
  type PlannerOutput,
  PlannerOutputSchema,
  validatePlanOutput,
} from './plan-guard.js';
export {
  type CentralPlanner,
  createCentralPlanner,
  type GuardContext,
  type PlanResult,
  type PlanTrigger,
} from './planner.js';
export type * from './ports.js';
export { PROMPT_TEMPLATES, renderTools } from './prompts.js';
export { planWithRules, RULES_PLANNER_ID } from './rules-planner.js';
export { createInMemoryEventSink, createInMemoryRunStore, type RunStore } from './run-store.js';
export {
  type AgentRunService,
  type AgentRunView,
  createAgentRunService,
  type RunHandle,
  type RunResult,
  type StartRunRequest,
} from './runs.js';
export { looksLikeInjection, sanitizeText } from './sanitize.js';
export {
  type AssembleContextRequest,
  type CopilotMessageHandle,
  type CopilotMessageRequest,
  createIntelligenceService,
  type IntelligenceDeps,
  type IntelligenceService,
} from './service.js';
export {
  type ContextSnapshot,
  ContextSnapshotSchema,
  type SnapshotRole,
} from './snapshot.js';
