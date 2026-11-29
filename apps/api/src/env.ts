import { z } from 'zod';
import { DEFAULT_ATTACHMENTS_DIR, DEFAULT_PGLITE_DIR, resolveApiPath } from './paths.js';

/** Dev default: the one-origin dev proxy (docs/product/ARCHITECTURE.md §3). */
const DEV_PUBLIC_BASE_URL = 'http://localhost:4000';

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
  /** PGlite data directory (on disk). Default .data/pglite in apps/api. Ignored with DATABASE_URL. */
  PGLITE_DIR: z.string().min(1).optional(),
  BETTER_AUTH_SECRET: secret('BETTER_AUTH_SECRET'),
  BETTER_AUTH_URL: z.url({ error: 'BETTER_AUTH_URL must be a URL' }).optional(),
  GUEST_TOKEN_SECRET: secret('GUEST_TOKEN_SECRET'),
  INTAKE_WEBHOOK_SECRET: secret('INTAKE_WEBHOOK_SECRET'),
  /** Comma-separated browser origins allowed to call the API with credentials. */
  ALLOWED_ORIGINS: z.string().optional(),
  /** Zen blocking mode. Zen itself reads process.env.AIKIDO_BLOCK; this is for logging. */
  AIKIDO_BLOCK: bool,
  /** Removed: refused with a clear message (bug #12). */
  DEMO_MODE: z.string().optional(),
  DEMO_CREDENTIALS_FILE: z.string().optional(),
  /** Origin used in guest links and emails, e.g. https://station.arbio.com. */
  PUBLIC_BASE_URL: z.url({ error: 'PUBLIC_BASE_URL must be a URL' }).optional(),
  /** ≥ 32 bytes: signs the operator join grants for the voice server. */
  VOICE_GRANT_SECRET: z.string().optional(),
  /** Attachment bytes (BlobStore on local disk). Default .data/attachments in apps/api. */
  ATTACHMENTS_DIR: z.string().min(1).optional(),
  /** Comma list of addresses for urgent-ticket and handover alerts. */
  STAFF_ALERT_EMAILS: z.string().optional(),
  /** Behind a reverse proxy: take the client IP from the last X-Forwarded-For hop. */
  TRUST_PROXY: bool,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Data pack directory (check-out times for guest tokens). */
  ARBIO_DATA_DIR: z.string().min(1).optional(),
  /** Optional: turns on the Gemini ticket planner (llm:<model>). Unset → rules only. */
  GOOGLE_API_KEY: z.string().min(1).optional(),
  /** Gemini model for the ticket planner (fast Flash family, like the voice supervisor). */
  GEMINI_PLANNER_MODEL: z.string().regex(/^[\w.-]+$/).default('gemini-3.5-flash'),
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
  readonly trustProxy: boolean;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  readonly arbioDataDir: string | null;
  readonly publicBaseUrl: string;
  /** null outside production when unset: joining a live session then answers 503. */
  readonly voiceGrantSecret: string | null;
  readonly attachmentsDir: string;
  readonly staffAlertEmails: readonly string[];
  /** Gemini planner: null when GOOGLE_API_KEY is unset (rules only). Never logged. */
  readonly googleApiKey: string | null;
  readonly geminiPlannerModel: string;
}

export class EnvError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid environment:\n  - ${problems.join('\n  - ')}`);
    this.name = 'EnvError';
  }
}

/** Dev default: the dev proxy (4000), guest (5174), ops (5175), legacy Vite (5173). */
const DEV_ORIGINS = [
  'http://localhost:4000',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
];

/** Parses an env record (defaults to process.env). Throws EnvError listing every problem. */
export const loadEnv = (
  source: Readonly<Record<string, string | undefined>> = process.env,
): Env => {
  // An empty value means unset (compose and .env files often write VAR=).
  const present = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ''),
  );
  const parsed = RawEnvSchema.safeParse(present);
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
  const secrets = [
    raw.BETTER_AUTH_SECRET,
    raw.GUEST_TOKEN_SECRET,
    raw.INTAKE_WEBHOOK_SECRET,
    ...(raw.VOICE_GRANT_SECRET ? [raw.VOICE_GRANT_SECRET] : []),
  ];
  if (new Set(secrets).size !== secrets.length) {
    problems.push(
      'BETTER_AUTH_SECRET, GUEST_TOKEN_SECRET, INTAKE_WEBHOOK_SECRET and VOICE_GRANT_SECRET must all be different',
    );
  }
  if (raw.DEMO_MODE !== undefined || raw.DEMO_CREDENTIALS_FILE !== undefined) {
    problems.push(
      'DEMO_MODE / DEMO_CREDENTIALS_FILE: removed. There is no demo mode; create staff with pnpm staff:create',
    );
  }
  if (isProduction && !raw.PUBLIC_BASE_URL) {
    problems.push('PUBLIC_BASE_URL: required in production (origin of guest links and emails)');
  }
  if (isProduction && raw.PUBLIC_BASE_URL && !raw.PUBLIC_BASE_URL.startsWith('https://')) {
    problems.push('PUBLIC_BASE_URL: must be https:// in production');
  }
  if (raw.VOICE_GRANT_SECRET !== undefined || isProduction) {
    const grant = secret('VOICE_GRANT_SECRET').safeParse(raw.VOICE_GRANT_SECRET);
    if (!grant.success) {
      problems.push(`VOICE_GRANT_SECRET: ${grant.error.issues[0]?.message ?? 'invalid'}`);
    }
  }
  const emails = (raw.STAFF_ALERT_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  for (const e of emails) {
    if (!z.email().safeParse(e).success) {
      problems.push(`STAFF_ALERT_EMAILS: "${e.slice(0, 60)}" is not an e-mail address`);
    }
  }
  if (problems.length > 0) throw new EnvError(problems);

  return {
    nodeEnv: raw.NODE_ENV,
    isProduction,
    port: raw.PORT,
    databaseUrl: raw.DATABASE_URL ?? null,
    pgliteDir: raw.DATABASE_URL ? null : resolveApiPath(raw.PGLITE_DIR ?? DEFAULT_PGLITE_DIR),
    betterAuthSecret: raw.BETTER_AUTH_SECRET,
    betterAuthUrl: (raw.BETTER_AUTH_URL ?? `http://localhost:${raw.PORT}`).replace(/\/+$/, ''),
    guestTokenSecret: raw.GUEST_TOKEN_SECRET,
    intakeWebhookSecret: raw.INTAKE_WEBHOOK_SECRET,
    allowedOrigins: origins.length > 0 ? origins : isProduction ? [] : DEV_ORIGINS,
    aikidoBlock: raw.AIKIDO_BLOCK,
    trustProxy: raw.TRUST_PROXY,
    logLevel: raw.LOG_LEVEL,
    arbioDataDir: raw.ARBIO_DATA_DIR ?? null,
    publicBaseUrl: (raw.PUBLIC_BASE_URL ?? DEV_PUBLIC_BASE_URL).replace(/\/+$/, ''),
    voiceGrantSecret: raw.VOICE_GRANT_SECRET ?? null,
    attachmentsDir: resolveApiPath(raw.ATTACHMENTS_DIR ?? DEFAULT_ATTACHMENTS_DIR),
    staffAlertEmails: emails,
    googleApiKey: raw.GOOGLE_API_KEY ?? null,
    geminiPlannerModel: raw.GEMINI_PLANNER_MODEL,
  };
};
