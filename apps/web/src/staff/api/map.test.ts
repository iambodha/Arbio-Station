import { describe, expect, it } from 'vitest';
import { AiStateSchema, PrioritySchema } from '@arbio-station/contracts';
import { mapApprovalCard, mapEvidenceItem, mapFeedbackRequest, mapMe, mapOperationsRow, mapSourceRecord, mapTurn, mapWorkspace } from './map';
import { approval, caseId, evidence, me, row, source, turn, workspace } from './fixtures.test-support';

describe('contract to staff mappings', () => {
  it('preserves every canonical state and priority and unknown confidence/channel', () => {
    for (const aiState of AiStateSchema.options) for (const priority of PrioritySchema.options) {
      const mapped = mapOperationsRow({ ...row, aiState, priority }, 'sandbox');
      expect(mapped).toMatchObject({ caseId, ref: caseId, aiState, priority, confidence: null, channel: null, runtimeMode: 'sandbox' });
      expect(mapped.guestInitials).toBeNull();
    }
  });
  it('retains the authenticated tenant, permissions and runtime', () => {
    expect(mapMe(me).session).toEqual(me);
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
