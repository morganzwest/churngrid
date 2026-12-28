import { workbook } from './files.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/] });
test.use({ actionTimeout: 15_000 });
test.setTimeout(240_000);

const WORDS = ['Alder', 'Birch', 'Cedar', 'Dove', 'Elm', 'Fern', 'Gorse', 'Hazel', 'Iris', 'Juniper'];
const name = (n: number) => `${WORDS[n % 10]}${WORDS[Math.floor(n / 10)]?.toLowerCase()} Ltd`;
const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
const COUNT = 60;
/** A made-up firm: its clients, tickets that hold their ID, and calls that hold only a name. */
const firm = () =>
  workbook('harbour-firm.xlsx', {
    Clients: [
      ['Client ID', 'Company Name', 'Account Manager', 'Client Since', 'Monthly Fee', 'Leaving Date', 'Leaving Reason'],
      ...Array.from({ length: COUNT }, (_, n) => [
        `C-${1000 + n}`,
        name(n),
        ['Priya Nair', 'Tom Reed', 'Ana Costa'][n % 3] ?? '',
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
const main = (page: Page) => page.locator('main');
const choose = async (page: Page, label: string, option: string | RegExp) => {
  await main(page).getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option }).click();
};
const save = async (page: Page, button: string, note?: string) => {
  await main(page).getByRole('button', { name: button }).click();
  if (note !== undefined) await dialog(page).getByLabel('What changed').fill(note);
  await dialog(page).getByRole('button', { name: 'Save' }).click();
};

test('a data map is suggested, checked, saved as versions and restored', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.goto(`${base}/map`);
  await expect(page.getByText('Nothing to map yet')).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(firm());
  await dialog(page).getByRole('button', { name: 'Add 3 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  const source = new URL(page.url()).pathname;

  await page.goto(`${base}/overview`);
  await page.getByRole('link', { name: 'Open the data map' }).click();
  await expect(title(page)).toHaveText('Data map');
  await expect(page.getByText('Say what your columns mean')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText('This is a suggestion.')).toBeVisible();
  await looksRight(page);

  // By ID without a hand on it, and tidied where the two tables write it differently
  await expect(page.getByText('100% of 200 rows find their client, 23 of them only after tidying IDs')).toBeVisible(
    slow,
  );
  await expect(page.getByText('0 of 53 names approved')).toBeVisible(slow);
  await expect(page.getByText('60 different clients.')).toBeVisible();
  await expect(page.getByText('12 clients left.')).toBeVisible();
  await expect(main(page).getByRole('combobox', { name: 'Use of Leaving Reason' })).toHaveText(/known afterwards/);
  await looksRight(page);
  await page.getByRole('button', { name: 'Review matches' }).scrollIntoViewIfNeeded();
  await looksRight(page);

  // Names are suggested, and a person decides
  await page.getByRole('button', { name: 'Review matches' }).click();
  await expect(dialog(page).getByText('50 names are the same')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Approve those together' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Approve all 50' }).click();
  await expect(dialog(page).getByRole('tab', { name: 'Approved (50)' })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Approve Alderalderr' }).click();
  await expect(dialog(page).getByRole('tab', { name: 'Approved (51)' })).toBeVisible();
  await dialog(page)
    .getByRole('tab', { name: /^Not matched/ })
    .click();
  await dialog(page).getByRole('combobox', { name: 'Which client Zzyzx Quarry is' }).fill('Nobody at all');
  await dialog(page).getByRole('button', { name: 'Link Zzyzx Quarry' }).click();
  await expect(dialog(page).getByText('No client has this name or ID.')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('combobox', { name: 'Which client Zzyzx Quarry is' }).fill('C-1007');
  await page.getByRole('option', { name: /C-1007/ }).click();
  await dialog(page).getByRole('button', { name: 'Link Zzyzx Quarry' }).click();
  await expect(dialog(page).getByRole('tab', { name: 'Approved (52)' })).toBeVisible();
  await dialog(page)
    .getByRole('tab', { name: /^Approved/ })
    .click();
  await dialog(page).getByRole('button', { name: 'Undo Zzyzx Quarry' }).click();
  await expect(dialog(page).getByRole('tab', { name: 'Approved (51)' })).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Review matches' })).toBeFocused();
  await expect(page.getByText(/51 of 53 names approved/)).toBeVisible();

  await main(page).getByRole('button', { name: 'Save data map' }).click();
  await looksRight(page);
  await dialog(page).getByLabel('Note').fill(' ');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByText('Say in a few words what changed.')).toBeVisible();
  await dialog(page).getByLabel('Note').fill('First data map');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Version 1, saved')).toBeVisible();

  // A change is a draft, which can be thrown away once somebody has said so
  await choose(page, 'Account manager', 'Not mapped');
  await expect(page.getByText('These changes are a draft by Marta Ellis.')).toBeVisible();
  await page.getByRole('button', { name: 'See 1 change' }).click();
  await expect(main(page).getByRole('region', { name: 'What is different' })).toContainText('Account Manager');
  await looksRight(page);
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(dialog(page)).toContainText('Discard the draft by Marta Ellis?');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByText('These changes are a draft')).toBeHidden();

  // Decisions about names belong to an ID. They come back with it, and saving another one leaves them out
  await choose(page, 'ID', /^Monthly Fee/);
  await expect(page.getByText(/0 of 53 names approved/)).toBeVisible(slow);
  await main(page).getByRole('button', { name: 'Save new version' }).click();
  await expect(main(page).getByRole('combobox', { name: 'Column in “Tickets”' })).toBeFocused();
  await looksRight(page);
  await main(page).getByRole('switch', { name: 'Use Tickets' }).click();
  await expect(page.getByText('Too few rows match')).toBeHidden();
  await main(page).getByRole('button', { name: 'Save new version' }).click();
  await expect(dialog(page)).toContainText('51 decisions about names were made for another ID or column.');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await choose(page, 'ID', /^Client ID/);
  await expect(page.getByText(/51 of 53 names approved/)).toBeVisible(slow);

  await choose(page, 'Account manager', 'Not mapped');
  await save(page, 'Save new version', 'Managers change too often');
  await expect(page.getByText('Version 2, saved')).toBeVisible();
  const versions = main(page)
    .locator('.card')
    .filter({ has: page.getByRole('heading', { name: 'Versions' }) });
  await expect(versions).toContainText('Managers change too often');
  await versions.getByRole('button', { name: 'First data map' }).click();
  await expect(dialog(page).getByRole('region', { name: 'What is different' })).toContainText('Not mapped');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Restore as a new version' }).click();
  await expect(page.getByText('Version 3, saved')).toBeVisible();
  await expect(main(page).getByRole('combobox', { name: 'Account manager', exact: true })).toHaveText(
    /Account Manager/,
  );
  await looksRight(page);

  // What a saved map uses cannot be removed
  await page.goto(source);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Remove source' }).click();
  await expect(dialog(page)).toContainText('The map of “Clients who may leave” takes columns from it.');
  await expect(dialog(page).getByRole('button', { name: 'Remove' })).toBeDisabled();
  await looksRight(page);
});
