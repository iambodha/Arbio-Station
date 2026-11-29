// DRAFT — future source: @arbio-station/contracts; confirm against docs/api/openapi.yaml

export type RuntimeMode = 'simulation' | 'sandbox' | 'live';
export type Priority = 'P1' | 'P2' | 'P3';
export type CaseState = 'new' | 'investigating' | 'executing' | 'waiting' | 'needs_human' | 'verifying' | 'resolved' | 'failed' | 'cancelled' | 'provider_pending';
export const TERMINAL_STATES: readonly CaseState[] = ['resolved', 'failed', 'cancelled'];
export type AiState = 'investigating' | 'acting' | 'waiting_external' | 'needs_human' | 'verifying' | 'paused' | 'done';
export type NeedsHumanReason = 'low_confidence' | 'policy' | 'security' | 'safety' | 'repeated_failure' | 'conflicting_evidence' | 'guest_request' | 'provider_outage';
export type WaitingOn = 'guest' | 'vendor' | 'staff' | 'system' | null;
export type Channel = 'voice' | 'chat' | 'whatsapp' | 'email' | 'phone' | 'iot' | 'system';
export type ActionLifecycle = 'proposed' | 'authorized' | 'executing' | 'confirmed' | 'failed' | 'unknown';
export interface Actor { id: string; name: string; initials: string }

export interface OperationsRow {
  caseId: string; ref: string; title: string; property: string; guestInitials: string | null;
  priority: Priority; caseState: CaseState; aiState: AiState; needsHumanReason: NeedsHumanReason | null;
  nextAction: string; nextActionActor?: 'agent' | 'staff' | 'guest' | 'external' | null; agentMode?: 'autonomous' | 'assist' | 'paused'; category?: string;
  waitingOn: WaitingOn; dueAt: string | null; assignee: Actor | null;
  confidence: number; channel: Channel; updatedAt: string; pendingApprovals: number; runtimeMode: RuntimeMode;
}

export type ViewId = 'needs_me' | 'ai_managing' | 'waiting' | 'sla_risk' | 'all' | 'resolved';
export type SortKey = 'priority' | 'dueAt' | 'updatedAt' | 'confidence' | 'property' | 'title';
export interface CaseQuery {
  view: ViewId; search: string; sort: SortKey; dir: 'asc' | 'desc';
  filters: { property: string[]; priority: Priority[]; aiState: AiState[]; assignee: string[] /* actor ids or 'unassigned' */; state?: CaseState[]; category?: string[] };
  cursor: string | null;
}
export interface Page<T> { data: T[]; meta: { nextCursor: string | null; total: number; viewCounts: Record<ViewId, number> } }
export interface Problem { type: string; title: string; status: number; detail?: string }

export type EvidenceType = 'telemetry' | 'past_case' | 'conversation' | 'vendor' | 'policy' | 'knowledge' | 'repair' | 'contact';
export interface EvidenceSource { id: string /* 'E1'… */; sourceId: string; type: EvidenceType; title: string; excerpt: string; relevanceReason: string; score: number; recordedAt: string }
export interface SourceRecord { sourceId: string; title: string; origin: string; recordedAt: string; visibility: 'staff' | 'internal'; body: string }

export interface EditableField { key: string; label: string; kind: 'text' | 'datetime' | 'money' | 'select'; value: string; options?: string[] }
export type Decision = 'approve' | 'modify' | 'reject';
export interface ApprovalCard {
  id: string; caseId: string; title: string; policyReason: string; impact: string; cost: string | null; eta: string | null;
  riskIfSkipped: string; evidenceIds: string[]; rationale: string; alternatives: string[]; expiresAt: string | null;
  runtimeMode: RuntimeMode; status: 'open' | 'approved' | 'rejected' | 'superseded' | 'expired';
  allowedDecisions: Decision[]; editableFields: EditableField[]; outcome: string | null; lifecycle: ActionLifecycle;
}
export interface PlanStep { id: string; label: string; status: 'done' | 'current' | 'todo'; at: string | null; note: string | null; evidenceIds?: string[]; detail?: string | null }
export interface ConversationTurn { id: string; at: string; speaker: 'guest' | 'station' | 'staff'; channel: Channel; text: string; originalText: string | null; language: string | null }
export type TimelineKind = 'state' | 'tool' | 'receipt' | 'approval' | 'message' | 'signal' | 'note';
export interface TimelineEvent { id: string; at: string; kind: TimelineKind; tone: 'neutral' | 'ai' | 'guest' | 'ok' | 'warn' | 'danger'; label: string; actor: string; detail: string | null; turn: ConversationTurn | null }
export type CaseCommand = 'claim' | 'release' | 'escalate' | 'takeOver' | 'handBack' | 'confirmFix' | 'cancel' | 'reopen';
export interface CaseWorkspace {
  row: OperationsRow; brief: string /* may contain [E1] citations */; briefAt: string; plan: PlanStep[]; planSummary?: string | null;
  approvals: ApprovalCard[]; timeline: TimelineEvent[]; evidence: EvidenceSource[]; historicalResolutions?: import('../types').HistoricalResolution[];
  context: { unit: string; guestName: string; reservationRef: string; stay: string };
  allowedCommands: CaseCommand[]; copilot: CopilotMessage[];
}
export type CopilotCommand = 'investigate' | 'compare_options' | 'draft_guest_reply' | 'retry_vendor' | 'schedule_followup' | 'escalate';
export interface ToolStep { label: string; status: 'running' | 'done' | 'failed' }
export interface CopilotMessage { id: string; role: 'staff' | 'station' | 'system'; text: string; steps: ToolStep[]; draft: string | null; at: string }
export type CopilotStreamEvent = { type: 'step'; step: ToolStep } | { type: 'text'; text: string } | { type: 'draft'; draft: string } | { type: 'done'; message: CopilotMessage };
export interface Feedback { kind: 'wrong_recommendation' | 'missing_evidence' | 'wrong_fact' | 'wrong_tone'; shouldHave: string; why: string; targetId: string | null }
export type WorkspaceEvent = { type: 'case.updated'; caseId: string } | { type: 'rows.changed' };
export type LiveState = 'live' | 'reconnecting' | 'stale';

// Preserve the original fixture contract while the API uses canonical nullable projections.
import type { StaffWorkspaceClient } from '../client';
export interface MockStaffWorkspaceClient extends Omit<StaffWorkspaceClient, 'listCases' | 'getWorkspace' | 'getSource'> {
  listCases(q: CaseQuery): Promise<Page<OperationsRow>>;
  getWorkspace(id: string): Promise<CaseWorkspace>;
  getSource(id: string): Promise<SourceRecord>;
}
