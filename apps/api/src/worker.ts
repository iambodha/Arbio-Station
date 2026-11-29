import { pathToFileURL } from 'node:url';
import { createRuntime } from './bootstrap.js';
import { loadEnv } from './env.js';
import { enqueue } from './jobs/queue.js';
import { executionOf, executionTenant } from './jobs/runtime.js';

/** Dedicated production worker. Shares PostgreSQL with the API; never runs HTTP handlers. */
export const startWorker = async () => {
  const runtime = await createRuntime(loadEnv());
  const execution = executionOf(runtime.deps);
  execution.adapters(executionTenant());
  await enqueue(
    runtime.database.db,
    executionTenant(),
    'detector_sweep',
    'detector:bootstrap',
    {},
    execution.now(),
  );
  await enqueue(
    runtime.database.db,
    executionTenant(),
    'legacy_timers',
    'timers:bootstrap',
    {},
    execution.now(),
  );
  const stop = execution.runner.start(() =>
    runtime.deps.logger.error('worker iteration failed', { code: 'worker_iteration_failed' }),
  );
  const shutdown = async () => {
    await stop();
    await runtime.database.close();
  };
  process.once('SIGTERM', () => {
    void shutdown();
  });
  process.once('SIGINT', () => {
    void shutdown();
  });
  return shutdown;
};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startWorker().catch(() => {
    process.stderr.write('worker failed to start\n');
    process.exitCode = 1;
  });
}
