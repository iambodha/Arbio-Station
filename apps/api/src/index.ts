import '@aikidosec/firewall';

import { chmod, writeFile } from 'node:fs/promises';
import { addHonoMiddleware, setUser } from '@aikidosec/firewall';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import {
  credentialsJson,
  demoStaffSpecs,
  formatCredentials,
  provisionStaffAccounts,
} from './auth/provision.js';
import { createRuntime } from './bootstrap.js';
import { EnvError, loadEnv } from './env.js';
import { redactString } from './logging/redact.js';

/**
 * Entry point. Aikido Zen must be the very first import so it can instrument everything
 * loaded after it. Blocking mode: AIKIDO_BLOCK=true in the process environment.
 */
const main = async (): Promise<void> => {
  const env = loadEnv();
  const { database, deps } = await createRuntime(env);
  const { logger } = deps;

  // Demo convenience: an in-memory database starts empty, so seed demo staff and print the
  // credentials once to stdout (never to logs).
  if (env.demoMode && database.kind === 'pglite' && !env.pgliteDir) {
    const accounts = await provisionStaffAccounts(
      { db: database.db, env, logger },
      demoStaffSpecs(),
    );
    process.stdout.write(formatCredentials(accounts));
    if (env.demoCredentialsFile) {
      // Local demo / e2e only (env.ts refuses it without DEMO_MODE and in production).
      await writeFile(env.demoCredentialsFile, credentialsJson(accounts), { mode: 0o600 });
      await chmod(env.demoCredentialsFile, 0o600);
    }
  }

  const app = createApp({ ...deps, zen: { addHonoMiddleware, setUser } });
  const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
    logger.info('api listening', {
      port: info.port,
      database: database.kind,
      zenBlocking: env.aikidoBlock,
      demoMode: env.demoMode,
    });
  });

  // Time-based rules (handover escalation, shift-end prompts, guest updates) once a minute.
  // In demo mode business time is the simulated clock, moved only by /demo/advance.
  const ticker = env.demoMode
    ? null
    : setInterval(() => {
        deps.station
          ?.current()
          .tick()
          .catch((error: unknown) =>
            logger.error('tick failed', {
              errorName: error instanceof Error ? error.name : 'unknown',
            }),
          );
      }, 60_000);

  const shutdown = () => {
    if (ticker) clearInterval(ticker);
    server.close();
    void database.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
};

main().catch((error: unknown) => {
  if (error instanceof EnvError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    const detail = error instanceof Error ? `${error.name}: ${redactString(error.message)}` : '';
    process.stderr.write(`api failed to start ${detail}\n`);
  }
  process.exit(1);
});
