import type { Route } from '@playwright/test';
import { main } from './firm.ts';
import { goTo } from './settings.ts';
import { started } from './sources.ts';
import { expect, type Page, test } from './test.ts';

test.use({ expected: [/status of 503/] });
test.setTimeout(180_000);

const rows = (page: Page) => page.getByRole('region', { name: 'Sources', exact: true });
/** One source, at work until it is at 100%. */
const list = (progress: number) => {
  const status = progress < 100 ? 'syncing' : 'ok';
  const source = { id: 'src_made_up', kind: 'file', name: 'Client list', detail: 'clients.csv', status, progress };
  return { sources: [{ ...source, problem: null, tables: ['clients'], rows: 60, copy: 1, syncedAt: null }] };
};
const training = (status: 'working' | 'done') => {
  const one = { id: 'trn_made_up', goal: 'goal_made_up', person: 'Marta Ellis', mine: true, status, progress: 40 };
  return { trainings: [{ ...one, doing: null, problem: null, version: status === 'done' ? 7 : null }] };
};
/** As if somebody went to another tab, or came back. */
const see = (page: Page, seen: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, !seen);
/** From here on time only passes on the page when the test says so, however slow the machine is. */
const stopTime = async (page: Page) => page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));

/** What the page asks at one address of the API. Each question stays open until the test answers it. */
const questions = async (page: Page, path: string) => {
  const open: Route[] = [];
  let count = 0;
  await page.route(
    ({ pathname }) => pathname.startsWith('/api/') && pathname.endsWith(path),
    (route) => {
      count += 1;
      open.push(route);
    },
  );
  // Whatever the page asked before this is noted once this is answered
  const noted = () => page.evaluate(async () => (await window.fetch('/icon.svg', { cache: 'no-store' })).ok);
  return {
    asked: async () => {
      await noted();
      return count;
    },
    answer: async (json: object, status = 200) => {
      await expect.poll(() => open.length).toBe(1);
      await open.shift()?.fulfill({ status, json });
    },
    /** How long it takes on the page until it asks. */
    wait: async (step = 1000) => {
      for (let passed = 0; passed <= 60_000; passed += step) {
        await noted();
        if (open.length > 0) return passed;
        await page.clock.runFor(step);
      }
      throw new Error(`Nothing was asked at ${path}`);
    },
  };
};

test('a tab that nobody looks at asks nothing, and says what came of it once somebody is back', async ({ page }) => {
  await started(page);
  const sources = await questions(page, '/sources');
  const trainings = await questions(page, '/training');
  await page.clock.install();
  await page.reload();
  await sources.answer(list(40));
  await trainings.answer(training('working'));
  await expect(rows(page)).toContainText('Syncing 40%');
  await stopTime(page);
  await sources.wait();
  await trainings.wait();
  const before = [await sources.asked(), await trainings.asked()];

  // The work ends just after somebody has gone. A message would be over before they are back, so it waits for them
  await see(page, false);
  await sources.answer(list(100));
  await trainings.answer(training('done'));
  await page.clock.runFor(120_000);
  expect([await sources.asked(), await trainings.asked()]).toEqual(before);
  const message = page.getByRole('status').filter({ hasText: 'Version 7 is ready to check' });
  await expect(message).toHaveCount(0);

  // No time passes, so this is asked at once
  await see(page, true);
  await sources.answer(list(100));
  await trainings.answer(training('done'));
  await expect(rows(page)).toContainText('Working');
  await expect(message).toHaveCount(1);
  await expect(page.locator('.toast', { hasText: 'Version 7 is ready to check' })).toBeVisible();

  // There is nothing left to ask about
  await page.clock.runFor(60_000);
  expect([await sources.asked(), await trainings.asked()]).toEqual(before.map((n) => n + 1));
});

test('a page asks one question at a time, less often while it gets no answer, and none once it is left', async ({
  page,
}) => {
  await started(page);
  const sources = await questions(page, '/sources');
  await page.clock.install();
  await page.reload();
  await sources.answer(list(10));
  await expect(rows(page)).toContainText('Syncing 10%');
  await stopTime(page);
  await sources.wait();
  const before = await sources.asked();

  // A slow answer gets no second question beside it, also when somebody comes back to the tab meanwhile
  await page.clock.runFor(60_000);
  await see(page, false);
  await see(page, true);
  expect(await sources.asked()).toBe(before);
  await sources.answer(list(20));
  await expect(rows(page)).toContainText('Syncing 20%');
  // That answer may be from before they came back, so the next question does not wait
  expect(await sources.wait(10)).toBeLessThan(1000);

  const problem = { status: 503, detail: 'The machine is busy.' };
  for (const least of [3000, 6000, 12_000, 24_000, 30_000, 30_000]) {
    await sources.answer(problem, 503);
    await expect(main(page).getByText(problem.detail)).toBeVisible();
    const waited = await sources.wait();
    expect(waited).toBeGreaterThanOrEqual(least);
    expect(waited).toBeLessThan(least + 3000);
  }
  await sources.answer(list(30));
  await expect(rows(page)).toContainText('Syncing 30%');
  await expect(main(page).getByText(problem.detail)).toBeHidden();
  expect(await sources.wait()).toBeLessThan(5000);

  // Its answer comes after somebody has gone to another page
  const last = await sources.asked();
  await page.clock.resume();
  await goTo(page, 'Versions');
  await sources.answer(list(40));
  await page.clock.runFor(60_000);
  await see(page, true);
  expect(await sources.asked()).toBe(last);
});

test('workspaces that wait for a restore open once somebody is back, and are not asked about meanwhile', async ({
  page,
}) => {
  await started(page);
  const real: { organisations: object[] } = await page.evaluate(async () =>
    (await window.fetch('/api/organisations')).json(),
  );
  const held = { organisations: real.organisations.map((o) => ({ ...o, held: true, runs: true, workspaces: [] })) };
  const problem = 'The list is not there.';
  const parts = { parts: [{ name: 'worker', state: 'fails', problem }] };
  const organisations = await questions(page, '/organisations');
  const installation = await questions(page, '/installation');
  await page.clock.install();
  await page.goto('/workspaces');
  await organisations.answer(held);
  await installation.answer(parts);
  const message = page.getByText('ChurnGrid went back to an earlier backup.');
  await expect(message).toBeVisible();
  await expect(page.getByText(problem)).toBeVisible();
  await stopTime(page);
  await organisations.wait();
  await installation.wait();
  const before = [await organisations.asked(), await installation.asked()];

  await see(page, false);
  await organisations.answer(held);
  await installation.answer(parts);
  await page.clock.runFor(120_000);
  expect([await organisations.asked(), await installation.asked()]).toEqual(before);

  // No time passes, so this is asked at once
  await see(page, true);
  await organisations.answer(real);
  await expect(page.getByRole('link', { name: 'Open UK clients' })).toBeVisible();
  await expect(message).toHaveCount(0);
  await page.clock.runFor(60_000);
  expect([await organisations.asked(), await installation.asked()]).toEqual(before.map((n) => n + 1));
});
