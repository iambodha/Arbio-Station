import {
  AgentRunAcceptedSchema,
  AgentRunSummaryPageSchema,
  CaseNoteSchema,
} from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jsonRequest } from '../helpers/app.js';
import { routeTestApp } from './support.js';

type Setup = Awaited<ReturnType<typeof routeTestApp>>;
type Json = Record<string, unknown>;

/**
 * ADR 0005 Idempotency-Key semantics on the live /v1 mutations: same key + same request replays
 * the stored response (Idempotency-Replayed: true) without running it again; same key + another
 * request is 422 idempotency_key_reused; a concurrent duplicate is 409 idempotency_in_progress;
 * a failed request releases its key; keys are scoped to the caller.
 */
describe('/v1 Idempotency-Key: replay, conflict, scope', () => {
  let s: Setup;
  beforeAll(async () => {
    s = await routeTestApp();
  });
  afterAll(() => s.t.close());

  const post = (path: string, cookie: string, body: unknown, key: string, headers = {}) =>
    jsonRequest(s.t, 'POST', path, body, cookie, { 'idempotency-key': key, ...headers });
  const notesOf = async (caseId: string) =>
    ((await (await s.call('GET', `/v1/cases/${caseId}/notes`, s.member)).json()) as Json)
      .data as Json[];

  it('addCaseNote: a retry replays the stored 201 (same note, ETag) and adds nothing', async () => {
    const c = await s.seed(401);
    const path = `/v1/cases/${c.id}/notes`;
    const first = await post(path, s.member, { text: 'Called the guest' }, 'idem-note-0001');
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotency-replayed')).toBeNull();
    const note = CaseNoteSchema.parse(await first.json());
    const again = await post(path, s.member, { text: 'Called the guest' }, 'idem-note-0001');
    expect(again.status).toBe(201);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(again.headers.get('etag')).toBe(first.headers.get('etag'));
    expect(CaseNoteSchema.parse(await again.json()).id).toBe(note.id);
    expect((await notesOf(c.id)).map((n) => n.id)).toEqual([note.id]);
  });

  it('same key + a different body → 422 idempotency_key_reused (nothing runs)', async () => {
    const c = await s.seed(402);
    const path = `/v1/cases/${c.id}/notes`;
    expect((await post(path, s.member, { text: 'One' }, 'idem-note-0002')).status).toBe(201);
    const reused = await post(path, s.member, { text: 'Two' }, 'idem-note-0002');
    expect(reused.status).toBe(422);
    expect(reused.headers.get('content-type')).toContain('application/problem+json');
    expect(await reused.json()).toMatchObject({
      type: 'idempotency_key_reused',
      operationId: 'addCaseNote',
    });
    expect((await notesOf(c.id)).map((n) => n.text)).toEqual(['One']);
  });

  it('concurrent duplicates: exactly one note; the other is a replay or 409 idempotency_in_progress', async () => {
    const c = await s.seed(403);
    const path = `/v1/cases/${c.id}/notes`;
    const results = await Promise.all(
      [0, 1, 2].map(() => post(path, s.member, { text: 'Once' }, 'idem-note-0003')),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 201).length).toBeGreaterThanOrEqual(1);
    for (const r of results) {
      if (r.status === 409)
        expect(await r.json()).toMatchObject({ type: 'idempotency_in_progress' });
      else expect(r.status).toBe(201);
    }
    expect(await notesOf(c.id)).toHaveLength(1);
  });

  it('a failed request releases its key; the corrected retry with the same key runs', async () => {
    const c = await s.seed(404);
    const path = `/v1/cases/${c.id}/notes`;
    expect((await post(path, s.member, {}, 'idem-note-0004')).status).toBe(400);
    // The same key with a corrected body is a new attempt, not "reused".
    expect((await post(path, s.member, { text: 'Fixed' }, 'idem-note-0004')).status).toBe(201);
    // A stale If-Match (412) is not stored either.
    const stale = await post(
      `/v1/cases/${c.id}/escalate`,
      s.member,
      { reason: 'guest_request', detail: 'x' },
      'idem-esc-0001',
      { 'if-match': '"1"' },
    );
    expect(stale.status).toBe(412);
  });

  it('keys are scoped to the caller: a colleague with the same key runs their own request', async () => {
    const c = await s.seed(405);
    const path = `/v1/cases/${c.id}/notes`;
    expect((await post(path, s.member, { text: 'Same' }, 'idem-note-0005')).status).toBe(201);
    const colleague = await post(path, s.lead, { text: 'Same' }, 'idem-note-0005');
    expect(colleague.status).toBe(201);
    expect(colleague.headers.get('idempotency-replayed')).toBeNull();
    expect(await notesOf(c.id)).toHaveLength(2);
  });

  it('case commands: a retried escalate replays its 200 instead of failing 409/412', async () => {
    const c = await s.seed(406);
    const path = `/v1/cases/${c.id}/escalate`;
    const body = { reason: 'guest_request', detail: 'Guest asked for a manager' };
    const first = await post(path, s.member, body, 'idem-esc-0002', { 'if-match': '"2"' });
    expect(first.status).toBe(200);
    const again = await post(path, s.member, body, 'idem-esc-0002', { 'if-match': '"2"' });
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(await again.json()).toEqual(await first.json());
  });

  it('startAgentRun: a retry replays the 202 with the same run (one run, not two)', async () => {
    const c = await s.seed(407);
    const path = `/v1/cases/${c.id}/agent-runs`;
    const first = await post(path, s.member, { purpose: 'plan' }, 'idem-run-0001');
    expect(first.status).toBe(202);
    const { runId } = AgentRunAcceptedSchema.parse(await first.json()).run;
    const again = await post(path, s.member, { purpose: 'plan' }, 'idem-run-0001');
    expect(again.status).toBe(202);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(AgentRunAcceptedSchema.parse(await again.json()).run.runId).toBe(runId);
    const runs = AgentRunSummaryPageSchema.parse(
      await (await s.call('GET', `/v1/agent-runs?caseId=${c.id}`, s.member)).json(),
    );
    expect(runs.data.map((r) => r.runId)).toEqual([runId]);
  });
});
