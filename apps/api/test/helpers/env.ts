import { randomBytes } from 'node:crypto';

/** Fresh random secrets per test run: nothing secret is committed. */
export const testEnvVars = (): Record<string, string> => ({
  NODE_ENV: 'test',
  BETTER_AUTH_SECRET: randomBytes(32).toString('base64url'),
  GUEST_TOKEN_SECRET: randomBytes(32).toString('base64url'),
  INTAKE_WEBHOOK_SECRET: randomBytes(32).toString('base64url'),
});
