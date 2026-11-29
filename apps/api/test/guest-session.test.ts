import type { GuestStay } from '@arbio-station/api-client/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createStationApp, type StationTestApp } from './helpers/station.js';

const ANNA = 'rsv-3eeb36b503f1'; // ref 5147351108, "Zielińska"
const OLD = 'rsv-daf3e599dedf'; // ref 5182418608, "Hartley", checked out in June

const post = (t: StationTestApp, body: unknown, origin = 'http://localhost:5173') =>
  Promise.resolve(
    t.app.request('/guest/sessions', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

describe('POST /guest/sessions (booking reference + last name)', () => {
  let t: StationTestApp;
  beforeAll(async () => {
    t = await createStationApp();
  });
  afterAll(async () => t.close());

  it('signs in with a normalised ref and an accent-free, upper-case name; token works', async () => {
    const res = await post(t, { bookingRef: ' 5147-351 108 ', lastName: ' ZIELINSKA ' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { reservationId: string; token: string };
    expect(body.reservationId).toBe(ANNA);
    const stay = await call(t, 'GET', '/guest/stay', { bearer: body.token });
    expect(stay.status).toBe(200);
    expect(((await stay.json()) as GuestStay).reservationId).toBe(ANNA);
  });

  it('fails identically for a wrong name, an unknown ref and an ended stay', async () => {
    const bodies: string[] = [];
    for (const b of [
      { bookingRef: '5147351108', lastName: 'Nobody' },
      { bookingRef: 'ZZZZZZZZZZ', lastName: 'Zielińska' },
      { bookingRef: '5182418608', lastName: 'Hartley' },
    ]) {
      const res = await post(t, b);
      expect(res.status).toBe(401);
      bodies.push(JSON.stringify(await res.json()));
    }
    expect(new Set(bodies).size).toBe(1);
    expect(OLD).toMatch(/^rsv-/);
  });

  it('never logs the name or the raw reference', () => {
    const logs = JSON.stringify(t.logs);
    expect(logs).not.toContain('Nobody');
    expect(logs).not.toContain('5147351108');
  });

  it('refuses a disallowed Origin', async () => {
    const res = await post(
      t,
      { bookingRef: '5147351108', lastName: 'Zielińska' },
      'https://evil.example',
    );
    expect(res.status).toBe(403);
  });

  it('rate limits per booking reference with 429', async () => {
    const t2 = await createStationApp();
    try {
      let last = 0;
      for (let i = 0; i < 6; i++) {
        last = (await post(t2, { bookingRef: 'HM5XXWHBJE', lastName: `wrong${i}` })).status;
      }
      expect(last).toBe(429);
      // even the right name is refused until the window passes
      expect((await post(t2, { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' })).status).toBe(
        429,
      );
    } finally {
      await t2.close();
    }
  });
});
