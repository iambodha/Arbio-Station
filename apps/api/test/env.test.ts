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
      pgliteDir: null,
      betterAuthUrl: 'http://localhost:8787',
      aikidoBlock: false,
      demoMode: false,
    });
    expect(env.allowedOrigins).toContain('http://localhost:5173');
  });

  it('parses booleans and origins', () => {
    const env = loadEnv({
      ...testEnvVars(),
      AIKIDO_BLOCK: 'true',
      DEMO_MODE: '1',
      ALLOWED_ORIGINS: 'https://staff.arbio.example, https://guest.arbio.example',
    });
    expect(env.aikidoBlock).toBe(true);
    expect(env.demoMode).toBe(true);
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
    const env = loadEnv({
      ...testEnvVars(),
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://arbio_api@db.eu-central-1.example:5432/arbio',
      BETTER_AUTH_URL: 'https://api.arbio.example',
      ALLOWED_ORIGINS: 'https://staff.arbio.example',
    });
    expect(env.isProduction).toBe(true);
    expect(() => loadEnv({ ...testEnvVars(), DATABASE_URL: 'mysql://x' })).toThrow(EnvError);
  });
});

describe('DEMO_CREDENTIALS_FILE', () => {
  it('is only accepted with DEMO_MODE=true', () => {
    expect(fails({ ...testEnvVars(), DEMO_CREDENTIALS_FILE: '/tmp/x.json' })).toContain(
      'DEMO_CREDENTIALS_FILE',
    );
    const env = loadEnv({
      ...testEnvVars(),
      DEMO_MODE: 'true',
      DEMO_CREDENTIALS_FILE: '/tmp/x.json',
    });
    expect(env.demoCredentialsFile).toBe('/tmp/x.json');
  });
});
