import {
  AgentRunAcceptedSchema,
  AgentRunSummaryPageSchema,
  AgentRunViewSchema,
  AgentStreamEventSchema,
  ConversationTurnPageSchema,
  CopilotMessageAcceptedSchema,
} from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Frame, readFrames, routeTestApp } from './support.js';

type Setup = Awaited<ReturnType<typeof routeTestApp>>;

const ORIGIN = 'http://localhost:5173';
const ended = (frames: readonly Frame[]) =>
  frames.some((f) => f.event === 'run.completed' || f.event === 'run.failed');

/**
 * /v1 agent routes over HTTP: runs of the one planner (202 + SSE trace) and the case copilot.
 * No LLM is configured (NODE_ENV=test → "no LLM" gateway): the rules planner answers, degraded.
 */
describe('/v1 agent routes', () => {
  let s: Setup;
  let caseId: string;
  beforeAll(async () => {
    s = await routeTestApp();
    caseId = (await s.seed(201)).id;
  });
  afterAll(() => s.t.close());

  const expectProblem = async (
    res: Response,
    status: number,
    type: string,
    operationId: string,
  ) => {
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({ type, status, operationId });
  };
  const stream = (path: string, cookie: string, signal: AbortSignal) =>
    s.t.request(path, { headers: { origin: ORIGIN, cookie }, signal });

  it('startAgentRun → 202, then the run trace streams to run.completed; get/list the run', async () => {
    const res = await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.member, {
      purpose: 'investigate',
      instruction: 'Find out why the dishwasher fails',
    });
    expect(res.status).toBe(202);
    const accepted = AgentRunAcceptedSchema.parse(await res.json());
    const { runId } = accepted.run;
    expect(accepted.cursor).toBe(`${runId}:000001`);

    const abort = new AbortController();
    const events = await stream(`/v1/agent-runs/${runId}/events`, s.member, abort.signal);
    expect(events.status).toBe(200);
    const frames = await readFrames(events, ended);
    abort.abort();
    expect(frames[0]?.event).toBe('run.started');
    expect(frames.at(-1)?.event).toBe('run.completed');
    for (const f of frames) AgentStreamEventSchema.parse(f.data);
    expect(frames.map((f) => f.id)).toEqual(frames.map((f) => f.data.id));

    const view = AgentRunViewSchema.parse(
      await (await s.call('GET', `/v1/agent-runs/${runId}`, s.member)).json(),
    );
    expect(view.run).toMatchObject({ id: runId, status: 'completed', caseId, degraded: true });
    const list = AgentRunSummaryPageSchema.parse(
      await (await s.call('GET', `/v1/agent-runs?caseId=${caseId}`, s.member)).json(),
    );
    expect(list.data.map((r) => r.runId)).toContain(runId);
    // The workspace shows the last run.
    const workspace = (await (await s.call('GET', `/v1/cases/${caseId}`, s.member)).json()) as {
      agent: { lastRun: { runId: string } | null };
    };
    expect(workspace.agent.lastRun?.runId).toBe(runId);
    // Already finished: nothing to cancel.
    await expectProblem(
      await s.call('POST', `/v1/agent-runs/${runId}/cancel`, s.member, {}),
      409,
      'invalid_transition',
      'cancelAgentRun',
    );
  });

  it('agent runs: validation, unknown case/run, other team', async () => {
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.member, { purpose: 'bogus' }),
      400,
      'validation_failed',
      'startAgentRun',
    );
    await expectProblem(
      await s.call('POST', '/v1/cases/cas_99999999/agent-runs', s.member, { purpose: 'plan' }),
      404,
      'not_found',
      'startAgentRun',
    );
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.outsider, { purpose: 'plan' }),
      403,
      'forbidden',
      'startAgentRun',
    );
    await expectProblem(
      await s.call('GET', '/v1/agent-runs/run_99999999', s.member),
      404,
      'not_found',
      'getAgentRun',
    );
    await expectProblem(
      await s.call('GET', '/v1/agent-runs/run_99999999/events', s.member),
      404,
      'not_found',
      'streamAgentRunEvents',
    );
    await expectProblem(
      await s.call('GET', '/v1/agent-runs?status=nope', s.member),
      400,
      'validation_failed',
      'listAgentRuns',
    );
    await expectProblem(
      await s.call('POST', '/v1/agent-runs/run_99999999/cancel', s.member, { extra: 1 }),
      400,
      'validation_failed',
      'cancelAgentRun',
    );
  });

  it("another team's staff cannot list, read, stream or cancel a case's runs (404, nothing leaks)", async () => {
    const res = await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.member, {
      purpose: 'investigate',
      instruction: 'Secret instruction for the case team only',
    });
    expect(res.status).toBe(202);
    const { runId } = AgentRunAcceptedSchema.parse(await res.json()).run;
    // The case itself is refused to the outsider (case read rule)…
    expect((await s.call('GET', `/v1/cases/${caseId}`, s.outsider)).status).toBe(403);
    // …and so is every run on it: absent from lists, 404 on get / stream / cancel.
    for (const path of ['/v1/agent-runs', `/v1/agent-runs?caseId=${caseId}`]) {
      const page = AgentRunSummaryPageSchema.parse(
        await (await s.call('GET', path, s.outsider)).json(),
      );
      expect(page.data.map((r) => r.runId)).not.toContain(runId);
    }
    const got = await s.call('GET', `/v1/agent-runs/${runId}`, s.outsider);
    expect(got.status).toBe(404);
    expect(await got.text()).not.toContain('Secret instruction');
    await expectProblem(
      await s.call('GET', `/v1/agent-runs/${runId}/events`, s.outsider),
      404,
      'not_found',
      'streamAgentRunEvents',
    );
    await expectProblem(
      await s.call('POST', `/v1/agent-runs/${runId}/cancel`, s.outsider, {}),
      404,
      'not_found',
      'cancelAgentRun',
    );
    // The case team still sees it.
    expect((await s.call('GET', `/v1/agent-runs/${runId}`, s.member)).status).toBe(200);
    const list = AgentRunSummaryPageSchema.parse(
      await (await s.call('GET', '/v1/agent-runs', s.lead)).json(),
    );
    expect(list.data.map((r) => r.runId)).toContain(runId);
  });

  it("staff of another tenant (same team, senior) see none of this tenant's runs (404)", async () => {
    const res = await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.member, {
      purpose: 'plan',
    });
    const { runId } = AgentRunAcceptedSchema.parse(await res.json()).run;
    const page = AgentRunSummaryPageSchema.parse(
      await (await s.call('GET', '/v1/agent-runs', s.foreigner)).json(),
    );
    expect(page.data.map((r) => r.runId)).not.toContain(runId);
    await expectProblem(
      await s.call('GET', `/v1/agent-runs/${runId}`, s.foreigner),
      404,
      'not_found',
      'getAgentRun',
    );
    await expectProblem(
      await s.call('GET', `/v1/agent-runs/${runId}/events`, s.foreigner),
      404,
      'not_found',
      'streamAgentRunEvents',
    );
    await expectProblem(
      await s.call('POST', `/v1/agent-runs/${runId}/cancel`, s.foreigner, {}),
      404,
      'not_found',
      'cancelAgentRun',
    );
    // The case does not exist in their tenant: no run, no copilot turn on it.
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/agent-runs`, s.foreigner, { purpose: 'plan' }),
      404,
      'not_found',
      'startAgentRun',
    );
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.foreigner, {
        clientMessageId: 'trn_00000077',
        text: 'Hi',
      }),
      404,
      'not_found',
      'postCopilotMessage',
    );
  });

  it('postCopilotMessage → 202; copilot frames stream; the transcript lists both turns; replay is idempotent', async () => {
    const abort = new AbortController();
    const events = await stream(`/v1/cases/${caseId}/copilot/events`, s.member, abort.signal);
    expect(events.status).toBe(200);
    const reading = readFrames(events, ended);
    await new Promise((r) => setTimeout(r, 100));
    const body = { clientMessageId: 'trn_00000001', text: 'Why is this case urgent?' };
    const res = await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.member, body);
    expect(res.status).toBe(202);
    const accepted = CopilotMessageAcceptedSchema.parse(await res.json());
    expect(accepted.turnId).toBe('trn_00000001');
    const frames = await reading;
    abort.abort();
    const types = frames.map((f) => f.event);
    expect(types[0]).toBe('run.started');
    expect(types).toContain('copilot.message');
    expect(types.at(-1)).toBe('run.completed');
    for (const f of frames) AgentStreamEventSchema.parse(f.data);

    const again = await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.member, body);
    expect(again.status).toBe(202);
    expect(CopilotMessageAcceptedSchema.parse(await again.json()).runId).toBe(accepted.runId);

    const transcript = ConversationTurnPageSchema.parse(
      await (await s.call('GET', `/v1/cases/${caseId}/copilot/messages`, s.member)).json(),
    );
    expect(transcript.data.map((t) => t.speaker)).toEqual(['staff', 'assistant']);
    expect(transcript.data[0]?.text.original).toBe('Why is this case urgent?');
    expect(new Set(transcript.data.map((t) => t.conversationId))).toEqual(
      new Set([accepted.conversationId]),
    );
    // My copilot conversation is mine: a colleague sees neither the transcript nor the run.
    const colleague = ConversationTurnPageSchema.parse(
      await (await s.call('GET', `/v1/cases/${caseId}/copilot/messages`, s.lead)).json(),
    );
    expect(colleague.data).toEqual([]);
    await expectProblem(
      await s.call('GET', `/v1/agent-runs/${accepted.runId}`, s.lead),
      404,
      'not_found',
      'getAgentRun',
    );
    // Resuming after the first frame replays the rest of the run (Last-Event-ID).
    const resume = new AbortController();
    const resumed = await s.t.request(`/v1/cases/${caseId}/copilot/events`, {
      headers: { origin: ORIGIN, cookie: s.member, 'last-event-id': accepted.cursor },
      signal: resume.signal,
    });
    const replayed = await readFrames(resumed, ended);
    resume.abort();
    expect(replayed[0]?.event).not.toBe('run.started');
    expect(replayed.at(-1)?.event).toBe('run.completed');
  });

  it('copilot: an access code typed by staff never reaches the transcript (SEC-005)', async () => {
    const res = await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.lead, {
      clientMessageId: 'trn_00000009',
      text: 'The door code is 4711, can the guest get in?',
    });
    expect(res.status).toBe(202);
    const transcript = await (
      await s.call('GET', `/v1/cases/${caseId}/copilot/messages`, s.lead)
    ).text();
    expect(transcript).toContain('The door code is [secret]');
    expect(transcript).not.toContain('4711');
  });

  it('copilot: validation and auth', async () => {
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.member, {
        clientMessageId: 'trn_00000002',
      }),
      400,
      'validation_failed',
      'postCopilotMessage',
    );
    await expectProblem(
      await s.call('POST', `/v1/cases/${caseId}/copilot/messages`, s.outsider, {
        clientMessageId: 'trn_00000003',
        text: 'Hi',
      }),
      403,
      'forbidden',
      'postCopilotMessage',
    );
    await expectProblem(
      await s.call('GET', `/v1/cases/${caseId}/copilot/events`, s.outsider),
      403,
      'forbidden',
      'streamCopilotEvents',
    );
    const guest = (await s.t.deps.guestTokens.issue('rsv-000000000001')).token;
    await expectProblem(
      await s.call(
        'POST',
        `/v1/cases/${caseId}/copilot/messages`,
        undefined,
        {},
        {
          authorization: `Bearer ${guest}`,
        },
      ),
      401,
      'unauthenticated',
      'postCopilotMessage',
    );
  });
});
