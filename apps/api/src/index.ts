import '@aikidosec/firewall';

import { addHonoMiddleware, setUser } from '@aikidosec/firewall';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createRuntime } from './bootstrap.js';
import { EnvError, loadEnv } from './env.js';
import { redactString } from './logging/redact.js';

/**
 * Entry point. Aikido Zen must be the very first import so it can instrument everything
 * loaded after it. Blocking mode: AIKIDO_BLOCK=true in the process environment.
 * No demo mode, no seeded users: staff accounts come from `pnpm staff:create`.
 */
const main = async (): Promise<void> => {
  const env = loadEnv();
  const { database, deps } = await createRuntime(env);
  const { logger } = deps;

  const app = createApp({ ...deps, zen: { addHonoMiddleware, setUser } });
  const server = serve({ fetch: app.fetch, port: env.port }, (info) => {
    logger.info('api listening', {
      port: info.port,
      database: database.kind,
      zenBlocking: env.aikidoBlock,
    });
  });

  // Time-based rules (handover escalation, shift-end prompts, guest updates) once a minute.
  const ticker = setInterval(() => {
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
    clearInterval(ticker);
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
