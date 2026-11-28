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
import { LlmGatewayError } from '../llm/index.js';
import { redactString } from '../logging/redact.js';
import type { ContextAssembler } from './assembler.js';
import { BudgetExhaustedError } from './budget.js';
import { assembleForRun, attemptStep, type ExecEnv, toEvidenceItems } from './exec.js';
import {
  ClaimSchema,
  type GuardReport,
  guardPlan,
  PlannerIntentSchema,
  type PlannerOutput,
} from './plan-guard.js';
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
    try {
      const result = await env.gateway.generate({
        task: 'copilot_answer',
        schema: CopilotOutputSchema,
        schemaName: 'CopilotAnswer',
        messages: buildCopilotMessages(snapshot, req.question, req.previous),
        signal: env.signal,
        beforeAttempt: () => env.budget.beforeModelCall(),
        afterAttempt: (a) => env.budget.recordModelCall(a),
      });
      for (const a of result.attempts) {
        await attemptStep(env, a, 'copilot', PROMPT_TEMPLATES.copilot);
      }
      output = result.value;
      model = { provider: result.provider, model: result.model, version: result.modelVersion };
      promptTemplateId = result.promptTemplateId;
    } catch (e) {
      if (e instanceof BudgetExhaustedError) {
        degraded = false;
        output = {
          answer: `I stopped: this copilot run reached its ${e.dimension.replace('_', ' ')} budget.`,
          claims: [],
          proposedActions: [],
          evidenceNeeded: [],
        };
        await env.step('budget', `Budget exhausted (${e.dimension})`, {
          detail: { dimension: e.dimension },
        });
      } else if (e instanceof LlmGatewayError && e.code !== 'aborted') {
        for (const a of e.attempts) await attemptStep(env, a, 'copilot', PROMPT_TEMPLATES.copilot);
        degraded = true;
        degradedReason = `provider_outage: ${e.lastErrorCode ?? e.code}`;
        output = rulesCopilotAnswer(snapshot, degradedReason);
      } else {
        throw e;
      }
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
  const { plan, report } = guardPlan(asPlan, snapshot);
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

  const proposedActionIds: ActionId[] = [];
  for (const intent of plan.proposedActions) {
    let actionId: ActionId | null = null;
    if (req.actions && snapshot.case) {
      actionId = (
        await req.actions.propose(env.ctx, {
          caseId: snapshot.case.id,
          problemId: snapshot.subject.problemId,
          runId: env.runId,
          intent,
        })
      ).actionId;
      proposedActionIds.push(actionId);
      await env.frame({
        type: 'action.proposed',
        data: {
          actionId,
          caseId: snapshot.case.id,
          toolId: intent.toolId,
          inputPreview: redactString(JSON.stringify(intent.input)).slice(0, 1000),
        },
      });
    }
    await env.step(
      'tool_proposed',
      `Copilot proposed ${intent.toolId}: ${intent.rationale}`.slice(0, 1000),
      {
        refs: {
          toolId: intent.toolId,
          evidenceIds: intent.evidenceIds,
          actionIds: actionId ? [actionId] : [],
        },
      },
    );
  }
  for (const d of report.dropped) {
    await env.step('tool_proposed', `Dropped ${d.toolId}: ${d.reason}`.slice(0, 1000), {
      detail: { dropped: true, reason: d.reason },
    });
  }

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
