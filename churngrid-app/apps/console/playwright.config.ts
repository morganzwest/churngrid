import { defineConfig } from '@playwright/test';

const sizes = { phone: { width: 360, height: 740 }, desktop: { width: 1440, height: 900 } };
export default defineConfig({
  testDir: 'e2e',
  // SPEED=on measures against the limits of the plan instead, on a quiet machine
  ...(process.env.SPEED ? { testMatch: 'speed.ts' } : {}),
  // For a computer that has other things to do. How fast pages are is measured elsewhere
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  reporter: 'line',
  forbidOnly: Boolean(process.env.CI),
  use: {
    baseURL: 'http://localhost:53010',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    trace: 'off',
    // Otherwise a check of contrast can fall in the middle of a fade
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: Object.entries(sizes).flatMap(([size, viewport]) =>
    (['light', 'dark'] as const).map((colorScheme) => ({
      name: `${size} ${colorScheme}`,
      use: { viewport, colorScheme, hasTouch: size === 'phone' },
    })),
  ),
  webServer: [
    { command: 'next build && node e2e/serve.mjs', url: 'http://localhost:53010/icon.svg', timeout: 90_000 },
    {
      command: 'node ../api/test/serve.ts http://localhost:53010 53011 53012',
      url: 'http://127.0.0.1:53011/api/health',
      timeout: 90_000,
    },
  ],
});
