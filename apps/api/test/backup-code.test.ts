import type { DecisionCard } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listAudit } from '../src/db/read-models.js';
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
const LENA = { staffId: 'lena.hartmann', team: 'guest_comm_de_at', role: 'member' } as const;

const backupIntent = (reservationId: string, n: number) => ({
  schemaVersion: 1,
  intentId: `backup-${reservationId}-${n}`,
  kind: 'guest_needs_backup_access',
  channel: 'voice',
  botId: 'bipo',
  reservationId,
  occurredAt: '2026-11-28T10:00:00+01:00',
  details: {},
  confidence: 0.9,
});

describe('Phase 4: backup code release through the API', () => {
  let t: StationTestApp;
  let lena: string;
  const tokens: Record<string, string> = {};

  /** The bot reports the guest cannot get in; Lena confirms the card (one tap). */
  const approveFor = async (reservationId: string, n: number) => {
    const res = await signedPost(t, '/intake/intent', backupIntent(reservationId, n));
    expect(res.status).toBe(202);
    const { ticketId } = (await res.json()) as { ticketId: string };
    const { cards } = (await (await call(t, 'GET', '/inbox', { cookie: lena })).json()) as {
      cards: DecisionCard[];
    };
    const card = cards.find(
      (c) =>
        c.ticketId === ticketId &&
        c.recommended.steps.some(
          (s) => s.kind === 'propose_action' && s.actionType === 'release_backup_code',
        ),
    );
    expect(card).toBeDefined();
    expectNoSecretsOrPersonalData(card, t.pack);
    const decided = await call(t, 'POST', '/decisions', {
      cookie: lena,
      body: { cardId: card?.id, outcome: 'confirm' },
    });
    expect(decided.status).toBe(200);
    return ticketId;
  };

  beforeAll(async () => {
    t = await createStationApp();
    lena = await staffSession(t, LENA);
    for (const r of [ANNA, SARAH, DANIEL]) {
      const res = await call(t, 'POST', '/guest-links', {
        cookie: lena,
        body: { reservationId: r },
      });
      tokens[r] = ((await res.json()) as { token: string }).token;
    }
  });
  afterAll(async () => t.close());

  it('nothing is released before a person approved it', async () => {
    const res = await call(t, 'POST', '/guest/backup-code', { bearer: tokens[ANNA] });
    expect(res.status).toBe(404);
  });

  it('the verified guest receives the approved code once; events and views hold resource ids only', async () => {
    const ticketId = await approveFor(ANNA, 1);
    const status = await call(t, 'GET', '/guest/status', { bearer: tokens[ANNA] });
    expect(await status.json()).toMatchObject({ backupCodeReady: true });

    // Another guest cannot take it.
    expect((await call(t, 'POST', '/guest/backup-code', { bearer: tokens[SARAH] })).status).toBe(
      404,
    );

    const res = await call(t, 'POST', '/guest/backup-code', { bearer: tokens[ANNA] });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const { codes } = (await res.json()) as { codes: { resourceId: string; code: string }[] };
    const expected = t.pack.accessCodesForReservation(ANNA);
    expect(codes.map((c) => c.resourceId).sort()).toEqual(expected.map((c) => c.resourceId).sort());
    expect(codes.map((c) => c.code).sort()).toEqual(expected.map((c) => c.code).sort());

    // Once only.
    expect((await call(t, 'POST', '/guest/backup-code', { bearer: tokens[ANNA] })).status).toBe(
      404,
    );

    // The code is nowhere else: ticket read model, audit, inbox, stream notices, logs.
    const ticket = await call(t, 'GET', `/tickets/${ticketId}`, { cookie: lena });
    expectNoSecretsOrPersonalData(await ticket.json(), t.pack);
    const audit = await listAudit(t.holder.db(), { ticketId, limit: 500 });
    expect(audit.filter((a) => a.eventType === 'AccessCodeReleased')).toHaveLength(expected.length);
    for (const row of audit.filter((a) => a.eventType === 'AccessCodeReleased')) {
      expect(row).toMatchObject({ actorType: 'guest', approvedBy: 'lena.hartmann' });
    }
    expectNoSecretsOrPersonalData(audit, t.pack);
    expectNoSecretsOrPersonalData(await t.holder.current().tickets(), t.pack);
    expectNoSecretsOrPersonalData(t.notices, t.pack);
    const logs = t.logs.join('\n').replaceAll(/"durationMs":\d+/g, '"durationMs":0');
    expectNoSecretsOrPersonalData(logs, t.pack);
  });

  it('refused when the sources disagree on the backup code (Studio 11)', async () => {
    await approveFor(DANIEL, 1);
    const res = await call(t, 'POST', '/guest/backup-code', { bearer: tokens[DANIEL] });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('POLICY_DENIED');
    expect(body.error.message).toContain('backup_code_sources_disagree');
    expectNoSecretsOrPersonalData(body, t.pack);
  });
});
