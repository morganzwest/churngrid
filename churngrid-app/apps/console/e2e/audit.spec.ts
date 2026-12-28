import { readFile } from 'node:fs/promises';
import { signedIn } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

const opened = async (page: Page) => {
  await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByLabel('Name').fill('UK clients');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('No data yet')).toBeVisible();
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Audit trail' }).click();
  // A workspace has a first question from the start
  await expect(page.getByText('Question added: Clients who may leave')).toBeVisible();
};
const pick = async (page: Page, label: string, option: string) => {
  await page.getByRole('combobox', { name: label, exact: true }).first().click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

test('the audit trail is read, filtered, checked and downloaded', async ({ page }) => {
  await opened(page);
  await looksRight(page);
  await page.getByRole('tab', { name: 'Organisation and sign-ins' }).click();
  const table = page.getByRole('region', { name: 'Entries' });
  const rows = table.locator('tbody tr');
  await expect(table.getByRole('button', { name: 'Organisation created' })).toBeVisible();
  await expect(table.getByText('Marta Ellis').first()).toBeVisible();
  await looksRight(page);

  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await pick(page, 'Kind', 'Settings');
  await expect(rows).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search the audit trail' }).fill('workspace');
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await pick(page, 'Person', 'Marta Ellis');
  await pick(page, 'When', 'Last day');
  await expect(rows).toHaveCount(1);
  await looksRight(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Filters' })).toBeHidden();
  await page.getByRole('button', { name: 'Remove the filter Person: Marta Ellis' }).click();
  await expect(rows).toHaveCount(1);
  await looksRight(page);

  // What is downloaded is what is shown
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download what is shown' }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^churngrid-audit-\d{4}-\d\d-\d\d\.jsonl$/);
  const lines = (await readFile(await file.path(), 'utf8')).trimEnd().split('\n');
  expect(lines.map((l) => JSON.parse(l))).toMatchObject([{ text: 'Workspace created', about: 'UK clients' }]);

  await page.getByRole('searchbox').fill('nothing like this');
  await expect(page.getByText('No matches')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Clear filters' }).last().click();
  await expect(table.getByRole('button', { name: 'Copied 1 audit entry' })).toBeVisible();

  await page.getByRole('button', { name: 'Check the chain' }).click();
  await expect(page.getByText(/^All \d+ entries are intact/)).toBeVisible();
  await expect(table.getByRole('button', { name: /^Checked the chain/ })).toBeVisible();
  await looksRight(page);

  await table.getByRole('button', { name: 'Workspace created' }).click();
  const dialog = page.getByRole('dialog', { name: 'Workspace created' });
  await expect(dialog.getByText('workspace.created', { exact: true })).toBeVisible();
  await looksRight(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a long trail turns its pages', async ({ page }) => {
  await opened(page);
  const check = page.getByRole('button', { name: 'Check the chain' });
  const table = page.getByRole('region', { name: 'Entries' });
  const rows = table.locator('tbody tr');
  for (let i = 2; i <= 27; i++) {
    // Each says how many entries there were, so no two are the same
    const last = await rows.first().innerText();
    await check.click();
    await expect(rows).toHaveCount(Math.min(i, 25));
    await expect.poll(() => rows.first().innerText()).not.toBe(last);
    await expect(check).toBeEnabled();
  }
  await expect(rows).toHaveCount(25);
  await page.getByRole('button', { name: 'Older' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Older' })).toBeDisabled();
  await looksRight(page);
  await page.getByRole('button', { name: 'Newer' }).click();
  await expect(rows).toHaveCount(25);
});

test('the colours can be chosen, or follow the device', async ({ page }) => {
  await signedIn(page);
  await page.goto('/account');
  const html = page.locator('html');
  const device = (await html.getAttribute('data-theme')) ?? '';
  const other = device === 'dark' ? 'Light' : 'Dark';
  const choice = page.getByRole('group', { name: 'Colours' });
  await expect(choice.getByRole('button', { name: 'Match my device' })).toHaveAttribute('aria-pressed', 'true');
  await choice.getByRole('button', { name: other }).click();
  await expect(html).toHaveAttribute('data-theme', other.toLowerCase());
  await page.reload();
  await expect(choice.getByRole('button', { name: other })).toHaveAttribute('aria-pressed', 'true');
  await expect(html).toHaveAttribute('data-theme', other.toLowerCase());
  // The button at the top of the page and this choice are the same thing
  await page.getByRole('button', { name: /use (light|dark) colours/i }).click();
  await expect(html).toHaveAttribute('data-theme', device);
  await choice.getByRole('button', { name: 'Match my device' }).click();
  await page.emulateMedia({ colorScheme: device === 'dark' ? 'light' : 'dark' });
  await expect(html).toHaveAttribute('data-theme', other.toLowerCase());
});
