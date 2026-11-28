import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditRowFromEvent, insertAuditRows } from '../src/db/read-models.js';
import { chainHead } from '../src/store/hash-chain.js';
import { createDomainEventStore } from '../src/store/postgres-event-store.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from './helpers/app.js';
import { CASE_A, noteEvent } from './helpers/events.js';

describe('audit endpoints (staff only)', () => {
  let t: TestApp;
  let member: string;
  let lead: string;

  beforeAll(async () => {
    t = await createTestApp();
    const store = createDomainEventStore(t.deps.db);
    await store.append(CASE_A, 0, [noteEvent(CASE_A, 1), noteEvent(CASE_A, 2)]);
    const stored = await store.readAll();
    await insertAuditRows(
      t.deps.db,
      stored.map((p) => auditRowFromEvent(p.position, p.event, { buildingId: 'bld-1' })),
    );
    member = await signInWithTotp(
      t,
      await provision(t, staffSpec({ staffId: 'sophie.wendt', team: 'property_management_de' })),
    );
    lead = await signInWithTotp(
      t,
      await provision(
        t,
        staffSpec({ staffId: 'jonas.albrecht', team: 'property_management_de', role: 'lead' }),
      ),
    );
  });
  afterAll(() => t.close());

  it('requires a 2FA-verified staff session', async () => {
    expect((await t.app.request('/audit/chain')).status).toBe(401);
  });

  it('verifies the hash chain, optionally against an anchor', async () => {
    const ok = await jsonRequest(t, 'GET', '/audit/chain', undefined, member);
    expect(ok.status).toBe(200);
    const head = await chainHead(t.deps.db);
    expect(await ok.json()).toMatchObject({ ok: true, count: 2, head });
    const anchored = await jsonRequest(
      t,
      'GET',
      `/audit/chain?position=${head?.position}&hash=${'a'.repeat(64)}`,
      undefined,
      member,
    );
    expect(anchored.status).toBe(409);
    expect(await anchored.json()).toMatchObject({ ok: false, reason: 'head_mismatch' });
  });

  it('lists the trail per ticket and per building, newest first', async () => {
    const byTicket = await jsonRequest(t, 'GET', `/audit/tickets/${CASE_A}`, undefined, member);
    const body = (await byTicket.json()) as { entries: { position: number; actorId: string }[] };
    expect(body.entries.map((e) => e.position)).toEqual([2, 1]);
    expect(body.entries[0]?.actorId).toBe('lena.hartmann');
    const byBuilding = await jsonRequest(
      t,
      'GET',
      '/audit/buildings/bld-1?limit=1',
      undefined,
      member,
    );
    expect(((await byBuilding.json()) as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it('per person: yourself, or a lead / senior for others', async () => {
    expect(
      (await jsonRequest(t, 'GET', '/audit/people/sophie.wendt', undefined, member)).status,
    ).toBe(200);
    const denied = await jsonRequest(t, 'GET', '/audit/people/lena.hartmann', undefined, member);
    expect(denied.status).toBe(403);
    const allowed = await jsonRequest(t, 'GET', '/audit/people/lena.hartmann', undefined, lead);
    expect(((await allowed.json()) as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it('validates query parameters', async () => {
    const res = await jsonRequest(
      t,
      'GET',
      `/audit/tickets/${CASE_A}?limit=9999`,
      undefined,
      member,
    );
    expect(res.status).toBe(400);
  });
});
