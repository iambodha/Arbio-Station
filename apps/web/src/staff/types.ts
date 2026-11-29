import type { MeSchema, FeedbackTargetSchema, CaseWorkspace as ContractWorkspace, EvidenceSource as ContractSource } from '@arbio-station/contracts';
import type { z } from 'zod';
// DRAFT — future source: @arbio-station/contracts; confirm against docs/api/openapi.yaml

export type RuntimeMode = 'simulation' | 'sandbox' | 'live';
export type Priority = 'P1' | 'P2' | 'P3' | 'urgent' | 'high' | 'medium' | 'low';
export type CaseState = 'new' | 'investigating' | 'executing' | 'waiting' | 'needs_human' | 'verifying' | 'resolved' | 'failed' | 'cancelled' | 'provider_pending';
export const TERMINAL_STATES: readonly CaseState[] = ['resolved', 'failed', 'cancelled'];
export type AiState = 'investigating' | 'acting' | 'waiting_external' | 'needs_human' | 'verifying' | 'paused' | 'done' | 'working' | 'waiting_on_tool' | 'awaiting_approval' | 'idle' | 'paused_by_human' | 'degraded' | 'unknown';
export type NeedsHumanReason = 'low_confidence' | 'policy' | 'security' | 'safety' | 'repeated_failure' | 'conflicting_evidence' | 'guest_request' | 'provider_outage' | 'budget_exhausted';
export type WaitingOn = 'guest' | 'vendor' | 'staff' | 'system' | 'external_party' | 'owner' | 'provider' | 'internal_team' | 'timer' | null;
export type Channel = 'voice' | 'chat' | 'whatsapp' | 'email' | 'phone' | 'iot' | 'system' | 'staff_copilot' | 'web' | 'web_chat' | 'ota_message' | 'sms' | 'other' | null;
export type ActionLifecycle = 'proposed' | 'authorized' | 'executing' | 'confirmed' | 'failed' | 'unknown' | 'awaiting_approval' | 'rejected' | 'cancelled' | 'provider_pending';
export interface Actor { id: string; name: string; initials: string; session?: z.infer<typeof MeSchema> }

export interface OperationsRow {
  caseId: string; ref: string; title: string; property: string; guestInitials: string | null;
  priority: Priority; caseState: CaseState; aiState: AiState; needsHumanReason: NeedsHumanReason | null;
  nextAction: string; nextActionActor?: 'agent' | 'staff' | 'guest' | 'external' | null; agentMode?: 'autonomous' | 'assist' | 'paused'; category?: string;
  waitingOn: WaitingOn; dueAt: string | null; assignee: Actor | null;
  confidence: number | null; propertyId?: string | null; version?: number; slaRisk?: string; channel: Channel; updatedAt: string; pendingApprovals: number; runtimeMode: RuntimeMode;
}

export type ViewId = 'needs_me' | 'ai_managing' | 'waiting' | 'sla_risk' | 'all' | 'resolved';
export type SortKey = 'priority' | 'dueAt' | 'updatedAt' | 'confidence' | 'property' | 'title';
export interface CaseQuery {
  view: ViewId; search: string; sort: SortKey; dir: 'asc' | 'desc';
  filters: { property: string[]; priority: Priority[]; aiState: AiState[]; assignee: string[] /* actor ids or 'unassigned' */; state?: CaseState[]; category?: string[] };
  cursor: string | null;
}
export interface Page<T> { data: T[]; meta: { nextCursor: string | null; total?: number; viewCounts?: Partial<Record<ViewId, number>>; limit?: number; hasMore?: boolean } }
export interface Problem { type: string; title: string; status: number; detail?: string; instance?: string; requestId?: string; operationId?: string; errors?: unknown; retryAfterSeconds?: number }

export type EvidenceType = 'telemetry' | 'past_case' | 'conversation' | 'vendor' | 'policy' | 'knowledge' | 'repair' | 'contact' | 'other';
export interface EvidenceSource { id: string /* 'E1'… */; sourceId: string; type: EvidenceType; title: string; excerpt: string; relevanceReason: string; score: number | null; recordedAt: string | null; sourceType?: string; kind?: string; rank?: number }
export interface SourceRecord { sourceId: string; title: string; origin: string; recordedAt: string | null; visibility: 'staff' | 'internal' | 'guest' | 'restricted'; body: string; provenance?: ContractSource['provenance']; redactions?: ContractSource['redactions']; supersededBy?: string | null; freshness?: { effectiveFrom: string | null; effectiveUntil: string | null; capturedAt: string } }

export interface EditableField { key: string; label: string; kind: 'text' | 'datetime' | 'money' | 'select'; value: string; options?: string[] }
export type Decision = 'approve' | 'modify' | 'reject';
export interface ApprovalCard {
  id: string; caseId: string; title: string; policyReason: string; impact: string; cost: string | null; eta: string | null;
  riskIfSkipped: string; evidenceIds: string[]; rationale: string; alternatives: string[]; expiresAt: string | null;
  runtimeMode: RuntimeMode; status: 'open' | 'approved' | 'rejected' | 'superseded' | 'expired' | 'modified' | 'taken_over' | 'cancelled' | 'provider_pending';
  canTakeOver?: boolean; actionId?: string; actionInput?: Record<string, unknown>; preview?: string; requiredApprover?: string;
  allowedDecisions: Decision[]; editableFields: EditableField[]; outcome: string | null; lifecycle: ActionLifecycle;
}
export interface PlanStep { id: string; label: string; status: 'done' | 'current' | 'todo'; at: string | null; note: string | null; evidenceIds?: string[]; detail?: string | null }
export interface HistoricalResolution {
  sourceId: string; resolutionId: string | null; category: string; objectLabel: string | null; symptom: string;
  summary: string; attemptedActions: string[]; outcome: 'resolved' | 'not_resolved' | 'unknown';
  verified: boolean; occurredAt: string; timeToResolveMinutes: number | null; cost: string | null;
  score: number; relevanceReason: string;
}
export interface ConversationTurn { id: string; at: string; speaker: 'guest' | 'station' | 'staff' | 'system'; channel: Channel; text: string; originalText: string | null; language: string | null }
export type TimelineKind = 'state' | 'tool' | 'receipt' | 'approval' | 'message' | 'signal' | 'note';
export interface TimelineEvent { id: string; at: string; kind: TimelineKind; tone: 'neutral' | 'ai' | 'guest' | 'ok' | 'warn' | 'danger'; label: string; actor: string; detail: string | null; turn: ConversationTurn | null }
export type CaseCommand = 'claim' | 'release' | 'escalate' | 'takeOver' | 'handBack' | 'confirmFix' | 'cancel' | 'reopen';
export interface CaseCommandBody {
  reason?: string; detail?: string; mode?: 'autonomous' | 'assist';
  method?: 'staff_verification' | 'provider_confirmation' | 'guest_confirmation' | 'human_override';
  summary?: string; problemId?: string; duplicateOfCaseId?: string; note?: string;
}
export interface CaseWorkspace {
  authoritative?: ContractWorkspace;
  row: OperationsRow; brief: string /* may contain [E1] citations */; briefAt: string | null; plan: PlanStep[]; planSummary?: string | null;
  approvals: ApprovalCard[]; timeline: TimelineEvent[]; evidence: EvidenceSource[]; historicalResolutions?: HistoricalResolution[];
  context: { unit: string; guestName: string; reservationRef: string; stay: string };
  allowedCommands: CaseCommand[]; copilot: CopilotMessage[];
}
export type CopilotCommand = 'investigate' | 'compare_options' | 'draft_guest_reply' | 'retry_vendor' | 'schedule_followup' | 'escalate';
export interface ToolStep { id?: string; label: string; status: 'running' | 'done' | 'failed' }
export interface CopilotMessage { runId?: string; feedbackTarget?: z.infer<typeof FeedbackTargetSchema>; citations?: { evidenceId: string; sourceId: string; title: string }[]; unsupportedClaims?: string[]; proposedActionIds?: string[]; id: string; role: 'staff' | 'station' | 'system'; text: string; steps: ToolStep[]; draft: string | null; at: string }
export type CopilotStreamEvent = { type: 'step'; step: ToolStep } | { type: 'text'; text: string } | { type: 'draft'; draft: string } | { type: 'done'; message: CopilotMessage } | { type: 'result'; runId: string; summary: string | null };
export interface CorrectionTarget { label: string; target: z.infer<typeof FeedbackTargetSchema>; runId?: string; originalRecommendation?: string }
export interface Feedback { runId?: string; originalRecommendation?: string; kind: 'wrong_recommendation' | 'missing_evidence' | 'wrong_fact' | 'wrong_tone'; shouldHave: string; why: string; targetId: string | null; target?: z.infer<typeof FeedbackTargetSchema> }
export type WorkspaceEvent = { type: 'case.updated'; caseId: string } | { type: 'rows.changed' };
export type LiveState = 'live' | 'reconnecting' | 'stale';
