import { randomUUID } from 'node:crypto';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (403|404|409|422)/] });
test.setTimeout(180_000);

/** Approves ChurnGrid on the page that stands in for that of the service. Every test has a company of its own. */
const approve = async (page: Page, company: string, name = 'Xero') => {
  await dialog(page)
    .getByRole('button', { name: `Connect with ${name}` })
    .click();
  await expect(title(page)).toHaveText(`A stand-in for ${name}`);
  await page.getByLabel('Company').fill(company);
  await page.getByRole('button', { name: 'Approve' }).click();
};
const choose = async (page: Page) => {
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page).getByRole('button', { name: /^Xero/ }).click();
};

test('Xero is approved, its invoices are copied, and it is connected again after the approval was taken back', async ({
  page,
}) => {
  const company = `Harbour books ${randomUUID().slice(0, 6)}`;
  await started(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: /^Xero/ }).click();
  await expect(dialog(page)).toContainText('no password or key is typed');
  await looksRight(page);
  await approve(page, company);
  // The same move of the same dialog as for any other source
  await expect(dialog(page).getByText('540 rows')).toBeVisible(slow);
  await expect(page).toHaveURL(/\/sources$/);
  await expect(dialog(page).getByLabel('Name this source')).toHaveValue(company);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(title(page)).toHaveText(company, slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  const columns = page.getByRole('region', { name: /^Columns of/ });
  await expect(columns.getByRole('row').filter({ hasText: 'paid_date' })).toContainText('Date');
  await page.getByLabel('Copy the tables').click();
  await expect(page.getByRole('option', { name: 'Weekly, on Monday at 02:00' })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Every hour' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await looksRight(page);

  // Somebody takes the approval back over there. ChurnGrid finds out by itself
  await page.request.post(`http://127.0.0.1:53012/books/xero?company=${encodeURIComponent(company)}`, {
    headers: { 'x-churngrid-test': 'yes' },
  });
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('Xero does not let ChurnGrid in.')).toBeVisible({ timeout: 1500 });
  }).toPass(slow);
  await looksRight(page);
  // Another company is not taken for the same one
  await page.getByRole('button', { name: 'Connect again' }).click();
  await approve(page, `Another firm ${randomUUID().slice(0, 6)}`);
  await expect(dialog(page)).toContainText('Connect the same company', slow);
  await looksRight(page);
  await approve(page, company);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('Xero does not let ChurnGrid in.')).toBeHidden();

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Remove source' }).click();
  await expect(dialog(page)).toContainText('ends its approval there unless another source uses the same company');
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No sources yet')).toBeVisible();
});

test('QuickBooks says what its approval allows, and gives the same table', async ({ page }) => {
  const company = `Harbour ledger ${randomUUID().slice(0, 6)}`;
  await started(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^QuickBooks/ })
    .click();
  await expect(dialog(page)).toContainText('QuickBooks has no approval that only reads');
  await looksRight(page);
  await approve(page, company, 'QuickBooks Online');
  await expect(dialog(page).getByText('540 rows')).toBeVisible(slow);
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(title(page)).toHaveText(company, slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await looksRight(page);
});

test('coming back from Xero without an approval says what to do', async ({ page }) => {
  await started(page);
  const sources = page.url();
  await page.goto('/books/connected');
  await expect(title(page)).toHaveText('Your accounts are not connected');
  await expect(page.getByRole('link', { name: 'Go to your workspaces' })).toBeVisible();
  await looksRight(page);
  await page.goto(sources);
  await choose(page);
  await dialog(page).getByRole('button', { name: 'Connect with Xero' }).click();
  await page.getByRole('link', { name: 'Do not approve' }).click();
  await expect(page.getByText('ChurnGrid was not approved there')).toBeVisible();
  // Neither the code nor the state stays in the address
  await expect(page).toHaveURL(/\/books\/connected$/);
  await page.getByRole('link', { name: 'Back to your sources' }).click();
  await expect(title(page)).toHaveText('Sources');
});
