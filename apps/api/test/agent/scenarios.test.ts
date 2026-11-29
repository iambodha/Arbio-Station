import { AgentRunSchema, PlanSchema, TOOL_CATALOGUE } from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import { createIntelligenceService, sequentialIds } from '../../src/agent/index.js';
import { scenario, situations, staffCtx, voiceCtx, worldOf } from './fixtures.js';
import { fakeGateway, noLlm, planJson } from './plans.js';

const TIERS = new Map(TOOL_CATALOGUE.map((t) => [t.toolId, t.defaultTier]));
const fixtures = situations.map((s) => scenario(s.id));

const runScenario = async (id: string, gateway = noLlm()) => {
  const f = fixtures.find((x) => x.situation.id === id);
  if (!f) throw new Error(id);
  const service = createIntelligenceService({
    ...worldOf(fixtures),
    gateway,
    ids: sequentialIds(),
  });
  const handle = await service.startRun(voiceCtx(), {
    subject: { caseId: f.caseId },
    purpose: 'plan',
    trigger: {
      kind: 'turn_accepted',
      ref: null,
      turn: { turnId: 'trn_scenario0001', text: f.firstGuestMessage, language: null },
    },
  });
  return { f, result: await handle.done };
};

describe('the 14 scenarios: first guest message → sane plan', () => {
  it.each(situations.map((s) => s.id))('%s (rules@1, degraded)', async (id) => {
    const { f, result } = await runScenario(id);
    const { run, plan } = result;
    expect(AgentRunSchema.safeParse(run).success).toBe(true);
    expect(run).toMatchObject({ status: 'completed', degraded: true, plannerId: 'rules@1' });
    const p = plan?.plan;
    if (!p) throw new Error('no plan');
    expect(PlanSchema.safeParse(p).success).toBe(true);
    for (const a of p.proposedActions) {
      expect(TIERS.has(a.toolId)).toBe(true);
      expect(TIERS.get(a.toolId)).not.toBe('forbidden');
    }
    expect(p.guestReply?.text.length ?? 0).toBeGreaterThan(10);
    expect(JSON.stringify(p)).not.toMatch(/\b\d{4,8}#?\b(?!-)/);
    // golden summary: what Station understood and proposes
    expect({
      message: f.firstGuestMessage,
      problems: result.interpretation?.problems.map(
        (x) => `${x.object.label}:${x.status}:${x.symptom}`,
      ),
      intents: result.interpretation?.intents.map((i) => i.kind),
      urgency: result.interpretation?.urgency,
      tools: p.proposedActions.map((a) => a.toolId),
      humanReason: p.humanReason,
      followups: p.followups.map((x) => x.kind),
      replyLanguage: p.guestReply?.language,
    }).toMatchSnapshot();
  });

  it('domain expectations hold for the high-stakes scenarios', async () => {
    const tools = async (id: string) => (await runScenario(id)).result.plan?.plan;
    expect((await tools('S01'))?.proposedActions.map((a) => a.toolId)).toContain(
      'maintenance.create_work_order',
    );
    expect((await tools('S11'))?.proposedActions.map((a) => a.toolId)).toContain(
      'maintenance.create_work_order',
    );
    expect((await tools('S06'))?.proposedActions.map((a) => a.toolId)).toContain(
      'pms.get_reservation',
    );
    expect((await tools('S06'))?.humanReason).not.toBeNull();
    expect((await tools('S13'))?.humanReason).not.toBeNull();
    const s14 = await tools('S14');
    expect(s14?.guestReply?.language).toBe('it');
  });

  it('with a model available every scenario plans on the LLM (not degraded)', async () => {
    for (const f of fixtures) {
      const { gateway } = fakeGateway((req) => {
        const ev = /"evidenceId":"(evd_[0-9a-z]+)"/.exec(req.prompt)?.[1];
        return planJson({
          problemUpdate: {
            problemId: f.problemId,
            summary: 'Guest update',
            factsChanged: [],
            priority: 'medium',
          },
          proposedActions: ev
            ? [
                {
                  toolId: 'comms.send_guest_message',
                  input: { caseId: f.caseId },
                  rationale: 'Acknowledge',
                  evidenceIds: [ev],
                  expectedOutcome: 'Guest acknowledged',
                },
              ]
            : [],
          claims: ev ? [{ text: 'Guest wrote', citations: [ev] }] : [],
        });
      });
      const { result } = await runScenario(f.situation.id, gateway);
      expect(result.run.degraded).toBe(false);
      expect(result.run.plannerId).toBe('llm:fake/fake-model');
      expect(result.plan?.plan.proposedActions.length).toBe(1);
    }
  });

  it('voice and staff get the same context snapshot for the same case and role', async () => {
    const f = fixtures[0];
    if (!f) throw new Error('no fixture');
    const service = createIntelligenceService({ ...worldOf(fixtures), gateway: noLlm() });
    const a = await service.assembleContext(voiceCtx(), {
      caseId: f.caseId,
      role: 'agent',
      purpose: 'plan',
    });
    const b = await service.assembleContext(staffCtx(), {
      caseId: f.caseId,
      role: 'agent',
      purpose: 'plan',
    });
    expect(a.id).toBe(b.id);
  });
});
