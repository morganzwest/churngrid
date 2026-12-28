import { randomInt } from 'node:crypto';
import { goTo, heading, started } from './settings.ts';
import { slow } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (401|422)/] });

/** Approves the app on the page that stands in for HubSpot's. An account belongs to one workspace, so each test has one. */
const approve = async (page: Page, account = randomInt(1_000_000, 900_000_000)) => {
  await page.getByRole('button', { name: /^Connect (HubSpot|again)$/ }).click();
  await expect(heading(page)).toHaveText('A stand-in for HubSpot');
  await page.getByLabel('Account number').fill(String(account));
  await page.getByRole('button', { name: 'Approve' }).click();
  return account;
};

test('HubSpot is connected, a record type is set up, and it is disconnected again', async ({ page }) => {
  await started(page);
  await goTo(page, 'HubSpot');
  await page.getByText('Permissions it asks for').click();
  await expect(page.getByText('crm.objects.companies.read')).toBeVisible();
  await looksRight(page);
  const account = await approve(page);
  await expect(page.getByText(`Connected to Harbour demo account (account ${account}) by Marta Ellis`)).toBeVisible();
  await expect(page).toHaveURL(/\/w\/ws_\w+\/hubspot$/);
  await looksRight(page);

  await page.getByRole('button', { name: 'Add a record type' }).click();
  const form = page.getByRole('dialog', { name: 'Add a record type' });
  await expect(form.getByLabel('HubSpot property that holds the ID')).toBeVisible();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByText('Choose a property.')).toBeVisible();
  await looksRight(page);
  await form.getByLabel('HubSpot property that holds the ID').click();
  await page.getByRole('option', { name: 'Client ID (client_id)' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'client_id' })).toBeVisible();
  // The button that opened it has gone, so the keyboard starts at the top of the page
  await expect(heading(page)).toBeFocused();
  await looksRight(page);

  await page.getByRole('button', { name: 'Change companies' }).click();
  const change = page.getByRole('dialog', { name: 'Change how companies are used' });
  await expect(change.getByLabel('HubSpot property that holds the ID')).toHaveText(/client_id/);
  await looksRight(page);
  await change.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Disconnect HubSpot' }).click();
  await looksRight(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect HubSpot' })).toBeVisible();
  // What was set up waits for the next time
  await expect(page.getByRole('cell', { name: 'client_id' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop using companies' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop using' }).click();
  await expect(page.getByRole('cell', { name: 'client_id' })).toBeHidden();
});

test('coming back from HubSpot without an approval says what to do', async ({ page }) => {
  await started(page);
  await page.goto('/hubspot/connected');
  await expect(heading(page)).toHaveText('This did not connect HubSpot');
  await expect(page.getByText('Start from the HubSpot page.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to your workspaces' })).toBeVisible();
  await looksRight(page);
  await page.goto('/workspaces');
  await page.getByRole('link', { name: 'Open UK clients' }).click();
  await goTo(page, 'HubSpot');
  await page.getByRole('button', { name: 'Connect HubSpot' }).click();
  await page.getByRole('link', { name: 'Do not approve' }).click();
  await expect(page.getByText('The app was not approved in HubSpot')).toBeVisible();
  // Neither the code nor the state stays in the address
  await expect(page).toHaveURL(/\/hubspot\/connected$/);
  await page.getByRole('link', { name: 'Back to the HubSpot page' }).click();
  await expect(page.getByRole('button', { name: 'Connect HubSpot' })).toBeVisible();
});

test('an app that was removed in HubSpot says so, and is connected again', async ({ page }) => {
  await started(page);
  await goTo(page, 'HubSpot');
  const account = await approve(page);
  await expect(page.getByText(`Connected to Harbour demo account (account ${account})`)).toBeVisible();
  // As an administrator of the account would
  await page.request.post(`http://127.0.0.1:53012/hubspot?account=${account}`, {
    headers: { 'x-churngrid-test': 'yes' },
  });
  await expect(async () => {
    await page.reload();
    await expect(page.getByText('The connection to Harbour demo account has ended.')).toBeVisible({ timeout: 2000 });
  }).toPass();
  await looksRight(page);
  // Somebody whose sign-in ends on the way is told, and not only sent to the front page
  await page.getByRole('button', { name: 'Connect again' }).click();
  await expect(heading(page)).toHaveText('A stand-in for HubSpot');
  await page.getByLabel('Account number').fill(String(account));
  const cookies = await page.context().cookies();
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('You were signed out meanwhile')).toBeVisible();
  await looksRight(page);
  await page.context().addCookies(cookies);
  await page.goto('/workspaces');
  await page.getByRole('link', { name: 'Open UK clients' }).click();
  await goTo(page, 'HubSpot');
  await approve(page, account);
  await expect(page.getByText(`Connected to Harbour demo account (account ${account})`)).toBeVisible();
});

test('a workflow sends a record, and the page says what it was told', async ({ page }) => {
  await started(page);
  await goTo(page, 'HubSpot');
  const account = await approve(page);
  await page.getByRole('button', { name: 'Add a record type' }).click();
  const form = page.getByRole('dialog', { name: 'Add a record type' });
  await form.getByLabel('HubSpot property that holds the ID').click();
  await page.getByRole('option', { name: 'Client ID (client_id)' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Each record that it sends is listed here.')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'churngrid_risk' })).toBeVisible();
  await looksRight(page);

  await page.getByLabel('Also save the answers on the record').check();
  await expect(page.getByText('Answers are saved on the records from now on')).toBeVisible();
  // As HubSpot would, with its signature
  const sent = await page.request.post('http://127.0.0.1:53012/hubspot/workflow', {
    form: { account: String(account), record: 'C-1042' },
  });
  expect(await sent.text()).toContain('FAIL_CONTINUE');
  await page.reload();
  await expect(page.getByLabel('Also save the answers on the record')).toBeChecked();
  const row = page.getByRole('row').filter({ hasText: 'C-1042' });
  await expect(row).toContainText('No version is live for this question.');
  await expect(row).toContainText('just now');
  await looksRight(page);
});

test('HubSpot becomes a source, once the workspace is connected to it', async ({ page }) => {
  test.setTimeout(120_000);
  await started(page);
  const dialog = page.getByRole('dialog');
  const choose = async () => {
    await goTo(page, 'Sources');
    await page.getByRole('button', { name: 'Add a source' }).click();
    await dialog.getByRole('button', { name: /^HubSpot/ }).click();
  };
  await choose();
  await expect(dialog.getByText('This workspace is not connected to HubSpot')).toBeVisible();
  await looksRight(page);
  await dialog.getByRole('link', { name: 'Open HubSpot' }).click();
  await expect(heading(page)).toHaveText('HubSpot');
  const account = await approve(page);
  await expect(page.getByText(`Connected to Harbour demo account (account ${account})`)).toBeVisible();

  await choose();
  await expect(dialog.getByText(`Harbour demo account (account ${account})`)).toBeVisible();
  await looksRight(page);
  await dialog.getByRole('button', { name: 'List tables' }).click();
  await expect(dialog.getByRole('heading', { name: 'Choose tables' })).toBeVisible(slow);
  // Other tests add companies to the same stand-in meanwhile
  await expect(dialog.getByText(/^\d+ rows, \d+ columns/)).toHaveCount(4);
  await expect(dialog.getByRole('checkbox', { name: /^Deals 240 rows/ })).toBeChecked();
  await looksRight(page);
  await expect(dialog.getByLabel('Name this source')).toHaveValue('HubSpot');
  await dialog.getByRole('button', { name: 'Add 4 tables' }).click();
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await expect(page.getByText(`Harbour demo account (account ${account})`)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Dated copies' })).toContainText(/8\d\d/);
  await looksRight(page);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Open HubSpot' }).click();
  await expect(heading(page)).toHaveText('HubSpot');
});
