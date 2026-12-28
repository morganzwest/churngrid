import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { CALLS, COUNT, calls } from '../../../packages/scores/test/calls.ts';
import { workbook } from './files.ts';
import { main, save } from './firm.ts';
import { dialog, slow } from './sources.ts';
import { expect, type Page } from './test.ts';

/** Clients and their calls, with a version that is live. */
export const live = async (page: Page, base: string) => {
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
