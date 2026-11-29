import { mkdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { systemClock } from '@arbio-station/tickets';
import { staffAdminSecret } from '../auth/admin.js';
import {
  createStaffAccount,
  type IssuedEnrollment,
  resetStaffAccount,
} from '../auth/enrollment.js';
import { createDatabase } from '../db/client.js';
import { EnvError, loadEnv } from '../env.js';
import { createLogger } from '../logging/logger.js';
import { SIGNATURE_HEADER, signWebhook, TIMESTAMP_HEADER } from '../security/hmac.js';

/**
 * pnpm --filter @arbio-station/api staff:create -- --email <e> --name "<n>" --team <TeamId> [--role lead|senior]
 * pnpm --filter @arbio-station/api staff:reset  -- --email <e>
 *
 * Prints ONLY the one-time enrolment URL (24 h) to this terminal. No password, no TOTP secret,
 * nothing in the logs. While the API runs it is asked over a signed local request (the
 * database stays with one process); otherwise the database is opened directly.
 */
const USAGE = `Usage:
  staff:create -- --email <email> --name "<name>" --team <team> [--role member|lead|senior]
  staff:reset  -- --email <email>
Teams: guest_comm_de_at, property_management_de, property_management_at, guest_experience, central_ops, finops`;

const main = async (): Promise<void> => {
  const [command, ...rest] = process.argv.slice(2).filter((a) => a !== '--');
  const { values } = parseArgs({
    args: rest,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      team: { type: 'string' },
      role: { type: 'string' },
      'api-url': { type: 'string' },
    },
    strict: true,
  });
  if ((command !== 'create' && command !== 'reset') || !values.email) {
    process.stderr.write(`${USAGE}\n`);
    process.exit(2);
  }
  const body =
    command === 'create'
      ? { email: values.email, name: values.name, team: values.team, role: values.role ?? 'member' }
      : { email: values.email };

  // Quiet logs: the CLI's only output is the link.
  const env = loadEnv({ ...process.env, LOG_LEVEL: 'error' });
  const logger = createLogger({ level: 'error' });

  const apiUrl =
    values['api-url'] ?? process.env.STAFF_ADMIN_API_URL ?? `http://127.0.0.1:${env.port}`;
  const raw = JSON.stringify(body);
  const ts = Math.floor(Date.now() / 1000);
  let issued: Pick<IssuedEnrollment, 'url'> | null = null;
  try {
    const res = await fetch(`${apiUrl}/admin/staff/${command}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(staffAdminSecret(env), ts, raw),
      },
      body: raw,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as {
      url?: string;
      error?: { message?: string };
    } | null;
    if (!res.ok) throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
    if (!json?.url) throw new Error('the API answered without a link');
    issued = { url: json.url };
  } catch (error) {
    const refused =
      error instanceof TypeError ||
      (error instanceof Error && /ECONNREFUSED|fetch failed|timeout/i.test(error.message));
    if (!refused) throw error;
    // The API is not running: open the database ourselves.
    if (env.pgliteDir) await mkdir(env.pgliteDir, { recursive: true });
    const database = createDatabase({
      databaseUrl: env.databaseUrl,
      pgliteDir: env.pgliteDir,
      requireTls: env.isProduction,
    });
    try {
      if (database.kind === 'pglite') await database.migrate();
      const deps = { db: database.db, env, logger, clock: systemClock };
      issued =
        command === 'create'
          ? await createStaffAccount(deps, {
              email: values.email,
              name: values.name ?? '',
              team: values.team as never,
              role: (values.role ?? 'member') as 'member',
            })
          : await resetStaffAccount(deps, values.email);
    } finally {
      await database.close();
    }
  }
  process.stdout.write(
    `Enrolment link for ${values.email} (valid 24 h, use once):\n${issued.url}\n`,
  );
};

main().catch((error: unknown) => {
  if (error instanceof EnvError) process.stderr.write(`${error.message}\n`);
  else process.stderr.write(`${error instanceof Error ? error.message : 'staff command failed'}\n`);
  process.exit(1);
});
