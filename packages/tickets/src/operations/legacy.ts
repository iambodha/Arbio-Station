import {
  actorRefOf,
  ConversationIdSchema,
  legacyActionState,
  mapLegacyStatus,
  type RequestContext,
  TOOL_CATALOGUE,
} from '@arbio-station/contracts-core';
import { replay } from '../core/evolve.js';
import type { CaseEvent } from '../domain/events.js';
import { assertSnapshot, type OperationsSnapshot } from './model.js';

/** Stable identity for a historical problem; never reuse the case id as the problem id. */
export const legacyProblemId = (id: string): string =>
  `prb_${id
    .replace(/[^a-z0-9]/g, '')
    .slice(-32)
    .padStart(8, '0')}`;

/** Replay the OLD schema first, then upcast using the accepted ADR mappings. No events rewritten. */
export const upcastLegacyCase = (
  events: readonly CaseEvent[],
  ctx: RequestContext,
): OperationsSnapshot | null => {
  const old = replay(events);
  if (!old) return null;
  const mapping = mapLegacyStatus(old.status);
  const problemId = legacyProblemId(old.id);
  const resolutionId = `res_${problemId.slice(4)}`;
  const at = (value: string) => new Date(value).toISOString();
  const actor = actorRefOf(ctx.actor);
  const c: OperationsSnapshot['case'] = {
    id: old.id,
    tenantId: ctx.tenantId,
    title: old.title,
    state: mapping.state,
    priority: old.priority,
    category: old.category,
    primaryProblemId: problemId,
    problemIds: [problemId],
    incidentId: null,
    scope: { ...old.refs },
    owner: { team: old.owningTeam, assigneeStaffId: old.assignee },
    pendingHandover: null,
    agentMode: 'assist',
    waitingOn: mapping.waitingOn ?? null,
    escalation: mapping.escalationReason
      ? {
          reason: mapping.escalationReason,
          detail: mapping.note,
          raisedBy: actor,
          raisedAt: at(old.updatedAt),
          routeToTeam: old.owningTeam,
          evidenceIds: [],
        }
      : null,
    nextEvent: ['resolved', 'failed', 'cancelled'].includes(mapping.state)
      ? null
      : {
          kind: mapping.state === 'verifying' ? 'verification' : 'human_action',
          description: mapping.note,
          dueAt: at(old.dueAt ?? old.updatedAt),
          followupId: null,
        },
    // Legacy UUID transport sessions are not canonical Conversation entities. Preserve them
    // in the original stream; W1's conversation importer supplies their identity mapping.
    sla: { dueAt: old.dueAt ? at(old.dueAt) : null, risk: 'none' },
    conversationIds: old.linkedConversationIds.filter(
      (id) => ConversationIdSchema.safeParse(id).success,
    ),
    cancellation: mapping.cancellationReason
      ? { reason: mapping.cancellationReason, duplicateOfCaseId: null, note: mapping.note }
      : null,
    resolutionId: old.status === 'closed' ? resolutionId : null,
    legacyTicketId: old.id,
    createdAt: at(old.createdAt),
    updatedAt: at(old.updatedAt),
    version: old.version,
  };
  const p: OperationsSnapshot['problems'][number] = {
    id: problemId,
    tenantId: ctx.tenantId,
    caseId: old.id,
    status: old.status === 'closed' ? 'resolved' : 'active',
    title: old.title,
    fingerprint: {
      category: old.category,
      object: { kind: 'none', ref: null, label: null },
      location: {
        unitId: old.refs.unitIds[0] ?? null,
        buildingId: old.refs.buildingId,
        room: null,
      },
      symptom: 'legacy problem: identity requires review',
      observedFrom: at(old.createdAt),
      observedUntil: null,
      key: null,
    },
    facts: {
      summary: old.facts?.summary ?? '',
      symptoms: old.facts?.symptoms ?? [],
      selfHelpTried: old.facts?.selfHelpTried ?? [],
      guestImpact: null,
      vulnerableGuests: old.facts?.vulnerableGuests ?? false,
      safetyRisk: old.category === 'safety',
    },
    reservationId: old.refs.reservationIds[0] ?? null,
    unitId: old.refs.unitIds[0] ?? null,
    propertyId: old.refs.propertyId,
    incidentId: null,
    duplicateOfProblemId: null,
    verifierId: `${old.category}@1`,
    resolutionId: c.resolutionId,
    reportCount: Math.max(1, old.factsHistory.length),
    firstReportedAt: at(old.createdAt),
    lastReportedAt: at(old.updatedAt),
    createdAt: at(old.createdAt),
    updatedAt: at(old.updatedAt),
  };
  const s: OperationsSnapshot = {
    case: c,
    problems: [p],
    actions: old.actions.map((a) => {
      const state = a.executionProof
        ? 'confirmed'
        : legacyActionState(a.state, {
            needsApproval: a.tier !== 'safe_auto',
            executedByStaff: a.executedBy?.source === 'staff',
          });
      const assertedBy = a.executedBy?.actorId ?? 'legacy-staff';
      return {
        id: a.id,
        tenantId: ctx.tenantId,
        caseId: old.id,
        problemId,
        toolId:
          TOOL_CATALOGUE.find((t) => t.legacyActionType === a.type)?.toolId ?? `legacy.${a.type}`,
        toolVersion: 1,
        input: a.params,
        inputPreview: a.reason,
        state,
        automationTier: a.tier === 'one_tap' ? 'approval' : a.tier,
        policy: null,
        approvalId: null,
        proposedBy: {
          kind:
            a.proposedBy.source === 'bot'
              ? 'agent'
              : a.proposedBy.source === 'staff'
                ? 'staff'
                : 'system',
          id: a.proposedBy.actorId,
          displayName: null,
        },
        runId: null,
        rationale: null,
        evidenceIds: [],
        idempotencyKey: `legacy:${old.id}:${a.id}`,
        attempts: a.executedAt ? 1 : 0,
        lastExecutionId: null,
        proof:
          a.executionProof ??
          (state === 'confirmed'
            ? {
                kind: 'human_assertion',
                assertion: {
                  assertedBy,
                  assertedAt: at(a.executedAt ?? old.updatedAt),
                  kind: 'performed_manually',
                  statement: 'Migrated legacy staff execution; no adapter receipt existed.',
                  providerRef: null,
                  evidenceIds: [],
                  attachmentIds: [],
                },
              }
            : null),
        failure: null,
        createdAt: at(a.proposedAt),
        updatedAt: at(a.executedAt ?? a.proposedAt),
      };
    }),
    resolutions:
      old.status === 'closed'
        ? [
            {
              id: resolutionId,
              tenantId: ctx.tenantId,
              caseId: old.id,
              problemId,
              verdict: 'resolved',
              method: 'human_override',
              verifierId: p.verifierId,
              summary: 'Legacy closed status migrated under ADR 0002; no modern verifier existed.',
              evidenceIds: [],
              actionIds: [],
              verifiedBy: { kind: 'system', id: 'migration', displayName: null },
              verifiedAt: at(old.updatedAt),
              cost: null,
              timeToResolveMinutes: null,
            },
          ]
        : [],
    notes: [],
    approvals: [],
    approvalVotes: [],
  };
  assertSnapshot(s);
  return s;
};
