import {
  GuestCaseDetailSchema,
  GuestCasePageSchema,
  GuestRequestSchema,
  GuestStaySchema,
  GuestStreamEventSchema,
  TurnAckSchema,
} from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import { operationsOf } from '../../src/composition/operations.js';
import type { Database } from '../../src/db/client.js';
import { reservations } from '../../src/db/evidence-schema.js';
import { loadEnv } from '../../src/env.js';
import { bindGuestService } from '../../src/guest/routes.js';
import type { StationHolder } from '../../src/station/holder.js';
import { importedDatabase, TEST_CIPHER } from '../evidence/fixture.js';
import { createTestApp, ORIGIN, type TestApp } from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';
import { ANNA, DANIEL, makeService, NOW, openCase, SARAH } from './fixtures.js';

/** The HTTP shell of /v1/guest/*: op() authorization, tenant binding, problem+json, contract checks. */
describe('/v1/guest/* over HTTP', () => {
  let imported: Database;
  let t: TestApp;
  const tokens: Record<string, string> = {};
  let sarahCase: string;
  let annaCase: string;

  beforeAll(async () => {
    ({ database: imported } = await importedDatabase());
    const db = imported.db;
    const checkOut = new Map(
      (
        await db.select({ id: reservations.id, at: reservations.checkOutAt }).from(reservations)
      ).map((r) => [r.id, r.at] as const),
    );
    const clock = { now: () => new Date(NOW) };
    const env = loadEnv(testEnvVars());
    t = await createTestApp({
      db,
      clock,
      guestTokens: createGuestTokens({
        secret: env.guestTokenSecret,
        clock,
        checkOutOf: (id) => checkOut.get(id),
      }),
    });
    const { service, cases } = makeService(db);
    bindGuestService(t.deps, service);
    annaCase = (await openCase(db, cases, ANNA)).id;
    sarahCase = (await openCase(db, cases, SARAH)).id;
    for (const r of [ANNA, SARAH]) tokens[r] = (await t.deps.guestTokens.issue(r)).token;
  });
  afterAll(async () => {
    await t?.close();
    await imported?.close();
  });

  const get = (path: string, token?: string) =>
    t.request(path, {
      headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  const post = (
    path: string,
    body: unknown,
    token: string,
    key = `key-${Math.random()}`.slice(0, 40),
  ) =>
    t.request(path, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': key.replace(/[^A-Za-z0-9_.:-]/g, 'x'),
      },
      body: JSON.stringify(body),
    });

  it('serves the stay of the token holder, validated against the contract, never cached', async () => {
    const res = await get('/v1/guest/stay', tokens[ANNA]);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const stay = GuestStaySchema.parse(await res.json());
    expect(stay.reservationId).toBe(ANNA);
  });

  it('denies without a guest token (401 problem+json)', async () => {
    const res = await get('/v1/guest/stay');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    expect(await res.json()).toMatchObject({
      type: 'guest_token_invalid',
      operationId: 'getGuestStay',
    });
  });

  it("guest A can never read guest B's case (404, not 403: no existence oracle)", async () => {
    const own = await get(`/v1/guest/cases/${annaCase}`, tokens[ANNA]);
    expect(own.status).toBe(200);
    expect(GuestCaseDetailSchema.parse(await own.json()).case.caseId).toBe(annaCase);
    const other = await get(`/v1/guest/cases/${sarahCase}`, tokens[ANNA]);
    expect(other.status).toBe(404);
    expect(await other.json()).toMatchObject({ type: 'not_found' });
    const list = GuestCasePageSchema.parse(
      await (await get('/v1/guest/cases', tokens[ANNA])).json(),
    );
    expect(list.data.map((c) => c.caseId)).toEqual([annaCase]);
  });

  it('creates and cancels a request (202 / 200) and requires an Idempotency-Key', async () => {
    const missingKey = await t.request('/v1/guest/requests', {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${tokens[ANNA]}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ kind: 'other', text: 'A baby cot please' }),
    });
    expect(missingKey.status).toBe(400);
    const created = await post(
      '/v1/guest/requests',
      { kind: 'other', text: 'A baby cot please' },
      tokens[ANNA] ?? '',
      'http-req-0001',
    );
    expect(created.status).toBe(202);
    const req = GuestRequestSchema.parse(await created.json());
    const foreign = await post(
      `/v1/guest/requests/${req.id}/cancel`,
      {},
      tokens[SARAH] ?? '',
      'http-cancel-01',
    );
    expect(foreign.status).toBe(404);
    const cancelled = await post(
      `/v1/guest/requests/${req.id}/cancel`,
      {},
      tokens[ANNA] ?? '',
      'http-cancel-02',
    );
    expect(cancelled.status).toBe(200);
    expect(GuestRequestSchema.parse(await cancelled.json()).status).toBe('cancelled');
  });

  it('a reply is 501 until the conversations module is wired; the backup code is policy-gated', async () => {
    const reply = await post(
      `/v1/guest/cases/${annaCase}/replies`,
      { kind: 'request_human', observedAt: NOW },
      tokens[ANNA] ?? '',
      'http-reply-0001',
    );
    expect(reply.status).toBe(501);
    expect(await reply.json()).toMatchObject({
      type: 'not_implemented',
      operationId: 'replyToGuestCase',
    });
    const code = await post('/v1/guest/backup-code', {}, tokens[ANNA] ?? '', 'http-backup-001');
    expect(code.status).toBe(403);
    expect(await code.json()).toMatchObject({ type: 'policy_denied' });
  });

  it('serves the guest event stream', async () => {
    const res = await get('/v1/guest/events', tokens[ANNA]);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    await res.body?.cancel();
  });
});

const readSseFrames = async (res: Response, minCount: number) => {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('missing stream body');
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: { id?: string; event?: string; data: unknown }[] = [];
  while (frames.length < minCount) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (chunk.trim() && !chunk.startsWith(':')) {
        const entry: { id?: string; event?: string; rawData: string } = { rawData: '' };
        for (const line of chunk.split('\n')) {
          if (line.startsWith('id: ')) entry.id = line.slice(4);
          else if (line.startsWith('event: ')) entry.event = line.slice(7);
          else if (line.startsWith('data: ')) entry.rawData += line.slice(6);
        }
        frames.push({
          ...(entry.id ? { id: entry.id } : {}),
          ...(entry.event ? { event: entry.event } : {}),
          data: JSON.parse(entry.rawData),
        });
      }
      idx = buffer.indexOf('\n\n');
    }
  }
  await reader.cancel();
  return frames;
};

describe('/v1/guest/* wired to live conversations, demoClock and SSE contract', () => {
  let imported: Database;
  let t: TestApp;
  const tokens: Record<string, string> = {};
  let annaCase: string;

  beforeAll(async () => {
    ({ database: imported } = await importedDatabase());
    const db = imported.db;
    const checkOut = new Map(
      (
        await db.select({ id: reservations.id, at: reservations.checkOutAt }).from(reservations)
      ).map((r) => [r.id, r.at] as const),
    );
    // Wall clock is intentionally outside the stay window (2025); demoClock() is at NOW (2026-11-28).
    const wallClock = { now: () => new Date('2025-01-15T10:00:00.000Z') };
    const demoClock = { now: () => new Date(NOW) };
    const station = {
      demoClock: () => demoClock,
      db: () => db,
    } as unknown as StationHolder;
    const env = loadEnv(testEnvVars());
    t = await createTestApp({
      db,
      clock: wallClock,
      station,
      operations: { cipher: TEST_CIPHER },
      guestTokens: createGuestTokens({
        secret: env.guestTokenSecret,
        clock: demoClock,
        checkOutOf: (id) => checkOut.get(id),
      }),
    });
    const ops = operationsOf(t.deps);
    annaCase = (await openCase(db, ops.cases, ANNA)).id;
    for (const r of [ANNA, DANIEL]) tokens[r] = (await t.deps.guestTokens.issue(r)).token;
  });

  afterAll(async () => {
    await operationsOf(t.deps).conversations.idle();
    await t?.close();
    await imported?.close();
  });

  const get = (path: string, token: string, extraHeaders: Record<string, string> = {}) =>
    t.request(path, {
      headers: { origin: ORIGIN, authorization: `Bearer ${token}`, ...extraHeaders },
    });

  const post = (path: string, body: unknown, token: string, key: string) =>
    t.request(path, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });

  it('aligns stay stage with station.demoClock() when wall clock differs', async () => {
    const res = await get('/v1/guest/stay', tokens[ANNA] ?? '');
    expect(res.status).toBe(200);
    const stay = GuestStaySchema.parse(await res.json());
    expect(stay.stage).toBe('in_stay');
  });

  it('handles case replies (add_info + request_human) and opens a fresh active session after handoff/close', async () => {
    const addInfo = await post(
      `/v1/guest/cases/${annaCase}/replies`,
      { kind: 'add_info', text: 'The bedroom radiator is also cold', observedAt: NOW },
      tokens[ANNA] ?? '',
      'wired-reply-add-info-01',
    );
    expect(addInfo.status).toBe(202);
    const ack1 = TurnAckSchema.parse(await addInfo.json());
    expect(ack1.caseIds).toContain(annaCase);

    // request_human transitions that web_chat session to status = 'handed_off'.
    const handoff = await post(
      `/v1/guest/cases/${annaCase}/replies`,
      { kind: 'request_human', observedAt: NOW },
      tokens[ANNA] ?? '',
      'wired-reply-human-01',
    );
    expect(handoff.status).toBe(202);
    const ack2 = TurnAckSchema.parse(await handoff.json());
    expect(ack2.conversationId).toBe(ack1.conversationId);

    // Next reply must NOT reuse the handed_off session (no 409 conversation_closed).
    const followUp = await post(
      `/v1/guest/cases/${annaCase}/replies`,
      { kind: 'add_info', text: 'We will be home all afternoon', observedAt: NOW },
      tokens[ANNA] ?? '',
      'wired-reply-add-info-02',
    );
    expect(followUp.status).toBe(202);
    const ack3 = TurnAckSchema.parse(await followUp.json());
    expect(ack3.conversationId).not.toBe(ack1.conversationId);
  });

  it('creates and cancels all stay request kinds end-to-end without 400/409 idempotency errors', async () => {
    const requests: { user: string; key: string; body: Record<string, unknown> }[] = [
      {
        user: ANNA,
        key: 'wired-req-late-01',
        body: { kind: 'late_checkout', requestedTime: '13:00' },
      },
      {
        user: DANIEL,
        key: 'wired-req-early-01',
        body: { kind: 'early_checkin', requestedTime: '12:00' },
      },
      { user: ANNA, key: 'wired-req-clean-01', body: { kind: 'extra_cleaning' } },
      {
        user: ANNA,
        key: 'wired-req-crib-01',
        body: { kind: 'item_request', text: 'Baby crib please' },
      },
      { user: ANNA, key: 'wired-req-park-01', body: { kind: 'parking' } },
      {
        user: ANNA,
        key: 'wired-req-other-01',
        body: { kind: 'other', text: 'Extra luggage storage' },
      },
    ];
    for (const item of requests) {
      const token = tokens[item.user] ?? '';
      const createdRes = await post('/v1/guest/requests', item.body, token, item.key);
      expect(createdRes.status).toBe(202);
      const created = GuestRequestSchema.parse(await createdRes.json());
      expect(created.caseId).toBeTruthy();
      expect(created.status).toBe('reviewing');

      const cancelledRes = await post(
        `/v1/guest/requests/${created.id}/cancel`,
        {},
        token,
        `${item.key}-cancel`,
      );
      expect(cancelledRes.status).toBe(200);
      expect(GuestRequestSchema.parse(await cancelledRes.json()).status).toBe('cancelled');
    }
  });

  it('emits GuestStreamEventSchema frames (notification.created + case.updated) with cursor resume', async () => {
    const firstRes = await get('/v1/guest/events', tokens[ANNA] ?? '');
    expect(firstRes.status).toBe(200);
    const frames = await readSseFrames(firstRes, 2);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    for (const frame of frames) {
      const parsed = GuestStreamEventSchema.parse(frame.data);
      expect(frame.id).toBe(parsed.id);
      expect(frame.event).toBe(parsed.type);
    }
    expect(frames.some((f) => f.event === 'notification.created')).toBe(true);
    expect(frames.some((f) => f.event === 'case.updated')).toBe(true);

    // Reconnecting with the first frame's id skips the first frame and replays subsequent frames.
    const resumeFrom = frames[0]?.id ?? '';
    const secondRes = await get('/v1/guest/events', tokens[ANNA] ?? '', {
      'last-event-id': resumeFrom,
    });
    const resumed = await readSseFrames(secondRes, 1);
    expect(resumed[0]?.id).not.toBe(resumeFrom);
    GuestStreamEventSchema.parse(resumed[0]?.data);
  });
});
