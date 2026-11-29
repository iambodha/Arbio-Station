import {
  type EscalationReason,
  type Plan,
  PlanSchema,
  TOOL_CATALOGUE,
  type ToolCallIntent,
  type ToolCatalogueEntry,
  ToolIdSchema,
} from '@arbio-station/contracts';
import { z } from 'zod';
import type { ToolInputValidator } from './ports.js';
import { looksLikeInjection, sanitizeText } from './sanitize.js';
import { type ContextSnapshot, citableIds } from './snapshot.js';

/**
 * Planner output contract and guard (A-002, A-006, A-024, SEC-009, SEC-010).
 *
 * The model (or rules@1) returns `PlannerOutput`: the contract Plan, with tool intents and
 * citations kept loose enough that ONE bad citation does not void a whole plan, plus `claims`
 * (factual statements with the ids they rest on). Structural problems (missing fields, wrong
 * types, confidence out of range) fail the schema → the provider output is rejected.
 * `guardPlan` then turns it into a contract `Plan` that only proposes what the catalogue,
 * the snapshot's scope and its evidence support. The guard never sets tiers or approvals:
 * authority is the policy engine's (A-006).
 */

export const PlannerIntentSchema = z.object({
  toolId: z.string().min(1).max(100),
  input: z.record(z.string(), z.unknown()),
  rationale: z.string().min(1).max(2000),
  evidenceIds: z.array(z.string().max(100)).max(20),
  expectedOutcome: z.string().min(1).max(500),
});
export type PlannerIntent = z.infer<typeof PlannerIntentSchema>;

export const ClaimSchema = z.object({
  text: z.string().min(1).max(500),
  citations: z
    .array(z.string().max(100))
    .max(10)
    .describe('evidenceId / sourceId / turnId from the snapshot that supports the claim.'),
});
export type Claim = z.infer<typeof ClaimSchema>;

export const PlannerOutputSchema = PlanSchema.extend({
  proposedActions: z.array(PlannerIntentSchema).max(10),
  claims: z.array(ClaimSchema).max(20),
});
export type PlannerOutput = z.infer<typeof PlannerOutputSchema>;

export interface DroppedIntent {
  readonly index: number;
  readonly toolId: string;
  readonly reason: string;
}

export interface GuardReport {
  readonly claims: readonly Claim[];
  /** Claims / citations the validator could not ground in the snapshot (A-024). */
  readonly unsupportedClaims: readonly string[];
  readonly dropped: readonly DroppedIntent[];
  readonly notes: readonly string[];
  /** True when something looked like an injection attempt (SEC-009). */
  readonly securityFlag: boolean;
}

export interface GuardedPlan {
  readonly plan: Plan;
  readonly report: GuardReport;
}

export interface GuardOptions {
  readonly validator?: ToolInputValidator;
  /** Below this confidence a plan without a handoff reason gets `low_confidence` (A-020). */
  readonly confidenceThreshold?: number;
  /** Turn interpretation found a safety risk (gas, fire, flood, ...). */
  readonly safetyRisk?: boolean;
  readonly maxActions?: number;
  /** Ids outside the snapshot that claims may cite (the trigger turn being planned on). */
  readonly extraCitable?: readonly string[];
  /** The trigger turn itself reads like an injection: only read-only lookups may pass. */
  readonly triggerFlagged?: boolean;
}

const CATALOGUE = new Map<string, ToolCatalogueEntry>(TOOL_CATALOGUE.map((t) => [t.toolId, t]));
export const catalogueEntry = (toolId: string): ToolCatalogueEntry | undefined =>
  CATALOGUE.get(toolId);

const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const URLISH = /\b(?:https?|ftp|file|javascript|data):|\bwww\.[a-z0-9-]+\./i;
const COMMANDISH =
  /(?:;\s*(?:rm|curl|wget|bash|sh|powershell)\b|\$\(|`|\|\s*sh\b|\b(?:drop|truncate|delete\s+from|insert\s+into|update\s+\w+\s+set)\b\s|--\s|\/\*|<script)/i;
const ID_FIELDS: Readonly<Record<string, (s: ContextSnapshot) => readonly (string | null)[]>> = {
  caseId: (s) => [s.subject.caseId, s.case?.id ?? null],
  problemId: (s) => [s.subject.problemId, ...s.problems.map((p) => p.id)],
  reservationId: (s) => [s.subject.reservationId, s.stay?.reservationId ?? null],
  unitId: (s) => [s.stay?.unitId ?? null],
  propertyId: (s) => [s.stay?.propertyId ?? null],
  buildingId: (s) => [s.stay?.buildingId ?? null],
};

/** SEC-010: tool inputs are allowlisted structured values, never free-form commands. */
export const inputProblem = (
  entry: ToolCatalogueEntry,
  input: Record<string, unknown>,
  snapshot: ContextSnapshot,
): string | null => {
  const allowUrl = entry.capability === 'web_search';
  const walk = (value: unknown, depth: number, key: string): string | null => {
    if (depth > 3) return 'input nested too deeply';
    if (value === null || typeof value === 'boolean') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? null : `${key}: not finite`;
    if (typeof value === 'string') {
      if (value.length > 1000) return `${key}: string too long`;
      if (!allowUrl && URLISH.test(value)) return `${key}: URLs are not allowed in this tool`;
      if (COMMANDISH.test(value)) return `${key}: command-like text`;
      return null;
    }
    if (Array.isArray(value)) {
      if (value.length > 20) return `${key}: too many items`;
      for (const v of value) {
        const p = walk(v, depth + 1, key);
        if (p) return p;
      }
      return null;
    }
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!SAFE_KEY.test(k)) return `invalid input key ${JSON.stringify(k).slice(0, 40)}`;
        const p = walk(v, depth + 1, k);
        if (p) return p;
      }
      return null;
    }
    return `${key}: unsupported value type`;
  };
  const shape = walk(input, 0, 'input');
  if (shape) return shape;
  for (const [field, scope] of Object.entries(ID_FIELDS)) {
    const v = input[field];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || !scope(snapshot).includes(v)) {
      return `${field} is outside the case scope`;
    }
  }
  return null;
};

const OPEN_STATES = new Set([
  'proposed',
  'awaiting_approval',
  'authorized',
  'executing',
  'unknown',
]);

export const guardPlan = (
  raw: PlannerOutput,
  snapshot: ContextSnapshot,
  opts: GuardOptions = {},
): GuardedPlan => {
  const citable = new Set([...citableIds(snapshot), ...(opts.extraCitable ?? [])]);
  const evidenceById = new Map(snapshot.evidence.map((e) => [e.evidenceId, e]));
  const flaggedTurns = new Set(snapshot.turns.filter((t) => t.flagged).map((t) => t.turnId));
  const openTools = new Set(
    snapshot.actions.filter((a) => OPEN_STATES.has(a.state)).map((a) => a.toolId),
  );
  const unsupported: string[] = [];
  const dropped: DroppedIntent[] = [];
  const notes: string[] = [];
  let securityFlag = false;
  const maxActions = opts.maxActions ?? 5;

  const accepted: ToolCallIntent[] = [];
  /** Why an intent must be dropped (null = keep). Sets securityFlag for injection signals. */
  const problemOf = (intent: PlannerIntent, known: readonly string[]): string | null => {
    const entry = catalogueEntry(intent.toolId);
    if (!entry || !ToolIdSchema.safeParse(intent.toolId).success) {
      return 'tool is not in the registered catalogue';
    }
    if (entry.defaultTier === 'forbidden') return 'tool is forbidden';
    if (snapshot.role === 'guest' && entry.sideEffect !== 'none') {
      return 'guest-scoped snapshot may only propose read-only lookups';
    }
    if (opts.triggerFlagged && entry.sideEffect !== 'none') {
      securityFlag = true;
      return 'the triggering turn contains instruction-like text; side effects need a human';
    }
    const shape = inputProblem(entry, intent.input, snapshot);
    if (shape) {
      if (/command-like|URLs/.test(shape)) securityFlag = true;
      return shape;
    }
    const external = opts.validator?.validate(intent.toolId, intent.input);
    if (external && !external.ok) return `input rejected by tool schema: ${external.reason}`;
    const text = `${intent.rationale}\n${intent.expectedOutcome}\n${JSON.stringify(intent.input)}`;
    if (looksLikeInjection(text)) {
      securityFlag = true;
      return 'instruction-like text in the tool intent (possible prompt injection)';
    }
    const poisoned = known.filter((id) => evidenceById.get(id as never)?.quarantined);
    if (poisoned.length > 0) {
      securityFlag = true;
      return `cites quarantined evidence ${poisoned.join(', ')} (possible prompt injection)`;
    }
    if (intent.evidenceIds.some((id) => flaggedTurns.has(id))) {
      securityFlag = true;
      return 'cites a guest turn with instruction-like text';
    }
    if (entry.sideEffect !== 'none' && known.length === 0) {
      return 'side-effecting action without supporting evidence (A-024)';
    }
    if (entry.sideEffect !== 'none' && openTools.has(entry.toolId)) {
      return 'an action with this tool is already open on the case';
    }
    if (accepted.some((a) => a.toolId === intent.toolId)) return 'duplicate tool intent';
    if (accepted.length >= maxActions) return 'too many actions in one plan';
    return null;
  };
  for (const [index, intent] of raw.proposedActions.entries()) {
    const known = intent.evidenceIds.filter((id) => evidenceById.has(id as never));
    for (const id of intent.evidenceIds.filter((x) => !evidenceById.has(x as never))) {
      unsupported.push(`${intent.toolId} cited ${id}, which is not in the context snapshot`);
    }
    const reason = problemOf(intent, known);
    if (reason) {
      dropped.push({ index, toolId: intent.toolId, reason });
      continue;
    }
    accepted.push({
      toolId: intent.toolId,
      input: intent.input,
      rationale: sanitizeText(intent.rationale).text,
      evidenceIds: known as ToolCallIntent['evidenceIds'],
      expectedOutcome: sanitizeText(intent.expectedOutcome).text,
    });
  }

  const claims: Claim[] = [];
  for (const claim of raw.claims) {
    const valid = claim.citations.filter((id) => citable.has(id));
    if (valid.length === 0) {
      unsupported.push(sanitizeText(claim.text).text.slice(0, 500));
      continue;
    }
    if (looksLikeInjection(claim.text)) {
      securityFlag = true;
      continue;
    }
    claims.push({ text: sanitizeText(claim.text).text, citations: valid });
  }

  let problemUpdate = raw.problemUpdate;
  if (
    problemUpdate?.problemId &&
    !snapshot.problems.some((p) => p.id === problemUpdate?.problemId)
  ) {
    notes.push(`problemUpdate.problemId ${problemUpdate.problemId} is not in the snapshot`);
    problemUpdate = { ...problemUpdate, problemId: null };
  }
  if (problemUpdate) {
    problemUpdate = { ...problemUpdate, summary: sanitizeText(problemUpdate.summary).text };
  }

  let guestReply = raw.guestReply;
  if (guestReply) {
    if (looksLikeInjection(guestReply.text)) {
      securityFlag = true;
      notes.push('guest reply dropped: instruction-like text');
      guestReply = null;
    } else {
      guestReply = { ...guestReply, text: sanitizeText(guestReply.text).text };
    }
  }

  let humanReason: EscalationReason | null = raw.humanReason;
  let humanReasonDetail = raw.humanReasonDetail;
  const escalate = (reason: EscalationReason, detail: string) => {
    if (humanReason) return;
    humanReason = reason;
    humanReasonDetail = detail;
    notes.push(`guard set humanReason=${reason}`);
  };
  if (securityFlag) {
    escalate('security', 'Possible prompt injection or unsafe tool input was blocked; review.');
  }
  if (opts.safetyRisk || snapshot.problems.some((p) => p.safetyRisk)) {
    escalate('safety', 'A safety risk was reported; a human must take ownership now.');
  }
  if (snapshot.contradictions.length > 0) {
    escalate(
      'conflicting_evidence',
      `Sources disagree on: ${snapshot.contradictions.map((c) => c.key).join(', ')}.`,
    );
  }
  // Never silent: if every proposed action was dropped (bad input, forbidden...) a person must
  // look. Already-open/duplicate drops are fine: the work exists.
  if (
    raw.proposedActions.length > 0 &&
    accepted.length === 0 &&
    dropped.some((d) => !/already open|duplicate/.test(d.reason))
  ) {
    escalate(
      'low_confidence',
      `All proposed actions were dropped by the guard (${dropped.map((d) => d.toolId).join(', ')}); a person must act.`,
    );
  }
  if (raw.confidence < (opts.confidenceThreshold ?? 0.4)) {
    escalate('low_confidence', `Planner confidence ${raw.confidence.toFixed(2)} is below policy.`);
  }

  const plan = PlanSchema.parse({
    problemUpdate,
    evidenceNeeded: raw.evidenceNeeded,
    proposedActions: accepted,
    followups: raw.followups,
    confidence: unsupported.length > 0 ? Math.min(raw.confidence, 0.6) : raw.confidence,
    humanReason,
    humanReasonDetail: humanReasonDetail ? sanitizeText(humanReasonDetail).text : null,
    guestReply,
  });
  return { plan, report: { claims, unsupportedClaims: unsupported, dropped, notes, securityFlag } };
};

/** Validates untrusted planner output against the contract (A-002); never throws. */
export const validatePlanOutput = (
  raw: unknown,
): { ok: true; value: PlannerOutput } | { ok: false; issues: string } => {
  const parsed = PlannerOutputSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : {
        ok: false,
        issues: parsed.error.issues
          .slice(0, 5)
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
          .join('; '),
      };
};
