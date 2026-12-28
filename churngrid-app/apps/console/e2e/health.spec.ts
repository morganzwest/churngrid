import { readFile } from 'node:fs/promises';
import { workbook } from './files.ts';
import { main, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, phone, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/], actionTimeout: 15_000 });
test.setTimeout(240_000);

const names = ['Alder', 'Birch', 'Cedar', 'Dove', 'Elm', 'Fern', 'Gorse', 'Hazel', 'Iris', 'Juniper'];
/** Clients of whom some have no fee, one is there twice, and calls that stopped long ago. */
const faulty = () => {
  const clients = Array.from({ length: 60 }, (_, n) => [
    ...[`C-${1000 + n}`, `${names[n % 10]} ${n} Ltd`, ['Priya Nair', 'Tom Reed'][n % 2] ?? ''],
    ...[`2023-01-${String(1 + (n % 28)).padStart(2, '0')}`, n > 40 && n % 5 ? '' : 100 + n * 3],
    n % 5 ? '' : '2025-06-10',
  ]);
  return workbook('harbour-gaps.xlsx', {
    Clients: [
      ['Client ID', 'Company Name', 'Account Manager', 'Client Since', 'Monthly Fee', 'Leaving Date'],
      ...clients,
      clients[1] ?? [],
    ],
    Calls: [
      ['Call No', 'Client ID', 'Call Date', 'Minutes'],
      ...Array.from({ length: 180 }, (_, n) => [`K-${n}`, `C-${1000 + (n % 62)}`, '2025-02-03', 5 + (n % 9)]),
    ] as (string | number)[][],
  });
};

test('what is wrong with the data is listed, the most useful fix first, with who it is about', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Data health' }).click();
  await expect(title(page)).toHaveText('Data health');
  await expect(page.getByText('Nothing to check yet')).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(faulty());
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText(/rows find their client/)).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  await page.goto(`${base}/health`);
  const list = main(page).getByRole('region', { name: 'What to fix' });
  // With a row of titles on a wide screen
  await expect(list.getByRole('row')).toHaveCount(phone(page) ? 4 : 5, slow);
  await expect(page.getByText('Ordered by how many facts depend on it.')).toBeVisible();
  for (const words of [
    'Nothing new in Calls since 3 Feb 2025',
    '“Monthly Fee” is blank for 16 clients',
    '4 rows in Calls have no client',
    '1 client appears more than once',
  ])
    await expect(list.getByText(words, { exact: true }).first()).toBeVisible();
  await looksRight(page);

  const row = list.getByRole('row', { name: /Monthly Fee/ });
  const which = row.getByRole('button', { name: /^See which “Monthly Fee”/ });
  await which.click();
  await expect(dialog(page).getByText('1 to 12 of 16')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Next' }).click();
  await expect(dialog(page).getByText('13 to 16 of 16')).toBeVisible();
  // Whoever looked at one list and closed it is back where they were, and begins the next one at its start
  await page.keyboard.press('Escape');
  await expect(which).toBeFocused();
  await list.getByRole('button', { name: /^See which 1 client/ }).click();
  await expect(dialog(page).getByRole('row')).toHaveCount(phone(page) ? 1 : 2);
  await page.keyboard.press('Escape');
  await which.click();
  await expect(dialog(page).getByText('1 to 12 of 16')).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: 'Download as CSV' }).click(),
  ]);
  const text = await readFile(await file.path(), 'utf8');
  expect(text.split('\r\n')).toHaveLength(17);
  await dialog(page).getByRole('link', { name: 'Open the source' }).click();
  await expect(title(page)).toHaveText(/harbour-gaps/);
});
