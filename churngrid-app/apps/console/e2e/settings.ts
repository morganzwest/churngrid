import { signedIn } from './people.ts';
import { expect, type Page, phone } from './test.ts';

export const heading = (page: Page) => page.getByRole('heading', { level: 1 });
export const goTo = async (page: Page, name: string) => {
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(heading(page)).toHaveText(name);
};
export const started = async (page: Page) => {
  const who = await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await dialog.getByLabel('Name').fill('UK clients');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(heading(page)).toHaveText('Overview');
  return who;
};
export const addDomain = async (page: Page, domain: string) => {
  await page.getByLabel(/^(Another|Your email) domain$/).fill(domain);
  await page.getByRole('button', { name: 'Add a domain' }).click();
};
