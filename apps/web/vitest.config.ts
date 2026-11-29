import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development|production'] } },
  resolve: { conditions: ['source', 'module', 'browser', 'development|production'], alias: { '@arbio-station/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)), '@arbio-station/voice-contracts': fileURLToPath(new URL('../voice/packages/contracts/src/index.ts', import.meta.url)) } },
  test: { include: ['src/**/*.test.ts', 'src/**/*.test.tsx'], environment: 'node', testTimeout: 20_000, hookTimeout: 30_000, maxWorkers: 2 }
});
