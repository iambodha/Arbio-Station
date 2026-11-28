import {
  type ArbioDataSource,
  loadArbioDataSource,
  SequentialIdGenerator,
  SimulatedClock,
} from '@arbio-station/tickets';
import { expect } from 'vitest';
import { type AppDeps, createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/better-auth.js';
import { checkOutLookupFrom, createGuestTokens } from '../../src/auth/guest-token.js';
import type { StaffAccountSpec } from '../../src/auth/provision.js';
import { createTestDatabase } from '../../src/db/client.js';
import { loadEnv } from '../../src/env.js';
import { createLogger, memorySink } from '../../src/logging/logger.js';
import { DEFAULT_DATA_DIR } from '../../src/paths.js';
import { SIGNATURE_HEADER, signWebhook, TIMESTAMP_HEADER } from '../../src/security/hmac.js';
import { DEMO_START } from '../../src/station/demo.js';
import { StationHolder } from '../../src/station/holder.js';
import { createStationHolder } from '../../src/station/runtime.js';
import { Station } from '../../src/station/station.js';
import { createEventBus, type StreamNotice } from '../../src/stream/bus.js';
import { ORIGIN, provision, signInWithTotp, staffSpec, type TestApp } from './app.js';
import { testEnvVars } from './env.js';

let pack: ArbioDataSource | null = null;

/** Arbio's data pack, loaded once per test file (read-only). */
export const packData = async (): Promise<ArbioDataSource> => {
  pack ??= await loadArbioDataSource(DEFAULT_DATA_DIR);
  return pack;
};

export interface StationTestApp extends TestApp {
  readonly holder: StationHolder;
  readonly clock: SimulatedClock;
  readonly pack: ArbioDataSource;
  readonly notices: StreamNotice[];
}

/**
 * The full API with a station on an in-memory database. One simulated clock (Sat 28 Nov
 * 10:00 Berlin) drives business time, webhook timestamps and guest-token expiry.
 * demoMode: the station is a resettable demo station, as in production with DEMO_MODE=true.
 */
export const createStationApp = async (
  options: { readonly demoMode?: boolean } = {},
): Promise<StationTestApp> => {
  const env = loadEnv({
    ...testEnvVars(),
    ...(options.demoMode ? { DEMO_MODE: 'true' } : {}),
  });
  const data = await packData();
  const database = await createTestDatabase();
  const { lines, sink } = memorySink();
  const logger = createLogger({ sink, level: 'debug' });
  const bus = createEventBus();
  const notices: StreamNotice[] = [];
  bus.subscribe((n) => notices.push(n));
  const clock = new SimulatedClock(DEMO_START);
  const holder = options.demoMode
    ? await createStationHolder({ demoMode: true, db: database.db, pack: data, bus, logger })
    : new StationHolder({
        station: await Station.open({
          db: database.db,
          pack: data,
          clock,
          ids: new SequentialIdGenerator(),
          bus,
          logger,
        }),
        db: database.db,
        demoClock: clock,
        close: async () => undefined,
      });
  const deps: AppDeps = {
    env,
    db: database.db,
    auth: createAuth({ db: database.db, env, logger }),
    bus,
    clock,
    logger,
    guestTokens: createGuestTokens({
      secret: env.guestTokenSecret,
      clock,
      checkOutOf: checkOutLookupFrom(data),
    }),
    station: holder,
    pack: data,
  };
  return {
    app: createApp(deps),
    deps,
    database,
    logs: lines,
    holder,
    clock,
    pack: data,
    notices,
    close: async () => {
      await holder.close();
      await database.close();
    },
  };
};

/** A signed webhook POST (x-arbio-timestamp + x-arbio-signature over the exact body). */
export const signedPost = (t: StationTestApp, path: string, body: unknown): Promise<Response> => {
  const raw = JSON.stringify(body);
  const ts = Math.floor(t.deps.clock.now().getTime() / 1000);
  return Promise.resolve(
    t.app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(t.deps.env.intakeWebhookSecret, ts, raw),
      },
      body: raw,
    }),
  );
};

/** A 2FA-verified session cookie for a staff member of the directory (people.json ids). */
export const staffSession = async (
  t: StationTestApp,
  overrides: Partial<StaffAccountSpec>,
): Promise<string> => {
  const account = await provision(t, staffSpec(overrides));
  return signInWithTotp(t, account);
};

export const call = (
  t: StationTestApp,
  method: string,
  path: string,
  options: { readonly cookie?: string; readonly bearer?: string; readonly body?: unknown } = {},
): Promise<Response> =>
  Promise.resolve(
    t.app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );

/** Every access code, key box code and wifi password of the pack, and the codes in notes. */
export const knownSecrets = (data: ArbioDataSource): string[] => {
  const codes = new Set(['2580', '1937', '3307', '4471', '8124']);
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      for (const c of data.accessCodesForReservation(r.resourceId)) codes.add(c.code);
    }
  }
  return [...codes];
};

/** Guest names, emails and phones of every reservation in the pack. */
export const knownPersonalData = (data: ArbioDataSource): string[] => {
  const out = new Set<string>();
  for (const unit of data.units()) {
    for (const r of data.reservationsForUnit(unit.resourceId)) {
      const g = r.guest as { fullName?: string; email?: string | null; phone?: string | null };
      for (const v of [g.fullName, g.email, g.phone]) if (v && v.length > 3) out.add(v);
    }
  }
  return [...out];
};

export const expectNoSecretsOrPersonalData = (value: unknown, data: ArbioDataSource): void => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const code of knownSecrets(data)) {
    expect(text, `leaks a code`).not.toMatch(new RegExp(`(?<![0-9])${code}(?![0-9])`));
  }
  for (const pii of knownPersonalData(data)) expect(text, 'leaks personal data').not.toContain(pii);
};
