import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listAudit } from '../src/db/read-models.js';
import type { AdvanceReport } from '../src/station/demo.js';
import {
  type Case,
  createDomainEventStoreForTests,
  DEMO_BOOTSTRAP,
  type DecisionCard,
} from './helpers/review.js';
import {
  call,
  createStationApp,
  expectNoSecretsOrPersonalData,
  type StationTestApp,
  signedPost,
  staffSession,
} from './helpers/station.js';

const ANNA = 'rsv-3eeb36b503f1';
const SARAH = 'rsv-03585cf0370c';
const DANIEL = 'rsv-198d6c3f0eda';
const ARJUN = 'rsv-42e3c5922f83';

const LENA = { staffId: 'lena.hartmann', team: 'guest_comm_de_at', role: 'member' } as const;
const MAREK = { staffId: 'marek.nowak', team: 'guest_comm_de_at', role: 'member' } as const;
const JONAS = { staffId: 'jonas.albrecht', team: 'property_management_de', role: 'lead' } as const;
const FINOPS = { staffId: 'finops.member', team: 'finops', role: 'member' } as const;

const inbox = async (t: StationTestApp, cookie: string) =>
  ((await (await call(t, 'GET', '/inbox', { cookie })).json()) as { cards: DecisionCard[] }).cards;

const releaseCards = (cards: readonly DecisionCard[], ticketId?: string) =>
  cards.filter(
    (c) =>
      (ticketId === undefined || c.ticketId === ticketId) &&
      c.recommended.steps.some(
        (s) => s.kind === 'propose_action' && s.actionType === 'release_backup_code',
      ),
  );

const advance = async (t: StationTestApp, cookie: string, until: string) => {
  const res = await call(t, 'POST', '/demo/advance', { cookie, body: { until } });
  expect(res.status).toBe(200);
  const report = (await res.json()) as AdvanceReport;
  expect(report.steps.flatMap((s) => s.errors)).toEqual([]);
  return report;
};

const ticketsOf = async (t: StationTestApp, reservationId: string) =>
  (await t.holder.current().tickets()).filter(
    (c) => c.refs.reservationIds.includes(reservationId) && c.ticketKind === 'case',
  );

// Each step replays hours of situations through /demo/advance: well over the 20 s default on a
// loaded machine (the pre-commit hook runs every workspace's tests in parallel).
describe('review: the demo path (S07 priority jump, S02 lockout) behaves like the rules say', {
  timeout: 120_000,
}, () => {
  let t: StationTestApp;
  let jonas: string;
  let marek: string;

  beforeAll(async () => {
    t = await createStationApp({ demoMode: true });
    jonas = await staffSession(t, JONAS);
    marek = await staffSession(t, MAREK);
  });
  afterAll(async () => t.close());

  const shower = async () =>
    (await ticketsOf(t, ARJUN)).find((c) => c.category === 'equipment') as Case;

  it('S07: the Hofgarten repair is low while Top 12 is free, urgent once the 14:20 booking takes it [review 7]', async () => {
    await advance(t, jonas, '2026-11-28T14:15:00+01:00');
    expect((await shower()).priority).toBe('low');
    await advance(t, jonas, '2026-11-28T14:30:00+01:00');
    const after = await shower();
    expect(after.priority).toBe('urgent');
    // The jump is in the audit trail and on the station stream (hash-chained).
    const audit = await listAudit(t.holder.db(), { ticketId: after.id, limit: 500 });
    expect(audit.some((a) => a.eventType === 'PriorityChanged' && a.actorType === 'system')).toBe(
      true,
    );
    const station = await listAudit(t.holder.db(), { streamId: 'station', limit: 500 });
    expect(station.map((a) => a.eventType)).toContain('OccupancyChangeRecorded');
  });

  it('S02 23:47: the urgent lockout stays separate from the proactive battery finding', async () => {
    await advance(t, jonas, '2026-11-28T23:50:00+01:00');
    const daniel = (await ticketsOf(t, DANIEL)).filter((c) => c.category === 'access');
    expect(daniel).toHaveLength(2);
    expect(daniel.some((c) => c.origin.detector === 'lock_battery_low')).toBe(true);
    const lock = daniel.find((c) => c.origin.kind === 'guest_case') as Case;
    expect(new Set(daniel.map((c) => c.problemId)).size).toBe(2);
    expect(lock.priority).toBe('urgent');
    expect(lock.linkedConversationIds.length).toBeGreaterThan(0);
  });

  it('S02 00:15: asking twice gives one card; the release is refused once, and the app is never told it is ready [review 9]', async () => {
    await advance(t, jonas, '2026-11-29T00:20:00+01:00');
    const locks = await ticketsOf(t, DANIEL);
    const cards = releaseCards(await inbox(t, marek));
    const lock = locks.find((c) => c.id === cards[0]?.ticketId) as Case;
    expect(lock).toBeDefined();
    expect(cards).toHaveLength(1);
    const confirmed = await call(t, 'POST', '/decisions', {
      cookie: marek,
      body: { cardId: cards[0]?.id, outcome: 'confirm' },
    });
    expect(confirmed.status).toBe(200);
    expect(releaseCards(await inbox(t, marek), lock.id)).toHaveLength(0);

    const link = await call(t, 'POST', '/guest-links', {
      cookie: marek,
      body: { reservationId: DANIEL },
    });
    const { token } = (await link.json()) as { token: string };
    const status = await call(t, 'GET', '/guest/status', { bearer: token });
    expect(await status.json()).toMatchObject({ backupCodeReady: false });
    for (let i = 0; i < 3; i++) {
      const res = await call(t, 'POST', '/guest/backup-code', { bearer: token });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { message: string } }).error.message).toContain(
        'backup_code_sources_disagree',
      );
    }
    const audit = await listAudit(t.holder.db(), { ticketId: lock.id, limit: 500 });
    expect(audit.filter((a) => a.eventType === 'AccessCodeReleased')).toEqual([]);
    expect(
      audit.filter((a) => a.eventType === 'PolicyEvaluated' && a.actorType === 'guest'),
    ).toHaveLength(1);
  });
});

describe('review: security fixes through the API', () => {
  let t: StationTestApp;
  let lena: string;
  let ticketId: string;

  beforeAll(async () => {
    t = await createStationApp();
    lena = await staffSession(t, LENA);
  });
  afterAll(async () => t.close());

  it('free text with names, contacts and codes never reaches events or GET /tickets/:id [review 3]', async () => {
    const guest = t.pack.reservation(ANNA)?.guest;
    if (!guest) throw new Error('no guest');
    const res = await signedPost(t, '/intake/guest-case', {
      schemaVersion: 1,
      extractionId: 'review-leak-1',
      conversationId: 'conv-review-leak',
      reservationId: ANNA,
      reportedAt: '2026-11-28T09:30:00+01:00',
      language: 'en',
      category: 'access',
      title: `${guest.fullName} cannot get in`,
      summary: `Mail ${guest.fullName} at someone@example.org or call +49 151 2345 6789; code 4242 failed.`,
      suggestedPriority: 'high',
      confidence: 0.9,
    });
    expect(res.status).toBe(202);
    ticketId = ((await res.json()) as { ticketId: string }).ticketId;
    t.clock.advanceMinutes(1);
    const note = await signedPost(t, '/intake/external-event', {
      schemaVersion: 1,
      eventId: 'review-leak-2',
      kind: 'technician_note',
      occurredAt: '2026-11-28T10:01:00+01:00',
      ticketId,
      text: 'Locksmith: new door code is 9911, told the guest.',
    });
    expect(note.status).toBe(202);
    const events = await createDomainEventStoreForTests(t.holder.db()).readAll({ limit: 5000 });
    const ticket = await (await call(t, 'GET', `/tickets/${ticketId}`, { cookie: lena })).json();
    for (const blob of [JSON.stringify(events), JSON.stringify(ticket)]) {
      for (const leak of [guest.fullName, 'someone@example.org', '2345 6789', '4242', '9911']) {
        expect(blob).not.toContain(leak);
      }
    }
    expectNoSecretsOrPersonalData(events, t.pack);
  });

  it('a card cannot be edited into another guest’s backup code [review 2]', async () => {
    t.clock.advanceMinutes(1);
    const intent = await signedPost(t, '/intake/intent', {
      schemaVersion: 1,
      intentId: 'review-backup-anna',
      kind: 'guest_needs_backup_access',
      channel: 'voice',
      botId: 'bipo',
      reservationId: ANNA,
      ticketId,
      occurredAt: '2026-11-28T10:02:00+01:00',
      details: {},
      confidence: 0.9,
    });
    expect(intent.status).toBe(202);
    const [card] = releaseCards(await inbox(t, lena), ticketId);
    const res = await call(t, 'POST', '/decisions', {
      cookie: lena,
      body: {
        cardId: card?.id,
        outcome: 'edit',
        edits: [{ path: 'steps.0.params.reservationId', from: ANNA, to: SARAH }],
      },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      results: [{ ok: false, error: { code: 'INVALID_DECISION' } }],
    });
    const tickets = await t.holder.current().tickets();
    expect(
      tickets.flatMap((c) => c.actions).filter((a) => a.params.reservationId === SARAH),
    ).toEqual([]);
  });

  it('guest links: only Guest Communication or a lead, and every link is audited [review 2, 8]', async () => {
    const finops = await staffSession(t, FINOPS);
    expect(
      (await call(t, 'POST', '/guest-links', { cookie: finops, body: { reservationId: SARAH } }))
        .status,
    ).toBe(403);
    const res = await call(t, 'POST', '/guest-links', {
      cookie: lena,
      body: { reservationId: ANNA },
    });
    expect(res.status).toBe(201);
    const { token } = (await res.json()) as { token: string };
    const station = await listAudit(t.holder.db(), { streamId: 'station', limit: 500 });
    const issued = station.find((a) => a.eventType === 'GuestLinkIssued');
    expect(issued).toMatchObject({
      actorType: 'staff',
      actorId: 'lena.hartmann',
      mfaVerified: true,
    });

    // A guest-app intent is the guest's own action: actor guest, with the link's session.
    const sent = await call(t, 'POST', '/guest/intents', {
      bearer: token,
      body: { intentId: 'review-guest-intent-1', kind: 'guest_asks_question', ticketId },
    });
    expect(sent.status).toBe(202);
    const after = await listAudit(t.holder.db(), { streamId: 'station', limit: 500 });
    const received = after.find((a) => a.eventType === 'GuestIntentReceived');
    expect(received).toMatchObject({ actorType: 'guest', actorId: ANNA });
    expect(received?.sessionId).toBeTruthy();
  });

  it('a parent ticket’s audit trail includes its subtickets [review 15]', async () => {
    const ticket = (await t.holder.current().tickets()).find((c) => c.id === ticketId) as Case;
    const audit = await listAudit(t.holder.db(), { ticketId, limit: 500 });
    const ids = new Set(audit.map((a) => a.ticketId));
    for (const s of ticket.subtickets) expect(ids.has(s.id)).toBe(true);
    expect(audit.every((a) => a.streamId === ticketId)).toBe(true);
  });
});

describe('review: occupancy changes from moves, learning for leads, waiting for approval', () => {
  let t: StationTestApp;
  let lena: string;
  let jonas: string;

  beforeAll(async () => {
    t = await createStationApp();
    lena = await staffSession(t, LENA);
    jonas = await staffSession(t, JONAS);
  });
  afterAll(async () => t.close());

  it('approval alone never confirms a move or changes occupancy without a provider receipt', async () => {
    const shower = DEMO_BOOTSTRAP.find(
      (i) => i.kind === 'guest_case' && i.payload.extractionId === 'demo-S07-shower-0930',
    );
    if (shower?.kind !== 'guest_case') throw new Error('no S07 repair');
    const res = await signedPost(t, '/intake/guest-case', shower.payload);
    expect(res.status).toBe(202);
    const { ticketId } = (await res.json()) as { ticketId: string };
    const move = (await inbox(t, lena)).find(
      (c) =>
        c.ticketId === ticketId &&
        c.recommended.steps.some(
          (s) => s.kind === 'propose_action' && s.actionType === 'relocate_guest',
        ),
    );
    expect(move).toBeDefined();
    const decided = await call(t, 'POST', '/decisions', {
      cookie: lena,
      body: { cardId: move?.id, outcome: 'confirm' },
    });
    expect(decided.status).toBe(200);
    const ticket = (await t.holder.current().tickets()).find((c) => c.id === ticketId) as Case;
    const relocate = ticket.actions.find((a) => a.type === 'relocate_guest');
    expect(relocate?.state).toBe('approved');
    expect(relocate?.executedAt).toBeNull();
    const station = await listAudit(t.holder.db(), { streamId: 'station', limit: 500 });
    const change = station.find((a) => a.eventType === 'OccupancyChangeRecorded');
    expect(change).toBeUndefined();
    expect(
      (await t.holder.current().tickets())
        .flatMap((c) => c.actions)
        .every((a) => a.executedAt === null),
    ).toBe(true);
  });

  it('GET /approvals reads the waiting-for-approval table [review 12]', async () => {
    const res = await call(t, 'GET', '/approvals', { cookie: jonas });
    expect(res.status).toBe(200);
    expect(Array.isArray(((await res.json()) as { cards: unknown[] }).cards)).toBe(true);
  });

  it('learning: leads see stats and decide; a member cannot; never-auto types cannot be promoted [review 6]', async () => {
    expect((await call(t, 'GET', '/learning', { cookie: lena })).status).toBe(403);
    const res = await call(t, 'GET', '/learning', { cookie: jonas });
    expect(res.status).toBe(200);
    const state = (await res.json()) as { stats: { actionType: string }[] };
    expect(state.stats.map((s) => s.actionType)).toContain('relocate_guest');
    const promote = await call(t, 'POST', '/learning/promote', {
      cookie: jonas,
      body: { actionType: 'release_backup_code', reason: 'Always accepted' },
    });
    expect(promote.status).toBe(403);
    expect(await promote.json()).toMatchObject({ error: { code: 'POLICY_DENIED' } });
    const unknown = await call(t, 'POST', '/learning/rules/sug-ffffffffffff/approve', {
      cookie: jonas,
      body: {},
    });
    expect(unknown.status).toBe(404);
  });
});
