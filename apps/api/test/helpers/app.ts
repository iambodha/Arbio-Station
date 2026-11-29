import { systemClock } from '@arbio-station/tickets';
import type { Express } from 'express';
import { type AppDeps, createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/better-auth.js';
import { createGuestTokens } from '../../src/auth/guest-token.js';
import {
  type ProvisionedAccount,
  provisionStaffAccounts,
  type StaffAccountSpec,
} from '../../src/auth/provision.js';
import { totp } from '../../src/auth/totp.js';
import type { VonageVerifyClient } from '../../src/auth/vonage-verify.js';
import { createTestDatabase, type Database } from '../../src/db/client.js';
import { loadEnv } from '../../src/env.js';
import { createLogger, memorySink } from '../../src/logging/logger.js';
import { createEventBus } from '../../src/stream/bus.js';
import { testEnvVars } from './env.js';
import { type RequestFn, serve } from './http.js';

/** An allowed browser origin in the test environment (dev default). */
export const ORIGIN = 'http://localhost:5173';

export interface TestApp {
  readonly app: Express;
  /** A request to the app, served in-process on 127.0.0.1 (app.listen(0) + fetch). */
  readonly request: RequestFn;
  readonly deps: AppDeps;
  readonly database: Database;
  readonly logs: string[];
  close(): Promise<void>;
}

/**
 * `options.database`: serve an existing database (e.g. a "restarted" app on the same data);
 * close() then leaves it open for its owner.
 */
export const createTestApp = async (
  overrides: Partial<AppDeps> = {},
  envVars: Record<string, string> = {},
  options: { readonly database?: Database; readonly vonageVerify?: VonageVerifyClient } = {},
): Promise<TestApp> => {
  const env = loadEnv({ ...testEnvVars(), ...envVars });
  const database = options.database ?? (await createTestDatabase());
  const { lines, sink } = memorySink();
  const logger = createLogger({ sink, level: 'debug' });
  const clock = overrides.clock ?? systemClock;
  const deps: AppDeps = {
    env,
    db: database.db,
    auth: createAuth({
      db: database.db,
      env,
      logger,
      clock,
      vonageVerify: options.vonageVerify,
    }),
    bus: createEventBus(),
    clock,
    logger,
    guestTokens: createGuestTokens({
      secret: env.guestTokenSecret,
      clock: systemClock,
      checkOutOf: () => undefined,
    }),
    ...overrides,
  };
  const app = createApp(deps);
  const served = await serve(app);
  return {
    app,
    request: served.request,
    deps,
    database,
    logs: lines,
    close: async () => {
      await served.close();
      if (!options.database) await database.close();
    },
  };
};

// ---------------------------------------------------------------------------------------------
// Staff helpers
// ---------------------------------------------------------------------------------------------

let counter = 0;

export const staffSpec = (overrides: Partial<StaffAccountSpec> = {}): StaffAccountSpec => {
  counter += 1;
  return {
    staffId: `lena.hartmann${counter}`,
    name: 'Lena Hartmann',
    email: `lena${counter}@arbio-demo.test`,
    team: 'guest_comm_de_at',
    role: 'member',
    senior: false,
    ...overrides,
  };
};

export const provision = async (
  t: TestApp,
  spec: StaffAccountSpec = staffSpec(),
  options: { readonly enrollTotp?: boolean } = {},
): Promise<ProvisionedAccount> => {
  const [account] = await provisionStaffAccounts(
    { db: t.deps.db, env: t.deps.env, logger: t.deps.logger },
    [spec],
    options,
  );
  if (!account) throw new Error('provisioning returned nothing');
  return account;
};

export const jsonRequest = (
  t: TestApp,
  method: string,
  path: string,
  body?: unknown,
  cookie?: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> =>
  t.request(path, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...extraHeaders,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Merges Set-Cookie headers of a response into an existing cookie header. */
export const mergeCookies = (existing: string, res: Response): string => {
  const jar = new Map<string, string>();
  for (const part of existing.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) jar.set(k, v.join('='));
  }
  for (const set of res.headers.getSetCookie()) {
    const [pair = '', ...attrs] = set.split(';');
    const [k, ...v] = pair.trim().split('=');
    if (!k) continue;
    const expired = attrs.some((a) => /max-age=0/i.test(a.trim())) || v.join('=') === '';
    if (expired) jar.delete(k);
    else jar.set(k, v.join('='));
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
};

/** Password sign-in; returns the response and the cookies it set. */
export const signIn = async (t: TestApp, email: string, password: string, cookie = '') => {
  const res = await jsonRequest(t, 'POST', '/auth/sign-in/email', { email, password }, cookie);
  return { res, cookie: mergeCookies(cookie, res) };
};

/** Full staff login: password, then the TOTP challenge. Returns the 2FA-verified cookie. */
export const signInWithTotp = async (t: TestApp, account: ProvisionedAccount): Promise<string> => {
  const first = await signIn(t, account.spec.email, account.password);
  if (!account.totpSecret) throw new Error('account has no TOTP');
  const verify = await jsonRequest(
    t,
    'POST',
    '/auth/two-factor/verify-totp',
    { code: totp(account.totpSecret) },
    first.cookie,
  );
  if (verify.status !== 200) throw new Error(`verify-totp failed: ${verify.status}`);
  return mergeCookies(first.cookie, verify);
};
