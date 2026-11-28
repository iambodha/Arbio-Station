import { randomBytes } from 'node:crypto';
import {
  actorRefOf,
  hasScopes,
  type Incident,
  type LinkExplanation,
  LinkExplanationSchema,
  type Problem,
  type ProblemFingerprint,
  ProblemFingerprintSchema,
  type RequestContext,
} from '@arbio-station/contracts';
import { OperationsError } from '@arbio-station/tickets';
import { z } from 'zod';

/** W2 interpretTurn port: one identified problem per signal; no provider/LLM dependency. */
export const CorrelationSignalSchema = z.object({
  intent: z.enum([
    'report_problem',
    'confirm_fixed',
    'still_broken',
    'confirm_move',
    'decline_move',
    'add_info',
    'request_human',
  ]),
  reservationId: z.string().nullable(),
  caseId: z.string().nullable(),
  problemId: z.string().nullable(),
  fingerprint: ProblemFingerprintSchema.nullable(),
  evidenceIds: z.array(z.string()),
});
export type InterpretedProblemSignal = z.infer<typeof CorrelationSignalSchema>;
export interface CorrelationResult {
  readonly problemId: string | null;
  readonly caseId: string | null;
  readonly incidentId: string | null;
  readonly decision: 'new_problem' | 'same_problem' | 'related' | 'clarify';
  readonly explanation: LinkExplanation;
  readonly clarificationRequired: boolean;
}
export interface CorrelationRepository {
  /** Must filter by tenant and reservation in SQL, not after global retrieval. */
  problems(ctx: RequestContext, reservationId: string | null): Promise<readonly Problem[]>;
  incidents(ctx: RequestContext, buildingId: string): Promise<readonly Incident[]>;
  /** Durable, audited compare-and-swap; implementation owned by the evidence adapter. */
  saveIncident(
    ctx: RequestContext,
    incident: Incident,
    expectedUpdatedAt: string,
    change: {
      readonly kind: 'link' | 'unlink';
      readonly caseId: string;
      readonly explanation: LinkExplanation;
    },
  ): Promise<void>;
}
const normalized = (s: string | null) => s?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
const objectOf = (f: ProblemFingerprint) => normalized(f.object.ref ?? f.object.label);
const sameLocation = (a: ProblemFingerprint, b: ProblemFingerprint) => {
  // A missing unit is not equal to another missing unit; require a concrete shared location.
  const location =
    (a.location.unitId && a.location.unitId === b.location.unitId) ||
    (!a.location.unitId &&
      !b.location.unitId &&
      a.location.buildingId &&
      a.location.buildingId === b.location.buildingId);
  return !!location && normalized(a.location.room) === normalized(b.location.room);
};
const overlaps = (a: ProblemFingerprint, b: ProblemFingerprint, windowMs: number) => {
  const a0 = Date.parse(a.observedFrom),
    b0 = Date.parse(b.observedFrom);
  const a1 = Date.parse(a.observedUntil ?? a.observedFrom),
    b1 = Date.parse(b.observedUntil ?? b.observedFrom);
  return a0 <= b1 + windowMs && b0 <= a1 + windowMs;
};

/** Category never establishes identity. Unknown object/location/symptom requires clarification. */
export const sameProblemFingerprint = (
  a: ProblemFingerprint,
  b: ProblemFingerprint,
  windowMs = 12 * 3600000,
): boolean =>
  !!objectOf(a) &&
  objectOf(a) === objectOf(b) &&
  a.object.kind === b.object.kind &&
  sameLocation(a, b) &&
  normalized(a.symptom) === normalized(b.symptom) &&
  overlaps(a, b, windowMs);

export class CorrelationService {
  constructor(
    readonly repository: CorrelationRepository,
    readonly now: () => string = () => new Date().toISOString(),
    readonly id: (prefix: 'prb' | 'cas') => string = (prefix) =>
      `${prefix}_${randomBytes(16).toString('hex')}`,
  ) {}

  async correlate(
    ctx: RequestContext,
    input: InterpretedProblemSignal,
  ): Promise<CorrelationResult> {
    if (!hasScopes(ctx, ['problems:read']) && !hasScopes(ctx, ['guest:cases:write']))
      throw new OperationsError('forbidden', 'Correlation scope required');
    const signal = CorrelationSignalSchema.parse(input);
    if (ctx.actor.kind === 'guest' && signal.reservationId !== ctx.actor.reservationId)
      throw new OperationsError('forbidden', 'Reservation mismatch');
    const now = this.now();
    const explain = (
      reasonCode: LinkExplanation['reasonCode'],
      summary: string,
    ): LinkExplanation => ({
      reasonCode,
      summary,
      confidence: null,
      evidenceIds: signal.evidenceIds,
      decidedBy: actorRefOf(ctx.actor),
      decidedAt: now,
    });
    const clarification = (summary: string): CorrelationResult => ({
      problemId: null,
      caseId: null,
      incidentId: null,
      decision: 'clarify',
      explanation: explain('distinct_problem', summary),
      clarificationRequired: true,
    });
    const all = (await this.repository.problems(ctx, signal.reservationId)).filter(
      (p) =>
        p.tenantId === ctx.tenantId &&
        (!signal.reservationId || p.reservationId === signal.reservationId),
    );
    const stateChanging = [
      'confirm_fixed',
      'still_broken',
      'confirm_move',
      'decline_move',
    ].includes(signal.intent);
    if (stateChanging && !signal.problemId && !signal.caseId)
      return clarification(
        'State-changing input must name a problem or case. Ask which problem this concerns.',
      );
    if (signal.problemId || signal.caseId) {
      const named = all.filter(
        (p) =>
          (!signal.problemId || p.id === signal.problemId) &&
          (!signal.caseId || p.caseId === signal.caseId),
      );
      if (named.length !== 1)
        return clarification(
          'The named case does not identify exactly one accessible problem. Ask for the problem.',
        );
      const p = named[0] as Problem;
      if (
        signal.fingerprint &&
        !sameProblemFingerprint(
          p.fingerprint,
          signal.fingerprint,
          p.status === 'active' ? Infinity : 12 * 3600000,
        )
      )
        return clarification(
          'The named problem conflicts with the observed object, location, symptom or time window.',
        );
      return {
        problemId: p.id,
        caseId: p.caseId,
        incidentId: p.incidentId,
        decision: 'same_problem',
        explanation: explain(
          'same_object',
          'The caller explicitly identified this accessible problem.',
        ),
        clarificationRequired: false,
      };
    }
    const fingerprint = signal.fingerprint;
    if (
      !fingerprint ||
      !objectOf(fingerprint) ||
      !(fingerprint.location.unitId || fingerprint.location.buildingId)
    )
      return clarification('A concrete object and location are required to identify a problem.');
    const candidates = all.filter(
      (p) =>
        p.status === 'active' &&
        !!objectOf(p.fingerprint) &&
        objectOf(p.fingerprint) === objectOf(fingerprint) &&
        p.fingerprint.object.kind === fingerprint.object.kind &&
        sameLocation(p.fingerprint, fingerprint),
    );
    if (candidates.length > 1)
      return clarification('Several problems match the fingerprint; ask which one.');
    if (candidates.length === 1) {
      const p = candidates[0] as Problem;
      if (normalized(p.fingerprint.symptom) !== normalized(fingerprint.symptom))
        return clarification(
          'An active problem concerns this object and location; clarify whether the changed symptom is the same problem.',
        );
      return {
        problemId: p.id,
        caseId: p.caseId,
        incidentId: p.incidentId,
        decision: 'same_problem',
        explanation: explain(
          'same_location_and_symptom',
          'Same active concrete object, location and normalized symptom; age does not break active identity.',
        ),
        clarificationRequired: false,
      };
    }
    let incident: Incident | undefined;
    if (
      fingerprint.object.kind === 'building_system' &&
      fingerprint.object.ref &&
      fingerprint.location.buildingId
    ) {
      const incidents = (
        await this.repository.incidents(ctx, fingerprint.location.buildingId)
      ).filter(
        (i) =>
          i.tenantId === ctx.tenantId &&
          i.scope.buildingId === fingerprint.location.buildingId &&
          i.scope.system === fingerprint.object.ref &&
          ['open', 'monitoring'].includes(i.status) &&
          Math.abs(Date.parse(now) - Date.parse(i.updatedAt)) <= 12 * 3600000,
      );
      if (incidents.length === 1) incident = incidents[0];
    }
    return {
      problemId: this.id('prb'),
      caseId: this.id('cas'),
      incidentId: incident?.id ?? null,
      decision: incident ? 'related' : 'new_problem',
      clarificationRequired: false,
      explanation: incident
        ? explain(
            'shared_building_system',
            'Distinct problem; same explicitly identified building system and observation window as this incident.',
          )
        : explain(
            'distinct_problem',
            'No active problem shares this concrete object and location.',
          ),
    };
  }

  async linkIncidentCase(
    ctx: RequestContext,
    incident: Incident,
    caseId: string,
    explanation: LinkExplanation,
  ): Promise<Incident> {
    return this.#updateLink(ctx, incident, caseId, explanation, true);
  }
  async unlinkIncidentCase(
    ctx: RequestContext,
    incident: Incident,
    caseId: string,
    explanation: LinkExplanation,
  ): Promise<Incident> {
    return this.#updateLink(ctx, incident, caseId, explanation, false);
  }
  async #updateLink(
    ctx: RequestContext,
    incident: Incident,
    caseId: string,
    explanation: LinkExplanation,
    link: boolean,
  ): Promise<Incident> {
    explanation = LinkExplanationSchema.parse(explanation);
    if (!hasScopes(ctx, ['incidents:write']) || incident.tenantId !== ctx.tenantId)
      throw new OperationsError('forbidden', 'Incident outside authority');
    const problems = await this.repository.problems(ctx, null);
    if (!problems.some((p) => p.tenantId === ctx.tenantId && p.caseId === caseId))
      throw new OperationsError('not_found', 'Case not found');
    if (
      !explanation.summary.trim() ||
      explanation.decidedBy.kind !== ctx.actor.kind ||
      explanation.decidedBy.id !== actorRefOf(ctx.actor).id
    )
      throw new OperationsError('validation_failed', 'An authenticated explanation is required');
    const next = {
      ...incident,
      updatedAt: this.now(),
      caseLinks: incident.caseLinks.filter((l) => l.caseId !== caseId),
    };
    if (link) next.caseLinks.push({ caseId, explanation, linkedAt: next.updatedAt });
    // Unlink reason is passed separately so a repository cannot lose it when removing the link.
    await this.repository.saveIncident(ctx, next, incident.updatedAt, {
      kind: link ? 'link' : 'unlink',
      caseId,
      explanation,
    });
    return next;
  }
}
