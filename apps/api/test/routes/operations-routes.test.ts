import {
  ApprovalCardSchema,
  ApprovalDecisionResultSchema,
  actorRefOf,
  CaseCommandResultSchema,
  CaseNoteSchema,
  CaseWorkspaceSchema,
  ChangeNoticeFrameSchema,
  DomainEventFrameSchema,
  OperationsRowPageSchema,
  ProblemSchema,
  ResolutionSchema,
  SavedViewPageSchema,
  SavedViewSchema,
  VerificationResultSchema,
} from '@arbio-station/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { agentRuns } from '../../src/agent/schema.js';
import { caseHistory, caseSnapshots } from '../../src/cases/schema.js';
import {
  conversations,
  conversationTurns,
  guests,
  properties,
  reservations,
  units,
} from '../../src/db/evidence-schema.js';
import { toolOf } from '../../src/tools/registry.js';
import {
  action,
  context,
  fixture,
  NOW,
  nextEvent,
  problemOf,
  tool,
  worker,
} from '../cases/fixtures.js';
import { provision, signInWithTotp, staffSpec } from '../helpers/app.js';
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
      // Another team's member does not see these cases.
      const outsider = OperationsRowPageSchema.parse(
        await (await s.call('GET', `/v1/cases?propertyId=${property}`, s.outsider)).json(),
      );
      expect(outsider.data).toEqual([]);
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
      expect(workspace.evidence.data).toEqual([]);
      expect(workspace.allowedCommands).toBeDefined();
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

    it('getCaseWorkspace composes the first ranked evidence page', async () => {
      const item = {
        evidenceId: 'evd_test0001',
        sourceId: 'src_test0001',
        sourceType: 'device_event' as const,
        kind: 'other' as const,
        title: 'Radiator reading',
        excerpt: 'Radiator reported cold',
        relevanceReason: 'same case',
        score: null,
        rank: 1,
        visibility: 'staff' as const,
        sourceTimestamp: NOW,
        verifiedOutcome: null,
      };
      const spy = vi.spyOn(s.ops.contextService, 'rankEvidence').mockResolvedValue({
        data: [item],
        meta: { nextCursor: null, limit: 50, hasMore: false },
      });
      try {
        const res = await s.call('GET', '/v1/cases/cas_00000101', s.member);
        expect(res.status).toBe(200);
        const workspace = CaseWorkspaceSchema.parse(await res.json());
        expect(workspace.evidence.data).toEqual([item]);
        expect(spy).toHaveBeenCalledWith(
          expect.objectContaining({ tenantId: TENANT }),
          { caseId: 'cas_00000101' },
          { limit: 50 },
        );
      } finally {
        spy.mockRestore();
      }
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
      const memberCard = ApprovalCardSchema.parse(await one.json());
      expect(memberCard.approvalId).toBe(card.approvalId);
      expect(memberCard.allowedDecisions).toEqual([]);
      expect(memberCard.canTakeOver).toBe(false);
      const leadOne = await s.call('GET', `/v1/approvals/${card.approvalId}`, s.lead);
      const leadCard = ApprovalCardSchema.parse(await leadOne.json());
      expect(leadCard.allowedDecisions).toEqual(['approve', 'reject']);
      expect(leadCard.canTakeOver).toBe(true);
      const workspace = CaseWorkspaceSchema.parse(
        await (await s.call('GET', `/v1/cases/${card.caseId}`, s.lead)).json(),
      );
      expect(workspace.approvals.find((a) => a.approvalId === card.approvalId)).toMatchObject({
        allowedDecisions: ['approve', 'reject'],
        canTakeOver: true,
      });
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

  describe('Lane 4 hydration, case commands, saved views, modifyApproval & resolution history', () => {
    const lineage = (id: string) => ({
      sourceSystem: 'station' as const,
      sourceFile: 'test/routes/operations-routes.test.ts',
      sourceRecordId: id,
      sourcePath: null,
      snapshotAt: null,
      importBatchId: null,
      contentSha256: '0'.repeat(64),
    });

    it('hydrates getCaseWorkspace (stay, brief, plan, conversations, allowedCommands) and enriches/filters listCases', async () => {
      const db = s.t.deps.db;
      await db
        .insert(properties)
        .values([
          {
            tenantId: TENANT,
            id: 'cty-hydrate01',
            layer: 'city',
            parentId: null,
            pmsId: 'pms-cty-hydrate01',
            idReference: 'VIE-HYD',
            name: 'Vienna',
            cityName: 'Vienna',
            countryCode: 'AT',
            timeZone: 'Europe/Vienna',
            ordinal: 0,
            sourceLineage: lineage('cty-hydrate01'),
          },
          {
            tenantId: TENANT,
            id: 'prp-hydrate01',
            layer: 'property',
            parentId: 'cty-hydrate01',
            pmsId: 'pms-prp-hydrate01',
            idReference: 'ALP-1',
            name: 'Alpenblick Residence',
            fullAddress: 'Mariahilfer Str. 10',
            zipCode: '1060',
            cityName: 'Vienna',
            countryCode: 'AT',
            timeZone: 'Europe/Vienna',
            ordinal: 1,
            sourceLineage: lineage('prp-hydrate01'),
          },
          {
            tenantId: TENANT,
            id: 'bld-hydrate01',
            layer: 'building',
            parentId: 'prp-hydrate01',
            pmsId: 'pms-bld-hydrate01',
            idReference: 'ALP-1-A',
            name: 'Alpenblick Wing A',
            cityName: 'Vienna',
            countryCode: 'AT',
            timeZone: 'Europe/Vienna',
            ordinal: 2,
            sourceLineage: lineage('bld-hydrate01'),
          },
        ])
        .onConflictDoNothing();
      await db
        .insert(units)
        .values({
          tenantId: TENANT,
          id: 'unt-hydrate01',
          cityId: 'cty-hydrate01',
          propertyId: 'prp-hydrate01',
          buildingId: 'bld-hydrate01',
          pmsId: 'pms-unt-hydrate01',
          idReference: 'ALP-402',
          name: 'Suite 402',
          unitType: 'suite',
          locationInBuilding: '4th floor',
          maxOccupancy: 4,
          bedrooms: 2,
          maxPetsAllowed: 0,
          timeZone: 'Europe/Vienna',
          ordinal: 1,
          sourceLineage: lineage('unt-hydrate01'),
        })
        .onConflictDoNothing();
      await db
        .insert(guests)
        .values({
          tenantId: TENANT,
          id: 'gst_hydrate0001',
          fullName: 'Clara Lindner',
          firstName: 'Clara',
          lastName: 'Lindner',
          preferredLanguage: 'de',
          sourceLineage: lineage('gst_hydrate0001'),
        })
        .onConflictDoNothing();
      await db
        .insert(reservations)
        .values({
          tenantId: TENANT,
          id: 'rsv-hydrate01',
          unitId: 'unt-hydrate01',
          guestId: 'gst_hydrate0001',
          lifecycleState: 'during_stay',
          paymentState: 'paid',
          channelName: 'booking.com',
          arrivalDate: '2026-11-27',
          departureDate: '2026-12-01',
          checkInTime: '15:00',
          checkOutTime: '11:00',
          checkInAt: new Date('2026-11-27T14:00:00.000Z'),
          checkOutAt: new Date('2026-12-01T10:00:00.000Z'),
          timeZone: 'Europe/Vienna',
          adults: 2,
          children: 0,
          infants: 0,
          pets: 0,
          language: 'de',
          ordinal: 1,
          sourceLineage: lineage('rsv-hydrate01'),
        })
        .onConflictDoNothing();
      await db
        .insert(conversations)
        .values({
          tenantId: TENANT,
          id: 'cnv_hydrate0001',
          externalId: 'ext-hydrate-1',
          channel: 'whatsapp',
          status: 'active',
          reservationId: 'rsv-hydrate01',
          unitId: 'unt-hydrate01',
          guestId: 'gst_hydrate0001',
          language: 'de',
          startedAt: new Date(NOW),
          lastTurnAt: new Date(NOW),
          ordinal: 1,
          sourceLineage: lineage('cnv_hydrate0001'),
        })
        .onConflictDoNothing();
      await db
        .insert(conversationTurns)
        .values({
          tenantId: TENANT,
          id: 'trn_hydrate0001',
          revision: 1,
          conversationId: 'cnv_hydrate0001',
          ordinal: 1,
          speaker: 'guest',
          speakerName: 'Clara Lindner',
          textOriginal: 'Die Heizung im Wohnzimmer bleibt kalt.',
          language: 'de',
          observedAt: new Date(NOW),
          acceptedAt: new Date(NOW),
          sourceLineage: lineage('trn_hydrate0001'),
        })
        .onConflictDoNothing();

      const c = await s.seed(201, (snap) => {
        snap.case.title = 'Radiator cold in living room';
        snap.case.owner = { team: 'property_management_de', assigneeStaffId: null };
        snap.case.scope = {
          reservationIds: ['rsv-hydrate01'],
          unitIds: ['unt-hydrate01'],
          buildingId: 'bld-hydrate01',
          propertyId: 'prp-hydrate01',
        };
        const firstProb = snap.problems[0];
        if (firstProb) {
          firstProb.reservationId = 'rsv-hydrate01';
          firstProb.unitId = 'unt-hydrate01';
          firstProb.propertyId = 'prp-hydrate01';
        }
      });

      const runId = 'run_hydrate0001';
      await db.insert(agentRuns).values({
        tenantId: TENANT,
        runId,
        caseId: c.id,
        status: 'completed',
        triggerKind: 'manual',
        requestedBy: 'system:station',
        createdAt: NOW,
        run: {
          id: runId,
          tenantId: TENANT,
          caseId: c.id,
          conversationId: null,
          purpose: 'plan',
          trigger: { kind: 'manual', ref: null },
          status: 'completed',
          plannerId: 'rules@1',
          degraded: false,
          degradedReason: null,
          model: null,
          promptTemplateId: 'plan@1',
          policyVersion: 'operations@1',
          contextSnapshotId: null,
          budget: { maxModelCalls: 2, maxToolCalls: 4, maxCost: null, wallClockMs: 15000 },
          usage: { modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cost: null },
          instruction: null,
          requestedBy: { kind: 'system', id: 'station', displayName: null },
          createdAt: NOW,
          startedAt: NOW,
          finishedAt: NOW,
          outcome: {
            summary: 'Check bleed valve and dispatch heating technician if pressure is low.',
            plan: {
              problemUpdate: null,
              evidenceNeeded: [],
              proposedActions: [],
              followups: [],
              confidence: 0.86,
              humanReason: null,
              humanReasonDetail: null,
              guestReply: null,
            },
            proposedActionIds: [],
            error: null,
          },
        },
      });

      const wsRes = await s.call('GET', `/v1/cases/${c.id}`, s.member);
      expect(wsRes.status).toBe(200);
      const ws = CaseWorkspaceSchema.parse(await wsRes.json());
      expect(ws.stay?.guest?.fullName).toBe('Clara Lindner');
      expect(ws.stay?.unit?.name).toBe('Suite 402');
      expect(ws.stay?.property?.name).toBe('Alpenblick Residence');
      expect(ws.plan?.confidence).toBe(0.86);
      expect(ws.planRunId).toBe(runId);
      expect(ws.brief?.summary).toContain('Check bleed valve');
      expect(ws.allowedCommands).toContain('claim');
      expect(ws.allowedCommands).toContain('takeOver');
      expect(ws.conversations.map((cv) => cv.id)).toContain('cnv_hydrate0001');
      expect(ws.case.conversationIds).toContain('cnv_hydrate0001');
      expect(ws.recentTurns.map((t) => t.text.original)).toContain(
        'Die Heizung im Wohnzimmer bleibt kalt.',
      );

      // listCases enrichment + propertyIds, assigneeIds, aiState, q (guest name), sort, needs_me & viewCounts
      const listRes = await s.call(
        'GET',
        `/v1/cases?propertyIds=prp-hydrate01&assigneeIds=unassigned&aiState=idle&q=Clara&sort=confidence`,
        s.member,
      );
      expect(listRes.status).toBe(200);
      const page = OperationsRowPageSchema.parse(await listRes.json());
      expect(page.data).toHaveLength(1);
      expect(page.data[0]).toMatchObject({
        caseId: c.id,
        property: { id: 'prp-hydrate01', name: 'Alpenblick Residence' },
        unit: { id: 'unt-hydrate01', name: 'Suite 402' },
        guest: { reservationId: 'rsv-hydrate01', displayName: 'Clara Lindner' },
        confidence: 0.86,
        channel: 'whatsapp',
      });
      expect(page.meta.total).toBe(1);
      expect(page.meta.viewCounts?.needs_me).toBe(1);

      const needsMe = OperationsRowPageSchema.parse(
        await (
          await s.call('GET', '/v1/cases?propertyIds=prp-hydrate01&view=needs_me', s.member)
        ).json(),
      );
      expect(needsMe.data.map((r) => r.caseId)).toEqual([c.id]);

      for (const sortKey of ['title', 'property', 'updated_at']) {
        const sortedRes = await s.call(
          'GET',
          `/v1/cases?propertyIds=prp-hydrate01&sort=${sortKey}`,
          s.member,
        );
        expect(sortedRes.status).toBe(200);
      }
    });

    it('supports claim, release, agent-mode, handover/accept/decline, addCaseNote If-Match, and saved views CRUD', async () => {
      const c = await s.seed(202, (snap) => {
        snap.case.owner = { team: 'property_management_de', assigneeStaffId: null };
      });

      // Stale If-Match on addCaseNote -> 412
      await expectProblem(
        await s.call(
          'POST',
          `/v1/cases/${c.id}/notes`,
          s.member,
          { text: 'Stale note' },
          { 'if-match': '"1"' },
        ),
        412,
        'version_conflict',
        'addCaseNote',
      );
      const noteOk = await s.call(
        'POST',
        `/v1/cases/${c.id}/notes`,
        s.member,
        { text: 'Fresh note' },
        { 'if-match': `"${c.version}"` },
      );
      expect(noteOk.status).toBe(201);

      // Claim & release
      const claimed = await s.call('POST', `/v1/cases/${c.id}/claim`, s.member, {});
      expect(claimed.status).toBe(200);
      expect(
        CaseCommandResultSchema.parse(await claimed.json()).case.owner.assigneeStaffId,
      ).toBeTruthy();

      const released = await s.call('POST', `/v1/cases/${c.id}/release`, s.member, {
        reason: 'Going off shift',
      });
      expect(released.status).toBe(200);
      expect(
        CaseCommandResultSchema.parse(await released.json()).case.owner.assigneeStaffId,
      ).toBeNull();

      // Agent mode
      const paused = await s.call('POST', `/v1/cases/${c.id}/agent-mode`, s.member, {
        mode: 'paused',
        reason: 'Taking over manually',
      });
      expect(paused.status).toBe(200);
      expect(CaseCommandResultSchema.parse(await paused.json()).case.agentMode).toBe('paused');

      // Handover -> decline -> handover -> accept by receiving team (s.outsider is guest_comm_de_at)
      const handover1 = await s.call('POST', `/v1/cases/${c.id}/handover`, s.member, {
        toTeam: 'guest_comm_de_at',
        reason: 'Guest communication follow-up needed',
      });
      expect(handover1.status).toBe(200);
      expect(
        CaseCommandResultSchema.parse(await handover1.json()).case.pendingHandover?.toTeam,
      ).toBe('guest_comm_de_at');

      // Receiving team can view & decline pending handover
      const outsiderView = await s.call('GET', `/v1/cases/${c.id}`, s.outsider);
      expect(outsiderView.status).toBe(200);
      const declined = await s.call('POST', `/v1/cases/${c.id}/handover/decline`, s.outsider, {
        reason: 'Repair still open with PM',
      });
      expect(declined.status).toBe(200);
      expect(CaseCommandResultSchema.parse(await declined.json()).case.pendingHandover).toBeNull();

      const handover2 = await s.call('POST', `/v1/cases/${c.id}/handover`, s.member, {
        toTeam: 'guest_comm_de_at',
        reason: 'Repair done, send guest follow-up',
      });
      expect(handover2.status).toBe(200);
      const accepted = await s.call('POST', `/v1/cases/${c.id}/handover/accept`, s.outsider, {});
      expect(accepted.status).toBe(200);
      expect(CaseCommandResultSchema.parse(await accepted.json()).case.owner.team).toBe(
        'guest_comm_de_at',
      );

      // Saved views create (201), list, delete (204)
      const createdRes = await s.call('POST', '/v1/case-views', s.member, {
        name: 'Urgent Berlin',
        query: { priority: ['urgent'], sort: 'priority' },
        shared: true,
      });
      expect(createdRes.status).toBe(201);
      const createdView = SavedViewSchema.parse(await createdRes.json());
      expect(createdView).toMatchObject({ name: 'Urgent Berlin', builtIn: false, shared: true });

      const listedViews = SavedViewPageSchema.parse(
        await (await s.call('GET', '/v1/case-views', s.member)).json(),
      );
      expect(listedViews.data.some((v) => v.id === createdView.id)).toBe(true);

      await expectProblem(
        await s.call('DELETE', '/v1/case-views/vw_builtinall', s.member),
        403,
        'forbidden',
        'deleteSavedView',
      );
      const delRes = await s.call('DELETE', `/v1/case-views/${createdView.id}`, s.member);
      expect(delRes.status).toBe(204);
      await expectProblem(
        await s.call('DELETE', `/v1/case-views/${createdView.id}`, s.member),
        404,
        'not_found',
        'deleteSavedView',
      );
    });

    it('modifyApproval validates editableFields and policy limits; confirmFix resolves from investigating and records history', async () => {
      const originalToolFn = s.ops.cases.options.tool;
      (s.ops.cases.options as { tool?: typeof originalToolFn }).tool = (id) =>
        toolOf(id) ?? tool(id, id === 'maintenance.test_change' ? 'approval' : 'safe_auto');
      try {
        // Seed a guest_comm_de_at case with compensation approval card (editable amountEur & reason)
        const rawGc = fixture(203);
        rawGc.case.owner = { team: 'guest_comm_de_at', assigneeStaffId: null };
        let gcCase = (
          await s.ops.cases.execute(
            worker(),
            rawGc.case.id,
            { type: 'open', case: rawGc.case, problem: problemOf(rawGc) },
            { ifMatch: 0 },
          )
        ).case;
        const gcSnap = await s.ops.cases.snapshot(worker(), gcCase.id);
        const compAction = {
          ...action(gcSnap, 'payments.offer_compensation'),
          id: 'act_comp000203',
          idempotencyKey: 'action:comp000203',
          input: {
            reservationId: 'rsv-000000000001',
            amountEur: 80,
            reason: 'Cold radiator inconvenience',
          },
        };
        gcCase = (
          await s.ops.cases.execute(
            worker(),
            gcCase.id,
            { type: 'propose_action', action: compAction },
            { ifMatch: gcCase.version },
          )
        ).case as typeof gcCase;
        await s.ops.cases.execute(
          worker(),
          gcCase.id,
          { type: 'authorize_action', actionId: compAction.id },
          { ifMatch: gcCase.version },
        );
        const card = (await s.ops.cases.snapshot(worker(), gcCase.id)).approvals[0];
        if (!card) throw new Error('expected approval card');

        const gcStaff = await signInWithTotp(
          s.t,
          await provision(
            s.t,
            staffSpec({ team: 'guest_comm_de_at', role: 'member', tenantId: TENANT }),
          ),
        );

        // Viewer decoration shows modify is allowed because editableFields is non-empty
        const gotCard = ApprovalCardSchema.parse(
          await (await s.call('GET', `/v1/approvals/${card.approvalId}`, gcStaff)).json(),
        );
        expect(gotCard.allowedDecisions).toEqual(['approve', 'modify', 'reject']);
        expect(gotCard.editableFields?.map((f) => f.key).sort()).toEqual(['amountEur', 'reason']);

        // Editing immutable reservationId to another reservation is forbidden
        await expectProblem(
          await s.call('POST', `/v1/approvals/${card.approvalId}/modify`, gcStaff, {
            input: { reservationId: 'rsv-other999999', amountEur: 60 },
            note: 'Wrong reservation',
          }),
          403,
          'forbidden',
          'modifyApproval',
        );

        // Increasing compensation to 250 EUR exceeds guest_comm_de_at authority (needs guest_experience)
        await expectProblem(
          await s.call('POST', `/v1/approvals/${card.approvalId}/modify`, gcStaff, {
            input: { amountEur: 250 },
            note: 'Too high for GC',
          }),
          403,
          'forbidden',
          'modifyApproval',
        );

        // Valid modification within authority (60 EUR) approves with status 'modified' and moves case out of needs_human
        const modOk = await s.call('POST', `/v1/approvals/${card.approvalId}/modify`, gcStaff, {
          input: { amountEur: 60, reason: 'Adjusted goodwill credit' },
          note: 'Approved at 60 EUR',
        });
        expect(modOk.status).toBe(200);
        const modRes = ApprovalDecisionResultSchema.parse(await modOk.json());
        expect(modRes.approval.status).toBe('modified');
        expect(modRes.approval.decision).toMatchObject({
          outcome: 'modified',
          note: 'Approved at 60 EUR',
          modifiedInput: {
            reservationId: 'rsv-000000000001',
            amountEur: 60,
            reason: 'Adjusted goodwill credit',
          },
        });
        expect(modRes.action.state).toBe('authorized');
        expect(modRes.action.input).toMatchObject({ amountEur: 60 });
        const afterDecision = await s.ops.cases.snapshot(worker(), gcCase.id);
        expect(afterDecision.case.state).toBe('investigating');

        // Staff confirmFix directly from 'investigating' (without prior report_fix) -> 'resolved' + history recorded
        const fixRes = await s.call('POST', `/v1/cases/${gcCase.id}/confirm-fix`, gcStaff, {
          method: 'human_override',
          summary: 'Technician bled radiator and guest confirmed heat restored',
        });
        expect(fixRes.status).toBe(200);
        const verified = VerificationResultSchema.parse(await fixRes.json());
        expect(verified.case.state).toBe('resolved');

        const historyHits = await s.ops.historyService.searchResolutions(context(), {
          q: 'radiator',
          category: 'equipment',
        });
        expect(historyHits.data.some((h) => h.resolutionId === verified.resolution.id)).toBe(true);
      } finally {
        (s.ops.cases.options as { tool?: typeof originalToolFn }).tool = originalToolFn;
      }
    });
  });
});
