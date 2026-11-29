import '@aikidosec/firewall';

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { addExpressMiddleware, setUser } from '@aikidosec/firewall';
import { type AppDeps, createApp } from './app.js';
import {
  credentialsJson,
  demoStaffSpecs,
  formatCredentials,
  provisionStaffAccounts,
} from './auth/provision.js';
import { createRuntime } from './bootstrap.js';
import { operationsOf } from './composition/operations.js';
import { importArbioPack } from './data/import/index.js';
import {
  ACCESS_SECRETS_KEY_ENV,
  type AccessSecretCipher,
  accessSecretCipherFromEnv,
  createAccessSecretCipher,
  parseAccessSecretsKey,
} from './db/access-secrets.js';
import { tenants } from './db/evidence-schema.js';
import { EnvError, loadEnv } from './env.js';
import { enqueue } from './jobs/queue.js';
import { executionOf, executionTenant } from './jobs/runtime.js';
import { createLlmGateway, createLlmGatewayFromEnv } from './llm/index.js';
import { redactString } from './logging/redact.js';
import { DEFAULT_DATA_DIR } from './paths.js';

/**
 * Entry point. Aikido Zen must be the very first import so it can instrument everything
 * loaded after it. Blocking mode: AIKIDO_BLOCK=true in the process environment.
 */
const main = async (): Promise<void> => {
  const env = loadEnv();
  const { database, deps } = await createRuntime(env);
  const { logger } = deps;

  let cipher: AccessSecretCipher | undefined;
  const configuredSecretsKey = process.env[ACCESS_SECRETS_KEY_ENV]?.trim();
  if (configuredSecretsKey) {
    cipher = accessSecretCipherFromEnv();
  } else if (env.nodeEnv !== 'production') {
    const devSecretsKey = createHash('sha256')
      .update('arbio-dev-local-access-secrets')
      .digest('base64');
    process.env[ACCESS_SECRETS_KEY_ENV] = devSecretsKey;
    cipher = createAccessSecretCipher(parseAccessSecretsKey(devSecretsKey));
    logger.warn(
      'ACCESS_SECRETS_KEY is unset; derived a local ephemeral dev cipher key (non-production only)',
      { code: 'dev_access_secrets_key_derived' },
    );
  }

  const dataDir = env.arbioDataDir ?? DEFAULT_DATA_DIR;
  if (existsSync(resolve(dataDir, '_meta.json'))) {
    const [existingTenant] = await database.db.select({ id: tenants.id }).from(tenants).limit(1);
    if (env.demoMode || (env.nodeEnv === 'development' && !existingTenant)) {
      const vaultCipher = cipher ?? accessSecretCipherFromEnv();
      const report = await importArbioPack(database.db, { dataDir, cipher: vaultCipher });
      logger.info('arbio data pack imported', {
        tenantId: report.tenantId,
        importBatchId: report.importBatchId,
        changed: report.changed,
      });
    }
  }

  const gateway =
    env.nodeEnv === 'test'
      ? createLlmGateway({ primary: null, unavailableReason: 'no LLM in tests' })
      : createLlmGatewayFromEnv(process.env);
  logger.info('LLM gateway configured', {
    plan: gateway.modelFor('plan'),
    interpretTurn: gateway.modelFor('interpret_turn'),
    fallback: gateway.status.fallback,
    degraded: !gateway.status.available,
    reason: gateway.status.reason,
  });

  const runtimeDeps: AppDeps = {
    ...deps,
    zen: { addExpressMiddleware, setUser },
    operations: {
      ...deps.operations,
      gateway,
      ...(cipher ? { cipher } : {}),
    },
  };
  operationsOf(runtimeDeps);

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

  // All routes, planner and worker must share one dependency identity: services and their
  // event hubs are memoised by AppDeps. Spreading here used to strand worker SSE notices.
  const app = createApp(runtimeDeps);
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
  const execution = executionOf(runtimeDeps);
  execution.adapters(executionTenant());
  await enqueue(
    runtimeDeps.db,
    executionTenant(),
    'detector_sweep',
    'detector:bootstrap',
    {},
    execution.now(),
  );
  await enqueue(
    runtimeDeps.db,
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
