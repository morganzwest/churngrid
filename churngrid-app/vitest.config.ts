import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Long enough for a computer that is doing everything at once. What must be quick says so itself
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
