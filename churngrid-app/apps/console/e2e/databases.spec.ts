import { customer, dialog, fillSignIn, ownTables, slow, started, testIt, title, trust } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|422|503)/] });
test.setTimeout(180_000);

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
  await expect(page.getByText(/^Syncing/)).toBeVisible();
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
  await said(page, 'There is no table called “clients” here');
  await looksRight(page);
  await fillSignIn(page, who);
  await testIt(page, 'Test and use it');
  await expect(dialog(page)).toBeHidden(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
});

test('MySQL and MariaDB have a form of their own', async ({ page }) => {
  await started(page);
  const who = await customer(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await looksRight(page);
  await dialog(page)
    .getByRole('button', { name: /^MySQL or MariaDB/ })
    .click();
  await expect(dialog(page).getByLabel('Port')).toHaveValue('3306');
  await dialog(page).getByText('Make a sign-in that can only read').click();
  await expect(dialog(page).getByText('grant select on `your_database`.*')).toBeVisible();
  await looksRight(page);
  await fillSignIn(page, { ...who, host: '127.0.0.1' });
  await testIt(page);
  await said(page, 'This address is not allowed.');
  await looksRight(page);
});

test('SQL Server has a form of its own', async ({ page }) => {
  await started(page);
  const who = await customer(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^SQL Server/ })
    .click();
  await expect(dialog(page).getByLabel('Port')).toHaveValue('1433');
  await dialog(page).getByText('Make a sign-in that can only read').click();
  await expect(dialog(page).getByText('alter role db_datareader add member')).toBeVisible();
  await looksRight(page);
  await fillSignIn(page, { ...who, host: 'tcp:sql.example,1433' });
  await testIt(page);
  await said(page, 'The port has a field of its own.');
  await fillSignIn(page, { ...who, host: '127.0.0.1' });
  await testIt(page);
  await said(page, 'This address is not allowed.');
  await looksRight(page);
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

test('a table with hidden rows has to be wanted, and its page says that it is a part', async ({ page }) => {
  await started(page);
  const { at, who } = await ownTables(
    page,
    (
      at,
    ) => `create table ${at}.plans (id int primary key, note text); insert into ${at}.plans values (1, 'One'), (2, 'Two');
       create table ${at}.visits (visit_id int primary key, region text);
       insert into ${at}.visits select i, case when i % 2 = 0 then 'north' else 'south' end from generate_series(1, 40) i;
       alter table ${at}.visits enable row level security;
       create policy north on ${at}.visits for select to ${at} using (region = 'north')`,
  );
  await choose(page);
  await fillSignIn(page, who);
  await trust(page, who);
  await testIt(page);
  const tick = dialog(page).getByRole('checkbox', { name: 'visits' });
  await expect(tick).not.toBeChecked(slow);
  await expect(dialog(page).getByText('may show this sign-in only some of the rows')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click();
  await expect(working(page)).toBeVisible(slow);

  // A policy on a table that was copied as a whole
  await customer(
    page,
    `alter table ${at}.plans enable row level security;
    create policy one on ${at}.plans for select to ${at} using (id = 1)`,
  );
  await sync(page);
  await expect(page.getByText(/^Some rows of “.*plans” are hidden from this sign-in\.$/)).toBeVisible(slow);
  await looksRight(page);
  await page.getByRole('button', { name: 'Copy the rows it sees' }).click();
  await expect(working(page)).toBeVisible(slow);
  await expect(page.getByText('holds only the rows that its sign-in may see')).toBeVisible();
  await looksRight(page);
});

/** A source of one's own, copied once. */
const added = async (page: Page, make: (at: string) => string) => {
  await started(page);
  const { at, who } = await ownTables(page, make);
  await choose(page);
  await fillSignIn(page, who);
  await trust(page, who);
  await testIt(page);
  await dialog(page)
    .getByRole('button', { name: /^Add \d tables?$/ })
    .click(slow);
  await expect(working(page)).toBeVisible(slow);
  return at;
};
const working = (page: Page) => page.getByText('Working', { exact: true });
const sync = (page: Page) => page.getByRole('button', { name: 'Sync now' }).click();
const history = (page: Page) => page.getByRole('region', { name: 'Shape history' });
const pick = async (page: Page, field: string, option: string) => {
  await page.getByRole('combobox', { name: field }).click();
  await page.getByRole('option', { name: option }).click();
};

test('a column with another name is settled in one step, and new ones can be copied too', async ({ page }) => {
  const at = await added(
    page,
    (at) => `create table ${at}.clients (id int primary key, seats int, note text);
      insert into ${at}.clients select i, i % 40, 'Note ' || i from generate_series(1, 60) i`,
  );
  await customer(page, `alter table ${at}.clients rename seats to licences; alter table ${at}.clients add region text`);
  await sync(page);
  await expect(page.getByText('The column “seats” has gone and “licences” is new.')).toBeVisible(slow);
  await expect(page.getByText('100% of 60 rows hold the same')).toBeVisible();
  await expect(page.getByText('Until then, copy v1 stays in use.')).toBeVisible();
  await expect(page.getByText('Paused until the change is settled.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'It is the same column' }).click();
  await expect(working(page)).toBeVisible(slow);
  await expect(history(page)).toContainText('“seats” is now called “licences”');
  const columns = page.getByRole('region', { name: 'Columns', exact: true });
  await expect(columns.getByRole('row').filter({ hasText: 'seats' })).toBeVisible();

  await expect(page.getByText('New in the source and not copied: region.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Copy it too' }).click();
  await looksRight(page);
  await dialog(page).getByRole('checkbox', { name: 'region' }).uncheck();
  await expect(dialog(page).getByRole('button', { name: 'Copy 0 columns' })).toBeDisabled();
  await dialog(page).getByRole('checkbox', { name: 'region' }).check();
  await dialog(page).getByRole('button', { name: 'Copy 1 column' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(working(page)).toBeVisible(slow);
  await expect(columns.getByRole('row').filter({ hasText: 'region' })).toBeVisible(slow);
  await expect(page.getByText('New in the source and not copied')).toHaveCount(0);

  // Another change, and this time it is not the same thing
  await customer(page, `alter table ${at}.clients rename note to remark`);
  await sync(page);
  await page.getByRole('button', { name: 'It is a different column' }).click(slow);
  await expect(working(page)).toBeVisible(slow);
  await expect(history(page)).toContainText('“note” has gone. “remark” added');
});

test('several changes are settled together', async ({ page }) => {
  const at = await added(
    page,
    (at) => `create table ${at}.clients (id int primary key, seats int, paid bool, old text);
      create table ${at}.visits (id int primary key, minutes int);
      insert into ${at}.clients select i, i % 40, i % 3 = 0, 'Old ' || i from generate_series(1, 60) i;
      insert into ${at}.visits select i, i % 25 from generate_series(1, 60) i`,
  );
  await customer(
    page,
    `alter table ${at}.clients rename seats to licences; alter table ${at}.clients drop old;
     alter table ${at}.clients alter paid type text using case when paid then 'blue' else 'green' end;
     alter table ${at}.clients add region text; update ${at}.clients set region = 'North';
     alter table ${at}.visits rename minutes to length`,
  );
  await sync(page);
  const card = page.getByRole('region', { name: 'Settle what changed' });
  await expect(card).toBeVisible(slow);
  await looksRight(page);
  await expect(card.getByLabel('“seats” has gone')).toHaveText('It is now called “licences”');
  await expect(card.getByLabel('“minutes” has gone')).toHaveText('It is now called “length”');
  await card.getByRole('button', { name: 'Settle and copy' }).click();
  await expect(card.getByText('Say what happened to “old”.')).toBeVisible();
  await expect(card.getByLabel('“old” has gone')).toBeFocused();
  await looksRight(page);
  await pick(page, '“old” has gone', 'It is no longer there. Stop copying it');
  await pick(page, '“paid” holds something else', 'Read it as: Category');
  await card.getByRole('checkbox', { name: 'region' }).check();
  await looksRight(page);
  await card.getByRole('button', { name: 'Settle and copy' }).click();
  await expect(working(page)).toBeVisible(slow);
  await expect(card).toHaveCount(0);
  await expect(history(page)).toContainText('and 2 more changes');
  await looksRight(page);
});

test('a source is copied by the clock, as often as somebody says', async ({ page }) => {
  await added(
    page,
    (at) => `create table ${at}.clients (id int primary key, seats int); insert into ${at}.clients values (1, 5)`,
  );
  const often = page.getByRole('combobox', { name: 'Copy the tables' });
  await expect(often).toHaveText('Daily at 02:00');
  await expect(page.getByText(/^Next on \w+,? \d+ \w+ at 02:00, UK time\.$/)).toBeVisible();
  await pick(page, 'Copy the tables', 'Weekly, on Monday at 02:00');
  await expect(page.locator('.toast', { hasText: 'Schedule saved' })).toBeVisible();
  await expect(page.getByText(/^Next on Monday/)).toBeVisible();
  await looksRight(page);
  await pick(page, 'Copy the tables', 'By hand only');
  await expect(page.getByText('Copied only when somebody presses “Sync now”.')).toBeVisible();
  await page.reload();
  await expect(often).toHaveText('By hand only');

  // While it waits for its next try. That takes minutes, so the answer is made up here
  const problem = { title: 'The database has no room for another connection', text: 'Try again in a few minutes.' };
  await page.route('**/sources/one?*', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), status: 'syncing', problem } });
  });
  await page.reload();
  await expect(page.getByText('ChurnGrid tries again by itself, up to three times.')).toBeVisible();
  await looksRight(page);
  await page.unroute('**/sources/one?*');
  await page.getByRole('button', { name: 'Try now' }).click();
  await expect(working(page)).toBeVisible(slow);
});

test('files in a bucket become a source, with a role that is borrowed', async ({ page }) => {
  await started(page);
  const { files, host } = await customer(page);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Amazon S3/ })
    .click();
  const field = (name: string) => dialog(page).getByLabel(name, { exact: true });
  await looksRight(page);
  await testIt(page);
  await said(page, 'Enter the name of the bucket alone');
  await expect(field('Bucket')).toBeFocused();
  await field('Bucket').fill(files.bucket);
  await field('Folder').fill(files.folder);
  await dialog(page).getByText('Make a role that can only read').click();
  await expect(dialog(page).getByText('sts:ExternalId')).toBeVisible();
  await expect(dialog(page).getByText(`arn:aws:s3:::${files.bucket}/${files.folder}/*`)).toBeVisible();
  await looksRight(page);
  await dialog(page).getByText('Make a role that can only read').click();

  // Somewhere else there is no role to borrow, only a key
  await field('Address of the service').fill(`https://${host}`);
  await expect(field('Read-only role')).toBeHidden();
  await field('Region').fill(files.region);
  await testIt(page);
  await said(page, 'Enter the ID of the key.');
  await looksRight(page);
  await field('Address of the service').fill('');

  await field('Read-only role').fill('arn:aws:iam::000000000000:role/no-such-role');
  await testIt(page);
  await said(page, 'The role could not be borrowed.');
  await expect(field('Read-only role')).toBeFocused();
  await looksRight(page);
  await field('Read-only role').fill(files.role);
  await testIt(page);
  await expect(dialog(page).getByRole('heading', { name: 'Choose tables' })).toBeVisible(slow);
  await looksRight(page);
  await dialog(page).getByLabel('Name this source').fill('Exports');
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText(`s3://${files.bucket}/${files.folder}/`)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Dated copies' })).toContainText('6');
  await looksRight(page);

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Change the sign-in' }).click();
  await expect(field('Read-only role')).toHaveValue(files.role);
  await expect(field('Address of the service')).toHaveValue('');
  await looksRight(page);
});
