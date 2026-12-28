import { alert, linkTo, mailsTo, newEmail, setUp, signedIn, signIn } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ expected: [/status of (401|403|410|422)/] });

const title = (page: Page) => page.getByRole('heading', { level: 1 });
const openMenu = async (page: Page) => {
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
};
const newWorkspace = async (page: Page, name: string, about = '') => {
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await expect(dialog.getByLabel('Name')).toBeFocused();
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('What it covers').fill(about);
  await dialog.getByRole('button', { name: 'Create' }).click();
};
const toTeam = async (page: Page) => {
  await openMenu(page);
  await page.getByRole('link', { name: 'Team' }).click();
  await expect(title(page)).toHaveText('Team');
  await expect(page.getByRole('region', { name: 'People' })).toBeVisible();
};
const started = async (page: Page) => {
  const who = await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await newWorkspace(page, 'UK clients');
  await expect(title(page)).toHaveText('Overview');
  await toTeam(page);
  return who;
};
const invite = async (page: Page, email: string, role?: string) => {
  await page.getByRole('button', { name: 'Invite someone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite someone' });
  await dialog.getByLabel('Name').fill('Robin Hale');
  await dialog.getByLabel('Work email').fill(email);
  if (role) {
    await dialog.getByRole('combobox', { name: /^Role/ }).click();
    await dialog.getByRole('option', { name: role }).click();
  }
  return dialog;
};

test('a workspace is made, named once, and found again', async ({ page }) => {
  await signedIn(page);
  await expect(page.getByText('No workspaces yet')).toBeVisible();
  await expect(page.getByText('You are an Owner here')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await looksRight(page);
  await newWorkspace(page, '');
  await expect(page.getByText('Enter a name.')).toBeVisible();
  await newWorkspace(page, 'UK clients', 'Support contracts');
  await expect(page).toHaveURL(/\/w\/ws_[0-9A-Z]+\/overview/);
  await expect(page.getByText('Support contracts')).toBeVisible();
  await looksRight(page);

  await openMenu(page);
  await page.getByRole('button', { name: /^UK clients/ }).click();
  await looksRight(page);
  await page.getByRole('menuitem', { name: 'New workspace' }).click();
  await newWorkspace(page, 'uk clients');
  await expect(page.getByText('This organisation already has a workspace with that name.')).toBeVisible();
  await newWorkspace(page, 'Ireland');
  await openMenu(page);
  await expect(page.getByRole('button', { name: /^Ireland/ })).toBeVisible();
  await page.getByRole('button', { name: /^Ireland/ }).click();
  await page.getByRole('menuitem', { name: 'UK clients' }).click();
  await expect(page.getByText('Support contracts')).toBeVisible();

  await page.goto('/workspaces');
  await looksRight(page);
  await page.getByRole('link', { name: 'Open Ireland' }).click();
  await expect(title(page)).toHaveText('Overview');
  await page.getByRole('button', { name: 'Your account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
});

test('somebody is invited, joins, gets another role and is removed', async ({ page, browser }) => {
  await started(page);
  const why = 'An organisation needs at least one Owner.';
  await expect(page.getByRole('button', { name: 'Leave', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Leave', exact: true })).toHaveAttribute('title', why);
  await looksRight(page);

  const email = newEmail();
  const dialog = await invite(page, 'robin');
  await looksRight(page);
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  await expect(dialog.getByText('Enter a full email address.')).toBeVisible();
  await expect(dialog.getByLabel('Work email')).toBeFocused();
  await dialog.getByLabel('Work email').fill(email);
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Invited', { exact: true })).toBeVisible();
  await looksRight(page);

  const first = await linkTo(page, 'invite', email);
  await page.getByRole('button', { name: 'Send again' }).click();
  await expect.poll(() => linkTo(page, 'invite', email)).not.toBe(first);
  const second = await linkTo(page, 'invite', email);

  const other = await browser.newContext({ baseURL: 'http://localhost:53010', viewport: page.viewportSize() });
  const theirs = await other.newPage();
  await theirs.goto(first);
  await expect(alert(theirs)).toContainText('used or is too old');
  await looksRight(theirs);
  await theirs.goto('/sign-in');
  await theirs.goto(second);
  await expect(title(theirs)).toHaveText('Join Harbour IT Support');
  expect(theirs.url()).not.toContain('#');
  await expect(theirs.getByText('You are invited as a Viewer.')).toBeVisible();
  await looksRight(theirs);
  await theirs.getByLabel('Choose a password').fill('short');
  await theirs.getByRole('button', { name: 'Join' }).click();
  await expect(theirs.getByText(/at least 12 characters/i).first()).toBeVisible();
  await theirs.getByLabel('Choose a password').fill('otter candle bridge 42');
  await theirs.getByRole('button', { name: 'Join' }).click();
  await expect(title(theirs)).toHaveText('You have joined Harbour IT Support');
  await theirs.getByRole('link', { name: 'Sign in' }).click();
  await signIn(theirs, email);
  await expect(theirs).toHaveURL('/second-step');
  await setUp(theirs);
  await theirs.getByRole('button', { name: 'I have saved them' }).click();

  // A Viewer sees the team and why they cannot change it
  await theirs.getByRole('link', { name: 'Open UK clients' }).click();
  await toTeam(theirs);
  const refused = theirs.getByRole('button', { name: 'Invite someone' });
  await expect(refused).toBeDisabled();
  await expect(refused).toHaveAttribute('title', 'Owners and Admins can do this.');
  await expect(theirs.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await looksRight(theirs);

  // Nor may they read the audit trail, and trying to is written down
  await openMenu(theirs);
  await theirs.getByRole('link', { name: 'Audit trail' }).click();
  await expect(theirs.getByText('Your role cannot open this')).toBeVisible();
  await expect(theirs.getByText('Owners, Admins and Analysts can do this.')).toBeVisible();
  await looksRight(theirs);

  await page.reload();
  await page.getByRole('combobox', { name: 'Role of Robin Hale' }).click();
  await page.getByRole('option', { name: 'Admin' }).click();
  await expect(page.getByText('Robin Hale is now an Admin')).toBeVisible();
  // A new role ends their sessions, so that nothing carries on with the old one
  await theirs.reload();
  await expect(theirs).toHaveURL('/sign-in');

  await page.getByRole('button', { name: 'Remove Robin Hale' }).click();
  const sure = page.getByRole('dialog', { name: 'Remove Robin Hale?' });
  await looksRight(page);
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Remove Robin Hale' }).click();
  await sure.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Robin Hale removed')).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(0);
  await other.close();
});

test('somebody with an account joins a second organisation, and leaves it', async ({ page, browser }) => {
  await started(page);
  const other = await browser.newContext({ baseURL: 'http://localhost:53010', viewport: page.viewportSize() });
  const theirs = await other.newPage();
  const { email } = await signedIn(theirs);
  const dialog = await invite(page, email, 'Owner');
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  await expect(dialog).toBeHidden();
  await theirs.goto(await linkTo(page, 'invite', email));
  await expect(theirs.getByText(`with the address ${email}`)).toBeVisible();
  await expect(theirs.getByLabel('Choose a password')).toHaveCount(0);
  await theirs.getByRole('button', { name: 'Join' }).click();
  await theirs.getByRole('link', { name: 'See your workspaces' }).click();
  await expect(theirs.getByText('You are an Owner here')).toHaveCount(2);

  // With a second Owner, the first may go
  await page.reload();
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveURL('/workspaces');
  await expect(page.getByText('You do not belong to an organisation')).toBeVisible();
  await other.close();
});

test('an invitation can be withdrawn, and other addresses show nothing', async ({ page }) => {
  await started(page);
  const email = newEmail();
  const dialog = await invite(page, email);
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  const link = await linkTo(page, 'invite', email);
  expect((await mailsTo(page, email))[0]?.text).not.toContain('Harbour');
  await page.getByRole('button', { name: /^Withdraw/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByText('Invitation withdrawn')).toBeVisible();
  await page.goto(link);
  await expect(alert(page)).toContainText('used or is too old');
  await page.goto('/invite');
  await expect(alert(page)).toContainText('only works from the link');
  await page.goto('/w/ws_00000000000000000000000000/team');
  await expect(page.getByText('There is nothing at this address')).toBeVisible();
  await looksRight(page);
});
