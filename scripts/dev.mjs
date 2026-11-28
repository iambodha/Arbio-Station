// pnpm dev: starts api (:8787), voice (:3001), guest (:5174), ops (:5175) and the one-origin dev
// proxy on http://localhost:4000 (ARCHITECTURE.md §3). Output is prefixed per service; Ctrl+C stops
// every process tree (SIGTERM, SIGKILL after 5 s). Each app loads its own env file.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startPrefixed, stopChild } from './lib/processes.mjs';
import { defaultRoutes, listenDevProxy } from './lib/proxy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) {
  console.error('Start the workspace with `pnpm dev`.');
  process.exit(1);
}

const PROXY_PORT = Number(process.env.DEV_PROXY_PORT ?? 4000);
const ports = { api: 8787, voice: 3001, guest: 5174, ops: 5175 };
const origin = `http://localhost:${PROXY_PORT}`;

// [prefix, workspace, script]
const services = [
  ['api', '@arbio-station/api', 'dev'],
  ['voice', '@arbio-station/voice', 'dev:server'],
  ['guest', '@arbio-station/guest', 'dev'],
  ['ops', '@arbio-station/ops', 'dev'],
];

// Friendly hints only: never read or print env file contents.
if (!existsSync(`${root}apps/api/.env`)) {
  console.warn(
    '[dev] apps/api/.env is missing: copy apps/api/.env.example and fill in the secrets (see README).',
  );
}
if (!existsSync(`${root}apps/voice/.env.local`)) {
  console.warn(
    '[dev] apps/voice/.env.local is missing: voice starts without providers and reports them unavailable.',
  );
}

const children = [];
let proxy;
let stopping = false;

async function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  const results = await Promise.all([proxy?.close(), ...children.map((child) => stopChild(child))]);
  if (results.some((ok) => ok === false)) {
    console.error('[dev] a child did not exit after forced shutdown.');
    process.exitCode = 1;
  }
}

process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));

for (const [name, workspace, script] of services) {
  const child = startPrefixed(name, process.execPath, [pnpmCli, '--filter', workspace, script], {
    cwd: root,
    env: process.env,
  });
  children.push(child);
  child.on('error', () => {
    console.error(`[${name}] could not start`);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`[${name}] exited (${signal ?? code}); stopping the other services.`);
    stop(code ?? 1);
  });
}

try {
  proxy = await listenDevProxy({
    port: PROXY_PORT,
    routes: defaultRoutes(ports),
    canonicalHost: `localhost:${PROXY_PORT}`,
    log: (line) => console.error(`[proxy] ${line}`),
  });
  console.log(`[proxy] open ${origin}  (guest: ${origin}/s/<reservationId>#t=…, ops: ${origin}/ops/)`);
  console.log(`[proxy] ${origin}/api → :${ports.api}, /voice → :${ports.voice} (prefix stripped)`);
} catch (err) {
  console.error(`[proxy] could not listen on :${PROXY_PORT} (${err.code ?? err.message}).`);
  stop(1);
}
