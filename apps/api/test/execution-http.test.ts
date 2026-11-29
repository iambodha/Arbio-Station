import type { ArbioDataSource } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caseWorkOutbox } from '../src/cases/schema.js';
import { policyScopesFor } from '../src/composition/context.js';
import { serviceVerifier, signIntake } from '../src/intake/hmac.js';
import { executionOf } from '../src/jobs/runtime.js';
import { context, fixture, problemOf, seedTenants } from './cases/fixtures.js';
import {
  createTestApp,
  jsonRequest,
  provision,
  signInWithTotp,
  staffSpec,
  type TestApp,
} from './helpers/app.js';

const client = {
  keyId: 'device-test-1',
  clientId: 'devices',
  tenantId: 'ten_00000001',
  secret: 'only-for-tests-000000000000000000000',
  scopes: ['intake:devices' as const],
};
const clients = [client];
describe('execution HTTP surface', () => {
  let t: TestApp;
  let cookie: string;
  beforeAll(async () => {
    const previous = process.env.ARBIO_INTAKE_CLIENTS;
    process.env.ARBIO_INTAKE_CLIENTS = JSON.stringify(clients);
    try {
      t = await createTestApp({
        pack: {} as ArbioDataSource,
        authorization: {
          scopesFor: (principal) =>
            principal.kind === 'service'
              ? (clients.find((c) => c.clientId === principal.clientId)?.scopes ?? [])
              : policyScopesFor(principal),
          verifyService: async (req, operation) =>
            serviceVerifier(t.deps.db, clients, () => t.deps.clock.now().toISOString())(
              req,
              operation,
            ),
        },
      });
    } finally {
      if (previous === undefined) delete process.env.ARBIO_INTAKE_CLIENTS;
      else process.env.ARBIO_INTAKE_CLIENTS = previous;
    }
    await seedTenants(t.database, ['ten_00000001']);
    cookie = await signInWithTotp(
      t,
      await provision(
        t,
        staffSpec({
          team: 'property_management_de',
          role: 'lead',
          tenantId: 'ten_00000001',
        }),
      ),
    );
    const s = fixture(980);
    await executionOf(t.deps).cases.execute(
      context(),
      s.case.id,
      { type: 'open', case: s.case, problem: problemOf(s) },
      { ifMatch: 0 },
    );
  });
  afterAll(async () => {
    await t?.close();
  });
  it('shows every adapter as simulated to authenticated staff', async () => {
    const res = await jsonRequest(t, 'GET', '/v1/integrations', undefined, cookie);
    expect(res.status).toBe(200);
    const page = (await res.json()) as { data: { mode: string; label: string }[] };
    expect(page.data.length).toBeGreaterThan(5);
    expect(page.data.every((a) => a.mode === 'simulated' && a.label === 'simulated')).toBe(true);
  });
  it('proposes a durable action and exposes genuine 404s for inaccessible ids', async () => {
    const res = await jsonRequest(
      t,
      'POST',
      '/v1/actions',
      {
        caseId: 'cas_00000980',
        toolId: 'comms.send_guest_message',
        input: {
          reservationId: 'rsv-000000000001',
          channel: 'sms',
          text: 'Your request is being reviewed.',
        },
        rationale: 'Acknowledge request',
      },
      cookie,
      { 'Idempotency-Key': 'http-action-1' },
    );
    expect(res.status).toBe(201);
    const action = (await res.json()) as { id: string; state: string };
    expect(action.state).toBe('authorized');
    expect(
      (await t.deps.db.select().from(caseWorkOutbox)).some((w) => w.kind === 'execute_action'),
    ).toBe(true);
    const detail = await jsonRequest(t, 'GET', `/v1/actions/${action.id}`, undefined, cookie);
    expect(detail.status).toBe(200);
    const missing = await jsonRequest(t, 'GET', '/v1/actions/act_missing0001', undefined, cookie);
    expect(missing.status).toBe(404);
  });
  it('returns 404 for another team action through the HTTP route', async () => {
    const otherCookie = await signInWithTotp(
      t,
      await provision(
        t,
        staffSpec({ team: 'guest_comm_de_at', role: 'member', tenantId: 'ten_00000001' }),
      ),
    );
    const runtime = executionOf(t.deps);
    const action = await runtime.tools.propose(
      context(),
      {
        caseId: 'cas_00000980',
        toolId: 'comms.send_guest_message',
        input: { reservationId: 'rsv-000000000001', channel: 'sms', text: 'Reviewing' },
        rationale: 'Review',
      },
      'foreign-team-action',
    );
    const result = await jsonRequest(t, 'GET', `/v1/actions/${action.id}`, undefined, otherCookie);
    expect(result.status).toBe(404);
  });
  it('records scheduling and cancellation on the case timeline', async () => {
    const created = await jsonRequest(
      t,
      'POST',
      '/v1/cases/cas_00000980/followups',
      { kind: 'contact_guest', dueAt: '2027-01-01T16:00:00.000Z', description: 'Call guest' },
      cookie,
      { 'Idempotency-Key': 'timeline-followup' },
    );
    expect(created.status).toBe(201);
    const followup = (await created.json()) as { id: string };
    const cancelled = await jsonRequest(
      t,
      'POST',
      `/v1/cases/cas_00000980/followups/${followup.id}/cancel`,
      {},
      cookie,
      { 'Idempotency-Key': 'timeline-cancel' },
    );
    expect(cancelled.status).toBe(200);
    const snapshot = await executionOf(t.deps).cases.snapshot(context(), 'cas_00000980');
    expect(snapshot.notes.some((n) => n.text.includes('Follow-up scheduled: Call guest'))).toBe(
      true,
    );
    expect(snapshot.notes.some((n) => n.text.includes('Follow-up cancelled: Call guest'))).toBe(
      true,
    );
  });
  it('accepts HMAC v1 once and returns a stable ack on newly signed event retries', async () => {
    const path = '/v1/intake/device-events';
    const body = {
      schemaVersion: 1,
      eventId: 'device-http-1',
      deviceId: 'sml-000000000001',
      deviceKind: 'smart_lock',
      kind: 'battery_low',
      observedAt: t.deps.clock.now().toISOString(),
      batteryLevel: 10,
    };
    const timestamp = Math.floor(t.deps.clock.now().getTime() / 1000);
    const headers = (offset: number) => ({
      'X-Arbio-Key-Id': client.keyId,
      'X-Arbio-Timestamp': String(timestamp + offset),
      'X-Arbio-Signature': signIntake(
        client.secret,
        String(timestamp + offset),
        'POST',
        path,
        JSON.stringify(body),
      ),
      'Idempotency-Key': body.eventId,
    });
    const first = await jsonRequest(t, 'POST', path, body, undefined, headers(0));
    expect(first.status).toBe(202);
    const firstAck = (await first.json()) as { duplicate: boolean; intakeId: string };
    expect(firstAck.duplicate).toBe(false);
    expect((await jsonRequest(t, 'POST', path, body, undefined, headers(0))).status).toBe(401);
    const retry = await jsonRequest(t, 'POST', path, body, undefined, headers(1));
    expect(retry.status).toBe(202);
    const ack = (await retry.json()) as { duplicate: boolean; intakeId: string };
    // 0013's HTTP idempotency cache deliberately replays the original stable ack for the same key.
    expect(ack).toEqual(firstAck);
  });
});
