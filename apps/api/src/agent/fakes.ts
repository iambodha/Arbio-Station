import type {
  ActionId,
  EvidenceItem,
  HistoricalConversationHit,
  HistoricalResolutionHit,
  Property,
  Reservation,
  ToolCallIntent,
  Unit,
} from '@arbio-station/contracts';
import type {
  ActionProposalPort,
  CaseReadPort,
  CaseRecord,
  ContextPort,
  EvidenceQuery,
  HistoryPort,
  StructuredFact,
} from './ports.js';

/**
 * In-memory implementations of the intelligence ports, for tests and local wiring until W1
 * (context/history) and W3 (cases/tools) provide the real ones. They apply the same
 * tenant + visibility contract the real ports must: tenant-scoped, never `secret` items.
 */
export interface FakeWorld {
  readonly cases?: readonly CaseRecord[];
  readonly reservations?: readonly Reservation[];
  readonly units?: readonly Unit[];
  readonly properties?: readonly Property[];
  /** Evidence by case id ("*" = returned for every query). */
  readonly evidence?: Readonly<Record<string, readonly EvidenceItem[]>>;
  readonly resolutions?: readonly HistoricalResolutionHit[];
  readonly conversations?: readonly HistoricalConversationHit[];
  readonly facts?: Readonly<Record<string, readonly StructuredFact[]>>;
}

export const createFakeCasePort = (world: FakeWorld): CaseReadPort => ({
  async loadCase(ctx, ref) {
    const r = (world.cases ?? []).find((c) =>
      'caseId' in ref ? c.case.id === ref.caseId : c.problems.some((p) => p.id === ref.problemId),
    );
    return r && r.case.tenantId === ctx.tenantId ? structuredClone(r) : null;
  },
});

export const createFakeContextPort = (world: FakeWorld): ContextPort => {
  const evidenceFor = (q: EvidenceQuery) =>
    [...(world.evidence?.['*'] ?? []), ...(q.caseId ? (world.evidence?.[q.caseId] ?? []) : [])]
      .filter((e) => e.visibility !== 'secret')
      .slice(0, q.limit);
  return {
    async stay(ctx, ref) {
      const reservation =
        (world.reservations ?? []).find(
          (r) => r.id === ref.reservationId && r.tenantId === ctx.tenantId,
        ) ?? null;
      const unitId = reservation?.unitId ?? ref.unitId;
      const unit =
        (world.units ?? []).find((u) => u.id === unitId && u.tenantId === ctx.tenantId) ?? null;
      const property =
        (world.properties ?? []).find(
          (p) => p.id === (unit?.propertyId ?? reservation?.propertyId),
        ) ?? null;
      const building =
        (world.properties ?? []).find(
          (p) => p.id === (unit?.buildingId ?? reservation?.buildingId),
        ) ?? null;
      return { reservation, unit, property, building };
    },
    async rankEvidence(_ctx, q) {
      return structuredClone(evidenceFor(q));
    },
    async facts(_ctx, q) {
      return [...(q.caseId ? (world.facts?.[q.caseId] ?? []) : [])];
    },
  };
};

export const createFakeHistoryPort = (world: FakeWorld): HistoryPort => ({
  async searchResolutions(_ctx, q) {
    return (world.resolutions ?? [])
      .filter((r) => !q.category || r.signature.category === q.category)
      .slice(0, q.limit);
  },
  async searchConversations(_ctx, q) {
    return (world.conversations ?? []).slice(0, q.limit);
  },
});

/** Records proposals (W3b `tools.proposeAction` stand-in); mints act_ ids. */
export const createRecordingActionPort = (): ActionProposalPort & {
  readonly proposals: { caseId: string; intent: ToolCallIntent; runId: string }[];
} => {
  const proposals: { caseId: string; intent: ToolCallIntent; runId: string }[] = [];
  return {
    proposals,
    async propose(_ctx, p) {
      proposals.push({ caseId: p.caseId, intent: p.intent, runId: p.runId });
      return { actionId: `act_${String(proposals.length).padStart(10, '0')}` as ActionId };
    },
  };
};
