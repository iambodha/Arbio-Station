import type * as C from '@arbio-station/contracts';
import type { z } from 'zod';
import * as U from '../types';
import { problem } from './http';

const titleWord = (w: string) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : '');

export function formatStaffName(raw: string): string {
  const s = raw.trim();
  if (!s) return 'Unknown';
  if (s.includes('.')) return s.split('.').filter(Boolean).map(titleWord).join(' ');
  if (/^[a-z]+(?:_[a-z]+)+$/i.test(s)) return s.split('_').filter(Boolean).map(titleWord).join(' ');
  if (/^[a-z]+$/.test(s)) return titleWord(s);
  return s;
}

export function staffInitials(raw: string, twoLetterFallback = false): string {
  const formatted = formatStaffName(raw);
  const parts = formatted.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase();
  if (parts.length === 1) return (twoLetterFallback ? parts[0]!.slice(0, 2) : parts[0]!.slice(0, 1)).toUpperCase();
  return '';
}

const initials = (name: string) => name.trim().split(/\s+/).filter(Boolean).map(n => n[0]).slice(0, 2).join('').toUpperCase();

export function mapMe(me: z.infer<typeof C.MeSchema>): U.Actor {
  if (me.actor.kind !== 'staff') throw problem(403, 'A staff session is required');
  const name = formatStaffName(me.actor.staffId);
  return { id: me.actor.staffId, name, initials: staffInitials(me.actor.staffId, true), session: me };
}

export function mapOperationsRow(r: C.OperationsRow, mode: U.RuntimeMode): U.OperationsRow {
  return {
    caseId: r.caseId, ref: r.caseId, title: r.title, property: r.property?.name ?? '—', propertyId: r.property?.id ?? null,
    guestInitials: r.guest ? initials(r.guest.displayName) : null, priority: r.priority, caseState: r.state,
    aiState: r.aiState, needsHumanReason: r.escalationReason ?? null, nextAction: r.nextAction?.label ?? '—',
    nextActionActor: r.nextAction?.actor ?? null, category: r.category,
    waitingOn: r.waitingOn, dueAt: r.sla.dueAt, slaRisk: r.sla.risk, version: r.version,
    assignee: r.assignee ? { id: r.assignee.staffId, name: formatStaffName(r.assignee.displayName), initials: staffInitials(r.assignee.displayName, true) } : null,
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
  const rawTurn = ws.recentTurns.find(turn => turn.id === t.refs.turnId);
  const turn = rawTurn ? mapTurn(rawTurn, ws.conversations.find(c => c.id === rawTurn.conversationId)?.channel ?? null) : null;
  const kinds: Partial<Record<C.TimelineItem['kind'], U.TimelineKind>> = { state_change: 'state', action: 'tool', message: 'message', approval: 'approval', receipt: 'receipt', note: 'note' };
  const rawActor = t.actor.displayName ?? (t.actor.kind === 'agent' ? 'Station' : t.actor.id ?? t.actor.kind);
  const nonDuplicateDetail = t.detail && turn && (t.detail.trim() === turn.text.trim() || t.detail.trim() === turn.originalText?.trim()) ? null : t.detail;
  const behalf = t.onBehalfOf ? `On behalf of ${formatStaffName(t.onBehalfOf.displayName ?? t.onBehalfOf.id ?? t.onBehalfOf.kind)}` : null;
  return {
    id: t.id, at: t.at, kind: kinds[t.kind] ?? 'note', tone: 'neutral', label: t.title,
    actor: formatStaffName(rawActor),
    detail: [nonDuplicateDetail, behalf].filter(Boolean).join('\n') || null,
    turn,
  };
}

export function mapApprovalCard(a: C.ApprovalCard, ws: C.CaseWorkspace, mode: U.RuntimeMode): U.ApprovalCard {
  const action = ws.actions.find(v => v.action.id === a.action.actionId)?.action;
  return { canTakeOver: a.canTakeOver ?? false, id: a.approvalId, caseId: a.caseId, title: a.action.label, actionId: a.action.actionId, actionInput: a.action.input,
    preview: a.action.preview, requiredApprover: a.requiredApprover.kind === 'staff' ? formatStaffName(a.requiredApprover.staffId) : a.requiredApprover.kind === 'role' ? a.requiredApprover.role : 'team' in a.requiredApprover ? `${a.requiredApprover.kind.replaceAll('_', ' ')}: ${a.requiredApprover.team}` : 'Finance and senior staff', policyReason: a.policy.reason, impact: a.impact?.summary ?? 'Impact not assessed',
    cost: a.cost ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: a.cost.currency }).format(a.cost.amountMinor / 100) : null,
    eta: null, riskIfSkipped: a.consequenceIfIgnored ?? 'Not specified', evidenceIds: a.evidence.map(e => e.evidenceId),
    rationale: a.recommendation.text, alternatives: a.alternatives.map(v => `${v.label}: ${v.preview}`), expiresAt: a.expiresAt,
    runtimeMode: action?.proof?.kind === 'receipt' ? action.proof.receipt.adapterMode === 'simulated' ? 'simulation' : action.proof.receipt.adapterMode : mode, status: a.status === 'pending' ? 'open' : a.status, allowedDecisions: a.allowedDecisions ?? [],
    // Only string fields can be edited by the existing form. Typed tool inputs are never coerced from display money/date fields.
    editableFields: (a.editableFields ?? []).filter(f => (f.kind === 'text' || f.kind === 'select') && typeof a.action.input[f.key] === 'string'),
    lifecycle: action?.state ?? 'unknown', outcome: action?.failure?.message ?? (action?.proof?.kind === 'human_assertion' ? action.proof.assertion.statement : action?.proof?.kind === 'receipt' ? `${action.proof.receipt.adapterMode}: ${action.proof.receipt.status}` : null) };
}

export function mapPlan(plan: C.Plan | null, ws: C.CaseWorkspace): { steps: U.PlanStep[]; summary: string | null } {
  if (!plan) return { steps: [], summary: null };
  const summary = plan.problemUpdate?.summary ?? null;
  const terminal = U.TERMINAL_STATES.includes(ws.case.state);
  const usedActions = new Set<string>();
  const steps: U.PlanStep[] = [];

  for (const [i, e] of plan.evidenceNeeded.entries()) {
    steps.push({
      id: `plan-ev-${i + 1}`,
      label: `Gather evidence: ${e.question}`,
      status: terminal ? 'done' : 'todo',
      at: null,
      note: e.sourceTypes.length ? e.sourceTypes.join(', ') : 'Evidence',
    });
  }

  for (const [i, a] of plan.proposedActions.entries()) {
    const matched = ws.actions.find(v => !usedActions.has(v.action.id) && v.action.toolId === a.toolId);
    if (matched) usedActions.add(matched.action.id);
    const st = matched?.action.state;
    const status: U.PlanStep['status'] =
      st === 'confirmed' ? 'done'
        : st === 'executing' || st === 'authorized' || st === 'awaiting_approval' || st === 'proposed' || st === 'provider_pending' ? 'current'
        : 'todo';
    const citeSuffix = a.evidenceIds.filter(id => !a.rationale.includes(`[${id}]`)).map(id => `[${id}]`).join('');
    steps.push({
      id: matched ? `plan-act-${matched.action.id}` : `plan-act-${i + 1}`,
      label: `${a.toolId}: ${a.rationale}${citeSuffix ? ` ${citeSuffix}` : ''}`,
      status,
      at: st === 'confirmed' ? (matched?.lastReceiptAt ?? matched?.action.updatedAt ?? null) : null,
      note: st ? (st === 'awaiting_approval' ? 'Needs approval' : st.replaceAll('_', ' ')) : a.toolId,
      evidenceIds: a.evidenceIds,
      detail: a.expectedOutcome,
    });
  }

  for (const [i, f] of plan.followups.entries()) {
    steps.push({
      id: `plan-fu-${i + 1}`,
      label: f.description,
      status: terminal ? 'done' : 'todo',
      at: null,
      note: `in ${f.dueInMinutes}m`,
    });
  }

  if (plan.humanReason) {
    steps.push({
      id: 'plan-human',
      label: plan.humanReasonDetail
        ? `Escalate (${plan.humanReason.replaceAll('_', ' ')}): ${plan.humanReasonDetail}`
        : `Escalate: ${plan.humanReason.replaceAll('_', ' ')}`,
      status: ws.case.state === 'needs_human' ? 'current' : 'done',
      at: null,
      note: 'Needs human',
    });
  }

  if (plan.guestReply) {
    steps.push({
      id: 'plan-reply',
      label: `Guest reply (${plan.guestReply.language}): ${plan.guestReply.text}`,
      status: ws.case.state === 'resolved' ? 'done' : 'todo',
      at: null,
      note: 'Draft reply',
    });
  }

  if (steps.length === 0 && summary) {
    steps.push({
      id: 'plan-summary',
      label: summary,
      status: terminal ? 'done' : 'current',
      at: ws.agent.lastRun?.finishedAt ?? null,
      note: plan.problemUpdate?.priority ? `Priority: ${plan.problemUpdate.priority}` : null,
    });
  }

  if (!terminal && !steps.some(s => s.status === 'current')) {
    const firstTodo = steps.find(s => s.status === 'todo');
    if (firstTodo) firstTodo.status = 'current';
  }

  return { steps, summary };
}

export function mapHistoricalResolution(h: C.HistoricalResolutionHit): U.HistoricalResolution {
  return {
    sourceId: h.sourceId,
    resolutionId: h.resolutionId,
    category: h.signature.category,
    objectLabel: h.signature.objectLabel,
    symptom: h.signature.symptom,
    summary: h.summary,
    attemptedActions: h.attemptedActions,
    outcome: h.outcome,
    verified: h.verified,
    occurredAt: h.occurredAt,
    timeToResolveMinutes: h.timeToResolveMinutes,
    cost: h.cost ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: h.cost.currency }).format(h.cost.amountMinor / 100) : null,
    score: h.score,
    relevanceReason: h.relevanceReason,
  };
}

export function mapWorkspace(ws: C.CaseWorkspace, mode: U.RuntimeMode, turns: C.ConversationTurn[] = []): U.CaseWorkspace {
  const c = ws.case;
  const row: U.OperationsRow = ws.operationsRow ? mapOperationsRow(ws.operationsRow, mode) : {
    caseId: c.id, ref: c.id, title: c.title, property: ws.stay?.property?.name ?? '—', propertyId: c.scope.propertyId,
    guestInitials: ws.stay?.guest ? initials((ws.stay.guest.fullName ?? 'Unknown guest')) : null, priority: c.priority, caseState: c.state,
    aiState: ws.agent.mode === 'paused' ? 'paused_by_human' : 'unknown',
    agentMode: ws.agent.mode, category: c.category,
    needsHumanReason: c.escalation?.reason ?? null, nextAction: c.nextEvent?.description ?? '—', waitingOn: c.waitingOn,
    dueAt: c.sla.dueAt, slaRisk: c.sla.risk, version: c.version,
    assignee: c.owner.assigneeStaffId ? { id: c.owner.assigneeStaffId, name: formatStaffName(c.owner.assigneeStaffId), initials: staffInitials(c.owner.assigneeStaffId, true) } : null,
    confidence: ws.plan?.confidence ?? ws.brief?.confidence ?? null, channel: null, updatedAt: c.updatedAt,
    pendingApprovals: ws.approvals.filter(a => a.status === 'pending').length, runtimeMode: mode,
  };
  const evidence = new Map([...ws.evidence.data, ...ws.approvals.flatMap(a => a.evidence)].map(e => [e.evidenceId, mapEvidenceItem(e)]));
  const mappedPlan = mapPlan(ws.plan, ws);
  return {
    row, authoritative: ws,
    brief: ws.brief?.summary ?? mappedPlan.summary ?? 'No case brief available',
    briefAt: ws.brief?.generatedAt ?? null,
    plan: mappedPlan.steps,
    planSummary: mappedPlan.summary,
    approvals: ws.approvals.map(a => mapApprovalCard(a, ws, mode)),
    timeline: ws.timeline.data.map(t => mapTimelineItem(t, ws)),
    evidence: [...evidence.values()],
    context: {
      unit: ws.stay?.unit?.name ?? 'Unknown unit',
      guestName: ws.stay?.guest?.fullName ?? 'Unknown guest',
      reservationRef: ws.stay?.reservation.id ?? c.scope.reservationIds[0] ?? 'Unknown reservation',
      stay: ws.operationsRow?.guest?.stayLabel ?? (ws.stay ? `${ws.stay.reservation.checkIn.date} – ${ws.stay.reservation.checkOut.date}` : 'Stay dates unavailable'),
    },
    allowedCommands: ws.allowedCommands ?? [],
    copilot: turns.map(mapCopilotTurn),
  };
}

export function mapFeedbackRequest(caseId: string, f: U.Feedback) {
  if (!f.target) throw problem(422, 'Select the feedback target');
  return { caseId, target: f.target, ...(f.runId ? { runId: f.runId } : {}), ...(f.originalRecommendation !== undefined ? { originalRecommendation: f.originalRecommendation } : {}), category: ({ wrong_recommendation: 'wrong_action', missing_evidence: 'missing_context', wrong_fact: 'wrong_fact', wrong_tone: 'tone' } as const)[f.kind],
    correction: f.shouldHave.trim(), rationale: f.why.trim() };
}
