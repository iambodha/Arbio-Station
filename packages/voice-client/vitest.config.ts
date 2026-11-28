import { defineConfig } from 'vitest/config';

const conditions = ['source', 'module', 'browser', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ['source'] } },
  test: { include: ['src/**/*.test.ts'], environment: 'node', testTimeout: 10_000 },
});
