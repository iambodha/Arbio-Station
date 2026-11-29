import { type ArbioDataSource, loadArbioDataSource, SimulatedClock } from '@arbio-station/tickets';
import express from 'express';
import { SignJWT } from 'jose';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  checkOutLookupFrom,
  createGuestTokens,
  GUEST_TOKEN_AUDIENCE,
  GUEST_TOKEN_GRACE_MS,
  GUEST_TOKEN_ISSUER,
  type GuestTokens,
  ownReservationParam,
  requireGuest,
} from '../src/auth/guest-token.js';
import { PACK_TENANT_ID } from '../src/auth/tenant.js';
import { guestActorOf } from '../src/context.js';
import { createErrorHandler } from '../src/errors.js';
import { silentLogger } from '../src/logging/logger.js';
import { DEFAULT_DATA_DIR } from '../src/paths.js';
import { type RequestFn, type Served, serve } from './helpers/http.js';

const SECRET = 'guest-token-test-secret-0123456789abcdef';

interface Stay {
  readonly reservationId: string;
  readonly checkOutAt: Date;
}

const stays = (data: ArbioDataSource): Stay[] => {
  const out: Stay[] = [];
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      const { checkOutAt } = data.reservationTimes(r);
      if (checkOutAt > data.snapshotAt) out.push({ reservationId: r.resourceId, checkOutAt });
    }
  }
  return out;
};

const servers: Served[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const appWith = async (tokens: GuestTokens): Promise<RequestFn> => {
  const app = express();
  app.use('/guest', requireGuest(tokens));
  app.get('/guest/me', (_req, res) => {
    res.json(guestActorOf(res));
  });
  app.get('/guest/reservations/:reservationId', ownReservationParam(), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(createErrorHandler(silentLogger));
  const served = await serve(app);
  servers.push(served);
  return served.request;
};

const get = (app: RequestFn, path: string, token?: string) =>
  app(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

const codeOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe('guest tokens (jose HS256, one reservation, until check-out + 24 h)', () => {
  let data: ArbioDataSource;
  let stay: Stay;
  let other: Stay;

  beforeAll(async () => {
    data = await loadArbioDataSource(DEFAULT_DATA_DIR);
    const all = stays(data);
    const [a, b] = all;
    if (!a || !b) throw new Error('data pack has no upcoming stays');
    stay = a;
    other = all.find((s) => s.reservationId !== a.reservationId) ?? b;
  });

  const tokensAt = (clock: SimulatedClock) =>
    createGuestTokens({ secret: SECRET, clock, checkOutOf: checkOutLookupFrom(data) });

  it('issues a token scoped to one reservation that expires at check-out + 24 h', async () => {
    const clock = new SimulatedClock(data.snapshotAt);
    const tokens = tokensAt(clock);
    const issued = await tokens.issue(stay.reservationId);
    expect(issued.expiresAt.getTime()).toBe(
      Math.floor((stay.checkOutAt.getTime() + GUEST_TOKEN_GRACE_MS) / 1000) * 1000,
    );
    expect(issued.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(await tokens.verify(issued.token)).toMatchObject({
      reservationId: stay.reservationId,
      jti: issued.jti,
    });

    const res = await get(await appWith(tokens), '/guest/me', issued.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      source: 'guest',
      reservationId: stay.reservationId,
      sessionId: issued.jti,
    });
  });

  it('rejects an expired token', async () => {
    const clock = new SimulatedClock(data.snapshotAt);
    const tokens = tokensAt(clock);
    const issued = await tokens.issue(stay.reservationId);
    clock.set(new Date(issued.expiresAt.getTime() + 1000));
    const res = await get(await appWith(tokens), '/guest/me', issued.token);
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe('GUEST_TOKEN_EXPIRED');
  });

  it('rejects a tampered token (payload swapped to another reservation)', async () => {
    const tokens = tokensAt(new SimulatedClock(data.snapshotAt));
    const issued = await tokens.issue(stay.reservationId);
    const [header, payload, signature] = issued.token.split('.');
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, sub: other.reservationId })).toString(
      'base64url',
    );
    const res = await get(await appWith(tokens), '/guest/me', `${header}.${forged}.${signature}`);
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe('GUEST_TOKEN_INVALID');
  });

  it('rejects tokens signed with another key, alg "none", or for another audience', async () => {
    const clock = new SimulatedClock(data.snapshotAt);
    const tokens = tokensAt(clock);
    const exp = Math.floor(stay.checkOutAt.getTime() / 1000);
    const base = () =>
      new SignJWT({ scope: 'guest' })
        .setSubject(stay.reservationId)
        .setJti('0123456789abcdef0123')
        .setIssuer(GUEST_TOKEN_ISSUER)
        .setExpirationTime(exp);
    const otherKey = await base()
      .setAudience(GUEST_TOKEN_AUDIENCE)
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode('a-different-secret-0123456789abcdef'));
    const wrongAudience = await base()
      .setAudience('arbio-staff')
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode(SECRET));
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: stay.reservationId, scope: 'guest', jti: 'x'.repeat(20), exp }),
    ).toString('base64url')}.`;
    for (const token of [otherKey, wrongAudience, unsigned]) {
      await expect(tokens.verify(token)).rejects.toMatchObject({ code: 'GUEST_TOKEN_INVALID' });
    }
  });

  it('carries the tenant as a signed claim (default: the data pack tenant); legacy tokens have none', async () => {
    const clock = new SimulatedClock(data.snapshotAt);
    const issued = await tokensAt(clock).issue(stay.reservationId);
    expect(issued.tenantId).toBe(PACK_TENANT_ID);
    expect((await tokensAt(clock).verify(issued.token)).tenantId).toBe(PACK_TENANT_ID);
    const other = createGuestTokens({
      secret: SECRET,
      clock,
      checkOutOf: checkOutLookupFrom(data),
      tenantId: 'ten_00000002',
    });
    expect((await other.verify((await other.issue(stay.reservationId)).token)).tenantId).toBe(
      'ten_00000002',
    );
    const legacy = await new SignJWT({ scope: 'guest' })
      .setSubject(stay.reservationId)
      .setJti('0123456789abcdef0123')
      .setIssuer(GUEST_TOKEN_ISSUER)
      .setAudience(GUEST_TOKEN_AUDIENCE)
      .setExpirationTime(Math.floor(stay.checkOutAt.getTime() / 1000))
      .setProtectedHeader({ alg: 'HS256' })
      .sign(new TextEncoder().encode(SECRET));
    expect((await tokensAt(clock).verify(legacy)).tenantId).toBeNull();
  });

  it('rejects any request for another reservation (403)', async () => {
    const tokens = tokensAt(new SimulatedClock(data.snapshotAt));
    const issued = await tokens.issue(stay.reservationId);
    const app = await appWith(tokens);
    expect((await get(app, `/guest/reservations/${stay.reservationId}`, issued.token)).status).toBe(
      200,
    );
    const res = await get(app, `/guest/reservations/${other.reservationId}`, issued.token);
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe('FORBIDDEN_RESERVATION');
  });

  it('requires a bearer token and refuses revoked links', async () => {
    const clock = new SimulatedClock(data.snapshotAt);
    const revoked = new Set<string>();
    const tokens = createGuestTokens({
      secret: SECRET,
      clock,
      checkOutOf: checkOutLookupFrom(data),
      isRevoked: (jti) => revoked.has(jti),
    });
    const app = await appWith(tokens);
    const missing = await get(app, '/guest/me');
    expect(missing.status).toBe(401);
    expect(await codeOf(missing)).toBe('GUEST_TOKEN_INVALID');
    const issued = await tokens.issue(stay.reservationId);
    revoked.add(issued.jti);
    expect((await get(app, '/guest/me', issued.token)).status).toBe(401);
  });

  it('does not issue tokens for unknown reservations or stays that have ended', async () => {
    const tokens = tokensAt(new SimulatedClock(data.snapshotAt));
    await expect(tokens.issue('rsv-000000000000')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(tokens.issue('not-a-reservation')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const late = tokensAt(
      new SimulatedClock(new Date(stay.checkOutAt.getTime() + GUEST_TOKEN_GRACE_MS)),
    );
    await expect(late.issue(stay.reservationId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
