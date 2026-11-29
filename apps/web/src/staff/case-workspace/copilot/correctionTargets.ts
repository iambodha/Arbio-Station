import type { CaseWorkspace, CorrectionTarget } from '../../types';

/** Targets come from the displayed record, never a substitute current run or case id. */
export function correctionTargets(ws: CaseWorkspace): CorrectionTarget[] {
  const targets: CorrectionTarget[] = [];
  for (const a of ws.authoritative?.approvals ?? []) targets.push({ label: `Recommendation: ${a.action.label}`, target: { kind: 'approval', id: a.approvalId }, runId: a.recommendation.runId ?? undefined, originalRecommendation: a.recommendation.text });
  for (const e of ws.evidence) targets.push({ label: `Evidence: ${e.title}`, target: { kind: 'evidence_link', id: e.id }, originalRecommendation: e.excerpt });
  for (const m of ws.copilot.filter(m => m.role === 'station')) {
    const target = m.feedbackTarget ?? { kind: 'message' as const, id: m.id };
    targets.push({ label: `Fact / response: ${m.text.slice(0, 80)}`, target, runId: m.runId, originalRecommendation: m.text });
    if (m.draft) targets.push({ label: `Draft reply: ${m.draft.slice(0, 80)}`, target, runId: m.runId, originalRecommendation: m.draft });
  }
  const plan = ws.authoritative?.plan;
  const runId = ws.authoritative?.planRunId;
  // Plans/steps have no contract id. Only the explicitly identified producing run is valid.
  if (plan && runId) {
    for (const a of plan.proposedActions) targets.push({ label: `Plan step: ${a.rationale}`, target: { kind: 'run', id: runId }, runId, originalRecommendation: a.rationale });
    for (const f of plan.followups) targets.push({ label: `Plan step: ${f.description}`, target: { kind: 'run', id: runId }, runId, originalRecommendation: f.description });
  }
  if (!ws.authoritative || ws.authoritative.brief) targets.push({ label: 'Case brief', target: { kind: 'case_brief', id: ws.row.caseId }, runId: ws.authoritative?.brief?.runId ?? undefined, originalRecommendation: ws.brief });
  return targets;
}
