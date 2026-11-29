import { z } from 'zod';

/**
 * Environment, parsed once at startup with Zod. Fails fast with the names of the bad
 * variables and what is wrong, never their values (they may be secrets).
 */

const MIN_SECRET_BYTES = 32;

const secret = (name: string) =>
  z
    .string({ error: `${name} is required` })
    .refine((v) => Buffer.byteLength(v, 'utf8') >= MIN_SECRET_BYTES, {
      error: `${name} must be at least ${MIN_SECRET_BYTES} bytes`,
    });

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const originSchema = z.string().refine(
  (o) => {
    try {
      const u = new URL(o);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === o;
    } catch {
      return false;
    }
  },
  { error: 'each origin must look like https://host[:port] (no path, no trailing slash, no *)' },
);

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  /** Managed Postgres (EU region) in production. Unset → PGlite. */
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\/.+/, { error: 'DATABASE_URL must be a postgres:// URL' })
    .optional(),
  /** PGlite data directory for a persistent dev database. Unset → in-memory. */
  PGLITE_DIR: z.string().min(1).optional(),
  BETTER_AUTH_SECRET: secret('BETTER_AUTH_SECRET'),
  BETTER_AUTH_URL: z.url({ error: 'BETTER_AUTH_URL must be a URL' }).optional(),
  GUEST_TOKEN_SECRET: secret('GUEST_TOKEN_SECRET'),
  INTAKE_WEBHOOK_SECRET: secret('INTAKE_WEBHOOK_SECRET'),
  /** Comma-separated browser origins allowed to call the API with credentials. */
  ALLOWED_ORIGINS: z.string().optional(),
  /** Zen blocking mode. Zen itself reads process.env.AIKIDO_BLOCK; this is for logging. */
  AIKIDO_BLOCK: bool,
  DEMO_MODE: bool,
  /** Behind a reverse proxy: take the client IP from the last X-Forwarded-For hop. */
  TRUST_PROXY: bool,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Data pack directory (check-out times for guest tokens). */
  ARBIO_DATA_DIR: z.string().min(1).optional(),
  /**
   * DEMO_MODE only: also write the demo staff credentials (JSON, file mode 0600) to this path at
   * boot, so `pnpm e2e` can sign in. Never set it outside a local demo.
   */
  DEMO_CREDENTIALS_FILE: z.string().min(1).optional(),
});

export interface Env {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly isProduction: boolean;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly pgliteDir: string | null;
  readonly betterAuthSecret: string;
  readonly betterAuthUrl: string;
  readonly guestTokenSecret: string;
  readonly intakeWebhookSecret: string;
  readonly allowedOrigins: readonly string[];
  readonly aikidoBlock: boolean;
  readonly demoMode: boolean;
  readonly trustProxy: boolean;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly arbioDataDir: string | null;
  readonly demoCredentialsFile: string | null;
}

export class EnvError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid environment:\n  - ${problems.join('\n  - ')}`);
    this.name = 'EnvError';
  }
}

/** Dev default: Bipo console (5173), web app guest + staff (5174), loopback IP + legacy (3000). */
const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://localhost:3000',
];

/** Parses an env record (defaults to process.env). Throws EnvError listing every problem. */
export const loadEnv = (
  source: Readonly<Record<string, string | undefined>> = process.env,
): Env => {
  const parsed = RawEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`),
    );
  }
  const raw = parsed.data;
  const problems: string[] = [];
  const isProduction = raw.NODE_ENV === 'production';

  const origins = (raw.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  for (const o of origins) {
    if (!originSchema.safeParse(o).success) {
      problems.push(
        `ALLOWED_ORIGINS: "${o.slice(0, 60)}" is not an origin like https://host[:port] (no path, no trailing slash, no *)`,
      );
    }
  }
  if (isProduction && origins.length === 0) {
    problems.push('ALLOWED_ORIGINS: required in production (comma-separated origins)');
  }
  if (isProduction && !raw.BETTER_AUTH_URL) {
    problems.push('BETTER_AUTH_URL: required in production');
  }
  if (isProduction && raw.BETTER_AUTH_URL && !raw.BETTER_AUTH_URL.startsWith('https://')) {
    problems.push('BETTER_AUTH_URL: must be https:// in production (Secure cookies)');
  }
  if (isProduction && !raw.DATABASE_URL) {
    problems.push('DATABASE_URL: required in production (managed Postgres, EU region)');
  }
  if (raw.DATABASE_URL && raw.PGLITE_DIR) {
    problems.push('PGLITE_DIR: set either DATABASE_URL or PGLITE_DIR, not both');
  }
  // Key separation: one secret per purpose, so a leak of one does not forge the others.
  const secrets = [raw.BETTER_AUTH_SECRET, raw.GUEST_TOKEN_SECRET, raw.INTAKE_WEBHOOK_SECRET];
  if (new Set(secrets).size !== secrets.length) {
    problems.push(
      'BETTER_AUTH_SECRET, GUEST_TOKEN_SECRET and INTAKE_WEBHOOK_SECRET must all be different',
    );
  }
  if (raw.DEMO_CREDENTIALS_FILE && !raw.DEMO_MODE) {
    problems.push('DEMO_CREDENTIALS_FILE: only allowed with DEMO_MODE=true');
  }
  if (raw.DEMO_CREDENTIALS_FILE && isProduction) {
    problems.push('DEMO_CREDENTIALS_FILE: not allowed in production');
  }
  if (problems.length > 0) throw new EnvError(problems);

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL ?? null,
    pgliteDir: raw.PGLITE_DIR ?? null,
    betterAuthSecret: raw.BETTER_AUTH_SECRET,
    betterAuthUrl: (raw.BETTER_AUTH_URL ?? `http://localhost:${raw.PORT}`).replace(/\/+$/, ''),
    guestTokenSecret: raw.GUEST_TOKEN_SECRET,
    intakeWebhookSecret: raw.INTAKE_WEBHOOK_SECRET,
    allowedOrigins: origins.length > 0 ? origins : isProduction ? [] : DEV_ORIGINS,
    aikidoBlock: raw.AIKIDO_BLOCK,
    demoMode: raw.DEMO_MODE,
    trustProxy: raw.TRUST_PROXY,
    logLevel: raw.LOG_LEVEL,
    arbioDataDir: raw.ARBIO_DATA_DIR ?? null,
    demoCredentialsFile: raw.DEMO_CREDENTIALS_FILE ?? null,
  };
};
