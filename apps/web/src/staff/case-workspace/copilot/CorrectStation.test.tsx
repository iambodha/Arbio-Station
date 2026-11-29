// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanSchema } from '@arbio-station/contracts';
import { CorrectStation } from './CorrectStation';
import { correctionTargets } from './correctionTargets';
import { mapWorkspace } from '../../api/map';
import { createApiClient } from '../../api/client';
import * as F from '../../api/fixtures.test-support';

const bridge = vi.hoisted(() => ({ client: null as any }));
vi.mock('../../client', () => ({ getClient: () => bridge.client, isProblem: (e: any) => typeof e?.status === 'number' }));
const fetcher = vi.fn();
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  fetcher.mockReset().mockImplementation(async (_url, init) => {
    const body = JSON.parse(init.body);
    return F.json({ id: 'fbk_00000001', tenantId: F.me.tenant.id, runId: null, originalRecommendation: null, ...body, createdBy: F.actor, createdAt: F.at, laterOutcome: null }, 201);
  });
  bridge.client = createApiClient({ fetch: fetcher });
});
afterEach(cleanup);
const ws = () => {
  const contract = { ...F.workspace, brief: { summary: 'Brief text', generatedAt: F.at, runId: F.runId, confidence: null }, planRunId: F.runId,
    approvals: [{ ...F.approval, recommendation: { ...F.approval.recommendation, runId: F.runId } }],
    plan: PlanSchema.parse({ problemUpdate: null, evidenceNeeded: [], proposedActions: [], followups: [{ kind: 'check_status', dueInMinutes: 10, description: 'Check heating' }], confidence: 0.5, humanReason: null, humanReasonDetail: null, guestReply: null }) };
  const mapped = mapWorkspace(contract, 'sandbox', [F.turn]);
  mapped.copilot[0] = { ...mapped.copilot[0]!, runId: F.runId, draft: 'Guest draft' };
  return mapped;
};
describe('employee correction targets', () => {
  it.each([
    ['Recommendation:', 'approval', F.approvalId, 'Explain next steps', F.runId],
    ['Evidence:', 'evidence_link', F.evidence.evidenceId, 'Cold', undefined],
    ['Fact / response:', 'message', F.turn.id, 'Cold', F.runId],
    ['Plan step:', 'run', F.runId, 'Check heating', F.runId],
    ['Draft reply:', 'message', F.turn.id, 'Guest draft', F.runId],
    ['Case brief', 'case_brief', F.caseId, 'Brief text', F.runId],
  ])('sends the selected %s with its actual contract identity', async (label, kind, id, originalRecommendation, runId) => {
    const targets = correctionTargets(ws());
    render(<CorrectStation caseId={F.caseId} targets={targets} open onClose={() => {}} />);
    const option = targets.find(t => t.label.startsWith(label))!;
    fireEvent.change(screen.getByLabelText('What are you correcting?'), { target: { value: `${option.label}:${option.target.kind}:${option.target.id}` } });
    fireEvent.change(screen.getByLabelText('What should Station have done?'), { target: { value: 'Use verified context' } });
    fireEvent.change(screen.getByLabelText(/Why/), { target: { value: 'The evidence disagrees' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Thanks, recorded'));
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ caseId: F.caseId, target: { kind, id }, category: 'wrong_action', originalRecommendation, ...(runId ? { runId } : {}), correction: 'Use verified context', rationale: 'The evidence disagrees' });
  });
  it('requires an explicit selection and omits plan steps without producing-run provenance', () => {
    const w = ws(); delete w.authoritative!.planRunId;
    expect(correctionTargets(w).some(t => t.label.startsWith('Plan step:'))).toBe(false);
    render(<CorrectStation caseId={F.caseId} targets={correctionTargets(w)} open onClose={() => {}} />);
    expect((screen.getByRole('button', { name: 'Send correction' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
