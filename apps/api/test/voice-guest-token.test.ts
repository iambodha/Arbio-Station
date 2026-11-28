import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { intakeLog } from '../src/db/schema.js';
import { call, createStationApp, type StationTestApp, signedPost } from './helpers/station.js';

// The S04 reservation (flat 21): in house on Sat 28 Nov.
const S04_RESERVATION = 'rsv-03585cf0370c';

describe('POST /intake/guest-token (voice server, signed)', () => {
  let t: StationTestApp;
  beforeAll(async () => {
    t = await createStationApp();
  });
  afterAll(async () => t.close());

  it('issues a short-lived guest token for a verified conversation, audited, never logged', async () => {
    const res = await signedPost(t, '/intake/guest-token', {
      reservationId: S04_RESERVATION,
      verification: 'phone_booking_ref_confirmed',
      conversationId: 'voice-session-1',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: string; expiresAt: string };
    const ttl = new Date(body.expiresAt).getTime() - t.clock.now().getTime();
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60 * 60 * 1000);
    // The token works for the guest's own status.
    const status = await call(t, 'GET', '/guest/status', { bearer: body.token });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ reservationId: S04_RESERVATION });
    // Audit receipt with the link id and the verification kind, never the token.
    const rows = await t.holder.db().select().from(intakeLog);
    const receipt = rows.find((r) => r.kind === 'guest_token');
    expect(receipt?.payload).toMatchObject({
      reservationId: S04_RESERVATION,
      verification: 'phone_booking_ref_confirmed',
    });
    expect(JSON.stringify(rows)).not.toContain(body.token);
    expect(t.logs.map((l) => JSON.stringify(l)).join('\n')).not.toContain(body.token);
  });

  it('is strict: unconfirmed phone matches, extra keys and unknown reservations are refused', async () => {
    const unconfirmed = await signedPost(t, '/intake/guest-token', {
      reservationId: S04_RESERVATION,
      verification: 'phone_match_unconfirmed',
    });
    expect(unconfirmed.status).toBe(400);
    const extra = await signedPost(t, '/intake/guest-token', {
      reservationId: S04_RESERVATION,
      verification: 'web_guest_token',
      scope: 'staff',
    });
    expect(extra.status).toBe(400);
    const unknown = await signedPost(t, '/intake/guest-token', {
      reservationId: 'rsv-000000000000',
      verification: 'web_guest_token',
    });
    expect(unknown.status).toBe(404);
  });

  it('needs a valid signature', async () => {
    const res = await t.app.request('/intake/guest-token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId: S04_RESERVATION, verification: 'web_guest_token' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('CORS for the web app (localhost:5174) with credentials', () => {
  let t: StationTestApp;
  beforeAll(async () => {
    t = await createStationApp();
  });
  afterAll(async () => t.close());

  it('answers the preflight and allows credentials', async () => {
    const res = await t.app.request('/inbox', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:5174',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5174');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });
});
