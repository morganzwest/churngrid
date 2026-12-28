import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { CALLS, COUNT, calls } from '../../../packages/scores/test/calls.ts';
import { workbook } from './files.ts';
import { choose, main, save } from './firm.ts';
import { mailsTo } from './people.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/], actionTimeout: 15_000 });
test.setTimeout(300_000);
const scored = { timeout: 60_000 };

/** Clients and their calls, with a version that is live. */
const live = async (page: Page, base: string) => {
  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  const managers = ['Priya Nair', 'Tom Reed', 'Ana Costa'];
  // Without the last column, which gives the answer away
  const rows = clients({ count: COUNT }).map((row, n) =>
    [...row.slice(0, -1), managers[n % 3]].map((v) => (v ?? '') as string | number),
  );
  const sheets = { Clients: [[...HEAD.slice(0, -1), 'Account Manager'], ...rows], Calls: [CALLS, ...calls()] };
  await dialog(page).locator('input[type=file]').setInputFiles(workbook('harbour-scores.xlsx', sheets));
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText(/^100% of 3,200 rows find their client/)).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  await page.goto(`${base}/train`);
  const train = main(page).getByRole('button', { name: 'Train', exact: true });
  await expect(train).toBeEnabled(slow);
  // The quickest one alone. How well it does is for other tests
  for (const box of await main(page).getByRole('checkbox').all()) await box.uncheck();
  await main(page)
    .getByRole('checkbox', { name: /logistic/i })
    .check();
  await train.click();
  await expect(page.getByText('Version 1 is ready to check')).toBeVisible({ timeout: 120_000 });
  await page.goto(`${base}/versions/1`);
  await page.getByRole('button', { name: 'Put live' }).click();
  await dialog(page).getByLabel('Why').fill('Better than nothing until there is more data');
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(main(page).getByText('Live', { exact: true })).toBeVisible();
};

test('everyone is scored when a version goes live, and people see who, why and since when', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.goto(`${base}/clients`);
  await expect(page.getByText('No scores yet')).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/runs`);
  await expect(page.getByText('No runs yet')).toBeVisible();
  await looksRight(page);
  await live(page, base);

  await page.goto(`${base}/overview`);
  await expect(title(page)).toHaveText(/^(\d+|No) clients? (is|are) at high risk$/, scored);
  await expect(page.getByText('Contact first')).toBeVisible();
  await expect(page.getByText('One day so far')).toBeVisible();
  await looksRight(page);

  // One stop for the Tab key, and the arrows from there
  const squares = main(page).getByRole('group', { name: 'Every active client' }).getByRole('button');
  expect(await squares.count()).toBeGreaterThan(100);
  await squares.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(squares.nth(1)).toBeFocused();
  await expect(page.getByText('Looked after by').first()).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'By manager' }).click();
  await expect(main(page).getByRole('group', { name: 'Clients of Priya Nair' })).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/clients`);
  await expect(title(page)).toHaveText('Clients');
  await expect(main(page).getByText(/^1 to 15 of/)).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Filter', exact: true }).click();
  await choose(page, 'Risk', 'Medium risk');
  await looksRight(page);
  await page.keyboard.press('Escape');
  await expect(
    main(page)
      .getByText(/% medium$/)
      .first(),
  ).toBeVisible();
  await expect(main(page).getByText(/% low$/)).toHaveCount(0);
  await main(page).getByRole('searchbox', { name: 'Search clients' }).fill('nobody of this name');
  await expect(page.getByText('No matches')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Clear filters' }).last().click();
  const names = main(page).getByRole('link', { name: /^Client \d+ Ltd$/ });
  await expect(names).toHaveCount(15);
  const first = await names.allTextContents();
  // A card on a phone has no title to sort by
  if ((page.viewportSize()?.width ?? 0) < 821) await choose(page, 'Sort by', 'Name, A to Z');
  else await main(page).getByRole('button', { name: 'Client', exact: true }).click();
  await expect.poll(() => names.allTextContents()).not.toEqual(first);
  const listed = await names.allTextContents();
  await names.first().click();
  await expect(title(page)).toHaveText(listed[0] ?? '');
  // Coming back finds the list as it was
  await page.goBack();
  await expect.poll(() => names.allTextContents()).toEqual(listed);
  await names.first().click();
  await expect(title(page)).toHaveText(listed[0] ?? '');
  await expect(page.getByText('First score')).toBeVisible();
  await expect(page.getByText(/^Points add up from a starting point of/)).toBeVisible();
  await looksRight(page);
  await page.getByRole('tab', { name: 'Source data' }).click();
  await expect(page.getByRole('tabpanel').getByText('Support Plan')).toBeVisible();
  await looksRight(page);
  await page.getByRole('tab', { name: 'Related rows' }).click();
  await expect(page.getByRole('tabpanel').getByText('4 rows, newest first.')).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/clients/one?id=nobody%2F1`);
  await expect(page.getByText('No client with this ID was scored here.')).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/runs`);
  await expect(main(page).getByText('A version going live')).toBeVisible();
  await main(page).getByRole('button', { name: 'Score everyone now' }).click();
  const all = main(page).getByRole('button', { name: /20\d\d at \d\d:\d\d$/ });
  await expect(all).toHaveCount(2, scored);
  await expect(page.getByText('All clients are scored')).toBeVisible();
  await looksRight(page);
  await all.first().click();
  await expect(dialog(page).getByText('Most at risk in this run')).toBeVisible();
  await looksRight(page);
  const saved = page.waitForEvent('download');
  await dialog(page).getByRole('button', { name: 'Download as CSV' }).click();
  expect((await saved).suggestedFilename()).toMatch(/^churngrid-scores-20\d\d-\d\d-\d\d\.csv$/);
  await expect(page.getByText('The audit trail says so too')).toBeVisible(slow);
  await page.keyboard.press('Escape');

  // Each account manager can get theirs by email, once somebody says who that is and switches it on
  await page.goto(`${base}/reports`);
  const who = main(page).getByRole('region', { name: 'Who gets it' });
  await expect(who.getByText('No account', { exact: true })).toHaveCount(3);
  await looksRight(page);
  await choose(page, 'Who gets the list of Tom Reed', /^Marta Ellis/);
  await expect(who.getByText('Chosen', { exact: true })).toBeVisible();
  await main(page)
    .getByRole('switch', { name: /^Email each account manager/ })
    .click();
  await expect(main(page).getByText(/^Next on Monday .+, to 1 person, going by the latest scores\.$/)).toBeVisible();
  await expect(main(page).getByRole('article', { name: 'The email' })).toContainText('of the clients of Tom Reed');
  await expect(page.getByText('Nobody gets the list of 2 account managers.')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Send me a test' }).click();
  const email = /to (\S+@\S+)$/.exec((await page.getByText(/^A test is on its way to/).textContent()) ?? '')?.[1] ?? '';
  await expect(main(page).getByRole('region', { name: 'Sent' }).getByText('Test', { exact: true })).toBeVisible();
  await expect.poll(async () => (await mailsTo(page, email)).at(-1)?.subject, scored).toMatch(/^Test: \d+ clients? to/);
  await expect(main(page).getByText('On its way', { exact: true })).toHaveCount(0, slow);
  await page.goto('/account');
  await main(page)
    .getByRole('switch', { name: /^The weekly digest/ })
    .click();
  await expect(page.getByText('You will not get these emails')).toBeVisible();
  await page.goto(`${base}/reports`);
  await expect(who.getByText('Switched it off', { exact: true })).toBeVisible();
});
