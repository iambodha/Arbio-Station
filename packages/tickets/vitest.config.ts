import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Every test runs on Berlin wall-clock time through injected clocks, never the host clock.
    env: { TZ: 'UTC' },
  },
});
