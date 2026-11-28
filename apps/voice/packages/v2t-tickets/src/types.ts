import { z } from 'zod';
import {
  guestCaseSchema,
  kbUpdateDraftSchema,
  parentTicketSchema,
  ticketEventSchema,
  type GuestCase,
  type KbUpdateDraft,
  type ParentTicket,
  type ProposedAction,
  type SubTicket,
  type SubTicketStatus,
  type Team,
  type TicketStatus,
  type UrgencyLevel
} from '@arbio-station/voice-contracts';

export type TicketEvent = z.infer<typeof ticketEventSchema>;
export type TicketWaitingOn = NonNullable<ParentTicket['waitingOn']>;
export type KbTargetLayer = KbUpdateDraft['targetLayer'];

export const TICKET_LIMITS = {
  maxTickets: 2_000,
  maxCases: 4_000,
  maxKbDrafts: 2_000,
  maxEventsPerTicket: 500,
  maxSubTicketsPerTicket: 20,
  maxProposedActions: 10,
  maxStoreFileBytes: 25 * 1024 * 1024
} as const;

export const SLA_MINUTES_BY_URGENCY: Record<UrgencyLevel, number> = {
  P0: 15,
  P1: 60,
  P2: 240,
  P3: 1_440
};

export const URGENCY_RANK: Record<UrgencyLevel, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3
};

export const ticketStoreSnapshotSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().datetime({ offset: true }),
  tickets: z.array(parentTicketSchema).max(TICKET_LIMITS.maxTickets),
  cases: z.array(guestCaseSchema).max(TICKET_LIMITS.maxCases),
  kbDrafts: z.array(kbUpdateDraftSchema).max(TICKET_LIMITS.maxKbDrafts),
  idempotencyIndex: z.record(z.string().min(1).max(120), z.string().min(1).max(120))
}).strict();
export type TicketStoreSnapshot = z.infer<typeof ticketStoreSnapshotSchema>;

export interface TicketStoreOptions {
  /** Omit for pure in-memory storage; provide a directory path for atomic JSON persistence. */
  dataDir?: string;
  maxTickets?: number;
  maxCases?: number;
  maxKbDrafts?: number;
  maxEventsPerTicket?: number;
  maxStoreFileBytes?: number;
  warn?: (message: string) => void;
}

export type CorrelationAction = 'update-unit' | 'widen-to-building' | 'widen-to-supplier';

export interface CorrelationMatch {
  match: ParentTicket;
  action: CorrelationAction;
  reason: string;
}

export interface CorrelatorLookupOptions {
  casesById?: ReadonlyMap<string, GuestCase>;
  getCaseById?: (id: string) => GuestCase | undefined;
}

export interface IngestResult {
  ticket: ParentTicket;
  case: GuestCase;
  created: boolean;
  deduplicated: boolean;
  correlated: boolean;
  correlationAction?: CorrelationAction;
}

export interface ActionExecutionContext {
  ticket: ParentTicket;
  subTicket?: SubTicket;
  action: ProposedAction;
  actor: string;
  at: string;
}

export interface ActionExecutionResult {
  executed: boolean;
  /** True ONLY when an external live dispatch actually ran; false for simulated local execution. */
  live: boolean;
  detail: string;
}

export type ActionExecutor = (ctx: ActionExecutionContext) => ActionExecutionResult;

export interface ApproveActionOptions {
  actor: string;
  editedDraft?: string;
  subTicketId?: string;
  at?: string;
  actionExecutor?: ActionExecutor;
}

export interface RejectActionOptions {
  actor: string;
  reason?: string;
  subTicketId?: string;
  at?: string;
}

export interface ActionDecisionResult {
  ticket: ParentTicket;
  action: ProposedAction;
  subTicket?: SubTicket;
  unblockedSubTicketIds: string[];
  live: boolean;
  executionDetail?: string;
}

export interface UpdateSubTicketInput {
  status?: SubTicketStatus;
  owner?: string;
  note?: string;
  waitingOn?: TicketWaitingOn | null;
  actor: string;
  forceUnblock?: boolean;
  at?: string;
}

export interface UpdateSubTicketResult {
  ticket: ParentTicket;
  subTicket: SubTicket;
  unblockedSubTicketIds: string[];
  allSubTicketsComplete: boolean;
}

export interface KbProposalInput {
  title: string;
  proposedContent: string;
  targetLayer?: KbTargetLayer;
  rationale?: string;
}

export interface KbQualityCheckInput {
  ticket: ParentTicket;
  title: string;
  proposedContent: string;
  targetLayer: KbTargetLayer;
  rationale: string;
  deterministicGate: KbUpdateDraft['qualityGate'];
}

export interface KbQualityCheckResult {
  passed: boolean;
  piiClean: boolean;
  contradictionFree: boolean;
  confidence: number;
  engine: string;
  notes: string[];
}

export type KbQualityChecker = (
  input: KbQualityCheckInput
) => KbQualityCheckResult | Promise<KbQualityCheckResult>;

export interface KbDraftFactoryOptions {
  now?: () => Date;
  idGenerator?: (prefix: string) => string;
}

export interface ResolveTicketOptions {
  actor: string;
  status?: 'resolved' | 'closed';
  resolutionSummary?: string;
  guestMessage?: string;
  kbProposal?: KbProposalInput;
  autoDraftKb?: boolean;
  qualityChecker?: KbQualityChecker;
  at?: string;
}

export interface ResolveTicketResult {
  ticket: ParentTicket;
  kbDraft?: KbUpdateDraft;
}

export interface TicketListFilter {
  status?: TicketStatus | TicketStatus[];
  team?: Team;
  subTicketTeam?: Team;
  urgency?: UrgencyLevel | UrgencyLevel[];
  unitId?: string;
  buildingId?: string;
  city?: string;
  reservationId?: string;
  situationId?: string;
  needsHumanTriage?: boolean;
  openOnly?: boolean;
}

export interface GuestTicketQuery {
  reservationId?: string;
  unitId?: string;
  ticketId?: string;
}

/** Matches an entry from fixtures/arbio_data/situations.json `whatCanStillHappen`. */
export interface SituationTimelineEntry {
  at?: string;
  kind?: string;
  by?: string;
  text: string;
  refs?: Record<string, unknown>;
}

export interface SituationReplayOptions {
  at?: string;
  actor?: string;
  kind?: string;
  by?: string;
  idGenerator?: (prefix: string) => string;
}

export interface SituationReplayResult {
  ticket: ParentTicket;
  event: TicketEvent;
  mutations: string[];
}

export interface TicketErrorDetails {
  code: string;
  httpStatus: number;
}

export class TicketError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(message: string, details: TicketErrorDetails) {
    super(message);
    this.name = new.target.name;
    this.code = details.code;
    this.httpStatus = details.httpStatus;
  }
}

export class TicketNotFoundError extends TicketError {
  constructor(ticketId: string) {
    super(`Ticket not found: ${ticketId}`, { code: 'TICKET_NOT_FOUND', httpStatus: 404 });
  }
}

export class SubTicketNotFoundError extends TicketError {
  constructor(ticketId: string, subTicketId: string) {
    super(`Sub-ticket ${subTicketId} not found on ticket ${ticketId}`, {
      code: 'SUB_TICKET_NOT_FOUND',
      httpStatus: 404
    });
  }
}

export class ActionNotFoundError extends TicketError {
  constructor(ticketId: string, actionId: string) {
    super(`Action ${actionId} not found on ticket ${ticketId}`, {
      code: 'ACTION_NOT_FOUND',
      httpStatus: 404
    });
  }
}

export class InvalidActionStateError extends TicketError {
  constructor(actionId: string, status: string) {
    super(`Action ${actionId} cannot be decided because its status is already "${status}"`, {
      code: 'INVALID_ACTION_STATE',
      httpStatus: 409
    });
  }
}

export class SubTicketBlockedError extends TicketError {
  readonly blockerIds: string[];

  constructor(subTicketId: string, blockerIds: string[]) {
    super(
      `Sub-ticket ${subTicketId} is blocked by unresolved sub-ticket(s): ${blockerIds.join(', ')}`,
      { code: 'SUB_TICKET_BLOCKED', httpStatus: 409 }
    );
    this.blockerIds = blockerIds;
  }
}

export class InvalidSubTicketTransitionError extends TicketError {
  constructor(subTicketId: string, from: string, to: string) {
    super(`Sub-ticket ${subTicketId} cannot transition from "${from}" to "${to}"`, {
      code: 'INVALID_SUB_TICKET_TRANSITION',
      httpStatus: 409
    });
  }
}

export class KbDraftNotFoundError extends TicketError {
  constructor(draftId: string) {
    super(`KB update draft not found: ${draftId}`, {
      code: 'KB_DRAFT_NOT_FOUND',
      httpStatus: 404
    });
  }
}

export class KbQualityGateError extends TicketError {
  constructor(message: string) {
    super(message, { code: 'KB_QUALITY_GATE_FAILED', httpStatus: 422 });
  }
}

export class TicketStoreError extends TicketError {
  constructor(message: string, code = 'TICKET_STORE_ERROR', httpStatus = 500) {
    super(message, { code, httpStatus });
  }
}
