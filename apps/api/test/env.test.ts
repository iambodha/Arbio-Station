import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from '../src/env.js';
import { testEnvVars } from './helpers/env.js';

const fails = (vars: Record<string, string | undefined>): string => {
  try {
    loadEnv(vars);
  } catch (e) {
    if (e instanceof EnvError) return e.message;
    throw e;
  }
  throw new Error('expected EnvError');
};

describe('environment', () => {
  it('parses a valid environment with dev defaults (PGlite in-memory, local origins)', () => {
    const env = loadEnv(testEnvVars());
    expect(env).toMatchObject({
      nodeEnv: 'test',
      port: 8787,
      databaseUrl: null,
      betterAuthUrl: 'http://localhost:8787',
      aikidoBlock: false,
      publicBaseUrl: 'http://localhost:4000',
      voiceGrantSecret: null,
    });
    expect(env.pgliteDir).toMatch(/apps\/api\/\.data\/pglite$/);
    expect(env.attachmentsDir).toMatch(/apps\/api\/\.data\/attachments$/);
    expect(env.allowedOrigins).toContain('http://localhost:5173');
  });

  it('parses booleans and origins', () => {
    const env = loadEnv({
      ...testEnvVars(),
      AIKIDO_BLOCK: 'true',
      ALLOWED_ORIGINS: 'https://staff.arbio.example, https://guest.arbio.example',
    });
    expect(env.aikidoBlock).toBe(true);
    expect(env.allowedOrigins).toEqual([
      'https://staff.arbio.example',
      'https://guest.arbio.example',
    ]);
  });

  it('fails fast on missing or short secrets, naming the variable but never the value', () => {
    const short = 'short-secret-value';
    const message = fails({ ...testEnvVars(), GUEST_TOKEN_SECRET: short, BETTER_AUTH_SECRET: '' });
    expect(message).toMatch(/GUEST_TOKEN_SECRET: GUEST_TOKEN_SECRET must be at least 32 bytes/);
    expect(message).toMatch(/BETTER_AUTH_SECRET/);
    expect(message).not.toContain(short);
    expect(fails({ ...testEnvVars(), INTAKE_WEBHOOK_SECRET: undefined })).toMatch(
      /INTAKE_WEBHOOK_SECRET/,
    );
  });

  it('requires one distinct secret per purpose', () => {
    const vars = testEnvVars();
    expect(fails({ ...vars, GUEST_TOKEN_SECRET: vars.BETTER_AUTH_SECRET })).toMatch(
      /must all be different/,
    );
  });

  it('rejects wildcard or malformed origins', () => {
    expect(fails({ ...testEnvVars(), ALLOWED_ORIGINS: '*' })).toMatch(/ALLOWED_ORIGINS/);
    expect(fails({ ...testEnvVars(), ALLOWED_ORIGINS: 'https://a.example/' })).toMatch(
      /ALLOWED_ORIGINS/,
    );
  });

  it('enforces production requirements (Postgres, https auth URL, explicit origins)', () => {
    const message = fails({ ...testEnvVars(), NODE_ENV: 'production' });
    expect(message).toMatch(/DATABASE_URL: required in production/);
    expect(message).toMatch(/BETTER_AUTH_URL: required in production/);
    expect(message).toMatch(/ALLOWED_ORIGINS: required in production/);
    expect(message).toMatch(/PUBLIC_BASE_URL: required in production/);
    expect(message).toMatch(/VOICE_GRANT_SECRET/);
    const env = loadEnv({
      ...testEnvVars(),
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://arbio_api@db.eu-central-1.example:5432/arbio',
      BETTER_AUTH_URL: 'https://api.arbio.example',
      ALLOWED_ORIGINS: 'https://staff.arbio.example',
      PUBLIC_BASE_URL: 'https://station.arbio.example',
      VOICE_GRANT_SECRET: 'v'.repeat(40),
    });
    expect(env.pgliteDir).toBeNull();
    expect(env.isProduction).toBe(true);
    expect(() => loadEnv({ ...testEnvVars(), DATABASE_URL: 'mysql://x' })).toThrow(EnvError);
  });
});

describe('no demo mode (bug #12)', () => {
  it('DEMO_MODE and DEMO_CREDENTIALS_FILE are refused everywhere, production included', () => {
    expect(fails({ ...testEnvVars(), DEMO_MODE: 'true' })).toMatch(/DEMO_MODE.*removed/);
    expect(fails({ ...testEnvVars(), DEMO_CREDENTIALS_FILE: '/tmp/x.json' })).toMatch(/removed/);
    expect(fails({ ...testEnvVars(), NODE_ENV: 'production', DEMO_MODE: 'true' })).toMatch(
      /DEMO_MODE/,
    );
  });

  it('a short VOICE_GRANT_SECRET or a bad alert address is refused', () => {
    expect(fails({ ...testEnvVars(), VOICE_GRANT_SECRET: 'short' })).toMatch(/VOICE_GRANT_SECRET/);
    expect(fails({ ...testEnvVars(), STAFF_ALERT_EMAILS: 'ops@arbio.example, nope' })).toMatch(
      /STAFF_ALERT_EMAILS/,
    );
    expect(
      loadEnv({ ...testEnvVars(), STAFF_ALERT_EMAILS: 'a@x.example, b@x.example' })
        .staffAlertEmails,
    ).toEqual(['a@x.example', 'b@x.example']);
  });
});

describe('behind the one-origin proxy', () => {
  it('empty values count as unset and BETTER_AUTH_URL may carry the /api prefix', () => {
    const env = loadEnv({
      ...testEnvVars(),
      VOICE_GRANT_SECRET: '',
      PUBLIC_BASE_URL: '',
      ATTACHMENTS_DIR: '',
      PGLITE_DIR: '',
      BETTER_AUTH_URL: 'http://localhost:4000/api',
    });
    expect(env.voiceGrantSecret).toBeNull();
    expect(env.publicBaseUrl).toBe('http://localhost:4000');
    expect(env.betterAuthUrl).toBe('http://localhost:4000/api');
    expect(env.allowedOrigins).toContain('http://localhost:4000');
  });
});
