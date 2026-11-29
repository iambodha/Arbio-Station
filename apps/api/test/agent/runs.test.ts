import {
  AgentRunSchema,
  type AgentStreamEvent,
  AgentStreamEventSchema,
  DomainEventSchema,
} from '@arbio-station/contracts';
import { describe, expect, it } from 'vitest';
import {
  AgentError,
  createInMemoryEventSink,
  createIntelligenceService,
  createRecordingActionPort,
  sequentialIds,
} from '../../src/agent/index.js';
import { fakeHang } from '../../src/llm/index.js';
import { OTHER_TENANT, scenario, staffCtx, voiceCtx, worldOf } from './fixtures.js';
import { fakeGateway, noLlm, planJson } from './plans.js';

const s09 = scenario('S09');
const turn = {
  turnId: 'trn_run00000001',
  text: 'Still nothing, the internet is down.',
  language: 'en',
};

const collect = async (it: AsyncIterable<AgentStreamEvent>) => {
  const out: AgentStreamEvent[] = [];
  for await (const f of it) out.push(f);
  return out;
};

const setup = (gateway = noLlm()) => {
  const events = createInMemoryEventSink();
  const actions = createRecordingActionPort();
  const service = createIntelligenceService({
    ...worldOf([s09]),
    gateway,
    events,
    actions,
    ids: sequentialIds(),
  });
  return { service, events, actions };
};

const start = (service: ReturnType<typeof setup>['service'], extra = {}) =>
  service.startRun(voiceCtx(), {
    subject: { caseId: s09.caseId },
    purpose: 'plan',
    trigger: { kind: 'turn_accepted', ref: turn.turnId, turn },
    ...extra,
  });

describe('agent runs: trace, events and stream (O-002)', () => {
  it('records a contract-typed run with model, prompt, context, tokens, latency and outcome', async () => {
    const ev = s09.evidence[0]?.evidenceId as string;
    const { gateway } = fakeGateway((req) =>
      req.schemaName === 'Plan'
        ? planJson({
            proposedActions: [
              {
                toolId: 'maintenance.create_work_order',
                input: { caseId: s09.caseId, priority: 'high' },
                rationale: 'Router down',
                evidenceIds: [ev],
                expectedOutcome: 'Work order',
              },
            ],
          })
        : {
            problems: [],
            intents: [{ kind: 'report_still_broken', problemRef: null, text: 'Still nothing' }],
            language: 'en',
            urgency: 'normal',
          },
    );
    const { service, events, actions } = setup(gateway);
    const handle = await start(service);
    expect(handle.started.status).toBe('running');
    const { run, steps } = await handle.done;
    expect(AgentRunSchema.safeParse(run).success).toBe(true);
    expect(run).toMatchObject({
      status: 'completed',
      plannerId: 'llm:fake/fake-model',
      degraded: false,
      promptTemplateId: 'plan@1',
      model: { provider: 'fake', model: 'fake-model', version: 'fake-1' },
      requestedBy: { kind: 'service', id: 'voice' },
      trigger: { kind: 'turn_accepted', ref: turn.turnId },
    });
    expect(run.contextSnapshotId).toMatch(/^ctx_/);
    expect(run.usage.modelCalls).toBe(2);
    expect(run.usage.inputTokens).toBeGreaterThan(0);
    expect(run.usage.toolCalls).toBeGreaterThan(0);
    expect(run.outcome.proposedActionIds).toEqual(['act_0000000001']);
    expect(actions.proposals[0]?.intent.toolId).toBe('maintenance.create_work_order');
    const kinds = steps.map((s) => s.kind);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'retrieval',
        'context_assembled',
        'model_call',
        'message',
        'tool_proposed',
      ]),
    );
    const modelStep = steps.find((s) => s.kind === 'model_call' && s.summary.startsWith('plan'));
    expect(modelStep?.detail).toMatchObject({
      promptTemplateId: 'plan@1',
      model: 'fake-model',
      ok: true,
    });
    expect(modelStep?.durationMs).not.toBeNull();
    expect(
      steps.find((s) => s.kind === 'context_assembled')?.refs.evidenceIds.length,
    ).toBeGreaterThan(0);
    expect(events.events.map((e) => e.type)).toEqual(['run.started', 'run.completed']);
    for (const e of events.events) expect(DomainEventSchema.safeParse(e).success).toBe(true);

    const view = await service.getRun(staffCtx(), run.id);
    expect(view.steps).toHaveLength(steps.length);
    expect(view.evidence.length).toBeGreaterThan(0);
  });

  it('streams AgentStreamEvents in order and resumes after a cursor', async () => {
    const { service } = setup();
    const handle = await start(service);
    const live = collect(service.streamRun(staffCtx(), handle.runId));
    await handle.done;
    const frames = await live;
    for (const f of frames) expect(AgentStreamEventSchema.safeParse(f).success).toBe(true);
    expect(frames[0]?.type).toBe('run.started');
    expect(frames.at(-1)?.type).toBe('run.completed');
    expect(frames.filter((f) => f.type === 'action.proposed')).toHaveLength(1);
    const ids = frames.map((f) => f.id);
    expect([...ids].sort()).toEqual(ids);
    const resumed = await collect(service.streamRun(staffCtx(), handle.runId, ids[2]));
    expect(resumed.map((f) => f.id)).toEqual(ids.slice(3));
  });

  it('marks a run degraded (rules@1) when no model is configured, visibly', async () => {
    const { service } = setup();
    const { run, steps } = await (await start(service)).done;
    expect(run).toMatchObject({ status: 'completed', degraded: true, plannerId: 'rules@1' });
    expect(run.degradedReason).toMatch(/llm_unavailable/);
    expect(steps.some((s) => s.kind === 'error' && /degraded/.test(s.summary))).toBe(true);
  });

  it('stops on the tool-lookup budget and hands off with budget_exhausted', async () => {
    const { service, actions } = setup();
    const { run, steps } = await (await start(service, { budget: { maxToolCalls: 1 } })).done;
    expect(run.status).toBe('completed');
    expect(run.outcome.plan?.humanReason).toBe('budget_exhausted');
    expect(run.outcome.proposedActionIds).toEqual([]);
    expect(actions.proposals).toEqual([]);
    expect(steps.some((s) => s.kind === 'budget')).toBe(true);
  });

  it('can be cancelled while waiting on the model', async () => {
    const { gateway } = fakeGateway(() => fakeHang());
    const { service } = setup(gateway);
    const handle = await start(service);
    await new Promise((r) => setTimeout(r, 20));
    await service.cancelRun(staffCtx(), handle.runId);
    const { run } = await handle.done;
    expect(run.status).toBe('cancelled');
    await expect(service.cancelRun(staffCtx(), handle.runId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('enforces scopes and tenant isolation', async () => {
    const { service } = setup();
    await expect(
      service.startRun(voiceCtx({ scopes: ['cases:read'] }), {
        subject: { caseId: s09.caseId },
        purpose: 'plan',
        trigger: { kind: 'manual', ref: null },
      }),
    ).rejects.toBeInstanceOf(AgentError);
    const handle = await start(service);
    await handle.done;
    await expect(
      service.getRun(staffCtx({ tenantId: OTHER_TENANT }), handle.runId),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await service.listRuns(staffCtx({ tenantId: OTHER_TENANT }))).toEqual([]);
    expect(await service.listRuns(staffCtx(), { caseId: s09.caseId })).toHaveLength(1);
  });
});
