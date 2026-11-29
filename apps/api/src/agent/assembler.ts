import { createHash } from 'node:crypto';
import {
  type AgentRunPurpose,
  type CaseId,
  type EvidenceItem,
  hasScopes,
  type ProblemCategory,
  type ProblemId,
  type RequestContext,
  type ReservationId,
} from '@arbio-station/contracts';
import { raceAbort, throwIfAborted } from './abort.js';
import type {
  CaseReadPort,
  CaseRecord,
  ContextPort,
  EvidenceQuery,
  HistoryPort,
  PortCallOptions,
  SnapshotSubject,
  StayRecord,
  StructuredFact,
} from './ports.js';
import {
  looksLikeInjection,
  QUARANTINED_EXCERPT,
  QUARANTINED_TEXT,
  QUARANTINED_TITLE,
  sanitizeText,
} from './sanitize.js';
import {
  type ContextSnapshot,
  ContextSnapshotSchema,
  type Contradiction,
  ROLE_VISIBILITY,
  type SnapshotEvidence,
  type SnapshotHistory,
  type SnapshotRole,
} from './snapshot.js';

export interface AssembleRequest {
  readonly subject: SnapshotSubject;
  readonly role: SnapshotRole;
  readonly purpose: AgentRunPurpose;
  /** Extra retrieval text (e.g. the turn being planned on, or a copilot question). */
  readonly query?: string | null;
}

export interface LookupTrace {
  readonly op: string;
  readonly count: number;
  readonly latencyMs: number;
}

export interface AssembleHooks {
  /** Called before each port lookup; throw to stop (run budget, A-026). */
  readonly beforeLookup?: (op: string) => void;
  readonly onLookup?: (trace: LookupTrace) => void;
  /**
   * The run's signal (cancel / wall-clock deadline). Passed to every port and raced against
   * every lookup: a hung port cannot keep a cancelled or expired run alive.
   */
  readonly signal?: AbortSignal;
}

export interface AssemblerDeps {
  readonly cases: CaseReadPort;
  readonly context: ContextPort;
  readonly history: HistoryPort;
  readonly limits?: Partial<AssemblerLimits>;
}

export interface AssemblerLimits {
  readonly evidence: number;
  readonly resolutions: number;
  readonly conversations: number;
  readonly turns: number;
}

const DEFAULT_LIMITS: AssemblerLimits = {
  evidence: 12,
  resolutions: 5,
  conversations: 3,
  turns: 20,
};

export interface ContextAssembler {
  assembleContext(
    ctx: RequestContext,
    req: AssembleRequest,
    hooks?: AssembleHooks,
  ): Promise<ContextSnapshot>;
}

/** Effective role: the requested role, capped by what ctx may read (no evidence:read → guest). */
const effectiveRole = (ctx: RequestContext, role: SnapshotRole): SnapshotRole =>
  role !== 'guest' && !hasScopes(ctx, ['evidence:read']) ? 'guest' : role;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');

/** Same key, different values from different records ⇒ contradiction (A-025). */
export const detectContradictions = (facts: readonly StructuredFact[]): Contradiction[] => {
  const byKey = new Map<string, StructuredFact[]>();
  for (const f of facts) byKey.set(f.key, [...(byKey.get(f.key) ?? []), f]);
  const out: Contradiction[] = [];
  for (const [key, list] of [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const distinct = new Set(list.map((f) => norm(f.value)));
    if (distinct.size < 2) continue;
    out.push({
      key,
      values: list.map((f) => ({
        key: f.key,
        value: clip(f.value, 200),
        evidenceId: (f.evidenceId as SnapshotEvidence['evidenceId'] | null) ?? null,
        sourceId: (f.sourceId as SnapshotEvidence['sourceId'] | null) ?? null,
        sourceType: f.sourceType,
      })),
    });
  }
  return out;
};

const hashOf = (content: unknown): string =>
  `ctx_${createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 32)}`;

/**
 * The one context assembler (A-004). Voice turns, web chat, staff copilot and background jobs
 * all call this; the result depends only on (subject, effective role, purpose, query) and the
 * records behind them, so the same inputs give the same snapshot id.
 */
export const createContextAssembler = (deps: AssemblerDeps): ContextAssembler => {
  const limits: AssemblerLimits = { ...DEFAULT_LIMITS, ...deps.limits };

  return {
    async assembleContext(ctx, req, hooks = {}) {
      const portOpts: PortCallOptions = hooks.signal ? { signal: hooks.signal } : {};
      const timed = async <T>(op: string, count: (t: T) => number, f: () => Promise<T>) => {
        throwIfAborted(hooks.signal);
        hooks.beforeLookup?.(op);
        const started = Date.now();
        const out = await raceAbort(f(), hooks.signal);
        hooks.onLookup?.({ op, count: count(out), latencyMs: Date.now() - started });
        return out;
      };
      const role = effectiveRole(ctx, req.role);
      const allowed = new Set(ROLE_VISIBILITY[role]);
      let redactions = 0;
      let quarantined = 0;
      let droppedByVisibility = 0;
      /** THE model-context boundary: every free-text string in the snapshot goes through here. */
      const clean = (s: string, max: number) => {
        const r = sanitizeText(s);
        if (r.redacted) redactions++;
        return clip(r.text, max);
      };
      const cleanN = (s: string | null | undefined, max: number) =>
        s === null || s === undefined ? null : clean(s, max);
      /** Instruction-like text in ANY model-bound field quarantines the whole record. */
      const injected = (...texts: readonly (string | null | undefined)[]) => {
        const bad = texts.some((t) => typeof t === 'string' && looksLikeInjection(t));
        if (bad) quarantined++;
        return bad;
      };

      /** Titles/summaries derive from guest words: instruction-like text is withheld, not passed on. */
      const cleanTitle = (s: string, max: number) =>
        injected(s) ? QUARANTINED_TITLE : clean(s, max);
      const cleanSummary = (s: string, max: number) =>
        injected(s) ? QUARANTINED_EXCERPT : clean(s, max);

      const subject = req.subject;
      let record: CaseRecord | null = null;
      if ('caseId' in subject && subject.caseId) {
        const caseId: CaseId = subject.caseId;
        record = await timed(
          'cases.loadCase',
          (r) => (r ? 1 : 0),
          () => deps.cases.loadCase(ctx, { caseId }, portOpts),
        );
      } else if ('problemId' in subject && subject.problemId) {
        const problemId: ProblemId = subject.problemId;
        record = await timed(
          'cases.loadCase',
          (r) => (r ? 1 : 0),
          () => deps.cases.loadCase(ctx, { problemId }, portOpts),
        );
      }
      if (record && record.case.tenantId !== ctx.tenantId) record = null;
      const c = record?.case ?? null;
      const askedProblem = 'problemId' in subject ? subject.problemId : undefined;
      const askedReservation = 'reservationId' in subject ? subject.reservationId : undefined;
      const problemId: ProblemId | null = askedProblem ?? c?.primaryProblemId ?? null;
      const reservationId: ReservationId | null =
        askedReservation ?? c?.scope.reservationIds[0] ?? null;
      const unitId = c?.scope.unitIds[0] ?? null;

      const stay: StayRecord = await timed(
        'context.stay',
        (s) => (s.reservation ? 1 : 0) + (s.unit ? 1 : 0),
        () => deps.context.stay(ctx, { reservationId, unitId }, portOpts),
      );
      const problems = record?.problems ?? [];
      const primary = problems.find((p) => p.id === problemId) ?? problems[0] ?? null;
      const category: ProblemCategory | null = primary?.fingerprint.category ?? c?.category ?? null;
      const queryText = clip(
        [
          c?.title,
          primary?.fingerprint.object.label,
          primary?.fingerprint.symptom,
          ...(primary?.facts.symptoms ?? []),
          req.query,
        ]
          .filter((s): s is string => typeof s === 'string' && s.length > 0)
          .join(' · '),
        1000,
      );
      const query: EvidenceQuery = {
        caseId: c?.id ?? null,
        problemId,
        reservationId,
        unitId: stay.unit?.id ?? unitId,
        propertyId: stay.property?.id ?? c?.scope.propertyId ?? null,
        text: queryText,
        sourceTypes: null,
        limit: limits.evidence,
      };
      const ranked = await timed(
        'context.rankEvidence',
        (r) => r.length,
        () => deps.context.rankEvidence(ctx, query, portOpts),
      );
      const evidence: SnapshotEvidence[] = [];
      for (const item of [...ranked].sort((a, b) => a.rank - b.rank)) {
        if (item.visibility === 'secret' || !allowed.has(item.visibility)) {
          droppedByVisibility++;
          continue;
        }
        if (evidence.length >= limits.evidence) break;
        const bad = injected(item.title, item.excerpt, item.relevanceReason);
        evidence.push(toSnapshotEvidence(item, bad, clean));
      }

      const historyQuery = {
        text: queryText,
        category,
        propertyId: query.propertyId,
        unitId: query.unitId,
        limit: limits.resolutions,
      };
      const history: SnapshotHistory[] = [];
      if (role !== 'guest') {
        const resolutions = await timed(
          'history.searchResolutions',
          (r) => r.length,
          () => deps.history.searchResolutions(ctx, historyQuery, portOpts),
        );
        for (const h of resolutions.slice(0, limits.resolutions)) {
          const bad = injected(
            h.summary,
            h.signature.objectLabel,
            h.signature.symptom,
            h.relevanceReason,
            ...h.attemptedActions,
          );
          history.push({
            kind: 'resolution',
            sourceId: h.sourceId,
            resolutionId: cleanN(h.resolutionId, 100),
            category: h.signature.category,
            objectLabel: bad ? null : cleanN(h.signature.objectLabel, 200),
            symptom: bad ? null : clean(h.signature.symptom, 200),
            summary: bad ? QUARANTINED_EXCERPT : clean(h.summary, 2000),
            attemptedActions: bad ? [] : h.attemptedActions.map((a) => clean(a, 200)),
            outcome: h.outcome,
            verified: h.verified,
            occurredAt: h.occurredAt,
            relevanceReason: bad ? QUARANTINED_TEXT : clean(h.relevanceReason, 500),
            quarantined: bad,
          });
        }
        const conversations = await timed(
          'history.searchConversations',
          (r) => r.length,
          () =>
            deps.history.searchConversations(
              ctx,
              { ...historyQuery, limit: limits.conversations },
              portOpts,
            ),
        );
        for (const h of conversations.slice(0, limits.conversations)) {
          const bad = injected(h.excerpt, h.summary, h.relevanceReason);
          history.push({
            kind: 'conversation',
            sourceId: h.sourceId,
            resolutionId: null,
            category: null,
            objectLabel: null,
            symptom: null,
            summary: bad ? QUARANTINED_EXCERPT : clean(`${h.summary} — ${h.excerpt}`, 2000),
            attemptedActions: [],
            outcome: null,
            verified: null,
            occurredAt: h.startedAt,
            relevanceReason: bad ? QUARANTINED_TEXT : clean(h.relevanceReason, 500),
            quarantined: bad,
          });
        }
      }

      const portFacts = deps.context.facts
        ? await timed(
            'context.facts',
            (r) => r.length,
            async () => (await deps.context.facts?.(ctx, query, portOpts)) ?? [],
          )
        : [];
      const reservation = stay.reservation;
      const facts: StructuredFact[] = [
        ...(reservation
          ? [
              {
                key: 'checkin_time',
                value: reservation.checkIn.time,
                evidenceId: null,
                sourceId: null,
                sourceType: 'reservation' as const,
              },
              {
                key: 'checkout_time',
                value: reservation.checkOut.time,
                evidenceId: null,
                sourceId: null,
                sourceType: 'reservation' as const,
              },
              {
                key: 'booking_status',
                value: reservation.status,
                evidenceId: null,
                sourceId: null,
                sourceType: 'reservation' as const,
              },
            ]
          : []),
        ...portFacts.map((f) => {
          const bad = injected(f.key, f.value);
          return {
            ...f,
            key: bad ? QUARANTINED_TEXT : clean(f.key, 64),
            value: bad ? QUARANTINED_TEXT : clean(f.value, 200),
          };
        }),
      ];

      const content = {
        tenantId: ctx.tenantId,
        role,
        purpose: req.purpose,
        subject: { caseId: c?.id ?? null, problemId, reservationId },
        case: c
          ? {
              id: c.id,
              title: cleanTitle(c.title, 200),
              state: c.state,
              priority: c.priority,
              category: c.category,
              ownerTeam: c.owner.team,
              agentMode: c.agentMode,
              waitingOn: c.waitingOn,
              escalationReason: c.escalation?.reason ?? null,
              nextEvent: c.nextEvent ? clean(c.nextEvent.description, 500) : null,
              slaRisk: c.sla.risk,
              conversationIds: c.conversationIds,
              createdAt: c.createdAt,
            }
          : null,
        problems: problems.map((p) => ({
          id: p.id,
          title: cleanTitle(p.title, 200),
          status: p.status,
          category: p.fingerprint.category,
          objectLabel: cleanN(p.fingerprint.object.label, 200),
          symptom: clean(p.fingerprint.symptom, 200),
          room: cleanN(p.fingerprint.location.room, 100),
          summary: cleanSummary(p.facts.summary, 2000),
          symptoms: p.facts.symptoms.map((s) => clean(s, 200)),
          selfHelpTried: p.facts.selfHelpTried.map((s) => clean(s, 200)),
          guestImpact: p.facts.guestImpact,
          vulnerableGuests: p.facts.vulnerableGuests,
          safetyRisk: p.facts.safetyRisk,
          incidentId: p.incidentId,
          reportCount: p.reportCount,
        })),
        actions:
          role === 'guest'
            ? []
            : (record?.actions ?? []).map((a) => ({
                id: a.id,
                toolId: a.toolId,
                state: a.state,
                automationTier: a.automationTier,
                inputPreview: clean(a.inputPreview, 1000),
                rationale: a.rationale === null ? null : clean(a.rationale, 2000),
                proposedBy: a.proposedBy.kind,
                createdAt: a.createdAt,
              })),
        incident: record?.incident
          ? {
              id: record.incident.id,
              title: clean(record.incident.title, 200),
              status: record.incident.status,
              system: cleanN(record.incident.scope.system, 32),
              rootCause:
                role === 'guest' || record.incident.rootCause === null
                  ? null
                  : clean(record.incident.rootCause, 2000),
              linkedCases: record.incident.caseLinks.length,
            }
          : null,
        stay:
          reservation || stay.unit
            ? {
                reservationId: reservation?.id ?? null,
                unitId: stay.unit?.id ?? reservation?.unitId ?? null,
                propertyId: stay.property?.id ?? reservation?.propertyId ?? null,
                buildingId: stay.unit?.buildingId ?? reservation?.buildingId ?? null,
                status: reservation?.status ?? null,
                checkIn: reservation?.checkIn.at ?? null,
                checkOut: reservation?.checkOut.at ?? null,
                checkInLocal: reservation
                  ? `${reservation.checkIn.date} ${reservation.checkIn.time}`
                  : null,
                checkOutLocal: reservation
                  ? `${reservation.checkOut.date} ${reservation.checkOut.time}`
                  : null,
                timeZone: reservation?.timeZone ?? stay.unit?.timeZone ?? null,
                channel: cleanN(reservation?.channel, 64),
                party: reservation?.party ?? null,
                language: reservation?.language ?? null,
                unitName: stay.unit ? clean(stay.unit.name, 200) : null,
                propertyName: stay.property ? clean(stay.property.name, 200) : null,
              }
            : null,
        turns: (record?.recentTurns ?? [])
          .filter((t) => t.final && t.supersededByRevision === null)
          .filter((t) => role !== 'guest' || t.speaker !== 'staff')
          .slice(-limits.turns)
          .map((t) => ({
            turnId: t.id,
            conversationId: t.conversationId,
            speaker: t.speaker,
            text: clean(t.text.original, 8000),
            language: t.text.language,
            at: t.acceptedAt,
            flagged: looksLikeInjection(t.text.original),
          })),
        evidence,
        history,
        facts: facts.map((f) => ({
          key: f.key,
          value: f.value,
          evidenceId: f.evidenceId as SnapshotEvidence['evidenceId'] | null,
          sourceId: f.sourceId as SnapshotEvidence['sourceId'] | null,
          sourceType: f.sourceType,
        })),
        contradictions: detectContradictions(facts),
        stats: { redactions, quarantined, droppedByVisibility },
      };
      return ContextSnapshotSchema.parse({ id: hashOf(content), ...content });
    },
  };
};

const toSnapshotEvidence = (
  item: EvidenceItem,
  quarantined: boolean,
  clean: (s: string, max: number) => string,
): SnapshotEvidence => ({
  evidenceId: item.evidenceId,
  sourceId: item.sourceId,
  sourceType: item.sourceType,
  kind: item.kind,
  title: quarantined ? QUARANTINED_TITLE : clean(item.title, 300),
  excerpt: quarantined ? QUARANTINED_EXCERPT : clean(item.excerpt, 2000),
  visibility: item.visibility,
  sourceTimestamp: item.sourceTimestamp,
  relevanceReason: quarantined ? QUARANTINED_TEXT : clean(item.relevanceReason, 500),
  rank: item.rank,
  verifiedOutcome: item.verifiedOutcome,
  quarantined,
});
