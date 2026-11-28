import {
  caseCategorySchema,
  caseScopeSchema,
  guestImpactSchema,
  resolvabilitySchema,
  sentimentSchema,
  urgencyLevelSchema,
  urgencyModifierSchema,
  type CaseCategory,
  type CaseScope,
  type UrgencyLevel,
  type UrgencyModifier,
} from '@arbio-station/voice-contracts';
import {
  BABY_TEAM_KEYS,
  type BabyTeamKey,
  type GuestImpact,
  type Resolvability,
  type Sentiment,
  type SystemOneClient,
  type SystemOneDecision,
  type SystemOneQuery,
  type TriagePipelineInput,
  type TriageResult,
} from './types.js';
import { evaluateDeterministicQuery } from './system-one.js';

export const HUMAN_TRIAGE_CONFIDENCE_THRESHOLD = 0.72;

const MODIFIER_QUESTIONS: Record<UrgencyModifier, string> = {
  'night-time': 'Is this occurring during local quiet/night hours (22:00–07:00)?',
  'cold-season': 'Is this cold-weather season (Nov–Mar) affecting heating, hot water, or outdoor exposure?',
  'vulnerable-guest': 'Did the guest explicitly state an infant, toddler, elderly, pregnant, or medical vulnerability?',
  'guest-outside': 'Is the guest currently locked out or standing outside unable to enter?',
  'stay-ending-soon': 'Does the guest stay end within the next 24 hours?',
  'long-stay-remaining': 'Does the guest have a long stay remaining (5+ nights)?',
  'next-check-in-soon': 'Is the next guest check-in / turnover scheduled within 24 hours?',
  'repeat-issue': 'Is this a recurring or repeat issue already reported before?',
  'property-damage-risk': 'Is there active risk of property or structural damage (e.g. spreading water, flood, mould)?',
  'guest-distressed': 'Is the guest clearly distressed or angry?',
  'review-risk': 'Is there elevated risk of a negative review, OTA escalation, or dispute?',
  'building-full-no-relocation': 'Is the whole building 100% occupied with zero free same-building relocation units?',
};

const TEAM_TRIGGER_QUESTIONS: Record<BabyTeamKey, string> = {
  'property-management': 'Does Property Management need a sub-ticket (habitability, relocation, asset coordination)?',
  cleaning: 'Does Cleaning need a sub-ticket (dirty arrival, linen/supplies, post-remediation turnover)?',
  maintenance: 'Does Maintenance need a sub-ticket (repair, boiler, plumbing, shower, electrical, pest dispatch)?',
  'owner-relations': 'Does Owner Relations need a sub-ticket (owner consent required, cost over threshold, damage/pests)?',
  'central-ops': 'Does Central Ops need a sub-ticket (double booking, calendar block, OTA sync, supplier/access ops)?',
  'guest-experience': 'Does Guest Experience need a sub-ticket (distressed guest care, relocation recovery, review risk)?',
  finops: 'Does FinOps need a sub-ticket (billing dispute, refund/goodwill review, high-value vendor quote)?',
  'building-management': 'Does Building Management (Hausverwaltung) need a sub-ticket (building-wide system, shared pump/lift)?',
};

const UNTRUSTED_SECTION_MARKER_PATTERN =
  /\[\s*(?:META|TRANSCRIPT|FACTS|ATTEMPTED_STEPS|PHOTOS)\s*\]/gi;

function sanitizeUntrustedContextValue(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(UNTRUSTED_SECTION_MARKER_PATTERN, ' ').trim())
    .filter((line) => line.length > 0)
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeMetaFieldValue(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(UNTRUSTED_SECTION_MARKER_PATTERN, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Builds the internal structured triage context passed to System-1 classifiers.
 * Uses explicit [TRANSCRIPT] / [FACTS] / [META] sections so metadata tokens never pollute semantic classification.
 * NOTE: Internal triage context ONLY — never returned directly to guests.
 */
export function buildTriageContextText(input: TriagePipelineInput): string {
  const transcriptLines = input.transcript
    .slice(-40)
    .map((turn) => {
      const safeText = sanitizeUntrustedContextValue(turn.text);
      return safeText.length > 0 ? `${turn.speaker}: ${safeText}` : '';
    })
    .filter((line) => line.length > 0);

  const factLines = (input.facts ?? [])
    .map((f) => {
      const safeKey = sanitizeUntrustedContextValue(f.key);
      const safeVal = sanitizeUntrustedContextValue(f.value);
      return safeKey && safeVal ? `${safeKey}=${safeVal} (${f.source})` : '';
    })
    .filter((line) => line.length > 0);

  const stepLines = (input.attemptedSteps ?? [])
    .map((step) => sanitizeUntrustedContextValue(step))
    .filter((line) => line.length > 0);

  const photoLines = (input.photos ?? [])
    .map((p) => {
      const safeId = sanitizeUntrustedContextValue(p.id);
      const safeCaption = sanitizeUntrustedContextValue(p.caption);
      const safeObs = p.aiObservation ? sanitizeUntrustedContextValue(p.aiObservation) : '';
      if (!safeId) return '';
      return safeObs ? `${safeId}: ${safeCaption} [staff-obs: ${safeObs}]` : `${safeId}: ${safeCaption}`;
    })
    .filter((line) => line.length > 0);

  const ctx = input.context;
  const occ = ctx?.buildingOccupancy;
  const conflicts = ctx?.conflictWarnings ?? [];
  const criticalConflicts = conflicts.filter((c) => c.severity === 'critical');

  const metaLines: string[] = [
    `localTimeIso=${sanitizeMetaFieldValue(input.localTimeIso)}`,
    `unitId=${sanitizeMetaFieldValue(input.unitId)}`,
    `city=${sanitizeMetaFieldValue(input.city)}`,
    `language=${input.language}`,
    `channel=${input.channel}`,
    `reporter=${input.reporter}`,
  ];

  if (input.reservationId) metaLines.push(`reservationId=${sanitizeMetaFieldValue(input.reservationId)}`);
  if (ctx?.staySummary) metaLines.push(`staySummary=${sanitizeMetaFieldValue(ctx.staySummary)}`);
  if (ctx?.nextCheckInIso) metaLines.push(`nextCheckInIso=${sanitizeMetaFieldValue(ctx.nextCheckInIso)}`);
  if (ctx?.stayCheckOutIso) metaLines.push(`stayCheckOutIso=${sanitizeMetaFieldValue(ctx.stayCheckOutIso)}`);
  if (ctx?.buildingName) metaLines.push(`buildingName=${sanitizeMetaFieldValue(ctx.buildingName)}`);

  if (occ) {
    metaLines.push(`buildingFullNoRelocation=${occ.buildingFullNoRelocation ? 'true' : 'false'}`);
    metaLines.push(`occupancyRate=${occ.occupancyRate}`);
    metaLines.push(
      `freeSameBuildingUnits=${sanitizeMetaFieldValue(occ.freeSameBuildingUnits.join(',')) || 'none'}`
    );
  }
  if (ctx?.ownerRequiresApprovalBeforeWork !== undefined) {
    metaLines.push(`ownerRequiresApprovalBeforeWork=${ctx.ownerRequiresApprovalBeforeWork ? 'true' : 'false'}`);
  }
  if (ctx?.ownerApprovalThresholdEur !== undefined) {
    metaLines.push(`ownerApprovalThresholdEur=${ctx.ownerApprovalThresholdEur}`);
  }
  if (ctx?.estimatedCostEur !== undefined) {
    metaLines.push(`estimatedCostEur=${ctx.estimatedCostEur}`);
  }
  metaLines.push(`conflictCount=${conflicts.length}`);
  metaLines.push(`criticalConflictCount=${criticalConflicts.length}`);

  const sections: string[] = ['[TRANSCRIPT]', ...transcriptLines];
  if (factLines.length > 0) sections.push('[FACTS]', ...factLines);
  if (stepLines.length > 0) sections.push('[ATTEMPTED_STEPS]', ...stepLines);
  if (photoLines.length > 0) sections.push('[PHOTOS]', ...photoLines);
  sections.push('[META]', ...metaLines);

  return sections.join('\n');
}

export function buildTriageQueries(input: TriagePipelineInput): SystemOneQuery[] {
  const contextText = buildTriageContextText(input);

  const queries: SystemOneQuery[] = [
    {
      kind: 'choice',
      id: 'core.category',
      question: 'What is the primary hospitality issue category?',
      context: contextText,
      options: caseCategorySchema.options,
    },
    {
      kind: 'choice',
      id: 'core.scope',
      question: 'What is the smallest operational scope affected (reservation, unit, building, owner, city, supplier, portfolio)?',
      context: contextText,
      options: caseScopeSchema.options,
    },
    {
      kind: 'choice',
      id: 'core.guestImpact',
      question: 'What is the impact on the guest stay (none, inconvenience, partial-use, cannot-use, safety)?',
      context: contextText,
      options: guestImpactSchema.options,
    },
    {
      kind: 'choice',
      id: 'core.sentiment',
      question: 'What is the guest emotional sentiment (calm, curious, frustrated, distressed, angry)?',
      context: contextText,
      options: sentimentSchema.options,
    },
    {
      kind: 'choice',
      id: 'core.resolvability',
      question: 'How can this case be resolved (info-only, self-serve, remote-staff, on-site, external-vendor)?',
      context: contextText,
      options: resolvabilitySchema.options,
    },
    {
      kind: 'choice',
      id: 'core.baseUrgency',
      question: 'What is the base urgency level before contextual modifiers (P0 safety/no-access, P1 unusable, P2 inconvenience, P3 cosmetic/info)?',
      context: contextText,
      options: urgencyLevelSchema.options,
    },
  ];

  for (const mod of urgencyModifierSchema.options) {
    queries.push({
      kind: 'noul',
      id: `modifier.${mod}`,
      question: MODIFIER_QUESTIONS[mod],
      context: contextText,
    });
  }

  for (const team of BABY_TEAM_KEYS) {
    queries.push({
      kind: 'noul',
      id: `team.${team}`,
      question: TEAM_TRIGGER_QUESTIONS[team],
      context: contextText,
    });
  }

  return queries;
}

function pickDecision<T>(
  decisions: Record<string, SystemOneDecision<unknown>>,
  query: SystemOneQuery
): SystemOneDecision<T> {
  const found = decisions[query.id];
  if (found) return found as SystemOneDecision<T>;
  return evaluateDeterministicQuery(query, 'Decision missing from batch; filled deterministically.') as SystemOneDecision<T>;
}

/**
 * Runs all 26 parallel System-1 triage decisions (6 core + 12 urgency modifiers + 8 Baby Ticket team triggers)
 * via the configured pluggable SystemOneClient.
 */
export async function runParallelTriage(
  input: TriagePipelineInput,
  client: SystemOneClient
): Promise<TriageResult> {
  const queries = buildTriageQueries(input);
  const queryById = new Map<string, SystemOneQuery>(queries.map((q) => [q.id, q]));

  const batch = await client.evaluateBatch(queries);

  const category = pickDecision<CaseCategory>(batch.decisions, queryById.get('core.category')!);
  const scope = pickDecision<CaseScope>(batch.decisions, queryById.get('core.scope')!);
  const guestImpact = pickDecision<GuestImpact>(batch.decisions, queryById.get('core.guestImpact')!);
  const sentiment = pickDecision<Sentiment>(batch.decisions, queryById.get('core.sentiment')!);
  const resolvability = pickDecision<Resolvability>(batch.decisions, queryById.get('core.resolvability')!);
  const baseUrgency = pickDecision<UrgencyLevel>(batch.decisions, queryById.get('core.baseUrgency')!);

  const modifiers = {} as Record<UrgencyModifier, SystemOneDecision<boolean>>;
  const activeModifiers: UrgencyModifier[] = [];

  for (const mod of urgencyModifierSchema.options) {
    let decision = pickDecision<boolean>(batch.decisions, queryById.get(`modifier.${mod}`)!);

    // Ground-truth building occupancy flag directly provided by arbio-ops takes precedence over noisy guesses
    if (mod === 'building-full-no-relocation' && input.context?.buildingOccupancy !== undefined) {
      const truth = input.context.buildingOccupancy.buildingFullNoRelocation;
      if (decision.value !== truth) {
        decision = {
          ...decision,
          value: truth,
          confidence: 0.99,
          rationale: truth
            ? 'Grounded by buildingOccupancy.buildingFullNoRelocation=true.'
            : 'Grounded by buildingOccupancy.buildingFullNoRelocation=false.',
        };
      }
    }

    modifiers[mod] = decision;
    if (decision.value) {
      activeModifiers.push(mod);
    }
  }

  const teamTriggers = {} as Record<BabyTeamKey, SystemOneDecision<boolean>>;
  const activeTeams: BabyTeamKey[] = [];

  for (const team of BABY_TEAM_KEYS) {
    const decision = pickDecision<boolean>(batch.decisions, queryById.get(`team.${team}`)!);
    teamTriggers[team] = decision;
    if (decision.value) {
      activeTeams.push(team);
    }
  }

  const coreConfidences = [
    category.confidence,
    scope.confidence,
    guestImpact.confidence,
    sentiment.confidence,
    resolvability.confidence,
    baseUrgency.confidence,
  ];
  const minConfidence = Number(Math.min(...coreConfidences).toFixed(3));
  const hasCriticalConflict = (input.context?.conflictWarnings ?? []).some(
    (w) => w.severity === 'critical'
  );
  const needsHumanTriage = minConfidence < HUMAN_TRIAGE_CONFIDENCE_THRESHOLD || hasCriticalConflict;

  return {
    category,
    scope,
    guestImpact,
    sentiment,
    resolvability,
    baseUrgency,
    modifiers,
    activeModifiers,
    teamTriggers,
    activeTeams,
    minConfidence,
    needsHumanTriage,
    provenance: batch.provenance,
    latencyMs: batch.latencyMs,
  };
}
