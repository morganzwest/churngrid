import { randomUUID } from 'node:crypto';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (403|404|409|422)/] });
test.setTimeout(180_000);

const choose = async (page: Page, kind: RegExp) => {
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page).getByRole('button', { name: kind }).click();
};
/** Chooses a sheet on the page that stands in for that of Google. Every test has a sheet of its own. */
const approve = async (page: Page, sheet: string) => {
  await dialog(page).getByRole('button', { name: 'Connect with Google Sheets' }).click();
  await expect(title(page)).toHaveText('A stand-in for Google');
  await page.getByLabel('Sheet').fill(sheet);
  await page.getByRole('button', { name: 'Approve' }).click();
};
const read = async (page: Page, link: string) => {
  await dialog(page).getByLabel('Link to the file').fill(link);
  await dialog(page).getByRole('button', { name: 'Read the file' }).click();
};

test('a Google sheet is chosen at Google, copied tab by tab, and connected again after it was withdrawn', async ({
  page,
}) => {
  const sheet = `Client list ${randomUUID().slice(0, 6)}`;
  await started(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await looksRight(page);
  await dialog(page)
    .getByRole('button', { name: /^Google Sheets/ })
    .click();
  await expect(dialog(page)).toContainText('Google has no approval that only reads one file');
  await looksRight(page);
  await approve(page, sheet);
  await expect(dialog(page).getByText('40 rows')).toBeVisible(slow);
  await expect(dialog(page).getByLabel('Name this source')).toHaveValue(sheet);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click();
  await expect(title(page)).toHaveText(sheet, slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  const columns = page.getByRole('region', { name: /^Columns of/ });
  await expect(columns.getByRole('row').filter({ hasText: 'Signed on' })).toContainText('Date');
  await looksRight(page);

  await page.request.post(`http://127.0.0.1:53012/books/sheets?company=${encodeURIComponent(sheet)}`, {
    headers: { 'x-churngrid-test': 'yes' },
  });
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('Google does not let ChurnGrid read this sheet.')).toBeVisible({ timeout: 1500 });
  }).toPass(slow);
  await looksRight(page);
  await page.getByRole('button', { name: 'Connect again' }).click();
  await approve(page, sheet);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Remove source' }).click();
  await expect(dialog(page)).toContainText('unless another source uses the same Google account');
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No sources yet')).toBeVisible();
});

test('a link gives a table, says what is wrong with it, and is read again as somebody corrects it', async ({
  page,
}) => {
  await started(page);
  await choose(page, /^CSV from a link/);
  await looksRight(page);
  await dialog(page).getByText('Make a link from a Google sheet').click();
  await expect(dialog(page)).toContainText('Anybody who gets hold of that link can read the tab');
  await looksRight(page);
  const wrong = dialog(page).locator('.err');
  await read(page, 'http://files.harbour.example/clients.csv');
  await expect(wrong).toContainText('This link starts with http, which is not encrypted.');
  await expect(dialog(page).getByLabel('Link to the file')).toBeFocused();
  await read(page, 'https://files.harbour.example/sign-in');
  await expect(wrong).toContainText('This link gives a web page, not a file.', slow);
  await expect(dialog(page).getByLabel('Link to the file')).toBeFocused();
  await looksRight(page);
  await read(page, 'https://files.harbour.example/semicolons.csv');
  await expect(dialog(page).getByRole('heading', { name: 'Choose tables' })).toBeVisible(slow);
  await expect(dialog(page).getByRole('heading', { name: 'Choose tables' })).toBeFocused();
  await dialog(page).getByText('Change how the file is read').click();
  await dialog(page).getByLabel('Row with the headings').fill('500');
  await dialog(page).getByRole('button', { name: 'Read it again' }).click();
  await expect(dialog(page).getByText('Nothing was changed.')).toBeVisible(slow);
  await looksRight(page);
  await dialog(page).getByLabel('Row with the headings').fill('3');
  await dialog(page).getByRole('button', { name: 'Read it again' }).click();
  await expect(dialog(page).getByText('the headings are on row 3')).toBeVisible(slow);
  await looksRight(page);
  // What was typed is still there, because it is not shown again once a source uses it
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await read(page, 'https://files.harbour.example/clients.csv');
  await expect(dialog(page).getByText('2 rows')).toBeVisible(slow);
  await dialog(page).getByLabel('Name this source').fill('Clients by link');
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(title(page)).toHaveText('Clients by link', slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('CSV from a link, files.harbour.example.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Change the link' }).click();
  await expect(dialog(page).getByLabel('Link to the file')).toHaveValue('');
  await looksRight(page);
});
