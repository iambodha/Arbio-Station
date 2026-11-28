import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error('Start the workspace with pnpm dev.');
const children = [];
let stopping = false;
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const stopped = new Promise(resolve => child.once('exit', resolve));
  const signal = force => {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore', windowsHide: true });
      killer.on('error', () => child.kill(force ? 'SIGKILL' : 'SIGTERM'));
      killer.on('exit', code => { if (code !== 0) child.kill(force ? 'SIGKILL' : 'SIGTERM'); });
    } else {
      try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM'); } catch { /* Already stopped. */ }
    }
  };
  const waitForExit = async () => {
    let timer;
    try {
      return await Promise.race([
        stopped.then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 5_000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  signal(false);
  if (!await waitForExit()) {
    signal(true);
    if (!await waitForExit()) {
      console.error('Child did not exit after forced shutdown.');
      process.exitCode = 1;
    }
  }
}
async function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  await Promise.all(children.map(stopChild));
}
for (const [name, script] of [['api', 'dev'], ['guest', 'dev'], ['ops', 'dev'], ['voice', 'dev:server']]) {
  const child = spawn(process.execPath, [pnpmCli, '--filter', `@arbio-station/${name}`, script], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', line => console.log(`[${name}] ${line}`));
  }
  child.on('error', () => { console.error(`[${name}] could not start`); stop(1); });
  child.on('exit', code => stop(code ?? 1));
}
process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));
