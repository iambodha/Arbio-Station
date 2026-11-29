import { defineConfig } from 'vitest/config';

/** Workspace packages resolve to their TypeScript sources (export condition "source"). */
const conditions = ['source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Every test runs on Berlin wall-clock time through injected clocks, never the host clock.
    env: { TZ: 'UTC' },
  },
});
