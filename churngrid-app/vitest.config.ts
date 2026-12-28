import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // They share one small database server, so more at once would only wait for each other
    maxWorkers: 3,
    globalSetup: 'scripts/test-turn.mjs',
    // Its server needs 2 GB, so it has a command of its own: `pnpm check:sqlserver`
    exclude: [...configDefaults.exclude, ...(process.env.SQL_SERVER ? [] : ['**/sqlserver.test.ts'])],
    // SPEED=on measures against the limits of the plan instead, on a quiet machine
    include: process.env.SPEED
      ? ['{packages,apps}/*/test/speed.ts']
      : ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Long enough for a computer that is doing everything at once. What must be quick says so itself
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
