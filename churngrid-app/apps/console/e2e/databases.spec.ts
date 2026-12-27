import { customer, dialog, fillSignIn, ownTables, slow, started, testIt, title, trust } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|422|503)/] });
test.setTimeout(120_000);

const choose = async (page: Page) => {
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^PostgreSQL/ })
    .click();
};
/** What is said beside a field, which must be in sight. */
const said = async (page: Page, words: string) => {
  await expect(dialog(page).locator('.err')).toContainText(words, slow);
  await expect(dialog(page).locator('.err')).toBeInViewport();
};

test('a database becomes a source, and each thing that can go wrong is said', async ({ page }) => {
  await started(page);
  const who = await customer(page);
  await choose(page);
  await expect(dialog(page).getByText('let ChurnGrid in from 203.0.113.10 and 203.0.113.11')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByText('Make a sign-in that can only read').click();
  await looksRight(page);
  await dialog(page).getByText('Make a sign-in that can only read').click();

  await testIt(page);
  await expect(dialog(page).getByText('Enter a host name.')).toBeVisible();
  await expect(dialog(page).getByLabel('Host')).toBeFocused();
  await looksRight(page);
  await fillSignIn(page, { ...who, host: '127.0.0.1' });
  await testIt(page);
  await said(page, 'This address is not allowed. It leads into a private network.');
  await looksRight(page);

  // Its owner signed the certificate, so nobody else can know whether to trust it
  await fillSignIn(page, who);
  await testIt(page);
  await said(page, 'The certificate of the database is not trusted.');
  await expect(dialog(page).getByLabel('Certificate of the authority')).toBeFocused();
  await looksRight(page);
  await trust(page, who);
  await fillSignIn(page, { ...who, password: 'wrong' });
  await testIt(page);
  await expect(dialog(page).getByRole('button', { name: 'Testing' })).toBeVisible();
  await said(page, 'The database refused the sign-in.');
  await expect(dialog(page).getByLabel('Password')).toBeFocused();
  await looksRight(page);

  await fillSignIn(page, who);
  await testIt(page);
  await expect(dialog(page).getByRole('heading', { name: 'Choose tables' })).toBeVisible(slow);
  await expect(dialog(page).getByText('About 5,000 rows, 9 columns')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Look at the columns of clients' }).click();
  await expect(dialog(page).getByText('Worked out from 2,000 rows.')).toBeVisible();
  await expect(dialog(page).getByRole('checkbox', { name: 'contact_email', exact: true })).not.toBeChecked();
  await looksRight(page);

  // Going back does not mean typing it all again
  await dialog(page).getByRole('button', { name: 'Back' }).click();
  await expect(dialog(page).getByLabel('Host')).toHaveValue(who.host);
  await testIt(page);
  await expect(dialog(page).getByLabel('Name this source')).toHaveValue(who.database, slow);
  await dialog(page).getByLabel('Name this source').fill('Operations');
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click();
  await expect(title(page)).toHaveText('Operations');
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText(`PostgreSQL, ${who.host}`)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Dated copies' })).toContainText('35,000');
  await looksRight(page);

  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByText('Syncing')).toBeVisible();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByRole('region', { name: 'Dated copies' }).getByText('v2')).toHaveCount(0);

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Change the sign-in' }).click();
  await expect(dialog(page).getByLabel('User')).toHaveValue(who.user);
  await expect(dialog(page).getByLabel('Password')).toHaveValue('');
  await looksRight(page);
  await testIt(page, 'Test and use it');
  await expect(dialog(page).getByText('Enter the password.')).toBeVisible();
  // Another sign-in that works, and does not see the same tables
  const other = await ownTables(page, (at) => `create table ${at}.other (id int)`);
  await fillSignIn(page, other.who);
  await testIt(page, 'Test and use it');
  await said(page, 'This database has no table called “clients”');
  await looksRight(page);
  await fillSignIn(page, who);
  await testIt(page, 'Test and use it');
  await expect(dialog(page)).toBeHidden(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
});

test('a database with many tables can be searched, and warns about a sign-in that can write', async ({ page }) => {
  await started(page);
  const { at, who } = await ownTables(
    page,
    (at) =>
      `${Array.from({ length: 12 }, (_, i) => `create table ${at}.stock_${i + 1} (id int primary key, note text)`).join(';')};
       create table ${at}.visits (visit_id int primary key, seen_on date, minutes int);
       insert into ${at}.visits select i, date '2026-01-01' + i, i % 50 from generate_series(1, 40) i;
       grant insert on ${at}.visits to ${at}`,
  );
  await choose(page);
  await fillSignIn(page, who);
  await trust(page, who);
  await testIt(page);
  await expect(dialog(page).getByText('This sign-in could also change the database.')).toBeVisible(slow);
  await expect(dialog(page).getByRole('button', { name: 'Add 0 tables' })).toBeDisabled();
  await looksRight(page);
  const search = dialog(page).getByRole('searchbox', { name: 'Search the tables' });
  await search.fill('nothing like it');
  await expect(dialog(page).getByText('No table has “nothing like it” in its name.')).toBeVisible();
  await search.fill('VISIT');
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(1);
  await dialog(page).getByRole('checkbox').check();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);

  // One row changed there and one is new, and a second copy has both
  await customer(page, `insert into ${at}.visits values (41, '2026-03-01', 5)`);
  await page.getByRole('button', { name: 'Sync now' }).click();
  const copies = page.getByRole('region', { name: 'Dated copies' });
  await expect(copies.getByRole('row').filter({ hasText: 'v2' })).toContainText('41', slow);
  await looksRight(page);
});
