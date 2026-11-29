import {
  type ActionId,
  type AgentRunPurpose,
  type ConversationId,
  type ConversationTurn,
  ConversationTurnSchema,
  type EvidenceId,
  PlanSchema,
  type SourceId,
  type ToolCallIntent,
} from '@arbio-station/contracts';
import { z } from 'zod';
import { type LlmAttempt, LlmGatewayError } from '../llm/index.js';
import { abortCause, throwIfAborted, throwIfCancelled } from './abort.js';
import type { ContextAssembler } from './assembler.js';
import { BudgetExhaustedError } from './budget.js';
import {
  assembleForRun,
  attemptStep,
  type ExecEnv,
  proposeIntents,
  recordDropped,
  toEvidenceItems,
} from './exec.js';
import {
  ClaimSchema,
  type GuardReport,
  PlannerIntentSchema,
  type PlannerOutput,
} from './plan-guard.js';
import type { CentralPlanner } from './planner.js';
import type { ActionProposalPort, SnapshotSubject } from './ports.js';
import { buildCopilotMessages, PROMPT_TEMPLATES } from './prompts.js';
import type { RunStore } from './run-store.js';
import { sanitizeText } from './sanitize.js';
import type { ContextSnapshot } from './snapshot.js';

/**
 * Case copilot (S-008): a staff_copilot turn runs the SAME assembler, gateway, guard and tool
 * catalogue as the planner, in "answer/investigate" purpose. The answer is streamed
 * (copilot.delta, then copilot.message with citations and flagged unsupported claims).
 * Proposed actions go to the tools/policy port like any plan; nothing is executed here.
 */
export const CopilotOutputSchema = z.object({
  answer: z.string().min(1).max(4000),
  claims: z.array(ClaimSchema).max(20),
  proposedActions: z.array(PlannerIntentSchema).max(5),
  evidenceNeeded: PlanSchema.shape.evidenceNeeded.max(5),
});
export type CopilotOutput = z.infer<typeof CopilotOutputSchema>;

export interface CopilotAnswer {
  readonly answer: string;
  readonly turn: ConversationTurn;
  readonly citations: readonly { evidenceId: string; sourceId: string; title: string }[];
  readonly unsupportedClaims: readonly string[];
  readonly proposedActions: readonly ToolCallIntent[];
  readonly proposedActionIds: readonly ActionId[];
  readonly report: GuardReport;
  readonly degraded: boolean;
  readonly degradedReason: string | null;
  readonly model: { provider: string; model: string; version: string | null } | null;
  readonly promptTemplateId: string | null;
  readonly snapshot: ContextSnapshot;
}

const chunk = (text: string, size = 400): string[] => {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf(' ', size);
    const at = cut > size / 2 ? cut + 1 : size;
    out.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  if (rest) out.push(rest);
  return out;
};

/** Degraded copilot: a cited, rules-based case summary (no model). */
export const rulesCopilotAnswer = (s: ContextSnapshot, reason: string): CopilotOutput => {
  const lines = [
    `The language model is unavailable (${reason}); this is a rules-based case summary.`,
  ];
  const claims: CopilotOutput['claims'] = [];
  if (s.case) {
    lines.push(
      `Case "${s.case.title}": state ${s.case.state}, priority ${s.case.priority}, owner ${s.case.ownerTeam}.`,
    );
  }
  for (const p of s.problems) lines.push(`Problem: ${p.title} (${p.status}) — ${p.symptom}.`);
  const open = s.actions.filter((a) => !['confirmed', 'rejected', 'cancelled'].includes(a.state));
  if (open.length > 0)
    lines.push(`Open actions: ${open.map((a) => `${a.toolId} (${a.state})`).join(', ')}.`);
  const usable = s.evidence.filter((e) => !e.quarantined).slice(0, 3);
  usable.forEach((e, i) => {
    const text = `[${i + 1}] ${e.title}: ${e.excerpt.slice(0, 160)}`;
    lines.push(text);
    claims.push({ text: text.slice(0, 500), citations: [e.evidenceId] });
  });
  if (s.contradictions.length > 0) {
    lines.push(`Sources disagree on: ${s.contradictions.map((c) => c.key).join(', ')}.`);
  }
  return {
    answer: lines.join('\n').slice(0, 4000),
    claims,
    proposedActions: [],
    evidenceNeeded: [],
  };
};

export interface CopilotRequest {
  readonly subject: SnapshotSubject;
  readonly purpose: AgentRunPurpose;
  readonly question: string;
  readonly previous: readonly { readonly speaker: string; readonly text: string }[];
  readonly conversationId: ConversationId;
  readonly actions: ActionProposalPort | null;
  /** The central planner: copilot proposals go through ITS guard (validator included). */
  readonly planner: Pick<CentralPlanner, 'guard'>;
}

export const runCopilot = async (
  env: ExecEnv,
  assembler: ContextAssembler,
  store: RunStore,
  req: CopilotRequest,
): Promise<CopilotAnswer> => {
  const snapshot = await assembleForRun(env, assembler, {
    subject: req.subject,
    role: 'staff',
    purpose: req.purpose,
    query: req.question,
  });
  await store.setEvidence(env.runId, toEvidenceItems(snapshot));
  throwIfCancelled(env.signal);

  let output: CopilotOutput;
  let degraded = false;
  let degradedReason: string | null = null;
  let model: CopilotAnswer['model'] = null;
  let promptTemplateId: string | null = null;
  if (!env.gateway.status.available) {
    degraded = true;
    degradedReason = `llm_unavailable: ${env.gateway.status.reason ?? 'unconfigured'}`;
    output = rulesCopilotAnswer(snapshot, degradedReason);
  } else {
    const attempts: LlmAttempt[] = [];
    let stoppedBy: BudgetExhaustedError['dimension'] | null = null;
    try {
      throwIfAborted(env.signal);
      const result = await env.gateway.generate({
        task: 'copilot_answer',
        schema: CopilotOutputSchema,
        schemaName: 'CopilotAnswer',
        messages: buildCopilotMessages(snapshot, req.question, req.previous),
        signal: env.signal,
        remainingMs: () => env.budget.remainingMs(),
        beforeAttempt: () => env.budget.beforeModelCall(),
        afterAttempt: (a) => {
          attempts.push(a);
          env.budget.recordModelCall(a);
        },
      });
      // Not accepted after the deadline or over the cost limit (A-026).
      throwIfAborted(env.signal);
      env.budget.check();
      output = result.value;
      model = { provider: result.provider, model: result.model, version: result.modelVersion };
      promptTemplateId = result.promptTemplateId;
    } catch (e) {
      const cause = abortCause(e, env.signal);
      if (cause instanceof BudgetExhaustedError) {
        stoppedBy = cause.dimension;
        output = {
          answer: `I stopped: this copilot run reached its ${cause.dimension.replace('_', ' ')} budget.`,
          claims: [],
          proposedActions: [],
          evidenceNeeded: [],
        };
      } else if (cause) {
        throw cause;
      } else if (e instanceof LlmGatewayError && e.code !== 'aborted') {
        degraded = true;
        degradedReason = `provider_outage: ${e.lastErrorCode ?? e.code}`;
        output = rulesCopilotAnswer(snapshot, degradedReason);
      } else {
        throw e;
      }
    }
    for (const a of attempts) await attemptStep(env, a, 'copilot', PROMPT_TEMPLATES.copilot);
    if (stoppedBy) {
      await env.step('budget', `Budget exhausted (${stoppedBy})`, {
        detail: { dimension: stoppedBy },
      });
    }
  }
  if (degraded) {
    await env.step(
      'error',
      `Copilot model unavailable → rules summary (degraded): ${degradedReason}`,
    );
  }

  const asPlan: PlannerOutput = {
    problemUpdate: null,
    evidenceNeeded: output.evidenceNeeded,
    proposedActions: output.proposedActions,
    followups: [],
    confidence: 1,
    humanReason: null,
    humanReasonDetail: null,
    guestReply: null,
    claims: output.claims,
  };
  const { plan, report } = req.planner.guard(snapshot, asPlan);
  const evidenceById = new Map(snapshot.evidence.map((e) => [e.evidenceId as string, e]));
  const citations = [
    ...new Map(
      report.claims
        .flatMap((c) => c.citations)
        .map((id) => evidenceById.get(id))
        .filter((e) => e !== undefined)
        .map((e) => [
          e.evidenceId,
          { evidenceId: e.evidenceId, sourceId: e.sourceId, title: e.title },
        ]),
    ).values(),
  ];
  const answer = sanitizeText(output.answer).text;

  const proposedActionIds = await proposeIntents(
    env,
    req.actions,
    snapshot,
    plan.proposedActions,
    'Copilot proposed',
  );
  await recordDropped(env, report.dropped);
  throwIfCancelled(env.signal);

  const turnId = env.ids('trn');
  const at = env.now();
  const turn = ConversationTurnSchema.parse({
    id: turnId,
    conversationId: req.conversationId,
    revision: 1,
    speaker: 'assistant',
    speakerRef: { kind: 'agent', id: env.runId, displayName: 'Station' },
    text: { original: answer, language: null, translation: null },
    final: true,
    signal: null,
    about: { caseId: snapshot.case?.id ?? null, problemId: snapshot.subject.problemId },
    observedAt: at,
    acceptedAt: at,
    audio: null,
    asr: null,
    supersedesRevision: null,
    supersededByRevision: null,
    attachmentIds: [],
  });
  let seq = 0;
  for (const delta of chunk(answer)) {
    seq++;
    await env.frame({
      type: 'copilot.delta',
      data: { conversationId: req.conversationId, turnId, runId: env.runId, seq, delta },
    });
  }
  await env.step(
    'message',
    `Copilot answered (${citations.length} citation(s), ${report.unsupportedClaims.length} unsupported)`,
    {
      refs: {
        evidenceIds: citations.map((c) => c.evidenceId as EvidenceId),
        sourceIds: citations.map((c) => c.sourceId as SourceId),
      },
    },
  );
  await env.frame({
    type: 'copilot.message',
    data: {
      conversationId: req.conversationId,
      turn,
      runId: env.runId,
      citations,
      unsupportedClaims: report.unsupportedClaims.map((u) => u.slice(0, 500)),
      proposedActionIds,
    },
  });
  return {
    answer,
    turn,
    citations,
    unsupportedClaims: report.unsupportedClaims,
    proposedActions: plan.proposedActions,
    proposedActionIds,
    report,
    degraded,
    degradedReason,
    model,
    promptTemplateId,
    snapshot,
  };
};
