import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: Object.fromEntries(['contracts', 'core', 'providers', 'context', 'prompts', 'arbio-ops', 'triage', 'v2t-tickets'].map(name => [`@arbio-station/${name}`, fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))])) },
  test: { include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'tests/integration/**/*.test.ts'], environment: 'node', testTimeout: 10_000 }
});
