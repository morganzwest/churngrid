import { readFile } from 'node:fs/promises';
import { monthName } from '@churngrid/contract';
import { readPdf } from '../../../packages/reports/test/plain/read.ts';
import { main } from './firm.ts';
import { slow, title } from './sources.ts';
import { expect, looksRight, type Page } from './test.ts';

/** One report a month, for people without an account. Everyone has been scored, though only today. */
export async function reports(page: Page, base: string) {
  await page.goto(`${base}/reports`);
  await main(page).getByRole('tab', { name: 'Monthly report' }).click();
  await expect(main(page).getByText('No finished month yet')).toBeVisible();
  await expect(main(page).getByText('None yet')).toBeVisible();
  await looksRight(page);

  const workspace = base.split('/').at(-1);
  await page.request.post(`http://127.0.0.1:23012/month-ago?workspace=${workspace}`, {
    headers: { 'x-churngrid-test': '1' },
  });
  await page.reload();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });
  const month = monthName(new Date(Date.parse(`${today.slice(0, 7)}-01`) - 86_400_000).toISOString().slice(0, 7));
  await expect(main(page).getByRole('combobox', { name: 'Month' })).toContainText(month);
  // Each switch turns once it is saved
  const monthly = main(page).getByRole('switch', { name: 'Make the report on the 2nd of each month' });
  await monthly.click();
  await expect(monthly).toBeChecked();
  await expect(main(page).getByText(/^Next on 2 .+, about .+\.$/)).toBeVisible();
  await expect(main(page).getByText('Nobody is told yet.')).toBeVisible();
  const told = main(page).getByRole('switch', { name: /^Marta Ellis/ });
  await told.click();
  await expect(told).toBeChecked();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await main(page).getByRole('button', { name: 'Make the report' }).click();
  const made = main(page).getByRole('link', { name: month });
  await expect(made).toBeVisible(slow);
  await looksRight(page);

  await made.click();
  await expect(title(page)).toHaveText(`${month} report`);
  await expect(main(page).getByRole('heading', { name: 'In short' })).toBeVisible();
  await looksRight(page);
  const top = main(page).getByRole('region', { name: 'Clients at risk' }).getByRole('link');
  const names = await top.allTextContents();
  expect(names).toHaveLength(10);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    main(page).getByRole('button', { name: 'Download PDF' }).click(),
  ]);
  const pdf = await readPdf(await readFile(await file.path()));
  expect(pdf).toMatchObject({ pages: 2, loose: [] });
  for (const said of [`${month} report`, ...names]) expect(pdf.text).toContain(said);
  await main(page).getByText('Fingerprint (SHA-256)').scrollIntoViewIfNeeded();
  await looksRight(page);

  await page.goto(`${base}/reports/rep_nothing`);
  await expect(main(page).getByText('This report cannot be shown')).toBeVisible();
  await looksRight(page);
}
