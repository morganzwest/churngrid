import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { CALLS, COUNT, calls } from '../../../packages/scores/test/calls.ts';
import { actions } from './actions.ts';
import { workbook } from './files.ts';
import { choose, main, save } from './firm.ts';
import { mailsTo } from './people.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';
import { watching } from './watching.ts';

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
  await page.goto(`${base}/score`);
  await expect(page.getByText('No version is live')).toBeVisible();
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
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(page.getByText('The last 12 months at a glance')).toBeVisible();
  await expect(page.getByRole('tabpanel').getByText('Calls').last()).toBeVisible();
  await looksRight(page);
  await choose(page, 'Kind', 'Scores');
  await expect(page.getByText('1 entry of this kind.')).toBeVisible();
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
  await scoreFile(page);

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

  await page.goto(`${base}/clients`);
  await names.first().click();
  await expect(title(page)).not.toHaveText('Clients');
  await scoreOne(page);
  await actions(page, base);
  await watching(page, base);
});

/** Rows that are in no source, one of them with a problem, and what is left once they are deleted. */
async function scoreFile(page: Page) {
  await main(page).getByRole('button', { name: 'Score a file' }).click();
  await looksRight(page);
  const pick = dialog(page).locator('input[type=file]');
  await pick.setInputFiles(
    workbook('wrong.xlsx', {
      Leads: [
        ['Number', 'Seats'],
        ['N-1', 4],
      ],
    }),
  );
  await expect(dialog(page).getByText(/No column is called “Client ID”/)).toBeVisible(slow);
  await looksRight(page);
  const head = ['client id', 'Company Name', 'Support Plan', 'Seats', 'Client Since', 'Monthly Fee', 'Colour'];
  const rows = Array.from({ length: 20 }, (_, n) => {
    const seats = n === 3 ? 'many' : 4 + n;
    return [`N-${n}`, `Quayside Joinery ${n}`, n % 2 ? 'None' : 'Full', seats, '2025-03-14', 300 + n, 'red'];
  });
  await pick.setInputFiles(workbook('new leads.xlsx', { Leads: [head, ...rows] }));
  await expect(dialog(page).getByText('19 of 20 rows scored')).toBeVisible(scored);
  await expect(dialog(page).getByText(/“Colour” is not in your main table/)).toBeVisible();
  await expect(
    dialog(page).getByRole('region', { name: 'Not scored' }).getByText('Seats: Enter a number.'),
  ).toBeVisible();
  await looksRight(page);
  const saved = page.waitForEvent('download');
  await dialog(page).getByRole('button', { name: 'Download as CSV' }).click();
  expect((await saved).suggestedFilename()).toMatch(/^churngrid-scored-20\d\d-\d\d-\d\d\.csv$/);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();
  const files = main(page).getByRole('region', { name: 'Files and batches' });
  await expect(files.getByText('Scored', { exact: true })).toBeVisible();
  await looksRight(page);
  await files.getByRole('button', { name: 'new leads.xlsx' }).click();
  await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText(/^The rows and their scores are deleted for everyone/)).toBeVisible();
  await looksRight(page);
  await dialog(page).last().getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(files).toBeHidden();
}

/** From the page of one client: a what-if about them, a score of their own, and one for somebody new. */
async function scoreOne(page: Page) {
  const name = (await title(page).textContent()) ?? '';
  const tab = page.getByRole('tabpanel');
  const chance = tab.getByRole('status');
  await page.getByRole('link', { name: 'Try a what-if' }).click();
  await expect(title(page)).toHaveText('Score one client');
  await expect(tab.getByRole('heading', { name: 'As it is now' })).toBeVisible();
  await looksRight(page);
  const before = await chance.locator('.big').textContent();
  const plan = tab.getByRole('combobox', { name: 'Support plan' });
  const other = /None/.test((await plan.textContent()) ?? '') ? 'Full' : 'None';
  await choose(page, 'Support plan', other);
  await expect(tab.getByText(`It was ${before}.`)).toBeVisible();
  await expect(
    tab.getByText(new RegExp(`^In the data: .+\\. The chance goes from ${before} to .+%\\.$`)),
  ).toBeVisible();
  await expect(chance.locator('.big')).not.toHaveText(before ?? '');
  await looksRight(page);
  await tab.getByRole('button', { name: 'Reset' }).click();
  await expect(chance.locator('.big')).toHaveText(before ?? '');

  await page.getByRole('tab', { name: 'Existing client' }).click();
  await tab.getByRole('combobox', { name: 'Client name or ID' }).fill('nobody of this name');
  await tab.getByRole('button', { name: 'Score', exact: true }).click();
  await expect(page.getByText('No active client fits “nobody of this name”')).toBeVisible();
  await looksRight(page);
  // Suggestions that arrive after the button was pressed would cover the answer
  let press = () => {};
  const pressed = new Promise<void>((done) => {
    press = done;
  });
  await page.route('**/score/find?*', async (r) => {
    await pressed;
    await r.continue();
  });
  await tab.getByRole('combobox', { name: 'Client name or ID' }).fill(name.toLowerCase());
  await tab.getByRole('button', { name: 'Score', exact: true }).click();
  press();
  await expect(tab.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);
  await page.unroute('**/score/find?*');
  await expect(main(page).getByRole('region', { name: 'Newest single scores' }).getByText(name)).toBeVisible();
  await looksRight(page);

  await page.getByRole('tab', { name: 'New record' }).click();
  await tab.getByRole('button', { name: 'Fill in an example' }).click();
  await tab.getByLabel('Seats').fill('many');
  await tab.getByRole('button', { name: 'Add a row' }).click();
  await tab.getByLabel('Call Date').fill('31/02/2026');
  await tab.getByRole('button', { name: 'Score', exact: true }).click();
  await expect(tab.getByText('Enter a real day, such as 14/03/2025.')).toBeVisible();
  await tab.getByLabel('Call Date').fill('14/03/2099');
  await tab.getByRole('button', { name: 'Score', exact: true }).click();
  await expect(tab.getByText('Enter a number.')).toBeVisible();
  await looksRight(page);
  await tab.getByLabel('Seats').fill('12');
  await tab.getByRole('button', { name: 'Remove row 1 of Calls' }).click();
  await tab.getByRole('button', { name: 'Score', exact: true }).click();
  await expect(tab.getByText('No calls were sent, so facts about them count as none.')).toBeVisible();
  await looksRight(page);
}
