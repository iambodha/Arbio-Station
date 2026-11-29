import type { GuestStay } from '@arbio-station/api-client/contracts';
import type { PmsAdapter } from '@arbio-station/tickets';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, VOICE_GUEST_TOKEN_TTL_MS } from '../src/app.js';
import { matchReservations } from '../src/product/guest-session.js';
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

  const fromIp = (t: StationTestApp) => {
    const app = createApp({ ...t.deps, clientIp: (c) => c.req.header('x-test-ip') ?? 'unknown' });
    return (ip: string, body: unknown) =>
      Promise.resolve(
        app.request('/guest/sessions', {
          method: 'POST',
          headers: {
            origin: 'http://localhost:5173',
            'content-type': 'application/json',
            'x-test-ip': ip,
          },
          body: JSON.stringify(body),
        }),
      );
  };

  it('failed attempts from IP A do not lock the real guest out on IP B', async () => {
    const t2 = await createStationApp();
    try {
      const send = fromIp(t2);
      for (let i = 0; i < 6; i++)
        await send('A', { bookingRef: 'HM5XXWHBJE', lastName: `wrong${i}` });
      expect((await send('A', { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' })).status).toBe(
        429,
      );
      expect((await send('B', { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' })).status).toBe(
        201,
      );
    } finally {
      await t2.close();
    }
  });

  const spread = async (n: number) => {
    const t2 = await createStationApp();
    const send = fromIp(t2);
    for (let i = 0; i < n; i++) {
      expect(
        (await send(`ip${i}`, { bookingRef: 'HM5XXWHBJE', lastName: `wrong${i}` })).status,
      ).toBe(401);
    }
    return { t2, send };
  };

  it('30 failures over 30 IPs close the reference for everyone, then it reopens', async () => {
    const { t2, send } = await spread(30);
    try {
      const closed = await send('fresh', { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' });
      expect(closed.status).toBe(429);
      expect(JSON.stringify(await closed.json())).toContain('guest link');
      t2.clock.advanceMinutes(61);
      expect(
        (await send('fresh', { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' })).status,
      ).toBe(201);
    } finally {
      await t2.close();
    }
  });

  it('29 failures over many IPs still let the right guest in', async () => {
    const { t2, send } = await spread(29);
    try {
      expect(
        (await send('fresh', { bookingRef: 'HM5XXWHBJE', lastName: 'Whitfield' })).status,
      ).toBe(201);
    } finally {
      await t2.close();
    }
  });

  it('a burst from one IP across references hits the IP limit (429)', async () => {
    const t2 = await createStationApp();
    try {
      const send = fromIp(t2);
      let last = 0;
      for (let i = 0; i < 21; i++)
        last = (await send('A', { bookingRef: `REF${i}`, lastName: 'x' })).status;
      expect(last).toBe(429);
    } finally {
      await t2.close();
    }
  });

  it('refuses before the arrival window with the same generic 401', async () => {
    const early = await post(t, { bookingRef: '5132601609', lastName: 'Visser' });
    const unknown = await post(t, { bookingRef: 'ZZZZ', lastName: 'Visser' });
    expect(early.status).toBe(401);
    expect(await early.json()).toEqual(await unknown.json());
  });

  it('caps the token lifetime at the voice TTL', async () => {
    const t2 = await createStationApp();
    try {
      const res = await Promise.resolve(
        t2.app.request('/guest/sessions', {
          method: 'POST',
          headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
          body: JSON.stringify({ bookingRef: '5147351108', lastName: 'Zielinska' }),
        }),
      );
      const { token } = (await res.json()) as { token: string };
      const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString())
        .exp as number;
      expect(exp * 1000).toBeLessThanOrEqual(t2.clock.now().getTime() + VOICE_GUEST_TOKEN_TTL_MS);
    } finally {
      await t2.close();
    }
  });

  it('input that is empty once normalised never signs in', async () => {
    expect((await post(t, { bookingRef: '5147351108', lastName: '\u0301' })).status).toBe(401);
    expect((await post(t, { bookingRef: '-', lastName: 'Zielinska' })).status).toBe(401);
  });

  it('a stored empty last name or reference never matches', () => {
    const res = (ref: string, last: string) => ({
      resourceId: 'rsv-x',
      channelReservationId: ref,
      guest: { lastName: last },
    });
    const data = {
      units: () => [{ resourceId: 'u' }],
      reservationsForUnit: () => [res('ABC', ''), res('-', 'Smith'), res('ABC', 'Smith')],
    } as unknown as PmsAdapter;
    expect(matchReservations(data, 'abc', '\u0301')).toEqual([]);
    expect(matchReservations(data, '-', 'smith')).toEqual([]);
    expect(matchReservations(data, 'abc', 'smith')).toEqual(['rsv-x']);
  });
});
