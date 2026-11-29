import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
// Workspace packages (@arbio-station/api-client, @arbio-station/voice-protocol) resolve to their TS sources.
const conditions = ['source', 'module', 'node', 'development|production'];
export default defineConfig({
  resolve: {
    conditions,
    alias: Object.fromEntries(['core', 'providers', 'context', 'prompts'].map(name => [`@arbio-station/${name}`, fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))]))
  },
  ssr: { resolve: { conditions, externalConditions: ['source'] } },
  test: { include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'tests/integration/**/*.test.ts'], environment: 'node', testTimeout: 10_000 }
});
