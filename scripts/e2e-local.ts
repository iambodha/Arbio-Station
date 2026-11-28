/**
 * pnpm e2e:local: boots the API with DEMO_MODE=true, fresh random dev secrets and an in-memory
 * database on E2E_PORT (default 8788, so it does not clash with `pnpm dev:api` on 8787), waits for
 * /health, runs scripts/e2e.ts against it and stops it. The demo credentials go to a 0600 file
 * in a fresh temp directory that is deleted afterwards. Secrets are never printed.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.E2E_PORT ?? '8788';
const apiUrl = `http://localhost:${port}`;
const secret = () => randomBytes(32).toString('base64');

const main = async (): Promise<number> => {
  const dir = await mkdtemp(join(tmpdir(), 'arbio-e2e-'));
  try {
    const credentials = join(dir, 'demo-credentials.json');
    const intakeSecret = secret();
    const apiEnv = {
      ...process.env,
      NODE_ENV: 'development',
      PORT: port,
      DEMO_MODE: 'true',
      DEMO_CREDENTIALS_FILE: credentials,
      BETTER_AUTH_SECRET: secret(),
      GUEST_TOKEN_SECRET: secret(),
      INTAKE_WEBHOOK_SECRET: intakeSecret,
      BETTER_AUTH_URL: apiUrl,
      ALLOWED_ORIGINS: 'http://localhost:5173,http://localhost:5174',
      LOG_LEVEL: 'warn',
    };
    delete apiEnv.DATABASE_URL;
    delete apiEnv.PGLITE_DIR;

    // stdout carries the demo credentials: swallow it, keep stderr.
    const api: ChildProcess = spawn(
      process.execPath,
      ['--import', 'tsx', '--conditions=source', 'src/index.ts'],
      { cwd: join(root, 'apps/api'), env: apiEnv, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    const apiStopped = new Promise<void>((resolve) => {
      api.once('exit', () => resolve());
      api.once('error', () => resolve());
    });
    const signal = (force: boolean) => {
      if (!api.pid) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(api.pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore', windowsHide: true });
        killer.on('error', () => api.kill(force ? 'SIGKILL' : 'SIGTERM'));
        killer.on('exit', (code) => { if (code !== 0) api.kill(force ? 'SIGKILL' : 'SIGTERM'); });
      } else {
        api.kill(force ? 'SIGKILL' : 'SIGTERM');
      }
    };
    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> => stopping ??= (async () => {
      if (api.exitCode !== null || api.signalCode !== null || !api.pid) return;
      const waitForExit = async (): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            apiStopped.then(() => true),
            new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 5_000); }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      };
      signal(false);
      if (!await waitForExit()) {
        signal(true);
        if (!await waitForExit()) throw new Error('API did not exit after forced shutdown');
      }
    })();
    // The main finally awaits the same promise and reports any shutdown failure.
    const onSignal = () => { void stop().catch(() => {}); };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    try {
      let up = false;
      for (let i = 0; i < 120 && api.exitCode === null; i++) {
        try {
          const res = await fetch(`${apiUrl}/health`);
          if (res.ok) {
            up = true;
            break;
          }
        } catch {
          // not listening yet
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!up) {
        console.log(`FAIL  API did not answer ${apiUrl}/health`);
        return 1;
      }
      console.log(`API up on ${apiUrl} (DEMO_MODE, in-memory)`);
      const e2e = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=source', join(root, 'scripts/e2e.ts')],
        {
          cwd: join(root, 'apps/api'),
          env: {
            ...process.env,
            E2E_API_URL: apiUrl,
            INTAKE_WEBHOOK_SECRET: intakeSecret,
            E2E_CREDENTIALS_FILE: credentials,
          },
          stdio: 'inherit',
        },
      );
      return await new Promise<number>((r, reject) => {
        e2e.on('exit', (code) => r(code ?? 1));
        e2e.on('error', reject);
      });
    } finally {
      try {
        await stop();
      } finally {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL  e2e:local (${error instanceof Error ? error.message : 'unknown'})`);
    process.exit(1);
  },
);
