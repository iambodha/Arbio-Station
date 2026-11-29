import '@aikidosec/firewall';

import { chmod, writeFile } from 'node:fs/promises';
import { addExpressMiddleware, setUser } from '@aikidosec/firewall';
import { createApp } from './app.js';
import {
  credentialsJson,
  demoStaffSpecs,
  formatCredentials,
  provisionStaffAccounts,
} from './auth/provision.js';
import { createRuntime } from './bootstrap.js';
import { EnvError, loadEnv } from './env.js';
import { enqueue } from './jobs/queue.js';
import { executionOf, executionTenant } from './jobs/runtime.js';
import { redactString } from './logging/redact.js';
import { DEFAULT_DATA_DIR } from './paths.js';
import { seedPackIfEmpty } from './platform/demo-seed.js';

/**
 * Entry point. Aikido Zen must be the very first import so it can instrument everything
 * loaded after it. Blocking mode: AIKIDO_BLOCK=true in the process environment.
 */
const main = async (): Promise<void> => {
  const env = loadEnv();
  const { database, deps } = await createRuntime(env);
  const { logger } = deps;

  // Dev/demo: an empty database gets the data pack (idempotent; production needs ARBIO_SEED_PACK=true).
  await seedPackIfEmpty({
    db: database.db,
    logger,
    dataDir: env.arbioDataDir ?? DEFAULT_DATA_DIR,
    isProduction: env.isProduction,
  });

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

  const app = createApp({ ...deps, zen: { addExpressMiddleware, setUser } });
  const server = app.listen(env.port, (error?: Error) => {
    if (error) {
      process.stderr.write(`api failed to listen: ${error.name}\n`);
      process.exit(1);
    }
    logger.info('api listening', {
      port: env.port,
      database: database.kind,
      zenBlocking: env.aikidoBlock,
      demoMode: env.demoMode,
    });
  });

  // Development uses the same durable worker as production's separate worker process.
  const execution = executionOf(deps);
  execution.adapters(executionTenant());
  await enqueue(
    deps.db,
    executionTenant(),
    'detector_sweep',
    'detector:bootstrap',
    {},
    execution.now(),
  );
  await enqueue(
    deps.db,
    executionTenant(),
    'legacy_timers',
    'timers:bootstrap',
    {},
    execution.now(),
  );
  const stopWorker = env.isProduction
    ? null
    : execution.runner.start(() =>
        logger.error('worker iteration failed', { code: 'worker_iteration_failed' }),
      );

  const shutdown = () => {
    server.close();
    void (stopWorker?.() ?? Promise.resolve())
      .then(() => database.close())
      .finally(() => process.exit(0));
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
