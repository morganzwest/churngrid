import { defineConfig } from '@playwright/test';

const sizes = { phone: { width: 360, height: 740 }, desktop: { width: 1440, height: 900 } };
export default defineConfig({
  testDir: 'e2e',
  timeout: 20_000,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 8,
  reporter: 'line',
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: 'http://127.0.0.1:53010', locale: 'en-GB', timezoneId: 'Europe/London', trace: 'off' },
  projects: Object.entries(sizes).flatMap(([size, viewport]) =>
    (['light', 'dark'] as const).map((colorScheme) => ({
      name: `${size} ${colorScheme}`,
      use: { viewport, colorScheme, hasTouch: size === 'phone' },
    })),
  ),
  webServer: { command: 'next build && node e2e/serve.mjs', url: 'http://127.0.0.1:53010/icon.svg', timeout: 90_000 },
});
