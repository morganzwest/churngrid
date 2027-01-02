import { broken, clientRows, clients, large, renamedColumn, workbook } from './files.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ expected: [/status of (403|404|422|503)|ERR_FAILED|ERR_INTERNET_DISCONNECTED/] });
test.setTimeout(180_000);

const copies = (page: Page) =>
  page.getByRole('region', { name: 'Dated copies' }).getByRole('row').filter({ hasText: /v\d/ });
const upload = async (page: Page, path: string) => {
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(path);
};

test('a spreadsheet export becomes a source with a dated copy', async ({ page }) => {
  await started(page);
  await expect(page.getByText('No sources yet')).toBeVisible();
  await looksRight(page);
  // What was sent is thrown away with the dialog, also by its cross
  await upload(page, clients());
  await expect(dialog(page).getByText('60 rows, 6 columns')).toBeVisible(slow);
  const thrown = page.waitForRequest(/\/uploads\/drop$/);
  await dialog(page).locator('header').getByRole('button', { name: 'Close', exact: true }).click();
  await thrown;
  await expect(dialog(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Add your first source' }).click();
  await expect(dialog(page).getByRole('button', { name: /^PostgreSQL/ })).toBeFocused();
  await looksRight(page);
  const databases = ['MySQL or MariaDB', 'SQL Server', 'Amazon S3 or compatible'];
  const online = ['HubSpot', 'Xero', 'QuickBooks', 'Sage', 'Google Sheets', 'CSV from a link'];
  for (const next of [...databases, ...online, 'Upload a file']) {
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: next })).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await looksRight(page);

  // A file that cannot be read says why, and another can be chosen at once
  await dialog(page).locator('input[type=file]').setInputFiles(broken());
  await expect(dialog(page).getByRole('alert')).toContainText('A quotation mark is never closed. It', slow);
  await looksRight(page);

  await dialog(page).locator('input[type=file]').setInputFiles(clients());
  await expect(dialog(page).getByRole('heading', { name: 'Choose tables' })).toBeVisible(slow);
  await expect(dialog(page).getByText('60 rows, 6 columns')).toBeVisible();
  await expect(dialog(page).getByRole('checkbox', { name: 'email', exact: true })).not.toBeChecked();
  await expect(dialog(page).getByText('Email addresses, left out unless ticked')).toBeVisible();
  await expect(dialog(page).getByText('Nothing says which comes first')).toBeVisible();
  await looksRight(page);

  // The file is something to lose, also before anything was changed
  const question = page.getByRole('dialog', { name: 'Close without saving?' });
  await page.mouse.click(2, 2);
  await question.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(question).toBeHidden();
  await expect(dialog(page).getByText('60 rows, 6 columns')).toBeVisible();

  const type = dialog(page).getByRole('combobox', { name: 'What client_name holds' });
  await type.click();
  await page.getByRole('option', { name: 'Long text' }).click();
  await dialog(page).getByRole('checkbox', { name: 'active', exact: true }).uncheck();
  await expect(dialog(page).getByRole('combobox', { name: 'What active holds' })).toBeDisabled();
  await dialog(page).getByRole('combobox', { name: 'Order of day and month in joined_on' }).click();
  await page.getByRole('option', { name: /^Month first/ }).click();

  await dialog(page).getByLabel('Name this source').fill(' ');
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(dialog(page).getByText('Enter a name.')).toBeVisible();
  await dialog(page).getByLabel('Name this source').fill('Client list');
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(title(page)).toHaveText('Client list');
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.locator('.side nav a[aria-current]')).toHaveText('Sources');
  const columns = page.getByRole('region', { name: 'Columns of clients' });
  await expect(columns.getByRole('row').filter({ hasText: 'client_name' })).toContainText('Long text');
  await expect(columns.getByRole('row').filter({ hasText: 'monthly_fee' })).toContainText('12%');
  await expect(page.getByText('Not copied: email, active.')).toBeVisible();
  await expect(page.getByText('First shape: 1 table, 4 columns')).toBeVisible();
  await expect(copies(page)).toHaveCount(1);
  await looksRight(page);

  await page.locator('.crumb').getByRole('link', { name: 'Sources' }).click();
  await expect(page.getByRole('region', { name: 'Sources' })).toContainText('v1');
  await looksRight(page);
  await page.getByRole('link', { name: 'Client list' }).click();

  await page.getByRole('button', { name: 'More' }).click();
  await looksRight(page);
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await dialog(page).getByLabel('Name').fill('');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByText('Enter a name.')).toBeVisible();
  await dialog(page).getByLabel('Name').fill('All clients');
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(title(page)).toHaveText('All clients');

  // The next month's file, first as it should be, then with a column that has another name
  await page.getByRole('button', { name: 'Replace the file' }).click();
  await looksRight(page);
  const more = clients('clients-may.csv', undefined, clientRows(61));
  await dialog(page).locator('input[type=file]').setInputFiles(more);
  await expect(copies(page)).toHaveCount(2, slow);
  await page.getByRole('button', { name: 'Replace the file' }).click();
  await dialog(page).locator('input[type=file]').setInputFiles(renamedColumn());
  await expect(page.getByText('Changed shape', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('The column “monthly_fee” has gone')).toBeVisible();
  await expect(copies(page)).toHaveCount(2);
  await looksRight(page);
  await page.getByRole('button', { name: 'It is the same column' }).click();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('“monthly_fee” is now called')).toBeVisible();

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Remove source' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(page).toHaveURL(/\/sources$/);
  await expect(page.getByText('No sources yet')).toBeVisible();
  await page.goBack();
  await expect(title(page)).toHaveText('Source not found');
  await looksRight(page);
});

test('a workbook brings several tables, and what was sent can be read another way', async ({ page }) => {
  await started(page);
  const rows = clientRows(30);
  const book = workbook('fernhill-clients.xlsx', {
    Clients: [['Client ID', 'Client name'], ...rows.map((r) => [r[0] ?? '', r[1] ?? ''])],
    Invoices: [['Invoice no', 'Client ID', 'Amount'], ...rows.map((r, i) => [`I-${i}`, r[0] ?? '', 90 + i])],
    'Rate card': [
      ['Service', 'Price'],
      ['Support', 40],
      ['Backup', 12],
      ['Phones', 9],
    ],
  });
  await upload(page, book);
  await expect(dialog(page).getByRole('checkbox', { name: /^Rate card/ })).toBeChecked(slow);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Look at the columns of Invoices' }).click();
  await expect(dialog(page).getByRole('checkbox', { name: 'Amount', exact: true })).toBeChecked();
  await looksRight(page);
  for (const name of [/^Clients/, /^Invoices/, /^Rate card/])
    await dialog(page).getByRole('checkbox', { name }).uncheck();
  await expect(dialog(page).getByRole('button', { name: 'Add 0 tables' })).toBeDisabled();
  for (const name of [/^Clients/, /^Invoices/]) await dialog(page).getByRole('checkbox', { name }).check();
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await expect(page.getByRole('region', { name: 'Columns of Invoices' })).toContainText('Amount');
  await looksRight(page);

  // A name can only be used once
  await page.locator('.crumb').getByRole('link', { name: 'Sources' }).click();
  await upload(page, clients('odd.csv', ['Weekly export', '', '', '', '', ''], [HEADINGS, ...clientRows(20)]));
  await expect(dialog(page).getByText('The headings are on row 2')).toBeVisible(slow);
  await dialog(page).getByText('Not what you expected?').click();
  const row = dialog(page).getByLabel('Row with the headings');
  await row.fill('x');
  await dialog(page).getByRole('button', { name: 'Read it again' }).click();
  await expect(dialog(page).getByText('Enter a row from 1 to 1,000.')).toBeVisible();
  await looksRight(page);
  await row.fill('3');
  await dialog(page).getByRole('button', { name: 'Read it again' }).click();
  await expect(dialog(page).getByText('19 rows')).toBeVisible(slow);
  await dialog(page).getByLabel('Name this source').fill('FERNHILL-clients.xlsx');
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(dialog(page).getByText('Another source already has this name.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await expect(dialog(page).locator('input[type=file]')).toBeAttached();
  await dialog(page).locator('footer').getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toBeHidden();
});
const HEADINGS = ['client_id', 'client_name', 'email', 'joined_on', 'monthly_fee', 'active'];

test('a lost connection picks up where it stopped, even after the page was closed', async ({ page, context }) => {
  await started(page);
  const path = large(`export-${phone(page) ? 'phone' : 'desk'}.csv`);
  const sent: string[] = [];
  let letThrough = 1;
  await page.route('**/pieces/*', async (route) => {
    const number = route.request().url().split('/').at(-1) ?? '';
    if (letThrough <= 0) return route.abort('internetdisconnected');
    letThrough--;
    await route.continue();
    sent.push(number);
  });
  await upload(page, path);
  await expect(dialog(page).getByText('The connection was lost.')).toBeVisible(slow);
  await looksRight(page);
  const first = [...sent];
  expect(first).toHaveLength(1);

  // The tab is closed in the middle. The same file, chosen again, sends only what is missing
  await expect(dialog(page).getByText(/^(8\.4|1\.1) MB of/)).toBeVisible();
  const second = await context.newPage();
  await second.goto(page.url());
  // It leaves before it closes. A page that closes no longer holds anything back, so a piece that it tries again just then
  // would arrive without being noted here
  await page.goto('about:blank');
  await page.close();
  await second.route('**/pieces/*', async (route) => {
    sent.push(route.request().url().split('/').at(-1) ?? '');
    await route.continue();
  });
  await upload(second, path);
  await expect(dialog(second).getByText('180,000 rows, 2 columns')).toBeVisible(slow);
  expect(sent.sort()).toEqual(['0', '1', '2']);

  // Without closing anything, it carries on by itself
  await dialog(second).getByRole('button', { name: 'Back' }).click();
  await second.unroute('**/pieces/*');
  let down = true;
  await second.route('**/pieces/*', (route) => (down ? route.abort('internetdisconnected') : route.continue()));
  await dialog(second).locator('input[type=file]').setInputFiles(path);
  await expect(dialog(second).getByText('The connection was lost.')).toBeVisible(slow);
  down = false;
  await expect(dialog(second).getByText('180,000 rows, 2 columns')).toBeVisible(slow);
});
