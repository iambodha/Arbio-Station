// Child process helpers shared by `pnpm dev` and `pnpm smoke`.
// Children are started in their own process group (POSIX) so the whole tree (pnpm → tsx/vite → node)
// can be stopped together; on Windows taskkill /T does the same.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const GRACE_MS = 5_000;

/** Spawns `command args` with piped output, each line prefixed with `[name]`. */
export function startPrefixed(name, command, args, { cwd, env, onLine } = {}) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  for (const [stream, write] of [
    [child.stdout, (line) => console.log(line)],
    [child.stderr, (line) => console.error(line)],
  ]) {
    createInterface({ input: stream }).on('line', (line) => {
      onLine?.(line);
      write(`[${name}] ${line}`);
    });
  }
  return child;
}

function signalTree(child, force) {
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', ...(force ? ['/F'] : [])], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => child.kill(force ? 'SIGKILL' : 'SIGTERM'));
    killer.on('exit', (code) => {
      if (code !== 0) child.kill(force ? 'SIGKILL' : 'SIGTERM');
    });
    return;
  }
  try {
    process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    try {
      child.kill(force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      /* Already stopped. */
    }
  }
}

/**
 * Stops a child and its process tree: SIGTERM, then SIGKILL after a grace period.
 * Resolves true when it exited, false when even the forced stop did not work.
 */
export async function stopChild(child, graceMs = GRACE_MS) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return true;
  const stopped = new Promise((resolve) => child.once('exit', resolve));
  const waitForExit = async () => {
    let timer;
    try {
      return await Promise.race([
        stopped.then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(false), graceMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  signalTree(child, false);
  if (await waitForExit()) return true;
  signalTree(child, true);
  return waitForExit();
}
