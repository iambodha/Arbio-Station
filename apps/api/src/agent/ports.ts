import type {
  Action,
  ActionId,
  Case,
  CaseId,
  ConversationTurn,
  DomainEvent,
  EvidenceItem,
  HistoricalConversationHit,
  HistoricalResolutionHit,
  Incident,
  Problem,
  ProblemCategory,
  ProblemId,
  Property,
  PropertyId,
  RequestContext,
  Reservation,
  ReservationId,
  RunId,
  SourceType,
  ToolCallIntent,
  Unit,
  UnitId,
} from '@arbio-station/contracts';

/**
 * Ports the intelligence layer depends on. The owners implement them (W1: context + history,
 * W3a: cases, W3b: tools); this folder ships in-memory fakes for tests (`fakes.ts`). Every port
 * takes the RequestContext so tenant scoping and visibility filtering (D-011) happen at the
 * source, before anything reaches model context.
 */

/**
 * Per-call options for read ports. `signal` fires when the run is cancelled or its wall-clock
 * budget runs out: implementations should abort the query. The assembler stops waiting either
 * way, so an implementation that ignores it can delay nothing but its own work.
 */
export interface PortCallOptions {
  readonly signal?: AbortSignal;
}

/** What a snapshot is about. `reservationId` alone = a turn not yet correlated to a case. */
export type SnapshotSubject =
  | { readonly caseId: CaseId; readonly problemId?: ProblemId | null }
  | { readonly problemId: ProblemId; readonly caseId?: undefined }
  | {
      readonly reservationId: ReservationId;
      readonly caseId?: undefined;
      readonly problemId?: undefined;
    };

/** Current operational state of one case (W3a `cases` projections). */
export interface CaseRecord {
  readonly case: Case;
  readonly problems: readonly Problem[];
  readonly actions: readonly Action[];
  readonly incident: Incident | null;
  /** Recent final turns of the conversations linked to the case, oldest first. */
  readonly recentTurns: readonly ConversationTurn[];
}

export interface CaseReadPort {
  loadCase(
    ctx: RequestContext,
    ref: { readonly caseId: CaseId } | { readonly problemId: ProblemId },
    opts?: PortCallOptions,
  ): Promise<CaseRecord | null>;
}

export interface StayRecord {
  readonly reservation: Reservation | null;
  readonly unit: Unit | null;
  readonly property: Property | null;
  readonly building: Property | null;
}

export interface EvidenceQuery {
  readonly caseId: CaseId | null;
  readonly problemId: ProblemId | null;
  readonly reservationId: ReservationId | null;
  readonly unitId: UnitId | null;
  readonly propertyId: PropertyId | null;
  readonly text: string;
  readonly sourceTypes: readonly SourceType[] | null;
  readonly limit: number;
}

/** A structured fact with provenance, used for contradiction detection (A-025). */
export interface StructuredFact {
  /** Normalized key, e.g. "checkin_time", "booking_status", "vendor_eta". */
  readonly key: string;
  readonly value: string;
  readonly evidenceId: string | null;
  readonly sourceId: string | null;
  readonly sourceType: SourceType;
}

/** W1 `context`: stay reads + ranked evidence, visibility-filtered for ctx BEFORE returning. */
export interface ContextPort {
  stay(
    ctx: RequestContext,
    ref: { readonly reservationId: ReservationId | null; readonly unitId: UnitId | null },
    opts?: PortCallOptions,
  ): Promise<StayRecord>;
  rankEvidence(
    ctx: RequestContext,
    query: EvidenceQuery,
    opts?: PortCallOptions,
  ): Promise<readonly EvidenceItem[]>;
  /** Optional structured facts (reservation times, vendor ETAs, ...) for A-025. */
  facts?(
    ctx: RequestContext,
    query: EvidenceQuery,
    opts?: PortCallOptions,
  ): Promise<readonly StructuredFact[]>;
}

export interface HistoryQuery {
  readonly text: string;
  readonly category: ProblemCategory | null;
  readonly propertyId: PropertyId | null;
  readonly unitId: UnitId | null;
  readonly limit: number;
}

/** W1 `history`: retrieval-based episodic memory (A-022). Read-only; never touches policy. */
export interface HistoryPort {
  searchResolutions(
    ctx: RequestContext,
    query: HistoryQuery,
    opts?: PortCallOptions,
  ): Promise<readonly HistoricalResolutionHit[]>;
  searchConversations(
    ctx: RequestContext,
    query: HistoryQuery,
    opts?: PortCallOptions,
  ): Promise<readonly HistoricalConversationHit[]>;
}

/**
 * W3b `tools` registry: validates a tool input against the tool's own inputSchema (SEC-010).
 * Optional: without it the guard still enforces the catalogue and a structural allowlist.
 */
export interface ToolInputValidator {
  validate(
    toolId: string,
    input: Record<string, unknown>,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: string };
}

/**
 * W3b `tools.proposeAction`: records a proposal; the POLICY engine then decides auto /
 * needs_approval / forbidden (A-006). The agent never executes and never sets a tier.
 */
export interface ActionProposalPort {
  propose(
    ctx: RequestContext,
    proposal: {
      readonly caseId: CaseId;
      readonly problemId: ProblemId | null;
      readonly runId: RunId;
      readonly intent: ToolCallIntent;
    },
  ): Promise<{ readonly actionId: ActionId }>;
}

/** W1 event store: run.* domain events (run.started / run.completed / run.failed). */
export interface RunEventSink {
  publish(ctx: RequestContext, event: DomainEvent): Promise<void>;
}
