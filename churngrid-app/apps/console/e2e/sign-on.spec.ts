import { randomUUID } from 'node:crypto';
import { type SamlFaults, StandInSaml } from '@churngrid/testing/providers';
import type { BrowserContext } from '@playwright/test';
import { alert, linkTo, setUp, signedIn, signIn, signUp } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

// The last one is from opening the page of a finished test by its address, and not in a window of its own
test.use({ expected: [/status of (401|403|422)|Scripts may close only the windows/] });

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const goTo = async (page: Page, name: string) => {
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name, exact: true }).click();
  await expect(heading(page)).toHaveText(name);
};
const started = async (page: Page) => {
  const who = await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await dialog.getByLabel('Name').fill('UK clients');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(heading(page)).toHaveText('Overview');
  return who;
};
/** A made-up company with a stand-in for its identity provider, which signs in whoever is written on `now`. */
const company = async (...contexts: BrowserContext[]) => {
  const provider = await StandInSaml.make();
  const now: { email: string; faults: SamlFaults } = { email: '', faults: {} };
  const serve = (context: BrowserContext) =>
    context.route(`${provider.entry}**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: provider.page(route.request().url(), now.email, now.faults) }),
    );
  await Promise.all(contexts.map(serve));
  return { provider, now, serve, domain: `firm-${randomUUID().slice(0, 8)}.example` };
};
type Company = Awaited<ReturnType<typeof company>>;
const addDomain = async (page: Page, domain: string) => {
  await page.getByLabel(/^(Another|Your email) domain$/).fill(domain);
  await page.getByRole('button', { name: 'Add a domain' }).click();
};
const testIt = async (page: Page, { now }: Company, email: string) => {
  now.email = email;
  await page.getByRole('button', { name: 'Test sign-on' }).click();
  await expect(page.getByRole('button', { name: 'Waiting for the other window' })).toBeHidden();
};
/** All four steps, for a test that is about what comes after them. */
const switchedOn = async (page: Page, firm: Company) => {
  await goTo(page, 'Sign-on');
  await addDomain(page, firm.domain);
  await page.getByRole('button', { name: `Check the DNS for ${firm.domain}` }).click();
  await expect(page.getByText('Proved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add the details' }).click();
  await page.getByLabel('Name that people will see').fill('Harbour ID');
  await page.getByLabel('Metadata address').fill(firm.provider.metadata());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await testIt(page, firm, `it@${firm.domain}`);
  await expect(page.getByText(/^Test passed/)).toBeVisible();
  await page.getByRole('switch', { name: 'Allow company sign-on' }).click();
  await expect(page.getByText('On, through Harbour ID.')).toBeVisible();
};
const through = async (page: Page, { now }: Company, email: string) => {
  now.email = email;
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Company sign-on' }).click();
  const dialog = page.getByRole('dialog', { name: 'Company sign-on' });
  await dialog.getByLabel('Work email').fill(email);
  await dialog.getByRole('button', { name: 'Continue' }).click();
};

test('an Owner sets up company sign-on, one step at a time', async ({ page, context }) => {
  const firm = await company(context);
  await started(page);
  await goTo(page, 'Sign-on');
  await expect(page.getByText('Off. Four steps switch it on.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test sign-on' })).toBeDisabled();
  await looksRight(page);

  await addDomain(page, 'harbour');
  await expect(page.getByText('Enter a domain such as harbour.example.')).toBeVisible();
  const waiting = `waiting-${firm.domain}`;
  await addDomain(page, waiting);
  await page.getByRole('button', { name: `Check the DNS for ${waiting}` }).click();
  await expect(page.getByText('The text record is not there yet.')).toBeVisible();
  await expect(page.getByText(`_churngrid.${waiting}`, { exact: true })).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: `Remove ${waiting}` }).click();
  await expect(page.getByText(`_churngrid.${waiting}`, { exact: true })).toBeHidden();
  await addDomain(page, firm.domain);
  await page.getByRole('button', { name: `Check the DNS for ${firm.domain}` }).click();
  await expect(page.getByText('Proved', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'OpenID Connect' }).click();
  await page.getByRole('button', { name: 'Add the details' }).click();
  await expect(page.getByLabel('Client secret')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Enter the client secret.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'SAML' }).click();
  await page.getByRole('button', { name: 'Add the details' }).click();
  await page.getByLabel('Name that people will see').fill('Harbour ID');
  await page.getByLabel('Metadata address').fill('<nothing/>');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/has to begin with EntityDescriptor/)).toBeVisible();
  await looksRight(page);
  await page.getByLabel('Metadata address').fill(firm.provider.metadata());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Fingerprint ends/)).toBeVisible();

  // The provider's window comes back with what was wrong, and this page says it
  await testIt(page, firm, 'robin@elsewhere.example');
  await expect(page.getByText('Your provider sent an email address outside the domains')).toBeVisible();
  await looksRight(page);
  firm.now.faults = { signedIn: -30 };
  await testIt(page, firm, `it@${firm.domain}`);
  await expect(page.getByText('One thing does not work with this provider.')).toBeVisible();
  await looksRight(page);
  firm.now.faults = {};
  await testIt(page, firm, `it@${firm.domain}`);
  await expect(page.getByText('One thing does not work with this provider.')).toBeHidden();
  await expect(page.getByText(/^Test passed/)).toBeVisible();
  await page.getByRole('switch', { name: 'Allow company sign-on' }).click();
  await expect(page.getByText('On, through Harbour ID.')).toBeVisible();
  await page.getByRole('switch', { name: 'Require it' }).click();
  const sure = page.getByRole('dialog', { name: 'Require company sign-on?' });
  await looksRight(page);
  await sure.getByRole('button', { name: 'Require it' }).click();
  await expect(page.getByRole('switch', { name: 'Require it' })).toBeChecked();
  await looksRight(page);

  await page.getByRole('combobox', { name: 'Sign people out after' }).click();
  await page.getByRole('option', { name: '4 hours', exact: true }).click();
  await page.getByRole('button', { name: 'Save the rules' }).click();
  await expect(page.getByText('Rules saved')).toBeVisible();

  // What shuts people out is asked first
  await page.getByRole('button', { name: `Remove ${firm.domain}` }).click();
  const leaving = page.getByRole('dialog', { name: `Remove ${firm.domain}?` });
  await expect(leaving.getByText('It is the last proved domain, so company sign-on goes off.')).toBeVisible();
  await looksRight(page);
  await leaving.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('switch', { name: 'Allow company sign-on' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Switch it off' }).click();
  await expect(page.getByText('Off. Four steps switch it on.')).toBeVisible();
});

test('somebody new comes in through the provider, and sees only that organisation', async ({ page, context }) => {
  const firm = await company(context);
  await started(page);
  await switchedOn(page, firm);
  const email = `robin@${firm.domain}`;
  await through(page, firm, 'robin@nobody.example');
  await expect(page.getByText('Company sign-on is not set up for this address.')).toBeVisible();
  await looksRight(page);
  // An answer that is refused brings them back to where they began
  firm.now.faults = { until: -10, from: -20 };
  await through(page, firm, email);
  await expect(page).toHaveURL('/sign-in');
  await expect(alert(page)).toContainText('Your provider’s answer was not accepted');
  await looksRight(page);

  // They signed in there half an hour ago, so a risky change asks the provider once more
  firm.now.faults = { signedIn: -30 };
  await through(page, firm, email);
  await expect(page).toHaveURL('/workspaces');
  await expect(page.getByText('You came in through company sign-on')).toBeVisible();
  await expect(page.getByText('You are a Viewer here')).toBeVisible();
  await looksRight(page);
  await page.getByRole('link', { name: 'Open UK clients' }).click();
  await goTo(page, 'Sign-on');
  await expect(page.getByText('Your role cannot open this')).toBeVisible();
  await page.goto('/account');
  await expect(page.getByText('Your second step and your passkeys can only be changed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make new codes' })).toHaveCount(0);
  await looksRight(page);
});

test('a password stops opening an organisation that requires it', async ({ page, context, browser }) => {
  const firm = await company(context);
  await started(page);
  const other = await browser.newContext({ baseURL: 'http://localhost:53010', viewport: page.viewportSize() });
  await firm.serve(other);
  const theirs = await other.newPage();
  // Somebody with an account and an organisation of their own
  const email = `robin@${firm.domain}`;
  await signUp(theirs, email, 'Cobalt Field Services');
  await theirs.goto(await linkTo(theirs, 'confirm', email));
  await theirs.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(heading(theirs)).toHaveText('Your account is ready');
  await signIn(theirs, email);
  await setUp(theirs);
  await theirs.getByRole('button', { name: 'I have saved them' }).click();

  await goTo(page, 'Team');
  await page.getByRole('button', { name: 'Invite someone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite someone' });
  await dialog.getByLabel('Name').fill('Robin Hale');
  await dialog.getByLabel('Work email').fill(email);
  await dialog.getByRole('combobox', { name: /^Role/ }).click();
  await dialog.getByRole('option', { name: 'Admin' }).click();
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  await theirs.goto(await linkTo(page, 'invite', email));
  await theirs.getByRole('button', { name: 'Join' }).click();
  await theirs.getByRole('link', { name: 'See your workspaces' }).click();
  await expect(theirs.getByRole('link', { name: 'Open UK clients' })).toBeVisible();

  await switchedOn(page, firm);
  await page.getByRole('switch', { name: 'Require it' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Require it' }).click();
  await expect(page.getByRole('switch', { name: 'Require it' })).toBeChecked();

  await theirs.reload();
  await expect(theirs.getByText('Your password does not open it. Go through Harbour ID instead.')).toBeVisible();
  await expect(theirs.getByRole('link', { name: 'Open UK clients' })).toHaveCount(0);
  await looksRight(theirs);
  firm.now.email = email;
  firm.now.faults = { signedIn: -30 };
  await theirs.getByRole('button', { name: 'Company sign-on' }).click();
  await theirs.getByRole('link', { name: 'Open UK clients' }).click();

  // An Admin who came this way proves again through the provider before a risky change
  await goTo(theirs, 'Sign-on');
  await expect(theirs.getByRole('button', { name: 'Change the details' })).toBeDisabled();
  await theirs.getByRole('button', { name: 'Save the rules' }).click();
  const again = theirs.getByRole('dialog', { name: 'Confirm that it is you' });
  await looksRight(theirs);
  await again.getByRole('button', { name: 'Company sign-on' }).click();
  await expect(again.getByText('Your provider did not ask you to sign in again')).toBeVisible();
  await looksRight(theirs);
  firm.now.faults = {};
  await again.getByRole('button', { name: 'Company sign-on' }).click();
  await expect(again).toBeHidden();
  await expect(theirs.getByText('Rules saved')).toBeVisible();
  await other.close();
});

test('somebody invited needs no password where sign-on is required', async ({ page, context }) => {
  const firm = await company(context);
  await started(page);
  await switchedOn(page, firm);
  await page.getByRole('switch', { name: 'Require it' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Require it' }).click();
  await expect(page.getByRole('switch', { name: 'Require it' })).toBeChecked();
  const email = `dana@${firm.domain}`;
  await goTo(page, 'Team');
  await page.getByRole('button', { name: 'Invite someone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite someone' });
  await dialog.getByLabel('Name').fill('Dana Reed');
  await dialog.getByLabel('Work email').fill(email);
  await dialog.getByRole('button', { name: 'Send the invitation' }).click();
  await expect(dialog).toBeHidden();
  await page.goto(await linkTo(page, 'invite', email));
  await expect(page.getByText('You need no password.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Join' }).click();
  firm.now.email = email;
  await page.getByRole('button', { name: 'Continue to Harbour ID' }).click();
  await expect(page).toHaveURL('/workspaces');
  await expect(page.getByText('You are a Viewer here')).toBeVisible();
});

test('the window of a test says what happened by itself', async ({ page }) => {
  for (const [outcome, words] of [
    ['ok', 'The test passed.'],
    ['audience', 'The answer was made for another service.'],
  ]) {
    await page.goto(`/sign-on?kind=test&outcome=${outcome}`);
    await expect(page.getByText(words ?? '')).toBeVisible();
    await looksRight(page);
  }
});
