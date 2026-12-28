import { randomUUID } from 'node:crypto';
import { signedIn } from './people.ts';
import { expect, type Page } from './test.ts';

export const title = (page: Page) => page.getByRole('heading', { level: 1 });
export const slow = { timeout: 45_000 };
export const dialog = (page: Page) => page.getByRole('dialog');
/** Signed in, in a new workspace, on its empty page of sources. */
export const started = async (page: Page) => {
  await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await dialog(page).getByLabel('Name').fill('UK clients');
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('No data yet')).toBeVisible();
  await page.getByRole('link', { name: 'Add a source' }).click();
  await expect(title(page)).toHaveText('Sources');
};

interface Customer {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  certificate: string;
  files: { bucket: string; folder: string; region: string; role: string };
}
/** The made-up customer's database. `change` is run there first, by its owner. */
export const customer = async (page: Page, change = ''): Promise<Customer> => {
  const answer = await page.request.post('http://127.0.0.1:53012/customer', {
    data: change,
    headers: { 'x-churngrid-test': 'yes', 'content-type': 'text/plain' },
  });
  return answer.json();
};
/** Tables that only one test sees, with a sign-in of their own. `at` is the schema they are in. */
export const ownTables = async (page: Page, make: (at: string) => string) => {
  const at = `t${randomUUID().slice(0, 8)}`;
  const all = await customer(
    page,
    `create schema ${at}; create role ${at} login password '${at}'; ${make(at)};
     grant usage on schema ${at} to ${at}; grant select on all tables in schema ${at} to ${at}`,
  );
  return { at, who: { ...all, user: at, password: at } };
};
export const fillSignIn = async (page: Page, who: Customer) => {
  const field = (name: string) => dialog(page).getByLabel(name, { exact: true });
  await field('Host').fill(who.host);
  await field('Port').fill(String(who.port));
  await field('Database').fill(who.database);
  await field('User').fill(who.user);
  await field('Password').fill(who.password);
};
export const trust = async (page: Page, who: Customer) => {
  const field = dialog(page).getByLabel('Certificate of the authority');
  if (!(await field.isVisible())) await dialog(page).getByText('The database has a certificate authority').click();
  await field.fill(who.certificate);
};
export const testIt = (page: Page, name = 'Test and list tables') => dialog(page).getByRole('button', { name }).click();
