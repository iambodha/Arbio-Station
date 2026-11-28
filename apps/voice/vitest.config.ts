import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
// Workspace packages (@arbio-station/api-client, @arbio-station/tickets) resolve to their TS sources (INTEGRATION.md D8).
const conditions = ['source', 'module', 'node', 'development|production'];
export default defineConfig({
  resolve: {
    conditions,
    alias: Object.fromEntries(['contracts', 'core', 'providers', 'context', 'prompts', 'arbio-ops', 'triage', 'v2t-tickets'].map(name => [`@arbio-station/${name === 'contracts' ? 'voice-contracts' : name}`, fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))]))
  },
  ssr: { resolve: { conditions, externalConditions: ['source'] } },
  test: { include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'tests/integration/**/*.test.ts'], environment: 'node', testTimeout: 10_000 }
});
