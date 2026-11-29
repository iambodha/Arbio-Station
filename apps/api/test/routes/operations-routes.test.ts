import {
  ApprovalCardSchema,
  ApprovalDecisionResultSchema,
  actorRefOf,
  CaseCommandResultSchema,
  CaseNoteSchema,
  CaseWorkspaceSchema,
  ChangeNoticeFrameSchema,
  DomainEventFrameSchema,
  EvidenceSourceSchema,
  OperationsRowPageSchema,
  ProblemSchema,
  ResolutionSchema,
  VerificationResultSchema,
} from '@arbio-station/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseHistory, caseSnapshots } from '../../src/cases/schema.js';
import { sources } from '../../src/db/evidence-schema.js';
import { action, context, NOW, nextEvent, worker } from '../cases/fixtures.js';
import { OTHER_TENANT, readFrames, routeTestApp, TENANT } from './support.js';

type Json = Record<string, unknown>;
type Setup = Awaited<ReturnType<typeof routeTestApp>>;

/**
 * /v1 routes of cases, correlation, verification and policy over HTTP (real session, real
 * policy scope matrix, PGlite): happy path, auth denied and validation per operation.
 */
describe('/v1 operations routes', () => {
  let s: Setup;
  beforeAll(async () => {
    s = await routeTestApp();
  });
  afterAll(() => s.t.close());

  const json = async (res: Response) => (await res.json()) as Json;
  const expectProblem = async (
    res: Response,
    status: number,
    type: string,
    operationId: string,
  ) => {
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await json(res)).toMatchObject({ type, status, operationId });
  };

  /** Seeds a case with a pending approval (tool tier approval → team lead of the case team). */
  const withApproval = async (n: number) => {
    let c = await s.seed(n);
    const snap = await s.ops.cases.snapshot(worker(), c.id);
    c = (
      await s.ops.cases.execute(
        worker(),
        c.id,
        { type: 'propose_action', action: action(snap, 'maintenance.test_change') },
        { ifMatch: c.version },
      )
    ).case as typeof c;
    await s.ops.cases.execute(
      worker(),
      c.id,
      { type: 'authorize_action', actionId: 'act_00000001' },
      { ifMatch: c.version },
    );
    const card = (await s.ops.cases.snapshot(worker(), c.id)).approvals[0];
    if (!card) throw new Error('no approval');
    return card;
  };

  describe('cases', () => {
    const property = 'prp-listgroup01';
    beforeAll(async () => {
      await s.seed(101, (x) => {
        x.case.scope.propertyId = property;
        x.case.priority = 'urgent';
      });
      await s.seed(102, (x) => {
        x.case.scope.propertyId = property;
        x.case.title = 'Oven is broken';
      });
      await s.seed(103, (x) => {
        x.case.scope.propertyId = property;
        x.case.priority = 'low';
      });
    });

    it('listCases: pages with a cursor, filters (repeated keys, q), team visibility', async () => {
      const first = await s.call('GET', `/v1/cases?propertyId=${property}&limit=2`, s.member);
      expect(first.status).toBe(200);
      const page = OperationsRowPageSchema.parse(await first.json());
      expect(page.data).toHaveLength(2);
      expect(page.meta).toMatchObject({ limit: 2, hasMore: true });
      const second = OperationsRowPageSchema.parse(
        await (
          await s.call(
            'GET',
            `/v1/cases?propertyId=${property}&limit=2&cursor=${page.meta.nextCursor}`,
            s.member,
          )
        ).json(),
      );
      expect(second.meta).toMatchObject({ hasMore: false, nextCursor: null });
      const ids = [...page.data, ...second.data].map((r) => r.caseId).sort();
      expect(ids).toEqual(['cas_00000101', 'cas_00000102', 'cas_00000103']);

      const byPriority = OperationsRowPageSchema.parse(
        await (
          await s.call(
            'GET',
            `/v1/cases?propertyId=${property}&priority=urgent&priority=low&sort=priority`,
            s.member,
          )
        ).json(),
      );
      expect(byPriority.data.map((r) => r.caseId)).toEqual(['cas_00000101', 'cas_00000103']);
      const byText = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}&q=oven`, s.member)).json(),
      );
      expect(byText.data.map((r) => r.caseId)).toEqual(['cas_00000102']);
      // Non-elevated staff of another team see none of them (least privilege)...
      const outsider = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}`, s.outsider)).json(),
      );
      expect(outsider.data).toEqual([]);
      // ...and a team filter cannot widen that.
      const widened = OperationsRowPageSchema.parse(
        await (
          await s.call(
            'GET',
            `/v1/cases?propertyId=${property}&team=property_management_de`,
            s.outsider,
          )
        ).json(),
      );
      expect(widened.data).toEqual([]);
      // Elevated (senior) staff of another team see all of them.
      const elevated = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}`, s.elevated)).json(),
      );
      expect(elevated.data).toHaveLength(3);
      // Never another tenant's.
      const foreign = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}`, s.foreigner)).json(),
      );
      expect(foreign.data).toEqual([]);
      // Opening another team's case stays a 403 (case-level access rule is unchanged).
      expect((await s.call('GET', '/v1/cases/cas_00000101', s.outsider)).status).toBe(403);
    });

    it('listCases: contract params propertyIds / assigneeIds / aiState filter server-side', async () => {
      const ids = async (query: string) =>
        OperationsRowPageSchema.parse(
          await (await s.call('GET', `/v1/cases?${query}`, s.member)).json(),
        )
          .data.map((r) => r.caseId)
          .sort();
      const all = ['cas_00000101', 'cas_00000102', 'cas_00000103'];
      expect(await ids(`propertyIds=${property}&propertyIds=prp-otherprop01`)).toEqual(all);
      expect(await ids('propertyIds=prp-otherprop01')).toEqual([]);
      expect(await ids(`propertyIds=${property}&assigneeIds=sophie.wendt`)).toEqual(all);
      expect(await ids(`propertyIds=${property}&assigneeIds=nobody`)).toEqual([]);
      expect(await ids(`propertyIds=${property}&assigneeIds=unassigned`)).toEqual([]);
      expect(
        await ids(`propertyIds=${property}&assigneeIds=unassigned&assigneeIds=sophie.wendt`),
      ).toEqual(all);
      // Fixture cases are `new` with an autonomous agent → idle.
      expect(await ids(`propertyIds=${property}&aiState=idle&aiState=working`)).toEqual(all);
      expect(await ids(`propertyIds=${property}&aiState=needs_human`)).toEqual([]);
      await expectProblem(
        await s.call('GET', `/v1/cases?propertyId=${property}&propertyIds=${property}`, s.member),
        400,
        'validation_failed',
        'listCases',
      );
    });

    it('listCases: validation, cursor and auth errors are problem+json', async () => {
      await expectProblem(
        await s.call('GET', '/v1/cases?limit=0', s.member),
        400,
        'validation_failed',
        'listCases',
      );
      await expectProblem(
        await s.call('GET', '/v1/cases?state=bogus', s.member),
        400,
        'validation_failed',
        'listCases',
      );
      // A cursor from another query is refused.
      const page = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}&limit=1`, s.member)).json(),
      );
      await expectProblem(
        await s.call('GET', `/v1/cases?limit=1&cursor=${page.meta.nextCursor}`, s.member),
        400,
        'cursor_invalid',
        'listCases',
      );
      await expectProblem(
        await s.call('GET', '/v1/cases', undefined),
        401,
        'unauthenticated',
        'listCases',
      );
      const guest = (await s.t.deps.guestTokens.issue('rsv-000000000001')).token;
      await expectProblem(
        await s.call('GET', '/v1/cases', undefined, undefined, {
          authorization: `Bearer ${guest}`,
        }),
        401,
        'unauthenticated',
        'listCases',
      );
    });

    it('getCaseWorkspace: schema-valid payload with ETag = version; 404 / 403 / 400', async () => {
      const res = await s.call('GET', '/v1/cases/cas_00000101', s.member);
      expect(res.status).toBe(200);
      // open = case.opened + problem.opened.
      expect(res.headers.get('etag')).toBe('"2"');
      const workspace = CaseWorkspaceSchema.parse(await res.json());
      expect(workspace.case.id).toBe('cas_00000101');
      expect(workspace.timeline.data.length).toBeGreaterThan(0);
      await expectProblem(
        await s.call('GET', '/v1/cases/cas_99999999', s.member),
        404,
        'not_found',
        'getCaseWorkspace',
      );
      await expectProblem(
        await s.call('GET', '/v1/cases/cas_00000101', s.outsider),
        403,
        'forbidden',
        'getCaseWorkspace',
      );
      await expectProblem(
        await s.call('GET', '/v1/cases/not-a-case', s.member),
        400,
        'validation_failed',
        'getCaseWorkspace',
      );
    });

    it('listCaseTimeline: newest first, kind filter, validation', async () => {
      const all = await json(await s.call('GET', '/v1/cases/cas_00000101/timeline', s.member));
      expect((all.data as Json[]).map((i) => i.title)).toEqual(['problem.opened', 'case.opened']);
      const filtered = await json(
        await s.call('GET', '/v1/cases/cas_00000101/timeline?kind=link', s.member),
      );
      expect((filtered.data as Json[]).map((i) => i.title)).toEqual(['problem.opened']);
      await expectProblem(
        await s.call('GET', '/v1/cases/cas_00000101/timeline?kind=nope', s.member),
        400,
        'validation_failed',
        'listCaseTimeline',
      );
    });

    it('escalateCase: If-Match, stale version → 412, invalid transition → 409, validation → 400', async () => {
      const c = await s.seed(110);
      const body = { reason: 'guest_request', detail: 'Guest asked for a manager' };
      const path = `/v1/cases/${c.id}/escalate`;
      await expectProblem(
        await s.call('POST', path, s.member, {}),
        400,
        'validation_failed',
        'escalateCase',
      );
      const ok = await s.call('POST', path, s.member, body, { 'if-match': '"2"' });
      expect(ok.status).toBe(200);
      expect(ok.headers.get('etag')).toBe('"3"');
      const result = CaseCommandResultSchema.parse(await ok.json());
      expect(result.case).toMatchObject({
        state: 'needs_human',
        escalation: { reason: 'guest_request', routeToTeam: 'property_management_de' },
      });
      expect(result.eventIds).toHaveLength(1);
      await expectProblem(
        await s.call('POST', path, s.member, body, { 'if-match': '"2"' }),
        412,
        'version_conflict',
        'escalateCase',
      );
      await expectProblem(
        await s.call('POST', path, s.member, body, { 'if-match': '"3"' }),
        409,
        'invalid_transition',
        'escalateCase',
      );
      await expectProblem(
        await s.call('POST', path, s.member, body, { 'if-match': 'banana' }),
        400,
        'bad_request',
        'escalateCase',
      );
      await expectProblem(
        await s.call('POST', path, s.outsider, body),
        403,
        'forbidden',
        'escalateCase',
      );
    });

    it('claimCase: assigns to me, replays on the same key, 409 when taken, 403 for other teams', async () => {
      const free = await s.seed(200, (x) => {
        x.case.owner.assigneeStaffId = null;
      });
      const path = `/v1/cases/${free.id}/claim`;
      const key = { 'idempotency-key': 'claim-200' };
      const ok = await s.call('POST', path, s.member, {}, key);
      expect(ok.status).toBe(200);
      const result = CaseCommandResultSchema.parse(await ok.json());
      expect(result.case.owner.assigneeStaffId).toMatch(/^lena\.hartmann/);
      expect(result.eventIds).toHaveLength(1);
      // Same key + same request replays the stored response (no second event).
      const replay = await s.call('POST', path, s.member, {}, key);
      expect(replay.status).toBe(200);
      expect(CaseCommandResultSchema.parse(await replay.json()).eventIds).toEqual(result.eventIds);
      // Someone else holds it now → invalid transition; a different team cannot touch it.
      await expectProblem(
        await s.call('POST', path, s.lead, {}),
        409,
        'invalid_transition',
        'claimCase',
      );
      await expectProblem(
        await s.call('POST', path, s.outsider, {}),
        403,
        'forbidden',
        'claimCase',
      );
      // Terminal cases cannot be claimed.
      const done = await s.seed(201, (x) => {
        x.case.owner.assigneeStaffId = null;
      });
      await s.call('POST', `/v1/cases/${done.id}/cancel`, s.member, { reason: 'not_a_problem' });
      await expectProblem(
        await s.call('POST', `/v1/cases/${done.id}/claim`, s.member, {}),
        409,
        'invalid_transition',
        'claimCase',
      );
    });

    it('releaseCase: assignee or senior only, must have an assignee, replays on the same key', async () => {
      const mine = await s.seed(202, (x) => {
        x.case.owner.assigneeStaffId = null;
      });
      const path = `/v1/cases/${mine.id}/release`;
      await expectProblem(
        await s.call('POST', path, s.member, {}),
        409,
        'invalid_transition',
        'releaseCase',
      );
      await s.call('POST', `/v1/cases/${mine.id}/claim`, s.member, {});
      // A teammate who is neither assignee nor senior is refused.
      await expectProblem(await s.call('POST', path, s.lead, {}), 403, 'forbidden', 'releaseCase');
      const key = { 'idempotency-key': 'release-202' };
      const ok = await s.call('POST', path, s.member, { reason: 'going on leave' }, key);
      expect(ok.status).toBe(200);
      const result = CaseCommandResultSchema.parse(await ok.json());
      expect(result.case.owner.assigneeStaffId).toBeNull();
      const replay = await s.call('POST', path, s.member, { reason: 'going on leave' }, key);
      expect(CaseCommandResultSchema.parse(await replay.json()).eventIds).toEqual(result.eventIds);
      // A senior may release someone else's case (fixture case is assigned to sophie.wendt).
      const theirs = await s.seed(203);
      const forced = await s.call('POST', `/v1/cases/${theirs.id}/release`, s.elevated, {});
      expect(forced.status).toBe(200);
      expect(
        CaseCommandResultSchema.parse(await forced.json()).case.owner.assigneeStaffId,
      ).toBeNull();
    });

    it('setCaseAgentMode: take over / hand back, 409 when unchanged, 400 invalid, 403 other team', async () => {
      const c = await s.seed(204);
      const path = `/v1/cases/${c.id}/agent-mode`;
      const key = { 'idempotency-key': 'mode-204' };
      const ok = await s.call(
        'POST',
        path,
        s.member,
        { mode: 'paused', reason: 'taking over' },
        key,
      );
      expect(ok.status).toBe(200);
      const result = CaseCommandResultSchema.parse(await ok.json());
      expect(result.case.agentMode).toBe('paused');
      const replay = await s.call(
        'POST',
        path,
        s.member,
        { mode: 'paused', reason: 'taking over' },
        key,
      );
      expect(CaseCommandResultSchema.parse(await replay.json()).eventIds).toEqual(result.eventIds);
      await expectProblem(
        await s.call('POST', path, s.member, { mode: 'paused' }),
        409,
        'invalid_transition',
        'setCaseAgentMode',
      );
      await expectProblem(
        await s.call('POST', path, s.member, { mode: 'turbo' }),
        400,
        'validation_failed',
        'setCaseAgentMode',
      );
      await expectProblem(
        await s.call('POST', path, s.outsider, { mode: 'autonomous' }),
        403,
        'forbidden',
        'setCaseAgentMode',
      );
      const back = await s.call('POST', path, s.member, { mode: 'autonomous' });
      expect(CaseCommandResultSchema.parse(await back.json()).case.agentMode).toBe('autonomous');
    });

    it('cancelCase / reopenCase: final cancel, reopen after resolution with the reason as a note', async () => {
      const c = await s.seed(111);
      const cancel = `/v1/cases/${c.id}/cancel`;
      await expectProblem(
        await s.call('POST', cancel, s.member, { reason: 'duplicate' }),
        400,
        'validation_failed',
        'cancelCase',
      );
      const cancelled = await s.call('POST', cancel, s.member, {
        reason: 'not_a_problem',
        note: 'Test',
      });
      expect(cancelled.status).toBe(200);
      expect(CaseCommandResultSchema.parse(await cancelled.json()).case).toMatchObject({
        state: 'cancelled',
        cancellation: { reason: 'not_a_problem', note: 'Test' },
      });
      // cancelled is final.
      await expectProblem(
        await s.call('POST', `/v1/cases/${c.id}/reopen`, s.member, { reason: 'Again' }),
        409,
        'invalid_transition',
        'reopenCase',
      );
      await expectProblem(
        await s.call('POST', `/v1/cases/${c.id}/reopen`, s.member, {}),
        400,
        'validation_failed',
        'reopenCase',
      );
    });

    it('addCaseNote / listCaseNotes', async () => {
      const path = '/v1/cases/cas_00000103/notes';
      await expectProblem(
        await s.call('POST', path, s.member, {}),
        400,
        'validation_failed',
        'addCaseNote',
      );
      const added = await s.call('POST', path, s.member, { text: 'Called the guest back' });
      expect(added.status).toBe(201);
      const note = CaseNoteSchema.parse(await added.json());
      expect(note).toMatchObject({ caseId: 'cas_00000103', text: 'Called the guest back' });
      expect(note.author).toMatchObject({ kind: 'staff' });
      const list = await json(await s.call('GET', path, s.member));
      expect((list.data as Json[]).map((n) => n.id)).toEqual([note.id]);
      await expectProblem(await s.call('GET', path, s.outsider), 403, 'forbidden', 'listCaseNotes');
    });

    it('listSavedViews: the built-in views', async () => {
      const res = await json(await s.call('GET', '/v1/case-views', s.member));
      expect((res.data as Json[]).map((v) => (v.query as Json).view)).toEqual([
        'all',
        'needs_me',
        'ai_managing',
        'waiting',
        'sla_risk',
        'needs_human',
        'recently_resolved',
      ]);
      await expectProblem(
        await s.call('GET', '/v1/case-views?limit=500', s.member),
        400,
        'validation_failed',
        'listSavedViews',
      );
    });

    it('streamCaseEvents: replays after Last-Event-ID, then goes live; 404 before the stream opens', async () => {
      const c = await s.seed(112);
      const abort = new AbortController();
      const res = await s.t.request(`/v1/cases/${c.id}/events`, {
        headers: { origin: 'http://localhost:5173', cookie: s.member, 'last-event-id': '1' },
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const reading = readFrames(res, (f) => f.length >= 2);
      // Live: a note appended after the stream opened.
      await new Promise((r) => setTimeout(r, 100));
      await s.call('POST', `/v1/cases/${c.id}/notes`, s.member, { text: 'Live note' });
      const frames = await reading;
      abort.abort();
      expect(frames.map((f) => [f.id, f.event])).toEqual([
        ['2', 'problem.opened'],
        ['3', 'case.note_added'],
      ]);
      for (const f of frames) DomainEventFrameSchema.parse(f.data);
      await expectProblem(
        await s.call('GET', '/v1/cases/cas_99999998/events', s.member),
        404,
        'not_found',
        'streamCaseEvents',
      );
      await expectProblem(
        await s.call('GET', `/v1/cases/${c.id}/events`, s.member, undefined, {
          'last-event-id': 'x',
        }),
        400,
        'cursor_invalid',
        'streamCaseEvents',
      );
    });

    it('streamCaseEvents: replays a backlog of more than 1,000 events completely, then goes live', async () => {
      const c = await s.seed(114);
      await s.call('POST', `/v1/cases/${c.id}/notes`, s.member, { text: 'Backlog note' });
      // Fill case_history up to seq 1,205 (copies of the note event), as a long-lived case has.
      const db = s.t.database.db;
      const where = and(
        eq(caseHistory.tenantId, TENANT),
        eq(caseHistory.caseId, c.id),
        eq(caseHistory.seq, 3),
      );
      const [row] = await db.select().from(caseHistory).where(where);
      if (!row) throw new Error('no note event');
      const LAST = 1205;
      const rows = [];
      for (let seq = 4; seq <= LAST; seq++) {
        const record = structuredClone(row.record);
        const id = `evt_${seq.toString(16).padStart(32, '0')}`;
        record.event = { ...record.event, seq, id, eventId: id };
        record.snapshot.case.version = seq;
        rows.push({ ...row, seq, record });
      }
      for (let i = 0; i < rows.length; i += 200) {
        await db.insert(caseHistory).values(rows.slice(i, i + 200));
      }
      await db
        .update(caseSnapshots)
        .set({
          version: LAST,
          snapshot: sql`jsonb_set(${caseSnapshots.snapshot}, '{case,version}', ${LAST}::text::jsonb)`,
        })
        .where(and(eq(caseSnapshots.tenantId, TENANT), eq(caseSnapshots.caseId, c.id)));

      const abort = new AbortController();
      const res = await s.t.request(`/v1/cases/${c.id}/events`, {
        headers: { origin: 'http://localhost:5173', cookie: s.member },
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      const reading = readFrames(res, (f) => f.length >= LAST + 1, 30_000);
      await new Promise((r) => setTimeout(r, 200));
      const live = await s.call('POST', `/v1/cases/${c.id}/notes`, s.member, { text: 'Live' });
      expect(live.status).toBe(201);
      const frames = await reading;
      abort.abort();
      // Every seq exactly once, in order: 1 … 1,205 replayed, 1,206 live.
      expect(frames.map((f) => Number(f.id))).toEqual(
        Array.from({ length: LAST + 1 }, (_, i) => i + 1),
      );
    }, 60_000);

    it('streamStaffEvents: id-only change notices for the tenant', async () => {
      const c = await s.seed(113);
      const abort = new AbortController();
      const res = await s.t.request('/v1/events', {
        headers: { origin: 'http://localhost:5173', cookie: s.member },
        signal: abort.signal,
      });
      expect(res.status).toBe(200);
      const reading = readFrames(res, (f) => f.some((x) => (x.data.data as Json).caseId === c.id));
      await new Promise((r) => setTimeout(r, 100));
      await s.call('POST', `/v1/cases/${c.id}/notes`, s.member, { text: 'Firehose note' });
      const frames = await reading;
      abort.abort();
      const notice = ChangeNoticeFrameSchema.parse(
        frames.find((f) => (f.data.data as Json).caseId === c.id)?.data,
      );
      expect(notice.data).toMatchObject({ eventType: 'case.note_added', caseId: c.id });
      expect(JSON.stringify(notice)).not.toContain('Firehose note');
    });
  });

  describe('tenant isolation (tenant from the credential)', () => {
    it('a senior lead of the same team in another tenant reaches only their own tenant, even with matching ids', async () => {
      await s.seed(140, (x) => {
        x.case.title = 'Tenant one boiler';
      });
      await s.seedIn(OTHER_TENANT, 140, (x) => {
        x.case.title = 'Tenant two boiler';
      });
      const one = await s.seed(141);
      // The same case id resolves in each caller's own tenant.
      const mine = CaseWorkspaceSchema.parse(
        await (await s.call('GET', '/v1/cases/cas_00000140', s.member)).json(),
      );
      expect(mine.case).toMatchObject({ title: 'Tenant one boiler', tenantId: TENANT });
      const theirs = CaseWorkspaceSchema.parse(
        await (await s.call('GET', '/v1/cases/cas_00000140', s.foreigner)).json(),
      );
      expect(theirs.case).toMatchObject({ title: 'Tenant two boiler', tenantId: OTHER_TENANT });
      // Lists hold only their own tenant's cases.
      const list = OperationsRowPageSchema.parse(
        await (await s.call('GET', '/v1/cases?limit=100', s.foreigner)).json(),
      );
      expect(list.data.map((r) => r.caseId)).toEqual(['cas_00000140']);
      // Tenant one's case does not exist for them: reads, commands, notes, stream, problems.
      const path = `/v1/cases/${one.id}`;
      await expectProblem(
        await s.call('GET', path, s.foreigner),
        404,
        'not_found',
        'getCaseWorkspace',
      );
      await expectProblem(
        await s.call('GET', `${path}/timeline`, s.foreigner),
        404,
        'not_found',
        'listCaseTimeline',
      );
      await expectProblem(
        await s.call('POST', `${path}/notes`, s.foreigner, { text: 'Hello from tenant two' }),
        404,
        'not_found',
        'addCaseNote',
      );
      await expectProblem(
        await s.call('POST', `${path}/escalate`, s.foreigner, {
          reason: 'guest_request',
          detail: 'x',
        }),
        404,
        'not_found',
        'escalateCase',
      );
      await expectProblem(
        await s.call('GET', `${path}/events`, s.foreigner),
        404,
        'not_found',
        'streamCaseEvents',
      );
      await expectProblem(
        await s.call('GET', `/v1/problems/${one.primaryProblemId}`, s.foreigner),
        404,
        'not_found',
        'getProblem',
      );
      // Nothing was written into tenant one.
      const notes = await json(await s.call('GET', `${path}/notes`, s.member));
      expect(notes.data).toEqual([]);
    });
  });

  describe('correlation + verification', () => {
    it('listCaseProblems / listProblems / getProblem', async () => {
      const c = await s.seed(120);
      const list = await json(await s.call('GET', `/v1/cases/${c.id}/problems`, s.member));
      expect((list.data as Json[]).map((p) => p.id)).toEqual(['prb_00000120']);
      const found = await json(await s.call('GET', `/v1/problems?caseId=${c.id}`, s.member));
      expect((found.data as Json[]).map((p) => p.id)).toEqual(['prb_00000120']);
      const one = await s.call('GET', '/v1/problems/prb_00000120', s.member);
      expect(one.status).toBe(200);
      expect(ProblemSchema.parse(await one.json()).caseId).toBe(c.id);
      await expectProblem(
        await s.call('GET', '/v1/problems/prb_99999999', s.member),
        404,
        'not_found',
        'getProblem',
      );
      await expectProblem(
        await s.call('GET', '/v1/problems/prb_00000120', s.outsider),
        403,
        'forbidden',
        'getProblem',
      );
      await expectProblem(
        await s.call('GET', '/v1/problems?status=bogus', s.member),
        400,
        'validation_failed',
        'listProblems',
      );
    });

    it('confirmFix → resolution (human override), listCaseResolutions, getResolution, reopenCase', async () => {
      let c = await s.seed(121);
      c = (
        await s.ops.cases.execute(
          context(),
          c.id,
          { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
          { ifMatch: c.version },
        )
      ).case as typeof c;
      c = (
        await s.ops.cases.execute(
          context(),
          c.id,
          {
            type: 'report_fix',
            problemId: c.primaryProblemId,
            nextEvent: { ...nextEvent, kind: 'verification' },
          },
          { ifMatch: c.version },
        )
      ).case as typeof c;
      const path = `/v1/cases/${c.id}/confirm-fix`;
      await expectProblem(
        await s.call('POST', path, s.member, { method: 'human_override' }),
        400,
        'validation_failed',
        'confirmFix',
      );
      // No repair receipt proves the fix: the verifier refuses staff_verification.
      await expectProblem(
        await s.call('POST', path, s.member, { method: 'staff_verification', summary: 'Works' }),
        422,
        'unprocessable',
        'confirmFix',
      );
      const ok = await s.call(
        'POST',
        path,
        s.member,
        { method: 'human_override', summary: 'Checked with the technician: it works' },
        { 'if-match': `"${c.version}"` },
      );
      expect(ok.status).toBe(200);
      const verified = VerificationResultSchema.parse(await ok.json());
      expect(verified.case.state).toBe('resolved');
      expect(verified.resolution).toMatchObject({ method: 'human_override', verdict: 'resolved' });

      const list = await json(await s.call('GET', `/v1/cases/${c.id}/resolutions`, s.member));
      expect((list.data as Json[]).map((r) => r.id)).toEqual([verified.resolution.id]);
      const one = await s.call('GET', `/v1/resolutions/${verified.resolution.id}`, s.member);
      expect(ResolutionSchema.parse(await one.json()).id).toBe(verified.resolution.id);
      await expectProblem(
        await s.call('GET', '/v1/resolutions/res_99999999', s.member),
        404,
        'not_found',
        'getResolution',
      );

      const reopened = await s.call('POST', `/v1/cases/${c.id}/reopen`, s.member, {
        reason: 'Guest says it broke again',
      });
      expect(reopened.status).toBe(200);
      const result = CaseCommandResultSchema.parse(await reopened.json());
      expect(result.case.state).toBe('investigating');
      expect(result.eventIds).toHaveLength(2);
      const notes = await json(await s.call('GET', `/v1/cases/${c.id}/notes`, s.member));
      expect((notes.data as Json[]).map((n) => n.text)).toEqual([
        'Reopened: Guest says it broke again',
      ]);
    });
  });

  describe('reopenCase atomicity', () => {
    /** A resolved case (investigating → fix reported → human override confirmed). */
    const resolved = async (n: number) => {
      let c = await s.seed(n);
      c = (
        await s.ops.cases.execute(
          context(),
          c.id,
          { type: 'transition', to: 'investigating', reason: 'investigate', nextEvent },
          { ifMatch: c.version },
        )
      ).case as typeof c;
      c = (
        await s.ops.cases.execute(
          context(),
          c.id,
          {
            type: 'report_fix',
            problemId: c.primaryProblemId,
            nextEvent: { ...nextEvent, kind: 'verification' },
          },
          { ifMatch: c.version },
        )
      ).case as typeof c;
      const ok = await s.call('POST', `/v1/cases/${c.id}/confirm-fix`, s.member, {
        method: 'human_override',
        summary: 'Checked: it works',
      });
      expect(ok.status).toBe(200);
      return c.id;
    };
    const stateOf = async (caseId: string) =>
      (await s.ops.cases.snapshot(worker(), caseId)).case.state;
    const reasonNotes = async (caseId: string) =>
      (await s.ops.cases.snapshot(worker(), caseId)).notes.filter((n) =>
        n.text.startsWith('Reopened:'),
      );

    it('the transition and the reason note are one case write (one execute, one version step of 2 events)', async () => {
      const caseId = await resolved(150);
      const before = (await s.ops.cases.snapshot(worker(), caseId)).case.version;
      const execute = s.ops.cases.execute;
      let writes = 0;
      s.ops.cases.execute = ((...args: Parameters<typeof execute>) => {
        writes++;
        return execute(...args);
      }) as typeof execute;
      try {
        const res = await s.call('POST', `/v1/cases/${caseId}/reopen`, s.member, {
          reason: 'Broke again',
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('etag')).toBe(`"${before + 2}"`);
        expect(CaseCommandResultSchema.parse(await res.json()).eventIds).toHaveLength(2);
      } finally {
        s.ops.cases.execute = execute;
      }
      expect(writes).toBe(1);
    });

    it('a command committed right after the reopen write cannot strip the reason (deterministic interleaving)', async () => {
      const caseId = await resolved(155);
      const execute = s.ops.cases.execute;
      let injected = false;
      // Another staff member's note lands right after the route's (first) case write commits.
      s.ops.cases.execute = (async (...args: Parameters<typeof execute>) => {
        const result = await execute(...args);
        if (!injected) {
          injected = true;
          const v = (await s.ops.cases.snapshot(worker(), caseId)).case.version;
          await execute(
            context(),
            caseId,
            {
              type: 'add_note',
              note: {
                id: 'nte_00000000000000000000000000000155',
                caseId,
                author: actorRefOf(context().actor),
                text: 'Interleaved note',
                createdAt: NOW,
              },
            },
            { ifMatch: v },
          );
        }
        return result;
      }) as typeof execute;
      try {
        const res = await s.call('POST', `/v1/cases/${caseId}/reopen`, s.member, {
          reason: 'Interleaved',
        });
        expect(res.status).toBe(200);
      } finally {
        s.ops.cases.execute = execute;
      }
      expect(await stateOf(caseId)).toBe('investigating');
      expect((await reasonNotes(caseId)).map((x) => x.text)).toEqual(['Reopened: Interleaved']);
    });

    it('a concurrent command never leaves a reopened case without its reason (both or neither)', async () => {
      for (const n of [151, 152, 153, 154]) {
        const caseId = await resolved(n);
        const [reopen] = await Promise.all([
          s.call('POST', `/v1/cases/${caseId}/reopen`, s.member, { reason: `Again ${n}` }),
          s.call('POST', `/v1/cases/${caseId}/notes`, s.lead, { text: 'Concurrent note' }),
        ]);
        expect([200, 412]).toContain(reopen.status);
        const reasons = await reasonNotes(caseId);
        if (reopen.status === 200) {
          expect(await stateOf(caseId)).toBe('investigating');
          expect(reasons.map((x) => x.text)).toEqual([`Reopened: Again ${n}`]);
        } else {
          expect(await stateOf(caseId)).toBe('resolved');
          expect(reasons).toEqual([]);
        }
      }
    });
  });

  describe('policy: approvals', () => {
    it('listApprovals / getApproval: visible to the case team; mine = what I may decide', async () => {
      const card = await withApproval(130);
      const mine = await json(await s.call('GET', '/v1/approvals?mine=true', s.lead));
      expect((mine.data as Json[]).map((a) => a.approvalId)).toContain(card.approvalId);
      const memberMine = await json(await s.call('GET', '/v1/approvals?mine=true', s.member));
      expect((memberMine.data as Json[]).map((a) => a.approvalId)).not.toContain(card.approvalId);
      const byCase = await json(
        await s.call('GET', `/v1/approvals?caseId=${card.caseId}&status=pending`, s.member),
      );
      expect((byCase.data as Json[]).map((a) => a.approvalId)).toEqual([card.approvalId]);
      const one = await s.call('GET', `/v1/approvals/${card.approvalId}`, s.member);
      expect(ApprovalCardSchema.parse(await one.json()).approvalId).toBe(card.approvalId);
      await expectProblem(
        await s.call('GET', `/v1/approvals/${card.approvalId}`, s.outsider),
        403,
        'forbidden',
        'getApproval',
      );
      await expectProblem(
        await s.call('GET', '/v1/approvals?mine=maybe', s.member),
        400,
        'validation_failed',
        'listApprovals',
      );
    });

    it('approveApproval: only the required approver; a decided card is not pending', async () => {
      const card = await withApproval(131);
      const path = `/v1/approvals/${card.approvalId}/approve`;
      await expectProblem(
        await s.call('POST', path, s.member, {}),
        403,
        'forbidden',
        'approveApproval',
      );
      await expectProblem(
        await s.call('POST', path, s.lead, { extra: true }),
        400,
        'validation_failed',
        'approveApproval',
      );
      const ok = await s.call('POST', path, s.lead, { note: 'Fine' });
      expect(ok.status).toBe(200);
      const result = ApprovalDecisionResultSchema.parse(await ok.json());
      expect(result.approval).toMatchObject({
        status: 'approved',
        decision: { outcome: 'approved', note: 'Fine' },
      });
      expect(result.action.state).toBe('authorized');
      await expectProblem(
        await s.call('POST', path, s.lead, {}),
        409,
        'approval_not_pending',
        'approveApproval',
      );
    });

    it('rejectApproval needs a reason; takeOverApproval pauses the agent', async () => {
      const reject = await withApproval(132);
      await expectProblem(
        await s.call('POST', `/v1/approvals/${reject.approvalId}/reject`, s.lead, {}),
        400,
        'validation_failed',
        'rejectApproval',
      );
      const rejected = ApprovalDecisionResultSchema.parse(
        await (
          await s.call('POST', `/v1/approvals/${reject.approvalId}/reject`, s.lead, {
            reason: 'Too costly',
          })
        ).json(),
      );
      expect(rejected.action.state).toBe('rejected');

      const takeOver = await withApproval(133);
      const taken = await s.call(
        'POST',
        `/v1/approvals/${takeOver.approvalId}/take-over`,
        s.lead,
        {},
      );
      expect(taken.status).toBe(200);
      expect(ApprovalDecisionResultSchema.parse(await taken.json()).approval.status).toBe(
        'taken_over',
      );
      expect((await s.ops.cases.snapshot(context(), takeOver.caseId)).case.agentMode).toBe(
        'paused',
      );
    });

    it('batchApproveApprovals: per-item outcome', async () => {
      const a = await withApproval(134);
      const b = await withApproval(135);
      const res = await s.call('POST', '/v1/approvals/batch-approve', s.lead, {
        approvalIds: [a.approvalId, b.approvalId, 'apr_99999999'],
      });
      expect(res.status).toBe(200);
      expect(
        ((await json(res)).results as Json[]).map((r) => [r.ok, r.status, r.errorType]),
      ).toEqual([
        [true, 200, null],
        [true, 200, null],
        [false, 404, 'not_found'],
      ]);
      await expectProblem(
        await s.call('POST', '/v1/approvals/batch-approve', s.lead, { approvalIds: [] }),
        400,
        'validation_failed',
        'batchApproveApprovals',
      );
    });
  });
  describe('getSource', () => {
    const SRC = 'src_routetest01';
    beforeAll(async () => {
      const lineage = {
        sourceSystem: 'station' as const,
        sourceFile: null,
        sourceRecordId: null,
        sourcePath: null,
        snapshotAt: null,
        importBatchId: null,
        contentSha256: '0'.repeat(64),
      };
      const row = (id: string, visibility: string) => ({
        tenantId: TENANT,
        sourceLineage: lineage,
        id,
        sourceType: 'knowledge_article',
        system: 'station',
        title: `Source ${id}`,
        visibility,
        capturedAt: new Date(NOW),
        contentHash: `sha256:${'a'.repeat(64)}`,
        recordTable: 'test',
        recordId: id,
        content: { format: 'text' as const, text: 'Hello' },
      });
      await s.t.deps.db
        .insert(sources)
        .values([row(SRC, 'staff'), row('src_routerestr01', 'restricted')]);
    });

    it('returns the record with provenance; unknown, restricted and other-tenant look the same (404)', async () => {
      const ok = await s.call('GET', `/v1/sources/${SRC}`, s.member);
      expect(ok.status).toBe(200);
      expect(EvidenceSourceSchema.parse(await ok.json())).toMatchObject({
        source: { id: SRC },
        provenance: { system: 'station', version: 1 },
        content: { format: 'text', text: 'Hello' },
      });
      for (const [id, cookie] of [
        ['src_missing0001', s.member],
        ['src_routerestr01', s.member],
        [SRC, s.foreigner],
      ] as const)
        await expectProblem(
          await s.call('GET', `/v1/sources/${id}`, cookie),
          404,
          'not_found',
          'getSource',
        );
    });

    it('401 without a session', async () => {
      await expectProblem(
        await s.call('GET', `/v1/sources/${SRC}`, undefined),
        401,
        'unauthenticated',
        'getSource',
      );
    });
  });
});
