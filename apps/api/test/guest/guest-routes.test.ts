import {
  GuestCaseDetailSchema,
  GuestCasePageSchema,
  GuestRequestSchema,
  GuestStaySchema,
} from '@arbio-station/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import type { Database } from '../../src/db/client.js';
import { reservations } from '../../src/db/evidence-schema.js';
import { loadEnv } from '../../src/env.js';
import { bindGuestService } from '../../src/guest/routes.js';
import { importedDatabase } from '../evidence/fixture.js';
import { createTestApp, ORIGIN, type TestApp } from '../helpers/app.js';
import { testEnvVars } from '../helpers/env.js';
import { ANNA, makeService, NOW, openCase, SARAH } from './fixtures.js';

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
  });
});
