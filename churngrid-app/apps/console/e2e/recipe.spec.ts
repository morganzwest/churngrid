import { addFirm, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/] });
test.use({ actionTimeout: 15_000 });
test.setTimeout(240_000);

const show = async (page: Page, step: string) => {
  await page.getByRole('button', { name: `Show ${step}` }).click();
  await expect(dialog(page).getByRole('table').first()).toBeVisible(slow);
};
const close = (page: Page) => dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();

test('steps are suggested for a data map, looked at on real rows, changed, saved and restored', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.goto(`${base}/recipe`);
  await expect(page.getByText('No recipe yet')).toBeVisible();
  await looksRight(page);
  await addFirm(page, base);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText(/0 of 53 names approved/)).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible();

  await page.goto(`${base}/overview`);
  await page.getByRole('link', { name: 'Open the recipe' }).click();
  await expect(title(page)).toHaveText('Recipe');
  await expect(page.getByText('Version 1, for data map v1')).toBeVisible(slow);
  const merge = page.getByRole('switch', { name: /^Tidy spellings/ }).first();
  await expect(merge).toBeChecked(slow);
  await looksRight(page);

  // One step on real rows. What a person says about a spelling stays
  await show(page, 'Tidy spellings in sector');
  await expect(dialog(page).getByRole('region', { name: 'Spellings that are merged' })).toContainText('retail');
  await looksRight(page);
  const spelling = (name: string) => dialog(page).getByRole('button', { name, exact: true });
  await spelling('Keep apart “retail”').click();
  await expect(dialog(page).getByText('Stays as it is', { exact: true })).toBeVisible(slow);
  // Whoever works by keyboard goes on where they were
  await expect(spelling('Undo “retail”')).toBeFocused();
  await spelling('Undo “retail”').click();
  await expect(spelling('Keep apart “retail”')).toBeVisible(slow);
  await spelling('Merge “Retaill”').click();
  await expect(spelling('Keep apart “Retaill”')).toBeVisible(slow);
  await expect(dialog(page).getByRole('status').first()).toHaveText('“Retaill” is merged into “Retail”.');
  await looksRight(page);
  await close(page);

  await page.getByRole('button', { name: 'See the facts' }).click();
  const facts = dialog(page).getByRole('region', { name: 'Facts' });
  await expect(facts).toBeVisible(slow);
  await expect(dialog(page).getByText('The first 8 of your 48 active clients.')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('combobox', { name: 'Client', exact: true }).click();
  await page.getByRole('option', { name: /^Cedaralder/ }).click();
  await expect(facts).toContainText('Retail');
  await close(page);

  // A switch is a draft until it is saved
  await expect(page.getByText('These changes are a draft by Marta Ellis.')).toBeVisible();
  await page
    .getByRole('switch', { name: /Days since last/i })
    .first()
    .click();
  await page.getByRole('button', { name: /^See \d changes/ }).click();
  await expect(page.getByRole('region', { name: 'What is different' })).toBeVisible();
  await looksRight(page);
  await save(page, 'Save new version', 'Sectors checked by hand');
  await expect(page.getByText('Version 2, for data map v1')).toBeVisible();
  await page.getByRole('button', { name: 'Suggested steps' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Restore as a new version' }).click();
  await expect(page.getByText('Version 3, for data map v1')).toBeVisible();
  await looksRight(page);
});
