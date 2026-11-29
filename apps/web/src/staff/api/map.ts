import type * as C from '@arbio-station/contracts';
import type { z } from 'zod';
import type * as U from '../types';
import { problem } from './http';

const initials = (name: string) => name.trim().split(/\s+/).map(n => n[0]).slice(0, 2).join('').toUpperCase();
export function mapMe(me: z.infer<typeof C.MeSchema>): U.Actor {
  if (me.actor.kind !== 'staff') throw problem(403, 'A staff session is required');
  return { id: me.actor.staffId, name: me.actor.staffId, initials: initials(me.actor.staffId), session: me };
}
export function mapOperationsRow(r: C.OperationsRow, mode: U.RuntimeMode): U.OperationsRow {
  return {
    caseId: r.caseId, ref: r.caseId, title: r.title, property: r.property?.name ?? '—', propertyId: r.property?.id ?? null,
    guestInitials: r.guest ? initials(r.guest.displayName) : null, priority: r.priority, caseState: r.state,
    aiState: r.aiState, needsHumanReason: r.escalationReason ?? null, nextAction: r.nextAction?.label ?? '—',
    waitingOn: r.waitingOn, dueAt: r.sla.dueAt, slaRisk: r.sla.risk, version: r.version,
    assignee: r.assignee ? { id: r.assignee.staffId, name: r.assignee.displayName, initials: initials(r.assignee.displayName) } : null,
    confidence: r.confidence, channel: r.channel ?? null, updatedAt: r.updatedAt, pendingApprovals: r.pendingApprovals, runtimeMode: mode,
  };
}
export function mapEvidenceItem(e: C.EvidenceItem): U.EvidenceSource {
  if (e.visibility === 'secret') throw problem(502, 'Restricted API response');
  const types: Partial<Record<C.EvidenceItem['sourceType'], U.EvidenceType>> = {
    device_event: 'telemetry', case: 'past_case', incident: 'past_case', resolution: 'past_case', repair_job: 'repair',
    policy: 'policy', knowledge_article: 'knowledge', contact: 'contact', message: 'conversation', email: 'conversation', conversation: 'conversation',
  };
  return { id: e.evidenceId, sourceId: e.sourceId, type: types[e.sourceType] ?? 'other', sourceType: e.sourceType, kind: e.kind, rank: e.rank,
    title: e.title, excerpt: e.excerpt, relevanceReason: e.relevanceReason, score: e.score, recordedAt: e.sourceTimestamp };
}
export function mapSourceRecord(s: C.EvidenceSource): U.SourceRecord {
  if (s.source.visibility === 'secret') throw problem(502, 'Restricted API response');
  const content = s.content;
  const body = content.format === 'text' ? content.text : content.format === 'messages'
    ? content.messages.map(m => `${m.at ?? 'Unknown time'} · ${m.authorName ?? m.author}\n${m.text}`).join('\n\n')
    : content.fields.map(f => `${f.label}: ${f.value}`).join('\n');
  return { sourceId: s.source.id, title: s.source.title, origin: [s.provenance.system, s.provenance.externalRef].filter(Boolean).join(' · '),
    recordedAt: s.source.sourceTimestamp, visibility: s.source.visibility, body, provenance: s.provenance,
    redactions: s.redactions, supersededBy: s.source.supersededBy, freshness: { effectiveFrom: s.source.effectiveFrom, effectiveUntil: s.source.effectiveUntil, capturedAt: s.source.capturedAt } };
}
export function mapTurn(t: C.ConversationTurn, channel: U.Channel = 'staff_copilot'): U.ConversationTurn {
  return { id: t.id, at: t.acceptedAt, speaker: t.speaker === 'assistant' ? 'station' : t.speaker, channel,
    text: t.text.translation?.text ?? t.text.original, originalText: t.text.translation ? t.text.original : null, language: t.text.language };
}
export function mapCopilotTurn(t: C.ConversationTurn): U.CopilotMessage {
  const turn = mapTurn(t);
  return { id: turn.id, at: turn.at, role: turn.speaker === 'station' ? 'station' : turn.speaker === 'staff' ? 'staff' : 'system', text: turn.text, steps: [], draft: null };
}
export function mapTimelineItem(t: C.TimelineItem, ws: C.CaseWorkspace): U.TimelineEvent {
  const turn = ws.recentTurns.find(turn => turn.id === t.refs.turnId);
  const kinds: Partial<Record<C.TimelineItem['kind'], U.TimelineKind>> = { state_change: 'state', action: 'tool', message: 'message', approval: 'approval', receipt: 'receipt', note: 'note' };
  return { id: t.id, at: t.at, kind: kinds[t.kind] ?? 'note', tone: 'neutral', label: t.title,
    actor: t.actor.displayName ?? t.actor.id ?? t.actor.kind,
    detail: [t.detail, t.onBehalfOf ? `On behalf of ${t.onBehalfOf.displayName ?? t.onBehalfOf.id ?? t.onBehalfOf.kind}` : null].filter(Boolean).join('\n') || null,
    turn: turn ? mapTurn(turn, ws.conversations.find(c => c.id === turn.conversationId)?.channel ?? null) : null };
}
export function mapApprovalCard(a: C.ApprovalCard, ws: C.CaseWorkspace, mode: U.RuntimeMode): U.ApprovalCard {
  const action = ws.actions.find(v => v.action.id === a.action.actionId)?.action;
  return { canTakeOver: a.canTakeOver ?? false, id: a.approvalId, caseId: a.caseId, title: a.action.label, actionId: a.action.actionId, actionInput: a.action.input,
    preview: a.action.preview, requiredApprover: a.requiredApprover.kind === 'staff' ? a.requiredApprover.staffId : a.requiredApprover.kind === 'role' ? a.requiredApprover.role : 'team' in a.requiredApprover ? `${a.requiredApprover.kind.replaceAll('_', ' ')}: ${a.requiredApprover.team}` : 'Finance and senior staff', policyReason: a.policy.reason, impact: a.impact?.summary ?? 'Impact not assessed',
    cost: a.cost ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: a.cost.currency }).format(a.cost.amountMinor / 100) : null,
    eta: null, riskIfSkipped: a.consequenceIfIgnored ?? 'Not specified', evidenceIds: a.evidence.map(e => e.evidenceId),
    rationale: a.recommendation.text, alternatives: a.alternatives.map(v => `${v.label}: ${v.preview}`), expiresAt: a.expiresAt,
    runtimeMode: action?.proof?.kind === 'receipt' ? action.proof.receipt.adapterMode === 'simulated' ? 'simulation' : action.proof.receipt.adapterMode : mode, status: a.status === 'pending' ? 'open' : a.status, allowedDecisions: a.allowedDecisions ?? [],
    // Only string fields can be edited by the existing form. Typed tool inputs are never coerced from display money/date fields.
    editableFields: (a.editableFields ?? []).filter(f => (f.kind === 'text' || f.kind === 'select') && typeof a.action.input[f.key] === 'string'),
    lifecycle: action?.state ?? 'unknown', outcome: action?.failure?.message ?? (action?.proof?.kind === 'human_assertion' ? action.proof.assertion.statement : action?.proof?.kind === 'receipt' ? `${action.proof.receipt.adapterMode}: ${action.proof.receipt.status}` : null) };
}
export function mapWorkspace(ws: C.CaseWorkspace, mode: U.RuntimeMode, turns: C.ConversationTurn[] = []): U.CaseWorkspace {
  const c = ws.case;
  const row: U.OperationsRow = ws.operationsRow ? mapOperationsRow(ws.operationsRow, mode) : {
    caseId: c.id, ref: c.id, title: c.title, property: ws.stay?.property?.name ?? '—', propertyId: c.scope.propertyId,
    guestInitials: ws.stay?.guest ? initials((ws.stay.guest.fullName ?? 'Unknown guest')) : null, priority: c.priority, caseState: c.state,
    aiState: ws.agent.mode === 'paused' ? 'paused_by_human' : 'unknown',
    needsHumanReason: c.escalation?.reason ?? null, nextAction: c.nextEvent?.description ?? '—', waitingOn: c.waitingOn,
    dueAt: c.sla.dueAt, slaRisk: c.sla.risk, version: c.version,
    assignee: c.owner.assigneeStaffId ? { id: c.owner.assigneeStaffId, name: c.owner.assigneeStaffId, initials: initials(c.owner.assigneeStaffId) } : null,
    confidence: ws.plan?.confidence ?? ws.brief?.confidence ?? null, channel: null, updatedAt: c.updatedAt,
    pendingApprovals: ws.approvals.filter(a => a.status === 'pending').length, runtimeMode: mode,
  };
  const evidence = new Map([...ws.evidence.data, ...ws.approvals.flatMap(a => a.evidence)].map(e => [e.evidenceId, mapEvidenceItem(e)]));
  return { row, authoritative: ws, brief: ws.brief?.summary ?? 'No case brief available', briefAt: ws.brief?.generatedAt ?? null,
    plan: [], approvals: ws.approvals.map(a => mapApprovalCard(a, ws, mode)), timeline: ws.timeline.data.map(t => mapTimelineItem(t, ws)),
    evidence: [...evidence.values()], context: { unit: ws.stay?.unit?.name ?? 'Unknown unit', guestName: ws.stay?.guest?.fullName ?? 'Unknown guest',
      reservationRef: ws.stay?.reservation.id ?? 'Unknown reservation', stay: ws.operationsRow?.guest?.stayLabel ?? (ws.stay ? `${ws.stay.reservation.checkIn.date} ? ${ws.stay.reservation.checkOut.date}` : 'Stay dates unavailable') },
    allowedCommands: ws.allowedCommands ?? [], copilot: turns.map(mapCopilotTurn) };
}
export function mapFeedbackRequest(caseId: string, f: U.Feedback) {
  if (!f.target) throw problem(422, 'Select the feedback target');
  return { caseId, target: f.target, ...(f.runId ? { runId: f.runId } : {}), ...(f.originalRecommendation !== undefined ? { originalRecommendation: f.originalRecommendation } : {}), category: ({ wrong_recommendation: 'wrong_action', missing_evidence: 'missing_context', wrong_fact: 'wrong_fact', wrong_tone: 'tone' } as const)[f.kind],
    correction: f.shouldHave.trim(), rationale: f.why.trim() };
}
