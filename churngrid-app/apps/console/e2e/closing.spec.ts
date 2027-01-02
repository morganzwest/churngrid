import { inWorkspace } from './people.ts';
import { goTo, heading } from './settings.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (403|422)/] });

const dialog = (page: Page) => page.getByRole('dialog');
// The menu of a phone closes when a page arrives, so wait for the page before opening it.
const leaveSetup = async (page: Page) => {
  await page.getByRole('link', { name: 'Leave setup' }).click();
  await expect(heading(page)).toHaveText('Overview');
};
const WHEN = /will be deleted on \d+ \w+ \d{4}\./;

test('a workspace is deleted by its name, says so on every page, and is opened again', async ({ page }) => {
  await inWorkspace(page);
  await leaveSetup(page);
  await goTo(page, 'Question and bands');
  await page.getByRole('tab', { name: 'Workspace' }).click();
  await looksRight(page);
  await page.getByRole('button', { name: 'Delete this workspace' }).click();
  await expect(dialog(page)).toContainText('normally after 35 days');
  await looksRight(page);
  const sure = dialog(page).getByRole('button', { name: 'Delete this workspace' });
  await dialog(page).getByRole('textbox').fill('uk clients');
  await sure.click();
  await expect(dialog(page).getByText('Type the name exactly as it is written above.')).toBeVisible();
  await dialog(page).getByRole('textbox').fill('UK clients');
  await sure.click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText(/^UK clients is closed, and/)).toContainText(WHEN);
  await expect(page.getByRole('button', { name: 'Delete this workspace' })).toBeDisabled();
  await looksRight(page);

  await goTo(page, 'Sources');
  await expect(page.getByText(/^UK clients is closed, and/)).toBeVisible();
  await page.goto('/workspaces');
  await expect(page.getByText(/^Closed\. Will be deleted on/)).toBeVisible();
  await looksRight(page);
  await page.getByRole('link', { name: 'Open UK clients' }).click();
  await page.getByRole('button', { name: 'Cancel the deletion' }).click();
  await expect(page.getByText('UK clients is open again')).toBeVisible();
  await expect(page.getByText(/^UK clients is closed, and/)).toBeHidden();
});

test('a whole organisation is deleted from its team page, and opened again', async ({ page }) => {
  await inWorkspace(page);
  await leaveSetup(page);
  await goTo(page, 'Team');
  await page.getByRole('button', { name: 'Delete this organisation' }).click();
  await expect(dialog(page)).toContainText('Every encryption key of the organisation.');
  await looksRight(page);
  await dialog(page).getByRole('textbox').fill('Harbour IT Support');
  await dialog(page).getByRole('button', { name: 'Delete this organisation' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText(/^Harbour IT Support is closed, and/)).toContainText(WHEN);
  await page.goto('/workspaces');
  await expect(page.getByText(/^Harbour IT Support is closed, and/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New workspace' })).toBeDisabled();
  await looksRight(page);
  await page.getByRole('button', { name: 'Cancel the deletion' }).click();
  await expect(page.getByText('Harbour IT Support is open again')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New workspace' })).toBeEnabled();
});
