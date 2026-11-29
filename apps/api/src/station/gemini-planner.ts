import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  ActionTypeSchema,
  affectedStays,
  assessPriority,
  buildingsWithOpenIncidents,
  checkProposals,
  checkRepair,
  cleanText,
  createRulePlanner,
  GUEST_MESSAGE_TEMPLATES,
  guestNamesOf,
  type PlainContext,
  type Planner,
  type PlannerInput,
  type Proposal,
  type ProposalStep,
  redactText,
  rootTicketOf,
  stepsSentence,
} from '@arbio-station/tickets';
import { z } from 'zod';
import type { Logger } from '../logging/logger.js';

/**
 * The Gemini ticket planner ("llm:<model>"), behind the core's Planner port.
 *
 * It never invents work. The rule planner (rules@1) proposes first; Gemini then reads the
 * situation (ticket, who is in the flat, whether a free flat exists, the rule planner's
 * options) and
 *   - chooses ONE of the options the rules already built (recommended or an alternative),
 *   - writes a plain headline and why for the person who confirms.
 * Guardrails:
 *   - output is Zod-validated; any failure, unsafe text or a timeout (~6 s) keeps the rule
 *     proposal unchanged (plannerId rules@1);
 *   - steps, amounts, action types, guests and templates come only from the rule options,
 *     so the LLM can never add an action type or raise an amount;
 *   - the result is checked again by the core guard (checkProposals), and the core still
 *     computes tiers, approvers, priority floors and owner consent when a person confirms;
 *   - the prompt holds no guest names, contact details or codes: titles and reasons are
 *     redacted and the model refers to the guest as "{guest}".
 */

export const PLANNER_TIMEOUT_MS = 6_000;
/** At most this many proposals are refined per trigger (cost and latency bound). */
const MAX_REFINED = 4;

export interface GenerateRequest {
  readonly system: string;
  readonly prompt: string;
  readonly schema: unknown;
  readonly signal: AbortSignal;
}
export type Generate = (req: GenerateRequest) => Promise<string>;

export interface GeminiPlannerOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly logger: Logger;
  readonly timeoutMs?: number;
  /** Test seam: replaces the Gemini call. */
  readonly generate?: Generate;
  /** The planner whose options Gemini chooses from (default: the rule planner). */
  readonly base?: Planner;
}

/** A planner that can also refine proposals made elsewhere (intent mapping, staff tickets). */
export interface RefiningPlanner extends Planner {
  refine(input: PlannerInput, proposals: readonly Proposal[]): Promise<readonly Proposal[]>;
}

export const isRefiningPlanner = (p: Planner): p is RefiningPlanner =>
  typeof (p as Partial<RefiningPlanner>).refine === 'function';

export const AiPlanSchema = z.object({
  /** "recommended" or the id of one of the alternatives. */
  choice: z.string().min(1).max(80),
  headline: z.string().min(5).max(110),
  why: z.string().min(5).max(260),
  options: z
    .array(z.object({ id: z.string().min(1).max(80), plain: z.string().min(3).max(180) }))
    .max(6)
    .optional(),
  confidence: z.number().min(0).max(1),
});
export type AiPlan = z.infer<typeof AiPlanSchema>;

const SYSTEM = `You are Station, the operations agent of Arbio, a short-term rental company.
A person on the ops team will read your suggestion and confirm it ("read and confirm").
You get one ticket, the facts about the flat and the building, and the options Arbio's rules
already built. Your job:
1. Choose the ONE option that is best for the guest and for Arbio. Arbio's playbook: if a
   suitable free flat exists, moving the guest is usually best and the repair can wait; if no
   flat is free and the guest is in the flat, the repair is urgent. Safety comes first.
2. Write a plain English headline (one imperative sentence, at most 100 characters) and one
   "why" sentence a busy colleague understands at a glance.
3. Optionally write one plain sentence per option.
Rules: only choose an option id from the list. Never invent actions, amounts, flats or dates.
Never write ids, file names, config keys, section numbers, codes or personal data. Refer to the
guest only as {guest}. Use the flat names given. Answer with JSON only.`;

const UNSAFE = [
  /\b[a-z]{3}-[a-z0-9]{6,}\b/i, // ids (cas-…, rsv-…, unt-…)
  /\.json\b|\.md\b|HOW_WE_WORK|§/i,
  /\b[a-z]+_[a-z_]+\b/, // snake_case keys
  /https?:\/\//i,
  /@/,
];
const isSafeText = (s: string) => !UNSAFE.some((re) => re.test(s));

const stepShape = (s: ProposalStep) => {
  switch (s.kind) {
    case 'propose_action':
      return { kind: s.kind, actionType: s.actionType, amountEur: s.amountEur };
    case 'guest_message':
      return { kind: s.kind, template: s.templateKey };
    case 'open_subticket':
      return { kind: s.kind, work: s.subticket.kind, priority: s.subticket.priority ?? null };
    case 'set_priority':
      return { kind: s.kind, priority: s.assessment.priority };
    case 'set_owner':
      return { kind: s.kind, team: s.team };
    case 'open_ticket':
      return { kind: s.kind };
  }
};

interface Situation {
  readonly prompt: string;
  readonly scrub: (t: string) => string;
  readonly plain: PlainContext;
}

const situationOf = (p: Proposal, input: PlannerInput): Situation | null => {
  if (!p.ticketId) return null;
  const ticket = rootTicketOf(input.tickets, p.ticketId);
  if (!ticket) return null;
  const { data, now, config, jobs, tickets } = input;
  const names = guestNamesOf(data, ticket.refs.reservationIds);
  const scrub = (t: string) => redactText(cleanText(t), names);
  const plain: PlainContext = { ticket, data, now, config };
  const unitId = ticket.refs.unitIds[0];
  const unit = unitId ? data.unit(unitId) : undefined;
  const stays = unitId ? affectedStays(data, unitId, now, config) : null;
  const assessment = checkRepair(ticket, config).repair
    ? assessPriority(ticket, data, now, {
        jobs,
        config,
        avoidBuildingIds: buildingsWithOpenIncidents(tickets),
      })
    : null;
  const options = [
    { id: 'recommended', steps: p.steps },
    ...p.alternatives.map((a) => ({ id: a.id, steps: a.steps })),
  ].map((o) => ({
    id: o.id,
    does: scrub(stepsSentence(o.steps, p.reasons, plain)),
    steps: o.steps.map(stepShape),
  }));
  const facts = {
    trigger: input.trigger.kind,
    ticket: {
      category: ticket.category,
      problem: scrub(ticket.title),
      currentPriority: ticket.priority,
      status: ticket.status,
      flat: unit?.profile.name ?? null,
    },
    occupancy: {
      guestsInFlatNow: stays?.inFlat?.reservation.guest.composition.numberOfGuests ?? 0,
      nightsLeft: stays?.inFlat ? stays.nightsLeft : 0,
      guestLeavesToday: Boolean(stays?.leavingToday),
      arrivalWithinHours: stays?.arriving ? config.priority.arrivalSoonHours : null,
      buildingAwarePriority: assessment?.priority ?? null,
      freeFlatForMove: assessment?.relocation
        ? {
            name: assessment.relocation.name,
            sameBuilding: assessment.relocation.tier.startsWith('same_building'),
            downgrade: assessment.relocation.downgrade,
          }
        : null,
    },
    rulesSay: p.reasons.slice(0, 6).map((r) => scrub(r.text)),
    options,
    allowedStepKinds: [
      'set_priority',
      'open_ticket',
      'open_subticket',
      'set_owner',
      'propose_action',
      'guest_message',
    ],
    allowedActionTypes: ActionTypeSchema.options,
    allowedGuestTemplates: GUEST_MESSAGE_TEMPLATES,
  };
  return { prompt: JSON.stringify(facts), scrub, plain };
};

/** Applies a validated AI plan to the rule proposal; null when it does not fit. */
export const applyAiPlan = (
  p: Proposal,
  plan: AiPlan,
  model: string,
): Proposal | null => {
  const texts = [plan.headline, plan.why, ...(plan.options ?? []).map((o) => o.plain)];
  if (!texts.every(isSafeText)) return null;
  const ids = new Set(['recommended', ...p.alternatives.map((a) => a.id)]);
  if (!ids.has(plan.choice)) return null;
  let steps = p.steps;
  let alternatives = p.alternatives;
  // Option id as the card will show it after a swap: chosen → recommended, old → rules_plan.
  const rename = (id: string) =>
    plan.choice === 'recommended'
      ? id
      : id === plan.choice
        ? 'recommended'
        : id === 'recommended'
          ? 'rules_plan'
          : id;
  if (plan.choice !== 'recommended') {
    const chosen = p.alternatives.find((a) => a.id === plan.choice);
    if (!chosen) return null;
    steps = chosen.steps;
    alternatives = [
      { id: 'rules_plan', label: clip(p.title, 80), steps: p.steps },
      ...p.alternatives.filter((a) => a.id !== plan.choice),
    ];
  }
  const optionPlain: Record<string, string> = {};
  for (const o of plan.options ?? []) if (ids.has(o.id)) optionPlain[rename(o.id)] = o.plain;
  return {
    ...p,
    plannerId: `llm:${model}`,
    title: clip(plan.headline.replaceAll('{guest}', 'the guest'), 200),
    steps,
    alternatives,
    headline: plan.headline,
    why: plan.why,
    optionPlain,
    confidence: plan.confidence,
  };
};

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

const geminiGenerate =
  (apiKey: string, model: string): Generate =>
  async ({ system, prompt, schema, signal }) => {
    const ai = new GoogleGenAI({ apiKey, vertexai: false });
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        temperature: 0.2,
        maxOutputTokens: 1_024,
        abortSignal: signal,
      },
    });
    return response.text ?? '';
  };

const withTimeout = async <T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('timeout'));
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const AI_SCHEMA = z.toJSONSchema(AiPlanSchema);

export const createGeminiPlanner = (options: GeminiPlannerOptions): RefiningPlanner => {
  const base = options.base ?? createRulePlanner();
  const generate = options.generate ?? geminiGenerate(options.apiKey, options.model);
  const timeoutMs = options.timeoutMs ?? PLANNER_TIMEOUT_MS;
  const id = `llm:${options.model}`;

  const refineOne = async (p: Proposal, input: PlannerInput): Promise<Proposal> => {
    const situation = situationOf(p, input);
    if (!situation) return p;
    const started = Date.now();
    const log = (outcome: string, extra: Record<string, unknown> = {}) =>
      options.logger.info('ai plan', {
        model: options.model,
        trigger: input.trigger.kind,
        category: situation.plain.ticket.category,
        outcome,
        ms: Date.now() - started,
        ...extra,
      });
    try {
      const raw = await withTimeout(
        (signal) =>
          generate({ system: SYSTEM, prompt: situation.prompt, schema: AI_SCHEMA, signal }),
        timeoutMs,
      );
      const parsed = AiPlanSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        log('fallback', { reason: 'invalid_output' });
        return p;
      }
      const applied = applyAiPlan(p, parsed.data, options.model);
      if (!applied) {
        log('fallback', { reason: 'unsafe_or_unknown_option' });
        return p;
      }
      const guarded = checkProposals([applied], input).accepted[0];
      if (!guarded) {
        log('fallback', { reason: 'guard_rejected' });
        return p;
      }
      log('ai', { choice: parsed.data.choice === 'recommended' ? 'rules' : 'alternative' });
      return guarded;
    } catch (e) {
      log('fallback', { reason: e instanceof Error && e.message === 'timeout' ? 'timeout' : 'error' });
      return p;
    }
  };

  const refine: RefiningPlanner['refine'] = async (input, proposals) => {
    const head = proposals.slice(0, MAX_REFINED);
    const refined = await Promise.all(head.map((p) => refineOne(p, input)));
    return [...refined, ...proposals.slice(MAX_REFINED)];
  };

  return {
    id,
    plan: async (input) => {
      const proposals = await base.plan(input);
      // The sweep runs over everything, often: rules only, no model calls.
      return input.trigger.kind === 'detector_sweep' ? proposals : refine(input, proposals);
    },
    refine,
  };
};
