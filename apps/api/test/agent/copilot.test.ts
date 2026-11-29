import {
  type AgentStreamEvent,
  AgentStreamEventSchema,
  ConversationTurnSchema,
} from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import {
  AgentError,
  createIntelligenceService,
  createRecordingActionPort,
  sequentialIds,
} from '../../src/agent/index.js';
import { scenario, staffCtx, voiceCtx, worldOf } from './fixtures.js';
import { dataOf, fakeGateway, noLlm } from './plans.js';

const s01 = scenario('S01');
const conversationId = 'cnv_copilot00001' as const;

const framesOf = async (it: AsyncIterable<AgentStreamEvent>) => {
  const out: AgentStreamEvent[] = [];
  for await (const f of it) out.push(f);
  return out;
};

const ask = async (gateway = noLlm(), text = 'Why is this case urgent and what did we try?') => {
  const actions = createRecordingActionPort();
  const service = createIntelligenceService({
    ...worldOf([s01]),
    gateway,
    actions,
    ids: sequentialIds(),
  });
  const accepted = await service.postCopilotMessage(staffCtx(), s01.caseId, {
    conversationId,
    clientMessageId: 'trn_staffmsg0001',
    text,
  });
  const frames = framesOf(service.streamRun(staffCtx(), accepted.runId));
  const result = await accepted.done;
  return { accepted, result, frames: await frames, actions };
};

describe('case copilot (S-008): same assembler, planner guard and tools', () => {
  it('streams a cited answer, flags unsupported claims and records proposals (never executes)', async () => {
    const ev = s01.evidence[0];
    if (!ev) throw new Error('fixture has no evidence');
    const { gateway, primary } = fakeGateway(() => ({
      answer:
        'The heating has failed with F.28 and a two-year-old is in the flat [1]. A reset was tried.',
      claims: [
        { text: 'The boiler shows F.28', citations: [ev.evidenceId] },
        { text: 'The technician confirmed a broken electrode', citations: ['evd_madeup000000001'] },
      ],
      proposedActions: [
        {
          toolId: 'vendor.book_technician',
          input: { caseId: s01.caseId, slot: 'today 16:00' },
          rationale: 'Earliest technician slot',
          evidenceIds: [ev.evidenceId],
          expectedOutcome: 'Technician booked (after approval)',
        },
      ],
      evidenceNeeded: [],
    }));
    const { accepted, result, frames, actions } = await ask(gateway);
    expect(accepted.cursor).toBe(`${accepted.runId}:000001`);
    expect(result.run).toMatchObject({
      status: 'completed',
      purpose: 'answer_question',
      degraded: false,
      conversationId,
      promptTemplateId: 'copilot@1',
      trigger: { kind: 'copilot_message', ref: 'trn_staffmsg0001' },
    });
    expect(dataOf(primary.calls[0]?.prompt ?? '').staffQuestion).toMatch(/Why is this case urgent/);
    for (const f of frames) expect(AgentStreamEventSchema.safeParse(f).success).toBe(true);
    const deltas = frames.filter((f) => f.type === 'copilot.delta');
    const message = frames.find((f) => f.type === 'copilot.message');
    if (message?.type !== 'copilot.message') throw new Error('no copilot.message');
    expect(deltas.map((d) => (d.type === 'copilot.delta' ? d.data.delta : '')).join('')).toBe(
      message.data.turn.text.original,
    );
    expect(ConversationTurnSchema.safeParse(message.data.turn).success).toBe(true);
    expect(message.data.turn.speaker).toBe('assistant');
    expect(message.data.citations).toEqual([
      { evidenceId: ev.evidenceId, sourceId: ev.sourceId, title: ev.title },
    ]);
    expect(message.data.unsupportedClaims).toEqual(['The technician confirmed a broken electrode']);
    expect(message.data.proposedActionIds).toEqual(['act_0000000001']);
    expect(actions.proposals.map((p) => p.intent.toolId)).toEqual(['vendor.book_technician']);
    expect(frames.some((f) => f.type === 'action.proposed')).toBe(true);
  });

  it('degrades to a cited rules summary without a model', async () => {
    const { result, frames } = await ask();
    expect(result.run).toMatchObject({ degraded: true, plannerId: 'rules@1' });
    const message = frames.find((f) => f.type === 'copilot.message');
    if (message?.type !== 'copilot.message') throw new Error('no copilot.message');
    expect(message.data.turn.text.original).toMatch(/rules-based case summary/);
    expect(message.data.citations.length).toBeGreaterThan(0);
  });

  it('is staff-only', async () => {
    const service = createIntelligenceService({ ...worldOf([s01]), gateway: noLlm() });
    await expect(
      service.postCopilotMessage(voiceCtx(), s01.caseId, {
        conversationId,
        clientMessageId: 'trn_staffmsg0002',
        text: 'hi',
      }),
    ).rejects.toBeInstanceOf(AgentError);
  });
});
