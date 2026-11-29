import { systemClock } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TurnInterpretationOutput } from '../../src/agent/index.js';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import { operationsOf } from '../../src/composition/operations.js';
import { conversationEvents, conversationSessions } from '../../src/conversations/schema.js';
import { importArbioPack } from '../../src/data/import/index.js';
import { loadEnv } from '../../src/env.js';
import { type FakeResponder, fakeError } from '../../src/llm/index.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { dataOf, fakeGateway, planJson } from '../agent/plans.js';
import { TEST_CIPHER } from '../evidence/fixture.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';
import { type Frame, readFrames } from '../routes/support.js';

/**
 * THE golden path, over HTTP through the real services (W1 pack import, W2 interpretation +
 * planner, W3a correlation/cases/policy, conversations): a guest says "the heating in my
 * apartment is not working and it's freezing" → POST /v1/conversations/:id/turns (202) → central
 * interpretTurn → correlation → case with a problem + planner run with proposals/approval card →
 * GET /v1/cases + workspace (transcript in the timeline) → conversation SSE → honest
 * acknowledgement. Only the model is fake (FakeProvider).
 */

const S01 = 'rsv-3eeb36b503f1';
const S09 = 'rsv-c3c3c18f9dec';
const HEATING = "the heating in my apartment is not working and it's freezing";
const TWO = 'the heating is broken and the front door lock is blinking red';
const OBSERVED_AT = '2026-11-29T08:00:00.000Z';
const PASSED = "I've passed this to the team; they're reviewing it.";

const mention = (
  ref: string,
  m: Pick<
    TurnInterpretationOutput['problems'][number],
    'category' | 'object' | 'room' | 'symptom' | 'quote'
  >,
): TurnInterpretationOutput['problems'][number] => ({
  ref,
  since: null,
  vulnerableGuests: false,
  status: 'reported',
  safetyRisk: false,
  ...m,
});

const heating = mention('p1', {
  category: 'heating_hot_water',
  object: { kind: 'building_system', label: 'heating' },
  room: null,
  symptom: 'not working',
  quote: HEATING,
});
const lock = mention('p2', {
  category: 'access',
  object: { kind: 'device', label: 'front door lock' },
  room: 'entrance',
  symptom: 'blinking red',
  quote: 'the front door lock is blinking red',
});

const INTERPRETATIONS: Readonly<Record<string, TurnInterpretationOutput>> = {
  [HEATING]: {
    problems: [heating],
    intents: [{ kind: 'report_problem', problemRef: 'p1', text: HEATING }],
    language: 'en',
    urgency: 'high',
  },
  [TWO]: {
    problems: [{ ...heating, quote: 'the heating is broken' }, lock],
    intents: [
      { kind: 'report_problem', problemRef: 'p1', text: 'the heating is broken' },
      { kind: 'report_problem', problemRef: 'p2', text: 'the front door lock is blinking red' },
    ],
    language: 'en',
    urgency: 'high',
  },
};

/** New guest cases run in `assist` mode (human in the loop): the work order needs a tap. */
const PLANS: Readonly<Record<string, readonly string[]>> = {
  heating_hot_water: ['maintenance.create_work_order'],
  access: ['locks.resend_access_code', 'locks.remote_unlock'],
};

const respond: FakeResponder = (req) => {
  const data = dataOf(req.messages.at(-1)?.content ?? '') as {
    triggerTurn?: { text?: string };
    case?: { category?: string } | null;
    evidence?: { evidenceId: string }[];
    stay?: { reservationId: string | null; unitId: string | null } | null;
  };
  if (req.schemaName === 'TurnInterpretation')
    return INTERPRETATIONS[data.triggerTurn?.text ?? ''] ?? fakeError('invalid_output');
  if (req.schemaName === 'Plan') {
    const evidenceIds = (data.evidence ?? []).slice(0, 2).map((e) => e.evidenceId);
    const scope = { reservationId: data.stay?.reservationId, unitId: data.stay?.unitId };
    return planJson({
      proposedActions: (PLANS[data.case?.category ?? ''] ?? []).map((toolId) => ({
        toolId,
        input: {
          ...scope,
          ...(toolId.startsWith('maintenance.')
            ? { description: 'Repair the heating' }
            : { lockId: 'slk-test-1' }),
        },
        rationale: 'The guest reported this problem in the current turn',
        evidenceIds,
        expectedOutcome: 'The guest problem is handled',
      })),
    });
  }
  return fakeError('provider_error', `unexpected task ${req.schemaName}`);
};

describe('golden path: guest turn → central case → operations sheet + workspace → honest ack', () => {
  let t: TestApp;
  let staff: string;
  let tokenS01: string;
  let tokenS09: string;
  let turnSeq = 0;
  const turnId = () => `trn_golden${String(++turnSeq).padStart(6, '0')}`;

  beforeAll(async () => {
    const env = loadEnv(testEnvVars());
    const guestTokens = createGuestTokens({
      secret: env.guestTokenSecret,
      clock: systemClock,
      checkOutOf: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    t = await createTestApp({
      guestTokens,
      operations: { gateway: fakeGateway(respond).gateway, cipher: TEST_CIPHER },
    });
    await importArbioPack(t.database.db, { dataDir: DEFAULT_DATA_DIR, cipher: TEST_CIPHER });
    // New guest cases go to Guest Communication (DE/AT); a lead of that team works the sheet.
    staff = await signInWithTotp(t, await provision(t, staffSpec({ role: 'lead' })));
    tokenS01 = (await guestTokens.issue(S01)).token;
    tokenS09 = (await guestTokens.issue(S09)).token;
  }, 120_000);
  afterAll(async () => {
    await t?.close();
  });

  const guest = (token: string) => ({ authorization: `Bearer ${token}` });
  const open = async (token: string) => {
    const res = await jsonRequest(
      t,
      'POST',
      '/v1/conversations',
      { channel: 'voice', language: 'en', provider: { name: 'gemini_live', sessionRef: 'sess-1' } },
      undefined,
      { ...guest(token), 'idempotency-key': `open-${turnSeq}-${Math.random()}` },
    );
    expect(res.status).toBe(201);
    return (await res.json()) as {
      conversation: { id: string; scope: { reservationId: string; verification: string } };
      eventsCursor: string;
    };
  };
  it('streams all 1205 historical frames and a concurrent live append in cursor order', async () => {
    const { conversation } = await open(tokenS01);
    const session = (await t.database.db.select().from(conversationSessions)).find(
      (row) => row.conversationId === conversation.id,
    );
    if (!session) throw new Error('expected a conversation session row');
    const occurredAt = new Date().toISOString();
    const rows = Array.from({ length: 1205 }, (_, i) => ({
      tenantId: session.tenantId,
      conversationId: conversation.id,
      seq: i + 1,
      type: 'run.started',
      occurredAt,
      frame: {
        id: String(i + 1),
        eventId: `evt_backlog${i + 1}`,
        resource: 'run' as const,
        action: 'started' as const,
        type: 'run.started' as const,
        occurredAt,
        data: { runId: 'run-backlog' },
      },
    }));
    await t.database.db.insert(conversationEvents).values(rows);
    let appended: Promise<Response> | undefined;
    const response = await t.request(`/v1/conversations/${conversation.id}/events`, {
      headers: { ...guest(tokenS01), 'last-event-id': '0' },
    });
    const frames = await readFrames(response, (received) => {
      if (received.length >= 1000 && !appended) {
        appended = jsonRequest(
          t,
          'POST',
          `/v1/conversations/${conversation.id}/end`,
          { reason: 'completed' },
          undefined,
          { ...guest(tokenS01), 'idempotency-key': `end-${conversation.id}` },
        );
      }
      return received.some((frame) => frame.id === '1206');
    });
    expect((await appended)?.status).toBe(200);
    expect(frames.map((frame) => Number(frame.id))).toEqual(
      Array.from({ length: 1206 }, (_, i) => i + 1),
    );
  }, 120_000);

  const say = (token: string, conversationId: string, id: string, original: string, rev = 1) =>
    jsonRequest(
      t,
      'POST',
      `/v1/conversations/${conversationId}/turns`,
      {
        schemaVersion: 1,
        turnId: id,
        revision: rev,
        speaker: 'guest',
        text: { original, language: 'en' },
        final: true,
        observedAt: OBSERVED_AT,
      },
      undefined,
      { ...guest(token), 'idempotency-key': `${id}:${rev}` },
    );

  it('heating report → 202 with case/run ids → case in /v1/cases and the workspace (transcript), SSE, honest ack', async () => {
    const { conversation } = await open(tokenS01);
    expect(conversation.scope).toMatchObject({ reservationId: S01, verification: 'verified' });

    // The guest-safe conversation stream, opened before the turn.
    const stream = t.request(`/v1/conversations/${conversation.id}/events`, {
      headers: guest(tokenS01),
    });

    const id = turnId();
    const res = await say(tokenS01, conversation.id, id, HEATING);
    expect(res.status).toBe(202);
    const ack = (await res.json()) as {
      duplicate: boolean;
      caseIds: string[];
      problemIds: string[];
      runId: string | null;
      acknowledgement: { text: string; language: string } | null;
    };
    expect(ack.duplicate).toBe(false);
    expect(ack.caseIds).toHaveLength(1);
    expect(ack.problemIds).toHaveLength(1);
    expect(ack.runId).toMatch(/^run_/);
    // Honest: passed to the team, nothing about technicians or outcomes.
    expect(ack.acknowledgement).toEqual({ text: PASSED, language: 'en' });
    const [caseId] = ack.caseIds;

    await operationsOf(t.deps).conversations.idle();

    // Operations sheet.
    const sheet = await jsonRequest(t, 'GET', '/v1/cases', undefined, staff);
    expect(sheet.status).toBe(200);
    const rows = ((await sheet.json()) as { data: { caseId: string; category: string }[] }).data;
    expect(rows.find((r) => r.caseId === caseId)).toMatchObject({ category: 'heating_hot_water' });

    // Case workspace: problem, transcript (turn + timeline message), planner run, approval card.
    const ws = await jsonRequest(t, 'GET', `/v1/cases/${caseId}/workspace`, undefined, staff);
    expect(ws.status).toBe(200);
    const workspace = (await ws.json()) as {
      case: { scope: { reservationIds: string[] }; state: string };
      problems: { fingerprint: { object: { label: string } } }[];
      conversations: { id: string; channel: string }[];
      recentTurns: { id: string; speaker: string; text: { original: string } }[];
      timeline: {
        data: { kind: string; detail: string | null; refs: { turnId: string | null } }[];
      };
      actions: { action: { toolId: string; state: string } }[];
      approvals: unknown[];
      agent: { lastRun: { runId: string; status: string } | null };
    };
    expect(workspace.case.scope.reservationIds).toEqual([S01]);
    expect(workspace.problems.map((p) => p.fingerprint.object.label)).toEqual(['heating']);
    expect(workspace.conversations.map((c) => [c.id, c.channel])).toEqual([
      [conversation.id, 'voice'],
    ]);
    expect(workspace.recentTurns.map((r) => [r.speaker, r.text.original])).toEqual([
      ['guest', HEATING],
      ['assistant', PASSED],
    ]);
    const message = workspace.timeline.data.find(
      (i) => i.kind === 'message' && i.refs.turnId === id,
    );
    expect(message?.detail).toBe(HEATING);
    expect(workspace.agent.lastRun).toMatchObject({ runId: ack.runId, status: 'completed' });
    expect(workspace.actions.map((a) => [a.action.toolId, a.action.state])).toEqual([
      ['maintenance.create_work_order', 'awaiting_approval'],
    ]);
    expect(workspace.approvals).toHaveLength(1);
    expect(workspace.case.state).toBe('needs_human');
    const canonical = await jsonRequest(t, 'GET', `/v1/cases/${caseId}`, undefined, staff);
    expect(canonical.status).toBe(200);
    expect(await canonical.json()).toEqual(workspace);
    expect(canonical.headers.get('etag')).toBe(ws.headers.get('etag'));

    // The conversation stream: accepted → linked → run → approval → completed → case update.
    const frames = await readFrames(await stream, (f: readonly Frame[]) =>
      f.some((x) => x.event === 'case.updated'),
    );
    const types = frames.map((f) => f.event);
    const reply = frames.find((frame) => frame.event === 'response.final');
    if (reply) expect((reply.data.data as { sourceTurnId: string }).sourceTurnId).toBe(id);
    expect(types.slice(0, 3)).toEqual(['turn.accepted', 'case.linked', 'run.started']);
    expect(types).toContain('approval.required');
    expect(types).toContain('run.completed');
    const linked = frames.find((f) => f.event === 'case.linked')?.data as {
      data: { caseId: string; guestCase: Record<string, unknown> };
    };
    expect(linked.data.caseId).toBe(caseId);
    // Guest-safe: no tool ids or inputs anywhere in the guest stream.
    expect(JSON.stringify(frames)).not.toMatch(/remote_unlock|create_work_order|reservationId/);

    // Staff case stream replays the case events (live part of the workspace).
    const caseStream = await jsonRequest(t, 'GET', `/v1/cases/${caseId}/events`, undefined, staff);
    const caseFrames = await readFrames(caseStream, (f) =>
      f.some((x) => x.event === 'case.opened'),
    );
    expect(caseFrames.map((f) => f.event)).toContain('case.opened');
  }, 120_000);

  it('a replayed turn is accepted once (same ack, no second case)', async () => {
    const { conversation } = await open(tokenS01);
    const id = turnId();
    const first = (await (await say(tokenS01, conversation.id, id, TWO)).json()) as {
      caseIds: string[];
    };
    const again = await say(tokenS01, conversation.id, id, TWO);
    expect(again.status).toBe(202);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    const replay = (await again.json()) as { duplicate: boolean; caseIds: string[] };
    expect(replay).toMatchObject({ duplicate: false, caseIds: first.caseIds });
    // Multi-intent: both problems reached central intact, as separate cases.
    expect(first.caseIds).toHaveLength(2);
    // Same key, different body → refused, never silently re-processed.
    const changed = await say(tokenS01, conversation.id, id, `${TWO}!`);
    expect(changed.status).toBe(422);
    await operationsOf(t.deps).conversations.idle();
    const turns = await jsonRequest(
      t,
      'GET',
      `/v1/conversations/${conversation.id}/turns`,
      undefined,
      undefined,
      guest(tokenS01),
    );
    const data = ((await turns.json()) as { data: { id: string; speaker: string }[] }).data;
    expect(data.filter((d) => d.id === id)).toHaveLength(1);
  }, 120_000);

  it("a token for stay B cannot read or write stay A's conversation", async () => {
    const { conversation } = await open(tokenS01);
    const paths = ['', '/turns', '/status', '/events'];
    for (const p of paths) {
      const res = await jsonRequest(
        t,
        'GET',
        `/v1/conversations/${conversation.id}${p}`,
        undefined,
        undefined,
        guest(tokenS09),
      );
      expect(res.status).toBe(404);
    }
    const write = await say(tokenS09, conversation.id, turnId(), HEATING);
    expect(write.status).toBe(404);
  }, 120_000);
});
