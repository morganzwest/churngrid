import { readFile } from 'node:fs/promises';
import { main } from './firm.ts';
import { dialog, slow, title } from './sources.ts';
import { expect, looksRight, type Page, phone } from './test.ts';

/** Somebody asks what is held about them, and then to be forgotten. Everyone has been scored, and there is a report. */
export async function privacy(page: Page, base: string) {
  await page.goto(`${base}/clients`);
  const first = main(page)
    .getByRole('link', { name: /^Client \d+ Ltd$/ })
    .first();
  const name = (await first.textContent()) ?? '';
  await first.click();
  await expect(title(page)).toHaveText(name);
  const id = new URL(page.url()).searchParams.get('id') ?? '';
  await main(page).getByRole('link', { name: 'Export or erase' }).click();
  await expect(title(page)).toHaveText('Privacy');
  await expect(main(page).getByText('Nothing has been erased')).toBeVisible();
  const who = main(page).getByRole('combobox', { name: 'ID or name' });
  await expect(who).toHaveValue(id);
  await looksRight(page);

  await main(page).getByLabel('Single scores, in days').fill('5');
  await main(page).getByLabel('Audit trail, in months').fill('');
  await main(page).getByRole('button', { name: 'Save' }).click();
  await expect(main(page).getByText('Enter a whole number of days from 30 to 1,095.')).toBeVisible();
  await expect(main(page).getByText('Enter a whole number of months from 12 to 120.')).toBeVisible();
  await looksRight(page);
  await main(page).getByLabel('Single scores, in days').fill('90');
  await main(page).getByLabel('Audit trail, in months').fill('24');
  await main(page).getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page).getByText(/single scores older than 90 days/)).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Save and delete' }).click();
  await expect(page.getByText('It applies from the coming night')).toBeVisible();

  await main(page).getByRole('button', { name: 'See everything held' }).click();
  await expect(dialog(page).getByText(/1 row in Clients \(by Client ID\)/)).toBeVisible(slow);
  await looksRight(page);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    dialog(page).getByRole('button', { name: 'Download' }).click(),
  ]);
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toMatchObject({ record: { id, name } });
  await dialog(page).getByRole('button', { name: 'Close' }).last().click();

  await who.fill('Nobody we know');
  await main(page).getByRole('button', { name: 'Erase' }).click();
  await expect(dialog(page).getByText(/^No client here has this as its ID or its name/)).toBeVisible(slow);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Close' }).last().click();

  await who.fill(name);
  await page.getByRole('option').first().click();
  await expect(who).toHaveValue(id);
  await main(page).getByRole('button', { name: 'Erase' }).click();
  await expect(dialog(page).getByText(/What was learned from it, by version 1 \(live\)/)).toBeVisible(slow);
  await expect(dialog(page).getByText(/^Its lines in 1 monthly report: REP-001/)).toBeVisible();
  await looksRight(page);
  await dialog(page).getByLabel(`Type ${id} to confirm`).fill('C-nobody');
  await dialog(page).getByRole('button', { name: 'Erase' }).click();
  await expect(dialog(page).getByText(/^This is not the ID/)).toBeVisible();
  await dialog(page).getByLabel(`Type ${id} to confirm`).fill(id);
  await dialog(page).getByRole('button', { name: 'Erase' }).click();
  const row = main(page).getByRole('row').filter({ hasText: 'ERA-001' });
  await expect(row.getByText('Version 1')).toBeVisible(slow);
  await expect(row.getByText(id)).toHaveCount(0);
  await expect(main(page).getByText('Still for you to do.')).toBeVisible();
  await expect(main(page).getByText(/^Version 1 has to be replaced by/)).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/clients/one?id=${encodeURIComponent(id)}`);
  await expect(main(page).getByRole('alert')).toBeVisible();
  await expect(main(page).getByText(name)).toHaveCount(0);
  await page.goto(`${base}/reports?tab=monthly`);
  await expect(main(page).getByText('A record was erased from it')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('row').filter({ hasText: 'REP-001' }).getByRole('link').click();
  await expect(main(page).getByText(/because a record in it was erased/)).toBeVisible();
  await expect(main(page).getByText(name)).toHaveCount(0);
  await looksRight(page);
  await page.goto(`${base}/versions`);
  await expect(main(page).getByText(/^Replace by /)).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/versions/1`);
  await expect(main(page).getByText(/^To be replaced by/)).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/sources`);
  await main(page).getByRole('row').getByRole('link').first().click();
  await expect(main(page).getByText('1 record erased').first()).toBeVisible();
  if (phone(page)) await looksRight(page);
}
