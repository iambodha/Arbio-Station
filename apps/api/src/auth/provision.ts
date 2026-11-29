import { randomBytes } from 'node:crypto';
import { TenantIdSchema } from '@arbio-station/contracts';
import {
  STAFF_DIRECTORY,
  type StaffMember,
  type TeamId,
  TeamIdSchema,
} from '@arbio-station/tickets';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { session, user } from '../db/schema.js';
import type { Env } from '../env.js';
import type { Logger } from '../logging/logger.js';
import { createAuth } from './better-auth.js';
import { StaffIdSchema } from './staff.js';
import { PACK_TENANT_ID } from './tenant.js';
import { secretFromOtpauthUri, totp } from './totp.js';

/**
 * Staff provisioning (seed script, tests). Accounts are created server-side with a separate
 * Better Auth instance that may sign up; team / role / senior / staffId / tenantId are written
 * directly to the database (they are input: false, so no HTTP request can set them). TOTP
 * enrolment runs through Better Auth's own enable + verify endpoints, so the stored secret is
 * encrypted the same way as for a self-enrolled user.
 */

export const StaffAccountSpecSchema = z.object({
  staffId: StaffIdSchema,
  name: z.string().min(1).max(200),
  email: z.email(),
  team: TeamIdSchema,
  role: z.enum(['member', 'lead']),
  senior: z.boolean(),
  /** The staff member's tenant. Default: the data pack's tenant (demo/dev seeds). */
  tenantId: TenantIdSchema.optional(),
});
export type StaffAccountSpec = z.infer<typeof StaffAccountSpecSchema>;

export interface ProvisionedAccount {
  readonly spec: StaffAccountSpec;
  readonly password: string;
  /** Base32 TOTP secret and otpauth:// URI (null when enrolment was skipped). */
  readonly totpSecret: string | null;
  readonly totpUri: string | null;
}

export interface ProvisionDeps {
  readonly db: Db;
  readonly env: Env;
  readonly logger: Logger;
}

export const DEMO_EMAIL_DOMAIN = 'arbio-demo.test';

export const randomPassword = (): string => randomBytes(18).toString('base64url');

/** Cookie request header from a response's Set-Cookie headers. */
export const cookieHeaderFrom = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((c) => c.length > 0)
    .join('; ');

const ensureOk = async (res: Response, step: string): Promise<void> => {
  if (!res.ok) throw new Error(`provisioning failed at ${step} (HTTP ${res.status})`);
};

export const provisionStaffAccounts = async (
  deps: ProvisionDeps,
  specs: readonly StaffAccountSpec[],
  options: { readonly enrollTotp?: boolean; readonly password?: () => string } = {},
): Promise<ProvisionedAccount[]> => {
  const provisioner = createAuth({ ...deps, allowSignUp: true });
  const out: ProvisionedAccount[] = [];
  for (const raw of specs) {
    const spec = StaffAccountSpecSchema.parse(raw);
    const password = (options.password ?? randomPassword)();
    await ensureOk(
      await provisioner.api.signUpEmail({
        body: { email: spec.email, password, name: spec.name },
        asResponse: true,
      }),
      'sign-up',
    );
    await deps.db
      .update(user)
      .set({
        team: spec.team,
        role: spec.role,
        senior: spec.senior,
        staffId: spec.staffId,
        tenantId: spec.tenantId ?? PACK_TENANT_ID,
      })
      .where(eq(user.email, spec.email));

    let totpSecret: string | null = null;
    let totpUri: string | null = null;
    if (options.enrollTotp ?? true) {
      const signIn = await provisioner.api.signInEmail({
        body: { email: spec.email, password },
        asResponse: true,
      });
      await ensureOk(signIn, 'sign-in');
      const headers = new Headers({ cookie: cookieHeaderFrom(signIn) });
      const enable = await provisioner.api.enableTwoFactor({
        body: { password },
        headers,
        asResponse: true,
      });
      await ensureOk(enable, '2fa-enable');
      const { totpURI } = z.object({ totpURI: z.string() }).parse(await enable.json());
      totpUri = totpURI;
      totpSecret = secretFromOtpauthUri(totpURI);
      const verify = await provisioner.api.verifyTOTP({
        body: { code: totp(totpSecret) },
        headers,
        asResponse: true,
      });
      await ensureOk(verify, '2fa-verify');
    }
    // No session survives provisioning: the person signs in with password + TOTP.
    const [created] = await deps.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, spec.email));
    if (created) await deps.db.delete(session).where(eq(session.userId, created.id));
    out.push({ spec, password, totpSecret, totpUri });
  }
  return out;
};

const toSpec = (m: StaffMember): StaffAccountSpec => ({
  staffId: m.staffId,
  name: m.name,
  email: `${m.staffId}@${DEMO_EMAIL_DOMAIN}`,
  team: m.team,
  role: m.roles.includes('lead') ? 'lead' : 'member',
  senior: m.roles.includes('senior'),
});

/**
 * Demo accounts from STAFF_DIRECTORY: one member per team, plus every lead (the PM teams have
 * one each) and every senior.
 */
export const demoStaffSpecs = (
  directory: readonly StaffMember[] = STAFF_DIRECTORY,
): StaffAccountSpec[] => {
  const picked = new Map<string, StaffMember>();
  const teams = new Set<TeamId>();
  for (const m of directory) {
    if (m.roles.length === 0 && !teams.has(m.team)) {
      teams.add(m.team);
      picked.set(m.staffId, m);
    }
  }
  for (const m of directory) if (m.roles.length > 0) picked.set(m.staffId, m);
  for (const m of directory) {
    if (!teams.has(m.team)) {
      teams.add(m.team);
      picked.set(m.staffId, m);
    }
  }
  return directory.filter((m) => picked.has(m.staffId)).map(toSpec);
};

/** Human-readable credentials for stdout (never logs, never files). */
export const formatCredentials = (accounts: readonly ProvisionedAccount[]): string => {
  const lines = [
    'Demo staff accounts (shown once; store them in your password manager / authenticator app):',
    '',
  ];
  for (const a of accounts) {
    const roles = [a.spec.role === 'lead' ? 'lead' : 'member', a.spec.senior ? 'senior' : null]
      .filter(Boolean)
      .join('+');
    lines.push(`- ${a.spec.staffId} (${a.spec.team}, ${roles})`);
    lines.push(`    email:       ${a.spec.email}`);
    lines.push(`    password:    ${a.password}`);
    if (a.totpSecret) lines.push(`    totp secret: ${a.totpSecret}`);
    if (a.totpUri) lines.push(`    otpauth uri: ${a.totpUri}`);
  }
  return `${lines.join('\n')}\n`;
};

/** Machine-readable demo credentials (DEMO_CREDENTIALS_FILE, local demo / e2e only). */
export const credentialsJson = (accounts: readonly ProvisionedAccount[]): string =>
  `${JSON.stringify(
    {
      accounts: accounts.map((a) => ({
        staffId: a.spec.staffId,
        team: a.spec.team,
        role: a.spec.role,
        senior: a.spec.senior,
        email: a.spec.email,
        password: a.password,
        totpSecret: a.totpSecret,
      })),
    },
    null,
    2,
  )}\n`;
