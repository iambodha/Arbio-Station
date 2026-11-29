import type { Case, DecisionCard, GuestCaseInputDraft } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getTicketTreeRow, listAudit } from '../src/db/read-models.js';
import { Station } from '../src/station/station.js';
import { SITUATION_EVENT_MAP, type SituationIntake } from './helpers/situations.js';
import {
  call,
  createStationApp,
  expectNoSecretsOrPersonalData,
  type StationTestApp,
  signedPost,
  staffSession,
} from './helpers/station.js';

const payloadOf = (key: string, kind: SituationIntake['kind'] = 'guest_case'): unknown => {
  const intake = SITUATION_EVENT_MAP[key]?.find((i) => i.kind === kind);
  if (!intake || !('payload' in intake)) throw new Error(`no ${kind} for ${key}`);
  return intake.payload;
};

/** S01: Anna reports no heating and no hot water in Loft 31 (extraction webhook). */
const ANNA_CASE = {
  ...(payloadOf('S01 2026-11-28T10:20') as GuestCaseInputDraft),
  guestConfirmed: true,
};
const ANNA = 'rsv-3eeb36b503f1';
const SARAH = 'rsv-03585cf0370c';

const LENA = { staffId: 'lena.hartmann', team: 'guest_comm_de_at', role: 'member' } as const;
const JONAS = {
  staffId: 'jonas.albrecht',
  team: 'property_management_de',
  role: 'lead',
} as const;

describe('station: intake → ticket tree → inbox → decisions (one ticket end to end)', () => {
  let t: StationTestApp;
  let lena: string;
  let jonas: string;
  let ticketId: string;

  beforeAll(async () => {
    t = await createStationApp();
    lena = await staffSession(t, LENA);
    jonas = await staffSession(t, JONAS);
  });
  afterAll(async () => t.close());

  it('POST /intake/guest-case opens the case (202) and is idempotent per extractionId (200)', async () => {
    const res = await signedPost(t, '/intake/guest-case', ANNA_CASE);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { ticketId: string; proposalIds: string[] };
    expect(body.ticketId).toMatch(/^cas-/);
    expect(body.proposalIds.length).toBeGreaterThan(0);
    ticketId = body.ticketId;

    // The same signed request again is a replay (the webhook guard answers 401) …
    expect((await signedPost(t, '/intake/guest-case', ANNA_CASE)).status).toBe(401);
    // … a fresh delivery of the same extraction is a duplicate: 200, nothing new.
    t.clock.advanceMinutes(1);
    const again = await signedPost(t, '/intake/guest-case', ANNA_CASE);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ticketId, duplicate: true });
    expect(await t.holder.current().tickets()).toHaveLength(1);
  });

  it('rejects an unsigned or wrongly signed intake (no ticket is opened)', async () => {
    const unsigned = await t.app.request('/intake/guest-case', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...ANNA_CASE, extractionId: 'other' }),
    });
    expect(unsigned.status).toBe(401);
    expect(await t.holder.current().tickets()).toHaveLength(1);
  });

  it('invalid intake bodies answer 400 with paths, never values', async () => {
    const res = await signedPost(t, '/intake/guest-case', { ...ANNA_CASE, reservationId: 'nope' });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('reservationId');
    expect(text).not.toContain('"nope"');
  });

  it('GET /tickets/:id needs a 2FA session and returns the tree with nextActor', async () => {
    expect((await call(t, 'GET', `/tickets/${ticketId}`)).status).toBe(401);
    const res = await call(t, 'GET', `/tickets/${ticketId}`, { cookie: lena });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      kind: string;
      nextActor: { kind: string; team: string };
      ticket: Case;
      children: unknown[];
    };
    expect(body.kind).toBe('case');
    expect(body.nextActor).toMatchObject({ kind: 'team', team: 'guest_comm_de_at' });
    // Vulnerable guests without heating or hot water (HOW_WE_WORK §7.2).
    expect(body.ticket.priority).toBe('urgent');
    expectNoSecretsOrPersonalData(body, t.pack);
    expect((await call(t, 'GET', '/tickets/cas-ffffffffffff', { cookie: lena })).status).toBe(404);
  });

  it('GET /inbox shows the person cards they may decide, most urgent first, without leaks', async () => {
    const res = await call(t, 'GET', '/inbox', { cookie: lena });
    expect(res.status).toBe(200);
    const { cards } = (await res.json()) as { cards: DecisionCard[] };
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((c) => c.ticketId === ticketId)).toBe(true);
    expectNoSecretsOrPersonalData(cards, t.pack);
  });

  it('POST /decisions confirms several cards at once; the audit trail names the person', async () => {
    const { cards } = (await (await call(t, 'GET', '/inbox', { cookie: lena })).json()) as {
      cards: DecisionCard[];
    };
    const picked = cards.slice(0, 2);
    const res = await call(t, 'POST', '/decisions', {
      cookie: lena,
      body: { decisions: picked.map((c) => ({ cardId: c.id, outcome: 'confirm' })) },
    });
    const { results } = (await res.json()) as {
      results: { ok: boolean; cardId: string; decisionId?: string }[];
    };
    expect(res.status).toBe(200);
    expect(results.map((r) => r.ok)).toEqual(picked.map(() => true));

    const ticket = (await t.holder.current().tickets()).find((c) => c.id === ticketId) as Case;
    expect(ticket.decisions.map((d) => d.decidedBy)).toEqual(picked.map(() => 'lena.hartmann'));
    const audit = await listAudit(t.holder.db(), { streamId: ticketId, limit: 500 });
    const decided = audit.filter((a) => a.eventType === 'DecisionRecorded');
    expect(decided).toHaveLength(picked.length);
    for (const row of decided) {
      expect(row).toMatchObject({
        actorType: 'staff',
        actorId: 'lena.hartmann',
        mfaVerified: true,
      });
      expect(row.sessionId).toBeTruthy();
    }
    // Learning observed every decision (policy stream).
    expect(audit.length).toBeGreaterThan(0);
    const policy = await listAudit(t.holder.db(), { streamId: 'policy', limit: 500 });
    expect(policy.filter((a) => a.eventType === 'DecisionObserved')).toHaveLength(picked.length);
  });

  it('a card that is not in my inbox is refused per card (batch keeps going)', async () => {
    const res = await call(t, 'POST', '/decisions', {
      cookie: jonas,
      body: { cardId: 'card-does-not-exist', outcome: 'confirm' },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      results: [{ ok: false, error: { code: 'UNKNOWN_CARD' } }],
    });
  });

  it('claim → handover → accept: the pending handover is visible and only the target team accepts', async () => {
    const claimed = await call(t, 'POST', `/tickets/${ticketId}/claim`, { cookie: lena });
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({
      nextActor: { kind: 'person', id: 'lena.hartmann' },
    });

    const handover = await call(t, 'POST', `/tickets/${ticketId}/handover`, {
      cookie: lena,
      body: { toTeam: 'property_management_de', reason: 'Boiler needs a technician' },
    });
    expect(handover.status).toBe(200);
    const row = await getTicketTreeRow(t.holder.db(), ticketId);
    expect((row?.snapshot as Case | undefined)?.pendingHandover).toMatchObject({
      toTeam: 'property_management_de',
    });

    // Guest Communication cannot accept its own handover to Property Management.
    const wrong = await call(t, 'POST', `/tickets/${ticketId}/accept`, { cookie: lena });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ error: { code: 'POLICY_DENIED' } });

    const accepted = await call(t, 'POST', `/tickets/${ticketId}/accept`, { cookie: jonas });
    expect(accepted.status).toBe(200);
    const after = await getTicketTreeRow(t.holder.db(), ticketId);
    expect(after?.owningTeam).toBe('property_management_de');
  });

  it('ticket command bodies are validated (strict, typed errors)', async () => {
    const res = await call(t, 'POST', `/tickets/${ticketId}/handover`, {
      cookie: jonas,
      body: { toTeam: 'not_a_team', reason: 'x' },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('GET /queue lists my team’s tickets from the read table', async () => {
    const res = await call(t, 'GET', '/queue', { cookie: jonas });
    const body = (await res.json()) as { team: string; entries: { ticketId: string }[] };
    expect(body.team).toBe('property_management_de');
    expect(body.entries.map((e) => e.ticketId)).toContain(ticketId);
  });

  it('GET /buildings and /buildings/:id come from the building view read table', async () => {
    const res = await call(t, 'GET', '/buildings', { cookie: lena });
    const { buildings } = (await res.json()) as {
      buildings: { buildingId: string; openTickets: unknown[] }[];
    };
    expect(buildings.length).toBeGreaterThan(1);
    const ticket = (await t.holder.current().tickets())[0] as Case;
    const own = buildings.find((b) => b.buildingId === ticket.refs.buildingId);
    expect(own).toBeDefined();
    expectNoSecretsOrPersonalData(buildings, t.pack);
    const one = await call(t, 'GET', `/buildings/${ticket.refs.buildingId}`, { cookie: lena });
    expect(one.status).toBe(200);
    expect((await call(t, 'GET', '/buildings/bld-000000000000', { cookie: lena })).status).toBe(
      404,
    );
  });

  it('GET /stream notices come only after the read tables were updated', async () => {
    const before = t.notices.length;
    const reads: Promise<unknown>[] = [];
    const db = t.holder.db();
    const stop = t.deps.bus.subscribe((n) => {
      if (n.streamId.startsWith('cas-')) reads.push(getTicketTreeRow(db, n.streamId));
    });
    const res = await call(t, 'POST', `/tickets/${ticketId}/release`, {
      cookie: jonas,
      body: { reason: 'Shift ends' },
    });
    stop();
    expect(res.status).toBe(200); // Jonas is the Property Management lead
    expect(t.notices.length).toBeGreaterThan(before);
    for (const row of await Promise.all(reads)) expect(row).not.toBeNull();
  });

  it('logs contain no codes and no personal data', () => {
    // Request durations are numbers, not codes: under load one can look like a 4-digit code.
    const text = t.logs.join('\n').replaceAll(/"durationMs":\d+/g, '"durationMs":0');
    expectNoSecretsOrPersonalData(text, t.pack);
  });

  it('the station survives a restart: occupancy changes and intakes replay from the database', async () => {
    const booking = {
      schemaVersion: 1,
      eventId: 'test-new-booking-1',
      kind: 'new_booking',
      occurredAt: '2026-11-28T10:30:00+01:00',
      text: 'New platform booking',
      reservation: {
        resourceId: 'rsv-aaaaaaaaaaa1',
        unitId: (await t.holder.current().tickets())[0]?.refs.unitIds[0],
        arrivalDate: '2026-12-10',
        departureDate: '2026-12-12',
        checkInTime: '15:00',
        checkOutTime: '11:00',
        numberOfGuests: 2,
        channelName: 'Airbnb',
        paymentState: 'paid',
        preferredLanguage: 'en',
      },
    };
    const res = await signedPost(t, '/intake/external-event', booking);
    expect(res.status).toBe(202);
    expect(t.holder.current().data.reservation('rsv-aaaaaaaaaaa1')).toBeDefined();
    const reopened = await Station.open({
      db: t.holder.db(),
      pack: t.pack,
      clock: t.clock,
      ids: { next: (p) => `${p}-ffffffff0001` },
      bus: t.deps.bus,
      logger: t.deps.logger,
    });
    expect(reopened.data.reservation('rsv-aaaaaaaaaaa1')).toBeDefined();
    t.clock.advanceMinutes(1);
    expect((await signedPost(t, '/intake/external-event', booking)).status).toBe(200);
  });
});

describe('station: guests see only their own reservation', () => {
  let t: StationTestApp;
  let lena: string;
  let annaToken: string;
  let sarahToken: string;
  let ticketId: string;

  beforeAll(async () => {
    t = await createStationApp();
    lena = await staffSession(t, LENA);
    ticketId = (
      (await (await signedPost(t, '/intake/guest-case', ANNA_CASE)).json()) as {
        ticketId: string;
      }
    ).ticketId;
    const link = async (reservationId: string) => {
      const res = await call(t, 'POST', '/guest-links', { cookie: lena, body: { reservationId } });
      expect(res.status).toBe(201);
      return ((await res.json()) as { token: string }).token;
    };
    annaToken = await link(ANNA);
    sarahToken = await link(SARAH);
  });
  afterAll(async () => t.close());

  it('guest links are staff-only', async () => {
    expect((await call(t, 'POST', '/guest-links', { body: { reservationId: ANNA } })).status).toBe(
      401,
    );
    expect((await call(t, 'GET', '/guest/status')).status).toBe(401);
  });

  it('GET /guest/status: templates only, own reservation only', async () => {
    const anna = (await (await call(t, 'GET', '/guest/status', { bearer: annaToken })).json()) as {
      reservationId: string;
      tickets: unknown[];
    };
    expect(anna.reservationId).toBe(ANNA);
    expect(anna.tickets.length).toBeGreaterThan(0);
    expectNoSecretsOrPersonalData(anna, t.pack);
    const sarah = (await (
      await call(t, 'GET', '/guest/status', { bearer: sarahToken })
    ).json()) as {
      reservationId: string;
      tickets: unknown[];
    };
    expect(sarah).toMatchObject({ reservationId: SARAH, tickets: [] });
  });

  it('a guest cannot send an intent about another guest’s ticket', async () => {
    const res = await call(t, 'POST', '/guest/intents', {
      bearer: sarahToken,
      body: { intentId: 'sarah-intent-0001', kind: 'guest_reports_fixed', ticketId },
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('UNPROCESSABLE');
    expect(body.error.message).toContain('RESERVATION_NOT_IN_CASE');
  });

  it('a guest intent about their own ticket is accepted, the reservation comes from the token', async () => {
    const res = await call(t, 'POST', '/guest/intents', {
      bearer: annaToken,
      body: { intentId: 'anna-intent-0001', kind: 'guest_asks_question', ticketId },
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ accepted: true, ticketId });
    const smuggled = await call(t, 'POST', '/guest/intents', {
      bearer: annaToken,
      body: { intentId: 'anna-intent-0002', kind: 'guest_asks_question', reservationId: SARAH },
    });
    expect(smuggled.status).toBe(400);
  });
});
