// pnpm check:env: offline validation of the env files (names and problems only, never values).
//
//   pnpm check:env                         every default file that exists (see DEFAULTS)
//   pnpm check:env --api apps/api/.env --voice apps/voice/.env.local
//   pnpm check:env --compose .env          the docker-compose file on a server
//   pnpm check:env path/to/file --app api  (one file, older form)
//
// Checks: required variables, secrets >= 32 bytes and different from each other, URLs parse,
// production rules, no undocumented names (each app's .env.example is the inventory), no
// unexpected public VITE_ variables, and INTAKE_WEBHOOK_SECRET / VOICE_GRANT_SECRET equal in the
// api and voice files when both are given. Only the selected files are read; the shell
// environment is ignored. Provider connectivity is not tested.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { APPS, crossCheck, documentedNames, validateApp } from './lib/env-spec.mjs';

type App = 'api' | 'voice' | 'guest' | 'ops' | 'compose';

const root = fileURLToPath(new URL('../', import.meta.url));
const cwd = process.env.INIT_CWD ?? process.cwd();

const DEFAULTS: Record<App, string> = {
  api: 'apps/api/.env',
  voice: 'apps/voice/.env.local',
  guest: 'apps/guest/.env.local',
  ops: 'apps/ops/.env.local',
  compose: '.env',
};
const EXAMPLES: Record<App, string> = {
  api: 'apps/api/.env.example',
  voice: 'apps/voice/.env.example',
  guest: 'apps/guest/.env.example',
  ops: 'apps/ops/.env.example',
  compose: '.env.example',
};

const usage = () => {
  console.error('Usage: pnpm check:env [--api FILE] [--voice FILE] [--guest FILE] [--ops FILE] [--compose FILE]');
  console.error('       pnpm check:env FILE --app api|voice|guest|ops|compose');
  process.exit(2);
};

const args = process.argv.slice(2);
const selected = new Map<App, string>();
let explicit = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i] ?? '';
  if (arg === '--app') {
    const app = args[i + 1] as App;
    const file = args.find((a, j) => j !== i && j !== i + 1 && !a.startsWith('--'));
    if (!(APPS as string[]).includes(app) || app === ('web' as App) || !file) usage();
    selected.set(app, resolve(cwd, file as string));
    explicit = true;
    break;
  }
  if (arg.startsWith('--')) {
    const app = arg.slice(2) as App;
    const file = args[i + 1];
    if (!(app in DEFAULTS) || !file || file.startsWith('--')) usage();
    selected.set(app, resolve(cwd, file as string));
    explicit = true;
    i++;
  } else if (!args.includes('--app')) {
    usage();
  }
}
if (!explicit) {
  for (const [app, file] of Object.entries(DEFAULTS) as [App, string][]) {
    const path = resolve(root, file);
    if (existsSync(path)) selected.set(app, path);
    else console.log(`skip ${app}: ${file} not found`);
  }
  if (selected.size === 0) {
    console.error('No env files found. Copy the .env.example files first (see README.md).');
    process.exit(1);
  }
}

let failed = false;
const parsed = new Map<App, Record<string, string>>();
for (const [app, path] of selected) {
  let env: Record<string, string>;
  let documented: Set<string>;
  try {
    env = parseEnv(readFileSync(path, 'utf8')) as Record<string, string>;
  } catch {
    console.error(`FAIL ${app}: could not read ${path}. No values were logged.`);
    failed = true;
    continue;
  }
  try {
    documented = documentedNames(readFileSync(resolve(root, EXAMPLES[app]), 'utf8'));
  } catch {
    console.error(`FAIL ${app}: could not read ${EXAMPLES[app]}.`);
    failed = true;
    continue;
  }
  parsed.set(app, env);
  const problems: string[] = [
    ...Object.keys(env)
      .filter((k) => !documented.has(k))
      .map((k) => `${k}: not documented in ${EXAMPLES[app]} (typo or removed variable?)`),
    ...validateApp(app, env),
  ];
  if (problems.length) {
    failed = true;
    console.error(`FAIL ${app} (${path})`);
    for (const p of problems) console.error(`  - ${p}`);
  } else {
    console.log(`ok   ${app} (${Object.keys(env).length} variables)`);
  }
}

const api = parsed.get('api');
const voice = parsed.get('voice');
if (api && voice) {
  const problems: string[] = crossCheck(api, voice);
  if (problems.length) {
    failed = true;
    console.error('FAIL api ↔ voice');
    for (const p of problems) console.error(`  - ${p}`);
  } else {
    console.log('ok   api ↔ voice shared secrets match');
  }
}

console.log(failed ? 'Environment: problems found (no values were logged).' : 'Environment OK. Provider connectivity was not tested.');
process.exit(failed ? 1 : 0);
