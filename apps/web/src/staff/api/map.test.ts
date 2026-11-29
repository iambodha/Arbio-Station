import { describe, expect, it } from 'vitest';
import { AiStateSchema, PlanSchema, PrioritySchema } from '@arbio-station/contracts';
import { mapApprovalCard, mapEvidenceItem, mapFeedbackRequest, mapMe, mapOperationsRow, mapSourceRecord, mapTimelineItem, mapTurn, mapWorkspace } from './map';
import { action, approval, at, caseId, evidence, me, row, source, turn, workspace } from './fixtures.test-support';

describe('contract to staff mappings', () => {
  it('preserves every canonical state and priority and unknown confidence/channel', () => {
    for (const aiState of AiStateSchema.options) for (const priority of PrioritySchema.options) {
      const mapped = mapOperationsRow({ ...row, aiState, priority }, 'sandbox');
      expect(mapped).toMatchObject({ caseId, ref: caseId, aiState, priority, confidence: null, channel: null, runtimeMode: 'sandbox' });
      expect(mapped.guestInitials).toBeNull();
    }
  });
  it('retains the authenticated tenant, permissions and runtime, and formats dot-separated staffIds', () => {
    expect(mapMe(me).session).toEqual(me);
    expect(mapMe(me).initials).toBe('ST');
    const lena = mapMe({
      ...me,
      actor: { kind: 'staff', staffId: 'lena.hartmann', team: 'guest_comms', roles: ['lead'], sessionId: 'sess', mfaVerified: true },
    });
    expect(lena.id).toBe('lena.hartmann');
    expect(lena.name).toBe('Lena Hartmann');
    expect(lena.initials).toBe('LH');
  });
  it('keeps evidence identity and unknown time/score, and rejects secrets', () => {
    expect(mapEvidenceItem(evidence)).toMatchObject({ id: evidence.evidenceId, sourceId: evidence.sourceId, type: 'telemetry', recordedAt: null, score: null });
    expect(() => mapEvidenceItem({ ...evidence, visibility: 'secret' })).toThrow(expect.objectContaining({ status: 502 }));
    expect(() => mapSourceRecord({ ...source, source: { ...source.source, visibility: 'secret' } })).toThrow(expect.objectContaining({ status: 502 }));
  });
  it('preserves restricted source provenance and renders structured content as plain text', () => {
    expect(mapSourceRecord(source)).toMatchObject({ visibility: 'restricted', recordedAt: null, body: 'Temperature: 15C', provenance: source.provenance, redactions: source.redactions });
  });
  it('does not grant actions or invent an ordered plan when optional projections are absent', () => {
    const mapped = mapWorkspace({ ...workspace, operationsRow: undefined, allowedCommands: undefined, approvals: [{ ...approval, allowedDecisions: undefined, editableFields: undefined }] }, 'live');
    expect(mapped).toMatchObject({ briefAt: null, plan: [], allowedCommands: [], context: { guestName: 'Unknown guest' } });
    expect(mapped.approvals[0]?.allowedDecisions).toEqual([]);
    expect(mapped.row.aiState).toBe('unknown');
  });
  it('hydrates ws.plan steps, summary, citations and action status into the UI plan model', () => {
    const plan = PlanSchema.parse({
      problemUpdate: { problemId: null, summary: 'Boiler fault F.28 needs technician visit', factsChanged: ['temp=15C'], priority: 'high' },
      evidenceNeeded: [{ question: 'Is backup heater on site?', sourceTypes: ['knowledge_article'] }],
      proposedActions: [
        {
          toolId: action.toolId,
          input: action.input,
          rationale: 'Notify guest about technician window',
          evidenceIds: [evidence.evidenceId],
          expectedOutcome: 'Guest informed with ETA',
        },
      ],
      followups: [{ kind: 'check_status', dueInMinutes: 45, description: 'Confirm heating restored' }],
      confidence: 0.84,
      humanReason: null,
      humanReasonDetail: null,
      guestReply: { text: 'We are sending a technician.', language: 'en' },
    });
    const mapped = mapWorkspace({ ...workspace, plan }, 'sandbox');
    expect(mapped.planSummary).toBe('Boiler fault F.28 needs technician visit');
    expect(mapped.plan.length).toBe(4);
    expect(mapped.plan[0]).toMatchObject({ label: 'Gather evidence: Is backup heater on site?', status: 'todo' });
    expect(mapped.plan[1]).toMatchObject({
      status: 'current',
      note: 'authorized',
      evidenceIds: [evidence.evidenceId],
      detail: 'Guest informed with ETA',
    });
    expect(mapped.plan[1]?.label).toContain(`[${evidence.evidenceId}]`);
    expect(mapped.plan[2]).toMatchObject({ label: 'Confirm heating restored', note: 'in 45m' });
    expect(mapped.plan[3]?.label).toContain('We are sending a technician.');
  });
  it('formats timeline actor names and suppresses duplicate turn detail', () => {
    const turnItem = mapTimelineItem({
      id: `${turn.id}.1`,
      at,
      kind: 'message',
      actor: { kind: 'staff', id: 'lena.hartmann', displayName: null },
      onBehalfOf: null,
      title: 'Staff (web chat)',
      detail: turn.text.original,
      refs: { eventType: null, turnId: turn.id, actionId: null, approvalId: null, runId: null, evidenceIds: [] },
    }, workspace);
    expect(turnItem.actor).toBe('Lena Hartmann');
    expect(turnItem.detail).toBeNull();
    expect(turnItem.turn?.text).toBe('Cold');
  });
  it('separates action authorization from confirmed execution and retains distinct approval states', () => {
    const mapped = mapApprovalCard({ ...approval, status: 'modified' }, workspace, 'sandbox');
    expect(mapped).toMatchObject({ status: 'modified', lifecycle: 'authorized', outcome: null, evidenceIds: [evidence.evidenceId] });
  });
  it('keeps translated and original turns separate', () => {
    expect(mapTurn(turn)).toMatchObject({ text: 'Cold', originalText: 'Kalt', language: 'de', speaker: 'station' });
  });
  it('maps feedback to an explicit case brief target and canonical category', () => {
    expect(mapFeedbackRequest(caseId, { kind: 'wrong_recommendation', shouldHave: ' Inspect ', why: ' New evidence ', targetId: caseId, target: { kind: 'case_brief', id: caseId } })).toEqual({ caseId, target: { kind: 'case_brief', id: caseId }, category: 'wrong_action', correction: 'Inspect', rationale: 'New evidence' });
  });
});
