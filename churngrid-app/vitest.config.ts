import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // They share one small database server, so more at once would only wait for each other
    maxWorkers: 3,
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Long enough for a computer that is doing everything at once. What must be quick says so itself
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
