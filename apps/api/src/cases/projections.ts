import type {
  AiState,
  Case,
  ConversationChannel,
  DomainEvent,
  GuestCase,
  OperationsRow,
  TimelineItem,
} from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';

/** Closed templates only: never copy titles, next-event descriptions, notes or tool payloads. */
export const guestCaseOf = (c: Case): GuestCase => {
  const terminal = ['resolved', 'failed', 'cancelled'].includes(c.state);
  const status: GuestCase['status'] =
    c.state === 'resolved'
      ? 'resolved'
      : c.state === 'failed' || c.state === 'cancelled'
        ? 'closed'
        : c.state === 'verifying'
          ? 'fixed_please_confirm'
          : c.state === 'new'
            ? 'received'
            : c.waitingOn === 'guest'
              ? 'waiting_for_you'
              : c.state === 'waiting'
                ? 'waiting_for_partner'
                : 'working_on_it';
  const topics: Partial<Record<Case['category'], string>> = {
    heating_hot_water: 'Heating and hot water',
    internet: 'Internet',
    access: 'Access',
    equipment: 'Equipment',
    safety: 'Safety',
    cleaning: 'Cleaning',
  };
  return {
    caseId: c.id,
    topic: topics[c.category] ?? 'Your request',
    status,
    headline: terminal
      ? 'This case is closed.'
      : c.state === 'verifying'
        ? 'We are checking whether the problem is fixed.'
        : 'We are working on your request.',
    nextStep: terminal
      ? 'Contact us if you need more help.'
      : c.state === 'verifying'
        ? 'Please tell us whether it works again.'
        : c.waitingOn === 'guest'
          ? 'Please reply to our question.'
          : 'We will keep you updated.',
    timeWindow: c.nextEvent
      ? { until: c.nextEvent.dueAt, text: 'Next update expected by this time.' }
      : null,
    needsGuestAction: !terminal && (c.state === 'verifying' || c.waitingOn === 'guest'),
    allowedReplies: terminal
      ? ['still_broken', 'add_info']
      : c.state === 'verifying'
        ? ['confirm_fixed', 'still_broken', 'request_human']
        : ['add_info', 'request_human'],
    openedAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
};

export interface RowEnrichment {
  readonly property?: OperationsRow['property'];
  readonly unit?: OperationsRow['unit'];
  readonly guest?: OperationsRow['guest'];
  readonly assigneeDisplayName?: string | null;
  readonly aiState?: AiState;
  readonly confidence?: number | null;
  readonly channel?: ConversationChannel | null;
}

export const operationsRowOf = (
  s: OperationsSnapshot,
  enrichment?: RowEnrichment,
): OperationsRow => {
  const c = s.case;
  return {
    caseId: c.id,
    title: c.title,
    escalationReason: c.escalation?.reason ?? null,
    channel: enrichment?.channel ?? null,
    primaryProblemId: c.primaryProblemId,
    problemCount: c.problemIds.length,
    category: c.category,
    property:
      enrichment?.property !== undefined
        ? enrichment.property
        : c.scope.propertyId
          ? { id: c.scope.propertyId, name: c.scope.propertyId }
          : null,
    unit:
      enrichment?.unit !== undefined
        ? enrichment.unit
        : c.scope.unitIds[0]
          ? { id: c.scope.unitIds[0], name: c.scope.unitIds[0] }
          : null,
    guest: enrichment?.guest ?? null,
    priority: c.priority,
    state: c.state,
    aiState:
      enrichment?.aiState ??
      (c.agentMode === 'paused'
        ? 'paused_by_human'
        : s.actions.some((a) => a.state === 'awaiting_approval') ||
            s.approvals.some((a) => a.status === 'pending')
          ? 'awaiting_approval'
          : c.state === 'needs_human'
            ? 'needs_human'
            : c.state === 'executing'
              ? 'waiting_on_tool'
              : c.state === 'investigating'
                ? 'working'
                : 'idle'),
    nextAction: c.nextEvent
      ? {
          label: c.nextEvent.description.slice(0, 200),
          actor:
            c.waitingOn === 'guest'
              ? 'guest'
              : c.waitingOn === 'external_party' || c.waitingOn === 'provider'
                ? 'external'
                : c.agentMode === 'autonomous'
                  ? 'agent'
                  : 'staff',
          dueAt: c.nextEvent.dueAt,
        }
      : null,
    waitingOn: c.waitingOn,
    sla: c.sla,
    owningTeam: c.owner.team,
    assignee: c.owner.assigneeStaffId
      ? {
          staffId: c.owner.assigneeStaffId,
          displayName: enrichment?.assigneeDisplayName ?? c.owner.assigneeStaffId,
        }
      : null,
    confidence: enrichment?.confidence ?? null,
    incidentId: c.incidentId,
    pendingApprovals: s.actions.filter((a) => a.state === 'awaiting_approval').length,
    updatedAt: c.updatedAt,
    version: c.version,
  };
};

export const timelineItemOf = (event: DomainEvent): TimelineItem => ({
  id: event.id,
  at: event.occurredAt,
  kind: event.type.startsWith('action.')
    ? event.type.includes('confirmed')
      ? 'receipt'
      : 'action'
    : event.type.startsWith('verification.')
      ? 'verification'
      : event.type === 'case.note_added'
        ? 'note'
        : event.type.startsWith('case.handover_')
          ? 'handoff'
          : event.type.includes('linked') || event.type.startsWith('problem.')
            ? 'link'
            : event.type.startsWith('approval.')
              ? 'approval'
              : 'state_change',
  actor: event.actor,
  onBehalfOf: null,
  title: event.type,
  detail: event.type === 'case.note_added' ? event.data.note.text : null,
  refs: {
    eventType: event.type,
    turnId: null,
    actionId: 'actionId' in event.data ? event.data.actionId : null,
    approvalId: 'approvalId' in event.data ? event.data.approvalId : null,
    runId: null,
    evidenceIds: [],
  },
});
