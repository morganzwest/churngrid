import { choose, main } from './firm.ts';
import { dialog, title } from './sources.ts';
import { expect, looksRight, type Page } from './test.ts';

/** Where people note what they will do about a score. Everyone has been scored, and nobody has been contacted. */
export async function actions(page: Page, base: string) {
  await page.goto(`${base}/actions`);
  await expect(page.getByText('Nothing to do')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'New action' }).click();
  await expect(dialog(page).getByLabel('Due')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(dialog(page).getByText('Choose a client from the list.')).toBeVisible();
  await looksRight(page);
  const client = dialog(page).getByRole('combobox', { name: 'Client' });
  await client.fill('Somebody unknown');
  await expect(dialog(page).getByText('Nothing with a score matches that.')).toBeVisible();
  // The answer to an older search comes last, and changes nothing
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  const older = /\/clients\?.*search=Nobody/;
  await page.route(older, async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest(older);
  await client.fill('Nobody either');
  await asked;
  const newer = page.waitForResponse(/\/clients\?.*search=Client/);
  await client.fill('Client 1');
  await (await newer).finished();
  const late = page.waitForResponse(older);
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  await expect(dialog(page).getByText('Nothing with a score matches that.')).toHaveCount(0);
  await page.unroute(older);
  await page.getByRole('option').first().click();
  await dialog(page).getByLabel('Due').fill('01/02/2020');
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(dialog(page).getByText('Choose today or later.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  // From the page of a client, whose score it keeps
  await page.goto(`${base}/clients`);
  const first = main(page)
    .getByRole('link', { name: /^Client \d+ Ltd$/ })
    .first();
  const name = (await first.textContent()) ?? '';
  await first.click();
  await expect(title(page)).toHaveText(name);
  await main(page).getByRole('button', { name: 'Create an action' }).click();
  await choose(page, 'What to do', 'Book a service review');
  await dialog(page).getByLabel('Note').fill('Three slow fixes in a row. Bring the service lead.');
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('tab', { name: 'Actions (1)' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').getByText('Three slow fixes in a row')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Create an action' }).click();
  await choose(page, 'What to do', 'Book a service review');
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(dialog(page).getByText('This client has the same action open already.')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  // Several at once, each for its account manager. None of those is in this team
  await page.goto(`${base}/clients`);
  const boxes = main(page).getByRole('checkbox', { name: /^Select Client/ });
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(main(page).getByText('2 clients selected')).toBeVisible();
  await main(page).getByRole('button', { name: 'Clear the selection' }).click();
  await expect(boxes.nth(1)).not.toBeChecked();
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Create 2 actions' }).click();
  await expect(dialog(page).getByText('New actions for 2 clients')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.toast', { hasText: /^2 actions created\. 2 went to you/ })).toBeVisible();
  await expect(title(page)).toHaveText('Actions');
  await expect(main(page).getByRole('button', { name: 'Open (3)' })).toBeVisible();
  await looksRight(page);

  const row = main(page).getByRole('row').filter({ hasText: 'Book a service review' });
  await row.hover();
  await row.getByRole('button', { name: 'Start' }).click();
  await expect(row.getByText('In progress')).toBeVisible();
  await row.getByRole('button', { name: 'Finish' }).click();
  await expect(dialog(page).getByText('When was it done?')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('radio', { name: 'Stayed' }).check();
  await dialog(page).getByRole('button', { name: 'Finish' }).click();
  await expect(main(page).getByText('1 of 1 stayed, of those where it is known. A count, not proof')).toBeVisible();
  await main(page).getByRole('button', { name: 'Done (1)' }).click();
  await expect(row.getByText('Stayed')).toBeVisible();
  await looksRight(page);
  await row.hover();
  await row.getByRole('button', { name: 'Reopen' }).click();
  await expect(dialog(page).getByText('Reopen this action?')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Reopen' }).click();
  await expect(page.getByText('Nothing is done yet')).toBeVisible();
  await looksRight(page);

  // One that was a mistake, from a page that somebody else has not read again
  await main(page).getByRole('button', { name: 'Open (3)' }).click();
  await expect(row.getByText('To do')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other
    .getByRole('row')
    .filter({ hasText: 'Book a service review' })
    .getByRole('button', { name: 'Edit' })
    .click();
  await row.hover();
  await row.getByRole('button', { name: 'Start' }).click();
  await expect(row.getByText('In progress')).toBeVisible();
  await dialog(other).getByLabel('Note').fill('Out of date');
  await dialog(other).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(other).getByText(/^Somebody changed this action in the meantime/)).toBeVisible();
  await looksRight(other);
  await other.close();
  await row.getByRole('button', { name: 'Edit' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(dialog(page).getByText('Remove this action?')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(main(page).getByRole('button', { name: 'Open (2)' })).toBeVisible();
}
