import type { ProblemFingerprint } from '@arbio-station/contracts';
import { type LlmAttempt, type LlmGateway, LlmGatewayError } from '../llm/index.js';
import { abortCause, throwIfAborted } from './abort.js';
import { BudgetExhaustedError, type BudgetTracker } from './budget.js';
import {
  type InterpretedProblem,
  interpretTurnRules,
  type ProblemMention,
  type RulesInterpretContext,
  type TurnInterpretation,
  type TurnInterpretationOutput,
  TurnInterpretationOutputSchema,
  type Urgency,
} from './interpretation.js';
import { buildInterpretMessages, PROMPT_TEMPLATES } from './prompts.js';
import { sanitizeText } from './sanitize.js';
import type { ContextSnapshot } from './snapshot.js';

export interface InterpretTurnInput {
  readonly turnId: string | null;
  readonly text: string;
  readonly language: string | null;
  /** When the guest said it (fingerprint observedFrom). */
  readonly observedAt: string;
}

export interface InterpretResult extends TurnInterpretation {
  readonly attempts: readonly LlmAttempt[];
  readonly promptTemplateId: string | null;
  readonly model: { provider: string; model: string; version: string | null } | null;
}

export interface TurnInterpreter {
  interpretTurn(
    snapshot: ContextSnapshot,
    turn: InterpretTurnInput,
    opts?: { readonly budget?: BudgetTracker; readonly signal?: AbortSignal },
  ): Promise<InterpretResult>;
}

const RULES_ID = 'rules@1';

/** What the rules interpreter may borrow from the case ("still nothing" → the case's object). */
export const rulesContextOf = (
  s: ContextSnapshot,
  languageHint: string | null,
): RulesInterpretContext => {
  const p = s.problems.find((x) => x.id === s.subject.problemId) ?? s.problems[0];
  const kind =
    p && ['heating_hot_water', 'power', 'water'].includes(p.category)
      ? ('building_system' as const)
      : p?.category === 'internet'
        ? ('service' as const)
        : ('equipment' as const);
  return {
    fallbackObject: p
      ? { category: p.category, label: p.objectLabel, kind }
      : s.case
        ? { category: s.case.category, label: null, kind: 'unit' }
        : null,
    languageHint: languageHint ?? s.stay?.language ?? null,
    vulnerableHint: s.problems.some((x) => x.vulnerableGuests),
  };
};

const fingerprintOf = (
  m: ProblemMention,
  s: ContextSnapshot,
  observedAt: string,
): ProblemFingerprint => ({
  category: m.category,
  // A guest request ("turn the heating up") is never the same problem as a repair of that object.
  object:
    m.status === 'requested'
      ? { kind: 'service', ref: null, label: `request: ${m.object.label ?? m.category}` }
      : { kind: m.object.kind, ref: null, label: m.object.label },
  location: {
    unitId: s.stay?.unitId ?? null,
    buildingId: s.stay?.buildingId ?? null,
    room: m.room,
  },
  symptom: m.symptom,
  observedFrom: observedAt,
  observedUntil: m.status === 'resolved' ? observedAt : null,
  key: null,
});

const finish = (
  out: TurnInterpretationOutput,
  s: ContextSnapshot,
  turn: InterpretTurnInput,
  meta: Omit<InterpretResult, 'problems' | 'intents' | 'language' | 'urgency'>,
): InterpretResult => ({
  problems: out.problems.map(
    (m): InterpretedProblem => ({
      ...m,
      quote: sanitizeText(m.quote).text.slice(0, 500),
      fingerprint: fingerprintOf(m, s, turn.observedAt),
      requiresConfirmation: m.status === 'resolved',
    }),
  ),
  intents: out.intents.map((i) => ({ ...i, text: sanitizeText(i.text).text.slice(0, 500) })),
  language: out.language,
  urgency: out.urgency,
  ...meta,
});

const URGENCY_RANK: Readonly<Record<Urgency, number>> = {
  low: 0,
  normal: 1,
  high: 2,
  emergency: 3,
};

const maxUrgency = (a: Urgency, b: Urgency): Urgency =>
  URGENCY_RANK[a] >= URGENCY_RANK[b] ? a : b;

/**
 * Safety floor: a deterministic safety finding is never lost because a model missed it, and
 * deterministic emergency/high-urgency signals cannot be downgraded to low. Safety mentions of
 * the rules pass are appended (renumbered) and urgency becomes emergency.
 */
export const mergeSafetyFloor = (
  model: TurnInterpretationOutput,
  rules: TurnInterpretationOutput,
): { out: TurnInterpretationOutput; added: boolean } => {
  const ruleSafety = rules.problems.filter((p) => p.safetyRisk);
  const hasModelSafety = model.problems.some((p) => p.safetyRisk);
  const floor: Urgency =
    ruleSafety.length > 0 || hasModelSafety
      ? 'emergency'
      : rules.urgency === 'high'
        ? 'high'
        : 'low';
  const urgency = maxUrgency(model.urgency, floor);
  if (ruleSafety.length === 0 || hasModelSafety) {
    if (urgency === model.urgency) return { out: model, added: false };
    return {
      out: TurnInterpretationOutputSchema.parse({ ...model, urgency }),
      added: false,
    };
  }
  let n = model.problems.length;
  const extra = ruleSafety.map((p) => ({ ...p, ref: `p${++n}` }));
  return {
    out: TurnInterpretationOutputSchema.parse({
      ...model,
      problems: [...model.problems, ...extra].slice(0, 8),
      intents: [
        ...model.intents,
        ...extra.map((p) => ({
          kind: 'report_problem' as const,
          problemRef: p.ref,
          text: p.quote,
        })),
      ].slice(0, 12),
      urgency: 'emergency',
    }),
    added: true,
  };
};

/** interpretTurn (V-009): LLM primary, rules@1 fallback, deterministic safety floor. */
export const createTurnInterpreter = (deps: { readonly gateway: LlmGateway }): TurnInterpreter => ({
  async interpretTurn(snapshot, turn, opts = {}) {
    const clean = sanitizeText(turn.text).text;
    const rules = interpretTurnRules(clean, rulesContextOf(snapshot, turn.language));
    const degraded = (reason: string, attempts: readonly LlmAttempt[]) =>
      finish(rules, snapshot, turn, {
        interpreterId: RULES_ID,
        degraded: true,
        degradedReason: reason,
        notes: [],
        attempts,
        promptTemplateId: null,
        model: null,
      });
    if (!deps.gateway.status.available) {
      return degraded(`llm_unavailable: ${deps.gateway.status.reason ?? 'unconfigured'}`, []);
    }
    const attempts: LlmAttempt[] = [];
    const budget = opts.budget;
    try {
      throwIfAborted(opts.signal);
      const result = await deps.gateway.generate({
        task: 'interpret_turn',
        schema: TurnInterpretationOutputSchema,
        schemaName: 'TurnInterpretation',
        messages: buildInterpretMessages(snapshot, {
          turnId: turn.turnId,
          text: turn.text,
          language: turn.language,
        }),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(budget ? { remainingMs: () => budget.remainingMs() } : {}),
        beforeAttempt: () => opts.budget?.beforeModelCall(),
        afterAttempt: (a) => {
          attempts.push(a);
          opts.budget?.recordModelCall(a);
        },
      });
      // Not accepted after the deadline or over the cost limit (A-026).
      throwIfAborted(opts.signal);
      opts.budget?.check();
      const merged = mergeSafetyFloor(result.value, rules);
      return finish(merged.out, snapshot, turn, {
        interpreterId: `llm:${result.provider}/${result.model}`,
        degraded: false,
        degradedReason: null,
        notes: merged.added ? ['rules@1 safety floor added a safety mention the model missed'] : [],
        attempts: result.attempts,
        promptTemplateId: PROMPT_TEMPLATES.interpret,
        model: { provider: result.provider, model: result.model, version: result.modelVersion },
      });
    } catch (e) {
      const cause = abortCause(e, opts.signal);
      if (cause instanceof BudgetExhaustedError) {
        return degraded(`budget_exhausted: ${cause.dimension}`, attempts);
      }
      if (cause) throw cause;
      if (e instanceof LlmGatewayError && e.code !== 'aborted') {
        return degraded(`provider_outage: ${e.lastErrorCode ?? e.code}`, e.attempts);
      }
      throw e;
    }
  },
});
