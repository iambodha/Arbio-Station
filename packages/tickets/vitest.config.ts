import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Every test runs on Berlin wall-clock time through injected clocks, never the host clock.
    env: { TZ: 'UTC' },
    // Scenario setup replays the data pack; slow machines need more than the 10 s default.
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
