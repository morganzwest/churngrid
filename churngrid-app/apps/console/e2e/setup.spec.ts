import { sampleFirm } from '@churngrid/testing/sample';
import { workbook } from './files.ts';
import { main } from './firm.ts';
import { inWorkspace } from './people.ts';
import { dialog, slow, title } from './sources.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ actionTimeout: 15_000, expected: [/status of 422/] });
test.setTimeout(400_000);

const sample = () => {
  const { crm, contracts } = sampleFirm(new Date('2026-11-27')).tables;
  return workbook('harbour-it.xlsx', {
    Clients: [crm.head, ...crm.rows],
    Contracts: [contracts.head, ...contracts.rows],
  });
};
const goOn = (page: Page) => main(page).getByRole('button', { name: 'Continue' });
const steps = (page: Page) => page.getByRole('list', { name: 'Steps of the setup' });

test('a new workspace goes from its question to its first scores, a step at a time', async ({ page }) => {
  await inWorkspace(page);
  const base = new URL(page.url()).pathname.replace(/\/setup$/, '');
  /** Whoever closes the browser and comes back finds the same step. */
  const comesBack = async (asks: string) => {
    await page.goto(`${base}/overview`);
    await page.getByRole('link', { name: 'Carry on with setup' }).click();
    await expect(title(page)).toHaveText(asks);
  };
  await expect(page).toHaveTitle(/^Setup/);
  await looksRight(page);

  // One of the ready questions fills the words in, and nobody loses them by leaving without a word
  await page.getByRole('button', { name: /^Accounts that may pay late/ }).click();
  await expect(page.getByLabel('One of them is called')).toHaveValue('account');
  await page.getByRole('link', { name: 'Leave setup' }).click();
  await expect(dialog(page)).toContainText('Leave without saving?');
  await dialog(page).getByRole('button', { name: 'Stay' }).click();
  await main(page)
    .getByRole('button', { name: /^Clients who may leave/ })
    .click();
  await page.getByLabel('Several are called').fill('');
  await goOn(page).click();
  await expect(page.getByLabel('Several are called')).toBeFocused();
  await looksRight(page);
  await page.getByLabel('Several are called').fill('clients');
  await goOn(page).click();

  await expect(title(page)).toHaveText('Where is the data?');
  await expect(title(page)).toBeFocused();
  await expect(goOn(page)).toBeDisabled();
  await looksRight(page);
  await comesBack('Where is the data?');
  await page.getByRole('button', { name: 'Add your first source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(sample());
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click(slow);
  await expect(main(page).getByText('Working', { exact: true })).toBeVisible(slow);
  await looksRight(page);
  await goOn(page).click();

  // Suggested without anybody asking, and saved by going on
  await expect(title(page)).toHaveText('What do the columns mean?');
  await expect(main(page).getByText(/^\d+ different clients/)).toBeVisible(slow);
  await looksRight(page);
  await comesBack('What do the columns mean?');
  await expect(main(page).getByText(/^\d+ different clients/)).toBeVisible(slow);
  await goOn(page).click();

  await expect(title(page)).toHaveText('What should be cleaned and worked out?');
  await expect(goOn(page)).toBeEnabled(slow);
  await main(page).getByRole('switch').first().click();
  await expect(main(page).getByRole('button', { name: 'Discard changes' })).toBeVisible();
  await looksRight(page);
  await comesBack('What should be cleaned and worked out?');
  await goOn(page).click();
  await expect(page.locator('.toast', { hasText: 'Recipe v2 saved' })).toBeVisible();

  await expect(title(page)).toHaveText('Is the data good enough?');
  await expect(main(page).getByText('Yes. Here is what was checked.')).toBeVisible({ timeout: 90_000 });
  await looksRight(page);
  await comesBack('Is the data good enough?');
  await expect(goOn(page)).toBeEnabled(slow);
  await goOn(page).click();

  await expect(title(page)).toHaveText('Learn from the past');
  await expect(goOn(page)).toBeDisabled();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Train', exact: true }).click();
  await expect(page.getByRole('progressbar', { name: 'Training' })).toBeVisible();
  await looksRight(page);
  await comesBack('Learn from the past');

  // It goes on by itself once the version is there
  await expect(title(page)).toHaveText('Is it worth using?', { timeout: 150_000 });
  await expect(main(page).getByText(/^Look at the one client in ten that version 1 puts first/)).toBeVisible();
  await looksRight(page);
  await comesBack('Is it worth using?');

  // Any step before can be seen again, in the guide and not beside it
  await steps(page).getByRole('link', { name: /^Map/ }).click();
  await expect(title(page)).toHaveText('What do the columns mean?');
  await expect(goOn(page)).toBeEnabled(slow);
  await steps(page).getByRole('link', { name: 'Result' }).click();
  await expect(main(page).getByRole('button', { name: 'Finish without putting it live' })).toBeVisible();
  await main(page).getByRole('button', { name: 'Put live' }).click();
  await dialog(page).getByLabel('Why').fill('Our first version');
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(main(page).getByText('Live', { exact: true })).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(title(page)).toHaveText(/^(\d+|No) clients? (is|are) at high risk$/, { timeout: 60_000 });
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await expect(page.getByRole('link', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Finish setup' })).toHaveCount(0);

  await page.goto(`${base}/setup`);
  await expect(title(page)).toHaveText('Setup is finished');
  await looksRight(page);
  await page.getByRole('button', { name: 'Set up another question' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Accounts that may pay late/ })
    .click();
  await expect(title(page)).toHaveText('What do you want to know?');
  await expect(page.getByLabel('One of them is called')).toHaveValue('account');
});
