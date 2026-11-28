// pnpm smoke: fast boot check of the API. Starts apps/api from source on a temp port with an
// on-disk PGlite database in a fresh temp directory and random secrets, checks
//   GET /health   → 200
//   GET /tickets  → 401 without a session
// then stops it and deletes the temp directory. Secrets are generated here and never printed.
// Exit code 0 = pass.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPrefixed, stopChild } from './lib/processes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.SMOKE_PORT ?? 58020);
const base = `http://127.0.0.1:${port}`;
const BOOT_TIMEOUT_MS = 60_000;
const secret = () => randomBytes(32).toString('base64');

// Only what the API needs: nothing from the caller's shell that could point at a real database.
const passThrough = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE', 'APPDATA'];

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

async function waitForHealth(child) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return null;
    try {
      const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) });
      return res;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return null;
}

const dir = await mkdtemp(join(tmpdir(), 'arbio-smoke-'));
let api;
try {
  const env = Object.fromEntries(
    passThrough.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]),
  );
  Object.assign(env, {
    NODE_ENV: 'development',
    PORT: String(port),
    PGLITE_DIR: join(dir, 'pglite'),
    ATTACHMENTS_DIR: join(dir, 'attachments'),
    BETTER_AUTH_SECRET: secret(),
    GUEST_TOKEN_SECRET: secret(),
    INTAKE_WEBHOOK_SECRET: secret(),
    VOICE_GRANT_SECRET: secret(),
    BETTER_AUTH_URL: `${base}`,
    PUBLIC_BASE_URL: `${base}`,
    ALLOWED_ORIGINS: `${base}`,
    LOG_LEVEL: 'warn',
    AIKIDO_BLOCK: 'false',
  });

  api = startPrefixed('api', process.execPath, ['--import', 'tsx', '--conditions=source', 'src/index.ts'], {
    cwd: join(root, 'apps/api'),
    env,
  });
  const started = Date.now();
  const health = await waitForHealth(api);
  check('api boots with on-disk PGlite', health !== null, health ? `${Date.now() - started} ms` : 'did not answer /health');
  if (health) {
    check('GET /health is 200', health.status === 200, String(health.status));
    const tickets = await fetch(`${base}/tickets`, { signal: AbortSignal.timeout(5_000) });
    check('GET /tickets without a session is 401', tickets.status === 401, String(tickets.status));
  }
} catch (err) {
  check('smoke run', false, err?.code ?? err?.name ?? 'error');
} finally {
  if (api) {
    const stopped = await stopChild(api);
    check('api stops cleanly', stopped);
  }
  await rm(dir, { recursive: true, force: true });
}

const ok = checks.length > 0 && checks.every(Boolean);
console.log(ok ? 'smoke: PASS' : 'smoke: FAIL');
process.exit(ok ? 0 : 1);
