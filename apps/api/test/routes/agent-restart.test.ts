import {
  AgentRunAcceptedSchema,
  AgentRunViewSchema,
  ConversationTurnPageSchema,
  CopilotMessageAcceptedSchema,
} from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ContextPort,
  createFakeContextPort,
  createPostgresRunStore,
  type DurableRunStore,
} from '../../src/agent/index.js';
import { operationsOf } from '../../src/composition/operations.js';
import { createTestDatabase, type Database } from '../../src/db/client.js';
import { context, fixture, problemOf } from '../cases/fixtures.js';
import {
  createTestApp,
  jsonRequest,
  ORIGIN,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';
import { type Frame, readFrames, seedRouteTenants, TENANT } from './support.js';

const ended = (frames: readonly Frame[]) =>
  frames.some((f) => f.event === 'run.completed' || f.event === 'run.failed');

/**
 * ADR 0005 "202 = durably accepted": runs, frames and the copilot transcript live in Postgres.
 * A process accepts runs and "dies" (its writes stop reaching the database, one run is left
 * unfinished); a new process on the same database still serves every accepted run, replays its
 * stream, and ends the lost run as failed/interrupted once its wall-clock budget has passed.
 */
describe('/v1 agent runs survive a restart', () => {
  let database: Database;
  let before: TestApp;
  let after: TestApp;
  let cookie: string;
  let caseId: string;
  let skewMs = 0;
  let crashed = false;
  let hanging = false;
  let release = () => {};
  const hang = new Promise<void>((resolve) => {
    release = resolve;
  });

  /** The first process's store: once it has crashed, nothing it does reaches the database. */
  const crashable = (inner: DurableRunStore): DurableRunStore => ({
    ...inner,
    save: async (run) => (crashed ? undefined : inner.save(run)),
    appendStep: async (id, step) => (crashed ? undefined : inner.appendStep(id, step)),
    setEvidence: async (id, items) => (crashed ? undefined : inner.setEvidence(id, items)),
    appendFrame: async (id, frame) => (crashed ? undefined : inner.appendFrame(id, frame)),
    steps: async (id) => (crashed ? [] : inner.steps(id)),
  });
  /** One deployment: both processes share its secrets (sessions survive the restart). */
  const secrets = testEnvVars();
  const fakeContext = createFakeContextPort({});
  const stalling: ContextPort = {
    ...fakeContext,
    async rankEvidence(ctx, query, opts) {
      if (hanging) await hang;
      return fakeContext.rankEvidence(ctx, query, opts);
    },
  };
  const call = (t: TestApp, method: string, path: string, body?: unknown, key?: string) =>
    jsonRequest(t, method, path, body, cookie, key ? { 'idempotency-key': key } : {});
  const stream = async (t: TestApp, path: string) => {
    const abort = new AbortController();
    const res = await t.request(path, {
      headers: { origin: ORIGIN, cookie },
      signal: abort.signal,
    });
    expect(res.status).toBe(200);
    const frames = await readFrames(res, ended);
    abort.abort();
    return frames;
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    await seedRouteTenants(database.db);
    before = await createTestApp(
      {
        operations: {
          systemTenantId: TENANT,
          context: stalling,
          runStore: crashable(createPostgresRunStore(database.db)),
          runRecovery: { intervalMs: 0 },
        },
      },
      secrets,
      { database },
    );
    cookie = await signInWithTotp(
      before,
      await provision(before, staffSpec({ team: 'property_management_de', tenantId: TENANT })),
    );
    const s = fixture(301);
    await operationsOf(before.deps).cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
    caseId = s.case.id;
  });
  afterAll(async () => {
    release();
    await new Promise((r) => setTimeout(r, 200));
    await after?.close();
    await before?.close();
    await database.close();
  });

  let finishedRun: string;
  let finishedFrames: Frame[];
  let lostRun: string;
  let copilotRun: string;

  it('the first process accepts runs (one finishes, one is left unfinished) and a copilot turn', async () => {
    const res = await call(
      before,
      'POST',
      `/v1/cases/${caseId}/agent-runs`,
      { purpose: 'plan' },
      'restart-0001',
    );
    expect(res.status).toBe(202);
    finishedRun = AgentRunAcceptedSchema.parse(await res.json()).run.runId;
    finishedFrames = await stream(before, `/v1/agent-runs/${finishedRun}/events`);
    expect(finishedFrames.at(-1)?.event).toBe('run.completed');

    const turn = await call(
      before,
      'POST',
      `/v1/cases/${caseId}/copilot/messages`,
      { clientMessageId: 'trn_00000301', text: 'What happened here?' },
      'restart-0002',
    );
    expect(turn.status).toBe(202);
    copilotRun = CopilotMessageAcceptedSchema.parse(await turn.json()).runId;
    await stream(before, `/v1/agent-runs/${copilotRun}/events`);

    hanging = true;
    const lost = await call(
      before,
      'POST',
      `/v1/cases/${caseId}/agent-runs`,
      { purpose: 'investigate' },
      'restart-0003',
    );
    expect(lost.status).toBe(202);
    lostRun = AgentRunAcceptedSchema.parse(await lost.json()).run.runId;
    // The process dies: nothing more it does is persisted.
    crashed = true;
    await before.close();
  });

  it('a new process on the same database serves the accepted runs and replays their streams', async () => {
    after = await createTestApp(
      {
        clock: { now: () => new Date(Date.now() + skewMs) },
        operations: { systemTenantId: TENANT, runRecovery: { intervalMs: 0 } },
      },
      secrets,
      { database },
    );
    const view = AgentRunViewSchema.parse(
      await (await call(after, 'GET', `/v1/agent-runs/${finishedRun}`)).json(),
    );
    expect(view.run).toMatchObject({ id: finishedRun, status: 'completed', caseId });
    const replayed = await stream(after, `/v1/agent-runs/${finishedRun}/events`);
    expect(replayed.map((f) => f.id)).toEqual(finishedFrames.map((f) => f.id));

    const transcript = ConversationTurnPageSchema.parse(
      await (await call(after, 'GET', `/v1/cases/${caseId}/copilot/messages`)).json(),
    );
    expect(transcript.data.map((t) => t.speaker)).toEqual(['staff', 'assistant']);
    // The same clientMessageId replays the accepted run, also after the restart.
    const again = await call(
      after,
      'POST',
      `/v1/cases/${caseId}/copilot/messages`,
      { clientMessageId: 'trn_00000301', text: 'What happened here?' },
      'restart-0004',
    );
    expect(CopilotMessageAcceptedSchema.parse(await again.json()).runId).toBe(copilotRun);
  });

  it('the lost run is still known (not 404) and ends failed/interrupted after its budget; its stream terminates', async () => {
    const pending = AgentRunViewSchema.parse(
      await (await call(after, 'GET', `/v1/agent-runs/${lostRun}`)).json(),
    );
    expect(pending.run.status).toBe('running');
    // Past startedAt + wall-clock budget + grace: no process can still be running it.
    skewMs = 10 * 60_000;
    const frames = await stream(after, `/v1/agent-runs/${lostRun}/events`);
    expect(frames[0]?.event).toBe('run.started');
    expect(frames.at(-1)?.event).toBe('run.failed');
    const view = AgentRunViewSchema.parse(
      await (await call(after, 'GET', `/v1/agent-runs/${lostRun}`)).json(),
    );
    expect(view.run).toMatchObject({
      status: 'failed',
      outcome: { error: { code: 'interrupted' } },
    });
  });
});
