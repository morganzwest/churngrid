/**
 * How long each page takes until it stands still and answers, against the limits of the plan (NFR-5): 1.5 seconds on
 * an ordinary laptop and 3 on a phone of the middle range. No part of the checks, for it needs a quiet machine:
 *
 * `SPEED=on pnpm check:browser --project "desktop light" --project "phone light" --workers 1`
 */
import { main } from './firm.ts';
import { live } from './live.ts';
import { started } from './sources.ts';
import { expect, type Page, phone, test } from './test.ts';

test.setTimeout(600_000);
const TIMES = 5;
/** What Chrome itself uses for a phone on 4G, and a laptop with half the speed of this computer on a home connection. */
const LAPTOP = { limit: 1500, slower: 2, latency: 20, megabits: 40 };
const PHONE = { limit: 3000, slower: 4, latency: 165, megabits: 9 };
const PAGES = [
  ...['overview', 'clients', 'actions', 'forecast', 'impact', 'monitor', 'score', 'runs', 'reports', 'sources', 'map'],
  ...['recipe', 'train', 'versions', 'versions/1', 'health', 'connections', 'hubspot', 'developers', 'audit', 'team'],
  'sign-on',
];

declare global {
  interface Window {
    last: number;
  }
}
/** Until nothing on the page changes any more and the browser is free to answer, and nothing more is on its way. */
const settled = async (page: Page, url: string) => {
  await page.goto(url, { waitUntil: 'networkidle' });
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.getByText('One moment.')).toHaveCount(0);
  return page.evaluate(() => window.last);
};

test('every page is ready soon after somebody opens it', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await live(page, base);
  await page.goto(`${base}/clients`);
  const one = main(page)
    .getByRole('link', { name: /^Client \d+ Ltd$/ })
    .first();
  await expect(one).toBeVisible({ timeout: 60_000 });
  const client = (await one.getAttribute('href')) ?? '';

  await page.addInitScript(() => {
    window.last = 0;
    new MutationObserver(() => {
      window.last = performance.now();
    }).observe(document, { subtree: true, childList: true, characterData: true });
    new PerformanceObserver((list) => {
      for (const task of list.getEntries()) window.last = Math.max(window.last, task.startTime + task.duration);
    }).observe({ type: 'longtask', buffered: true });
  });
  const at = phone(page) ? PHONE : LAPTOP;
  const browser = await page.context().newCDPSession(page);
  const speed = (at.megabits * 1_000_000) / 8;
  await browser.send('Network.enable');
  await browser.send('Emulation.setCPUThrottlingRate', { rate: at.slower });
  await browser.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: at.latency,
    downloadThroughput: speed,
    uploadThroughput: speed,
  });
  const missed: string[] = [];
  const middle = (all: number[]) => all.sort((x, y) => x - y)[Math.floor(all.length / 2)] ?? 0;
  for (const url of [...PAGES.map((name) => `${base}/${name}`), client]) {
    const [first, later]: [number[], number[]] = [[], []];
    for (let n = 0; n < TIMES; n++) {
      // As on the first visit of all, and then as on every other day
      await browser.send('Network.clearBrowserCache');
      first.push(await settled(page, url));
      later.push(await settled(page, url));
    }
    const [cold, warm] = [middle(first), middle(later)];
    const name = url === client ? 'one client' : url.slice(base.length + 1);
    process.stdout.write(`\n${name}: ${warm.toFixed(0)} ms, ${cold.toFixed(0)} ms on the first visit`);
    if (cold > at.limit) missed.push(`${name}: ${cold.toFixed(0)} ms`);
  }
  expect(missed).toEqual([]);
});
