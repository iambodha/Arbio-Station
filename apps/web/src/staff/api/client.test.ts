import { describe, expect, it, vi } from 'vitest';
import * as C from '@arbio-station/contracts';
import { createApiClient } from './client';
import { Http, pathFor } from './http';
import { DEFAULT_QUERY } from '../operations/query';
import * as F from './fixtures.test-support';

function harness(overrides: Record<string, (init: RequestInit, url: URL) => Response> = {}) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'https://api.test');
    const route = Object.values(C.OPERATIONS).find(o => o.method.toUpperCase() === (init.method ?? 'GET') && new RegExp('^' + o.path.replace(/\{[^}]+\}/g, '[^/]+') + '$').test(url.pathname));
    if (!route) {
      if (init.method === 'POST' && /^\/v1\/cases\/[^/]+\/(actions|verify)$/.test(url.pathname)) {
        return F.json({ type: 'not_found', title: 'Not found', status: 404 }, 404);
      }
      throw new Error(`Unexpected request ${url.pathname}`);
    }
    const custom = overrides[route.operationId];
    if (custom) return custom(init, url);
    const bodies: Record<string, unknown> = { getMe: F.me, listCases: F.page([F.row]), getCaseWorkspace: F.workspace, listCopilotMessages: F.page([F.turn]), getSource: F.source,
      approveApproval: F.decision, modifyApproval: F.decision, rejectApproval: F.decision, takeOverApproval: F.decision,
      claimCase: F.commandResult, releaseCase: F.commandResult, escalateCase: F.commandResult, setCaseAgentMode: F.commandResult,
      cancelCase: F.commandResult, reopenCase: F.commandResult,
      addCaseNote: { id: 'nte_00000001', caseId: F.caseId, author: F.actor, text: 'Note', createdAt: F.at },
      proposeAction: F.action,
      searchHistoricalResolutions: F.page([]) };
    if (!(route.operationId in bodies)) throw new Error(`Unmocked ${route.operationId}`);
    const status = route.operationId === 'addCaseNote' || route.operationId === 'proposeAction' ? 201 : 200;
    return F.json(bodies[route.operationId], status, { ETag: '"case-v3-exact"' });
  });
  const client = createApiClient({ baseUrl: 'https://api.test', fetch: fetcher, retryMs: 1 });
  const last = () => { const [url, init] = fetcher.mock.calls.at(-1)!; return { url: String(url), init: init!, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined }; };
  return { client, fetcher, last };
}

describe('staff API request and response boundary', () => {
  it('loads identity, pages, deep-linked workspace history and source via operation paths', async () => {
    const { client, last } = harness();
    expect((await client.me()).id).toBe(F.me.actor.kind === 'staff' ? F.me.actor.staffId : '');
    expect(last()).toMatchObject({ url: 'https://api.test/v1/me', init: { method: 'GET', credentials: 'include' } });
    const result = await client.listCases({ ...DEFAULT_QUERY, search: ' cold & dark ', sort: 'dueAt', filters: { property: ['prp-000001', 'prp-000002'], priority: ['high', 'low'], aiState: ['degraded'], assignee: ['unassigned', 'staff-test0001'] } });
    const query = new URL(last().url).searchParams;
    expect(query.getAll('priority')).toEqual(['high', 'low']);
    expect(query.getAll('propertyIds')).toEqual(['prp-000001', 'prp-000002']);
    expect(query.getAll('assigneeIds')).toEqual(['unassigned', 'staff-test0001']);
    expect(query.get('aiState')).toBe('degraded'); expect(query.get('q')).toBe('cold & dark'); expect(query.get('sort')).toBe('sla'); expect(query.get('order')).toBe('asc');
    expect(result.data[0]).toMatchObject({ priority: 'medium', confidence: null });
    expect(result.meta).toEqual(F.page([]).meta);
    expect((await client.getWorkspace(F.caseId)).copilot[0]).toMatchObject({ text: 'Cold', role: 'station' });
    expect((await client.getSource(F.evidence.sourceId)).body).toBe('Temperature: 15C');
    expect(last().url).toBe(`https://api.test/v1/sources/${F.evidence.sourceId}`);
    expect(pathFor('getSource', { sourceId: 'id/with ?#' })).toBe('/v1/sources/id%2Fwith%20%3F%23');
  });
  it.each(['approve', 'modify', 'reject'] as const)('posts %s with the exact key and contract body', async decision => {
    const { client, last } = harness();
    await client.getWorkspace(F.caseId);
    await client.decide(F.approvalId, decision, { values: { text: 'Changed' }, note: 'Evidence checked' }, 'intent-key-1');
    expect(last().url).toBe(`https://api.test/v1/approvals/${F.approvalId}/${decision}`);
    expect(last().init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(last().headers.get('Idempotency-Key')).toBe('intent-key-1');
    expect(last().headers.get('Content-Type')).toBe('application/json');
    expect(last().body).toEqual(decision === 'approve' ? { note: 'Evidence checked' } : decision === 'reject' ? { reason: 'Evidence checked' } : { note: 'Evidence checked', input: { text: 'Changed', count: 2 } });
  });
  it('takes over the selected approval, without pretending to perform a case command', async () => {
    const { client, last } = harness();
    await client.takeOverApproval!(F.approvalId, 'takeover-key');
    expect(last().url).toBe(`https://api.test/v1/approvals/${F.approvalId}/take-over`);
    expect(last().body).toEqual({});
  });
  it.each([
    ['claim', 'claim', undefined, {}], ['release', 'release', { reason: 'Shift ended' }, { reason: 'Shift ended' }],
    ['escalate', 'escalate', { reason: 'safety', detail: 'Water leak' }, { reason: 'safety', detail: 'Water leak' }],
    ['takeOver', 'agent-mode', undefined, { mode: 'paused' }], ['handBack', 'agent-mode', { mode: 'assist' }, { mode: 'assist' }],
  ] as const)('uses exact case ETag for %s', async (cmd, segment, body, expected) => {
    const { client, last } = harness();
    await client.getWorkspace(F.caseId);
    await client.command(F.caseId, cmd, 'case-key-1', body);
    expect(last().url).toBe(`https://api.test/v1/cases/${F.caseId}/${segment}`);
    expect(last().headers.get('If-Match')).toBe('"case-v3-exact"');
    expect(last().headers.get('Idempotency-Key')).toBe('case-key-1');
    expect(last().body).toEqual(expected);
  });
  it('refreshes on a 412 and never retries an action automatically', async () => {
    const { client, fetcher } = harness({ claimCase: () => F.json({ type: 'version_conflict', title: 'Case changed', status: 412, requestId: 'req1' }, 412) });
    await client.getWorkspace(F.caseId);
    await expect(client.command(F.caseId, 'claim', 'case-key-1')).rejects.toMatchObject({ status: 412, requestId: 'req1' });
    await expect(client.command(F.caseId, 'claim', 'case-key-1')).rejects.toMatchObject({ status: 412, title: 'Refresh this case before acting' });
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/claim'))).toHaveLength(1);
  });
  it('requires reject and modify reasons, and refuses untyped field changes', async () => {
    const { client } = harness(); await client.getWorkspace(F.caseId);
    await expect(client.decide(F.approvalId, 'reject', {}, 'key-12345')).rejects.toMatchObject({ status: 422 });
    await expect(client.decide(F.approvalId, 'modify', { values: { count: '9' }, note: 'Check' }, 'key-12345')).rejects.toMatchObject({ status: 422 });
  });
  it('posts targeted feedback with required rationale and canonical field names', async () => {
    const feedback = { kind: 'missing_evidence', target: { kind: 'case_brief', id: F.caseId }, targetId: F.caseId, shouldHave: 'Inspect telemetry', why: 'Sensor disagrees' } as const;
    const { client, last } = harness({ createFeedback: init => F.json({ id: 'fbk_00000001', tenantId: F.me.tenant.id, runId: null, ...JSON.parse(String(init.body)), originalRecommendation: null, createdBy: F.actor, createdAt: F.at, laterOutcome: null }, 201) });
    await client.sendFeedback(F.caseId, feedback, 'feedback-key');
    expect(last().url).toBe('https://api.test/v1/feedback');
    expect(last().body).toEqual({ caseId: F.caseId, target: feedback.target, category: 'missing_context', correction: feedback.shouldHave, rationale: feedback.why });
  });
  it('follows and deduplicates two-page evidence, timeline and copilot previews', async () => {
    const { client, fetcher } = harness({ getCaseWorkspace: () => F.json({ ...F.workspace, evidence: F.page([F.evidence], 'e2'), timeline: F.page([F.timeline], 't2') }),
      listCaseEvidence: () => F.json(F.page([F.evidence, { ...F.evidence, evidenceId: 'evd_00000002' }])),
      listCaseTimeline: () => F.json(F.page([F.timeline, { ...F.timeline, id: 'event2' }])),
      listCopilotMessages: (_init, url) => F.json(url.searchParams.has('cursor') ? F.page([F.turn, { ...F.turn, id: 'trn_00000002' }]) : F.page([F.turn], 'm2')),
    });
    const ws = await client.getWorkspace(F.caseId);
    expect(ws.evidence).toHaveLength(2); expect(ws.timeline).toHaveLength(2); expect(ws.copilot).toHaveLength(2);
    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls).toContain(`https://api.test/v1/cases/${F.caseId}/evidence?cursor=e2`);
    expect(urls).toContain(`https://api.test/v1/cases/${F.caseId}/timeline?cursor=t2`);
  });
  it('exposes 501 as unavailable, malformed success as protocol failure, and 401 invalidation', async () => {
    const invalidated = vi.fn();
    const http = new Http({ fetch: vi.fn().mockResolvedValueOnce(F.json({ status: 200, title: 'Stub', type: 'not_implemented' }, 501)).mockResolvedValueOnce(F.json({ data: F.me })).mockResolvedValueOnce(F.json({}, 401)), onSessionInvalidated: invalidated });
    await expect(http.request('getMe', C.MeSchema)).rejects.toMatchObject({ status: 501, title: 'Endpoint not implemented yet', operationId: 'getMe' });
    await expect(http.request('getMe', C.MeSchema)).rejects.toMatchObject({ status: 502 });
    await expect(http.request('getMe', C.MeSchema)).rejects.toMatchObject({ status: 401 }); expect(invalidated).toHaveBeenCalledOnce();
  });
  it('streams final authoritative copilot answers with citations and flags, using the acceptance cursor', async () => {
    const frames = [F.frame('copilot.delta', { runId: F.runId, conversationId: F.turn.conversationId, turnId: F.turn.id, seq: 1, delta: 'Partial' }),
      F.frame('copilot.message', { runId: F.runId, conversationId: F.turn.conversationId, turn: F.turn, citations: [{ evidenceId: F.evidence.evidenceId, sourceId: F.evidence.sourceId, title: 'Temperature' }], unsupportedClaims: ['Unverified'], proposedActionIds: [F.action.id] }, 'opaque:2')];
    const { client, last, fetcher } = harness({ postCopilotMessage: () => F.json({ conversationId: F.turn.conversationId, turnId: F.turn.id, runId: F.runId, cursor: 'accepted:1' }, 202), streamCopilotEvents: () => F.sse(frames) });
    const events = [];
    for await (const e of client.askCopilot(F.caseId, { text: 'Why?' }, { idempotencyKey: 'ask-key-1', clientMessageId: 'trn_00000002' })) events.push(e);
    expect(events).toMatchObject([{ type: 'text', text: 'Partial' }, { type: 'done', message: { text: 'Cold', unsupportedClaims: ['Unverified'], proposedActionIds: [F.action.id] } }]);
    expect(last().headers.get('Last-Event-ID')).toBe('accepted:1');
    const post = fetcher.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({ clientMessageId: 'trn_00000002', text: 'Why?' });
    expect(new Headers(post[1]?.headers).get('Idempotency-Key')).toBe('ask-key-1');
    expect((await client.getWorkspace(F.caseId)).copilot[0]?.unsupportedClaims).toEqual(['Unverified']);
  });
  it('terminates a command run without inventing a final chat message', async () => {
    const { client, fetcher } = harness({ startAgentRun: () => F.json({ run: F.runSummary, cursor: 'accepted:2' }, 202), streamAgentRunEvents: () => F.sse([F.frame('run.completed', { run: F.run })]) });
    const events = []; for await (const e of client.askCopilot(F.caseId, { command: 'investigate' }, { idempotencyKey: 'command-key' })) events.push(e);
    expect(events).toEqual([{ type: 'result', runId: F.runId, summary: F.run.outcome.summary }]);
    const post = fetcher.mock.calls[0]!; expect(String(post[0])).toBe(`https://api.test/v1/cases/${F.caseId}/agent-runs`); expect(JSON.parse(String(post[1]?.body))).toEqual({ purpose: 'investigate' });
  });
  it('surfaces run failure and obtains only explicit planner guest reply drafts', async () => {
    const h = harness({ startAgentRun: () => F.json({ run: F.runSummary, cursor: 'ack:1' }, 202), streamAgentRunEvents: () => F.sse([F.frame('run.failed', { run: F.run })]) });
    const consume = async () => { for await (const _ of h.client.askCopilot(F.caseId, { command: 'investigate' })) { /* consume */ } };
    await expect(consume()).rejects.toMatchObject({ status: 503, title: 'Agent run failed' });
    const h2 = harness({ startAgentRun: () => F.json({ run: F.runSummary, cursor: 'ack:1' }, 202), streamAgentRunEvents: () => F.sse([F.frame('run.completed', { run: F.run })]), getAgentRun: () => F.json({ run: { ...F.run, outcome: { ...F.run.outcome, plan: { problemUpdate: null, evidenceNeeded: [], proposedActions: [], followups: [], confidence: 0.5, humanReason: null, humanReasonDetail: null, guestReply: { text: 'We are checking', language: 'en' } } } }, steps: [], evidence: [] }) });
    const events = []; for await (const e of h2.client.askCopilot(F.caseId, { command: 'draft_guest_reply' })) events.push(e);
    expect(events[0]).toEqual({ type: 'draft', draft: 'We are checking' });
  });
  it('accepts optional counts, validates plural filters, and aborts requests on disposal', async () => {
    const { client } = harness({ listCases: () => F.json({ ...F.page([F.row]), meta: { ...F.page([]).meta, total: 7, viewCounts: { all: 7 } } }) });
    expect((await client.listCases(DEFAULT_QUERY)).meta).toMatchObject({ total: 7, viewCounts: { all: 7 } });
    const query = C.operationById('listCases').query!;
    expect(query.safeParse({ propertyId: 'prp-000001', propertyIds: ['prp-000002'] }).success).toBe(false);
    expect(query.safeParse({ assignee: 'me', assigneeIds: ['unassigned'] }).success).toBe(false);
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
    }));
    const disposed = createApiClient({ fetch: fetcher });
    const pending = disposed.getSource(F.evidence.sourceId);
    disposed.dispose?.();
    await expect(pending).rejects.toThrow('Aborted');
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });
  it('orders same-timestamp timeline events deterministically (case.opened -> problem.opened -> turn)', async () => {
    const sameAt = '2026-11-28T09:00:00.000Z';
    const turnEvent = { ...F.timeline, id: 'trn_00000001.1', at: sameAt, kind: 'message' as const, title: 'Guest (web chat)', refs: { ...F.timeline.refs, turnId: F.turn.id, eventType: null } };
    const problemOpened = { ...F.timeline, id: 'evt_problem', at: sameAt, kind: 'link' as const, title: 'problem.opened', refs: { ...F.timeline.refs, eventType: 'problem.opened' } };
    const caseOpened = { ...F.timeline, id: 'evt_case', at: sameAt, kind: 'state_change' as const, title: 'case.opened', refs: { ...F.timeline.refs, eventType: 'case.opened' } };
    const { client } = harness({
      getCaseWorkspace: () => F.json({ ...F.workspace, timeline: F.page([turnEvent, problemOpened, caseOpened]) }, 200, { ETag: '"3"' }),
    });
    const ws = await client.getWorkspace(F.caseId);
    expect(ws.timeline.map(e => e.label)).toEqual(['case.opened', 'problem.opened', 'Guest (web chat)']);
  });
  it('hydrates empty workspace evidence via listCaseEvidence and fetches historical resolutions', async () => {
    const hit = C.HistoricalResolutionHitSchema.parse({
      sourceId: F.evidence.sourceId,
      resolutionId: 'res_00000001',
      signature: { category: 'heating_hot_water', objectLabel: 'Boiler', symptom: 'Fault F.28' },
      propertyId: null,
      unitId: null,
      summary: 'Reset failed; replacing ignition electrode solved F.28.',
      attemptedActions: ['Reset boiler', 'Replace electrode'],
      outcome: 'resolved',
      verified: true,
      occurredAt: F.at,
      timeToResolveMinutes: 55,
      cost: { amountMinor: 18000, currency: 'EUR' },
      score: 0.91,
      relevanceReason: 'Same boiler fault code',
    });
    const { client } = harness({
      getCaseWorkspace: () => F.json({ ...F.workspace, approvals: [], evidence: F.page([]) }, 200, { ETag: '"3"' }),
      listCaseEvidence: () => F.json(F.page([F.evidence])),
      searchHistoricalResolutions: () => F.json(F.page([hit])),
    });
    const ws = await client.getWorkspace(F.caseId);
    expect(ws.evidence).toHaveLength(1);
    expect(ws.historicalResolutions).toHaveLength(1);
    expect(ws.historicalResolutions?.[0]).toMatchObject({ summary: hit.summary, verified: true, cost: '€180.00' });
  });
  it('sends internal notes with If-Match and Idempotency-Key, lifecycle commands, and Copilot guest reply actions', async () => {
    const { client, fetcher } = harness();
    await client.getWorkspace(F.caseId);

    await client.addNote!(F.caseId, 'Checked breaker panel on site', 'note-key-1');
    const noteCall = fetcher.mock.calls.find(([url]) => String(url).endsWith(`/v1/cases/${F.caseId}/notes`))!;
    expect(new Headers(noteCall[1]?.headers).get('If-Match')).toBe('"case-v3-exact"');
    expect(new Headers(noteCall[1]?.headers).get('Idempotency-Key')).toBe('note-key-1');
    expect(JSON.parse(String(noteCall[1]?.body))).toEqual({ text: 'Checked breaker panel on site' });

    await client.command(F.caseId, 'cancel', 'cancel-key-1', { reason: 'guest_withdrew', note: 'Solved by guest' });
    const cancelCall = fetcher.mock.calls.find(([url]) => String(url).endsWith(`/v1/cases/${F.caseId}/cancel`))!;
    expect(JSON.parse(String(cancelCall[1]?.body))).toEqual({ reason: 'guest_withdrew', note: 'Solved by guest' });

    await client.sendGuestReply!(F.caseId, { text: 'Technician arrives at 16:00.' }, 'reply-key-1');
    const actionCall = fetcher.mock.calls.find(([url]) => String(url).endsWith('/v1/actions'))!;
    expect(new Headers(actionCall[1]?.headers).get('Idempotency-Key')).toBe('reply-key-1');
    expect(JSON.parse(String(actionCall[1]?.body))).toMatchObject({
      caseId: F.caseId,
      toolId: 'comms.send_guest_message',
      input: { text: 'Technician arrives at 16:00.' },
    });
  });
});
