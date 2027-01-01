import { workbook } from './files.ts';
import { main, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/] });
test.use({ actionTimeout: 15_000 });
test.setTimeout(240_000);

const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
/** Made-up clients with made-up company numbers. A spreadsheet has eaten their zeros, and one has none. */
const firm = () =>
  workbook('harbour-companies.xlsx', {
    Clients: [
      ['Client ID', 'Company Name', 'Company Number', 'Client Since', 'Monthly Fee', 'Leaving Date'],
      ...Array.from({ length: 40 }, (_, n) => [
        `C-${1000 + n}`,
        `Harbour client ${n}`,
        n === 9 ? '' : 4_000_000 + n,
        `2023-01-${day(n)}`,
        100 + n * 3,
        n % 5 ? '' : `2025-06-${day(n)}`,
      ]),
    ] as (string | number)[][],
  });
/** What somebody would copy from the site of Companies House for developers. */
const key = async (page: Page): Promise<string> =>
  (await (await page.request.get('http://127.0.0.1:23012/companies-house')).json()).key;

test('Companies House is connected with a key, asked by a recipe, and disconnected', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(firm());
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText('40 different clients.')).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  // Off, and the recipe says where to go
  await page.goto(`${base}/recipe`);
  const step = page.getByRole('switch', { name: 'Company age and overdue accounts' });
  await expect(step).not.toBeChecked(slow);
  await step.click();
  await expect(dialog(page)).toContainText('Connect Companies House first');
  await looksRight(page);
  await dialog(page).getByRole('link', { name: 'Open Connections' }).click();
  await expect(title(page)).toHaveText('Connections');
  await expect(page.getByText('Nothing is sent to Companies House.')).toBeVisible();
  await looksRight(page);

  // A wrong key is not kept
  await main(page).getByRole('button', { name: 'Connect' }).click();
  await dialog(page).getByLabel('API key').fill('not-the-right-key');
  await dialog(page).getByRole('button', { name: 'Connect' }).click();
  await expect(dialog(page).getByText('Companies House does not accept this key.')).toBeVisible(slow);
  await looksRight(page);
  await dialog(page)
    .getByLabel('API key')
    .fill(await key(page));
  await dialog(page).getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('No answers yet.')).toBeVisible();
  await looksRight(page);

  // Nothing leaves before somebody has said so
  await page.goto(`${base}/recipe`);
  await step.click();
  await expect(dialog(page)).toContainText('Send company numbers to Companies House?');
  await expect(dialog(page)).toContainText('the column “Company Number”');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Switch on' }).click();
  await expect(step).toBeChecked();
  await expect(page.getByText('Company numbers are already being sent')).toBeVisible();
  await page.getByRole('button', { name: 'Show Company age and overdue accounts' }).click();
  await expect(dialog(page).getByRole('table').first()).toBeVisible(slow);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();

  await page.goto(`${base}/connections`);
  await expect(page.getByText('Answers about 39 companies are kept.')).toBeVisible(slow);
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Disconnect' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByText('Nothing is sent to Companies House.')).toBeVisible();
  await page.goto(`${base}/recipe`);
  await expect(page.getByText('Companies House is not connected, so')).toBeVisible();
  await looksRight(page);
});
