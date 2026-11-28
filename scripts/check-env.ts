import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

// Validate only the selected file, never merge credentials from the invoking shell.
// Optional entries may be commented out in the canonical template.
const args = process.argv.slice(2);
const appIndex = args.indexOf('--app');
const app = appIndex === -1 ? 'api' : args[appIndex + 1];
if (appIndex !== -1) args.splice(appIndex, 2);
if (!['api', 'voice', 'web'].includes(app ?? '') || args.length > 1) {
  console.error('Usage: pnpm check:env [path/to/.env] [--app api|voice|web]');
  process.exit(1);
}
const root = fileURLToPath(new URL('../', import.meta.url));
let source: Record<string, string>;
let template: string;
try {
  template = readFileSync(resolve(root, '.env.example'), 'utf8');
  source = parseEnv(readFileSync(resolve(args[0] ?? '.env'), 'utf8'));
} catch {
  console.error('Could not read the env file or .env.example. No values were logged.');
  process.exit(1);
}
const known = new Set([...template.matchAll(/^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)\s*=/gm)].map(match => match[1]));
const unknown = Object.keys(source).filter(key => !known.has(key));
if (unknown.length) {
  console.error(`Undocumented variables: ${unknown.join(', ')}`);
  process.exit(1);
}
// Vite exposes every VITE_ value in the public bundle. Keep a small explicit allowlist.
if (Object.keys(source).some(key => key.startsWith('VITE_') && !['VITE_API_URL', 'VITE_DEMO_NOW'].includes(key))) {
  console.error('Unsupported public VITE_ variable.');
  process.exit(1);
}
try {
  if (app === 'api') {
    const { loadEnv } = await import('../apps/api/src/env.ts');
    loadEnv(source);
  } else if (app === 'voice') {
    const { loadServerConfig, providerConfigFrom } = await import('../apps/voice/apps/server/src/config.ts');
    const config = loadServerConfig(source);
    providerConfigFrom(source, config, undefined);
  } else {
    if (source.VITE_API_URL && !['http:', 'https:'].includes(new URL(source.VITE_API_URL).protocol)) throw new Error();
    if (source.VITE_DEMO_NOW && !Number.isFinite(Date.parse(source.VITE_DEMO_NOW))) throw new Error();
  }
} catch {
  // Do not forward parser errors: URL and schema errors can contain secret-bearing input.
  console.error(`${app} configuration is invalid. Check the app's typed configuration and .env.example; no values were logged.`);
  process.exit(1);
}
console.log(`Environment OK (${app}; ${Object.keys(source).length} documented variables). Provider connectivity was not tested.`);
