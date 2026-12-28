import { workbook } from './files.ts';
import { dialog, slow } from './sources.ts';
import { expect, type Page } from './test.ts';

const WORDS = ['Alder', 'Birch', 'Cedar', 'Dove', 'Elm', 'Fern', 'Gorse', 'Hazel', 'Iris', 'Juniper'];
const name = (n: number) => `${WORDS[n % 10]}${WORDS[Math.floor(n / 10)]?.toLowerCase()} Ltd`;
const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
const COUNT = 60;
/** A made-up firm: its clients, tickets that hold their ID, and calls that hold only a name. */
const firm = () =>
  workbook('harbour-firm.xlsx', {
    Clients: [
      [
        'Client ID',
        'Company Name',
        'Account Manager',
        'Sector',
        'Client Since',
        'Monthly Fee',
        'Leaving Date',
        'Leaving Reason',
      ],
      ...Array.from({ length: COUNT }, (_, n) => [
        `C-${1000 + n}`,
        name(n),
        ['Priya Nair', 'Tom Reed', 'Ana Costa'][n % 3] ?? '',
        // Written in two ways, and once with a slip
        n === 7 ? 'Retaill' : (['Retail', 'Law', 'retail', 'Building'][n % 4] ?? ''),
        `2023-01-${day(n)}`,
        100 + n * 3,
        n % 5 ? '' : `2025-06-${day(n)}`,
        n % 5 ? '' : ['Price', 'Went elsewhere'][n % 2],
      ]),
    ] as (string | number)[][],
    Tickets: [
      ['Ticket No', 'Client ID', 'Opened', 'Hours'],
      ...Array.from({ length: 200 }, (_, n) => [
        `T-${n}`,
        n % 9 ? `C-${1000 + (n % COUNT)}` : `c${1000 + (n % COUNT)}`,
        `2025-03-${day(n)}`,
        n % 7,
      ]),
    ],
    Calls: [
      ['Call Date', 'Customer', 'Outcome'],
      ...Array.from({ length: 50 }, (_, n) => [`2025-02-${day(n)}`, name(n).toUpperCase(), ['Fine', 'Unhappy'][n % 2]]),
      ['2025-02-03', 'Alderalderr', 'Fine'],
      ['2025-02-04', 'Birchalder & Sons', 'Fine'],
      ['2025-02-05', 'Zzyzx Quarry', 'Unhappy'],
    ] as (string | number)[][],
  });
export const main = (page: Page) => page.locator('main');
export const choose = async (page: Page, label: string, option: string | RegExp) => {
  await main(page).getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option }).click();
};
export const save = async (page: Page, button: string, note?: string) => {
  await main(page).getByRole('button', { name: button }).click();
  if (note !== undefined) await dialog(page).getByLabel('What changed').fill(note);
  await dialog(page).getByRole('button', { name: 'Save' }).click();
};
/** Brings its three tables in, and ends on the page of the source. */
export const addFirm = async (page: Page, base: string) => {
  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(firm());
  await dialog(page).getByRole('button', { name: 'Add 3 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
};
