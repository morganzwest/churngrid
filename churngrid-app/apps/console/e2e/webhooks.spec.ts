import { randomUUID } from 'node:crypto';
import { mailsTo, signedIn } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ expected: [/status of 422/] });

const URL = 'https://hooks.harbour.example:8443/churngrid';
const toWebhooks = async (page: Page) => {
  const who = await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('UK clients');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview');
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Developers' }).click();
  await page.getByRole('tab', { name: 'Webhooks' }).click();
  return who;
};
/** Something that only the test can bring about. */
const happens = (page: Page, what: string) =>
  page.request.post(`http://127.0.0.1:53012/${what}`, { headers: { 'x-churngrid-test': '1' } });

test('a webhook is added, tested, paused, resumed and removed', async ({ page }) => {
  await toWebhooks(page);
  await expect(page.getByText('No webhooks yet')).toBeVisible();
  await looksRight(page);

  await page.getByRole('button', { name: 'Add a webhook' }).click();
  const form = page.getByRole('dialog', { name: 'Add a webhook' });
  const add = form.getByRole('button', { name: 'Add', exact: true });
  await expect(form.getByLabel('Address')).toBeFocused();
  await add.click();
  await expect(form.getByText('Choose at least one.')).toBeVisible();
  await expect(form.getByText('Enter a full address that starts with https://.')).toBeVisible();
  await expect(form.getByLabel('Address')).toBeFocused();
  await looksRight(page);
  await form.getByLabel('A source changes shape').check();
  await form.getByLabel('Address').fill('https://192.168.1.20/hooks');
  await add.click();
  await expect(form.getByText('This address is in a private network, where ChurnGrid does not go.')).toBeVisible();
  await form.getByLabel('Address').fill(URL);
  await add.click();

  const secret = page.getByRole('dialog', { name: 'Copy the signing secret' });
  await expect(secret.locator('pre').first()).toHaveText(/^whsec_[\w-]{43}$/);
  await looksRight(page);
  await secret.getByRole('button', { name: 'JavaScript' }).click();
  await expect(secret.getByText('export function isGenuine')).toBeVisible();
  await secret.getByRole('button', { name: 'I have copied it' }).click();
  await expect(page.getByText('None yet')).toBeVisible();
  await looksRight(page);

  await page.getByRole('button', { name: 'Send a test to hooks.harbour.example:8443/churngrid' }).click();
  const tested = page.getByRole('dialog', { name: 'Test call' });
  await expect(tested.getByText('Answered 200')).toBeVisible();
  await expect(tested.getByText('ChurnGrid-Signature')).toBeVisible();
  await looksRight(page);
  await tested.locator('footer').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Answered 200')).toBeVisible();

  await page.getByRole('button', { name: 'Calls to hooks.harbour.example:8443/churngrid' }).click();
  await expect(page.getByRole('region', { name: 'Calls' }).getByText('A source changes shape (test)')).toBeVisible();
  await looksRight(page);
  await page.getByRole('dialog').locator('footer').getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Pause hooks.harbour.example:8443/churngrid' }).click();
  await looksRight(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Resume hooks.harbour.example:8443/churngrid' }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'How to check a call' }).click();
  await expect(page.getByRole('dialog').getByText('def is_genuine')).toBeVisible();
  await looksRight(page);
  await page.getByRole('dialog').locator('footer').getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Remove hooks.harbour.example:8443/churngrid' }).click();
  await looksRight(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No webhooks yet')).toBeVisible();
});

test('a webhook that fails says so, and one that ChurnGrid paused can be resumed', async ({ page }) => {
  await toWebhooks(page);
  const path = `/broken-${randomUUID().slice(0, 8)}`;
  const which = `hooks.harbour.example:8443${path}`;
  await page.getByRole('button', { name: 'Add a webhook' }).click();
  const form = page.getByRole('dialog', { name: 'Add a webhook' });
  await form.getByLabel('Address').fill(`https://${which}`);
  await form.getByLabel('A source changes shape').check();
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'I have copied it' }).click();

  const send = page.getByRole('button', { name: `Send a test to ${which}` });
  const tested = page.getByRole('dialog', { name: 'Test call' });
  const close = tested.locator('footer').getByRole('button', { name: 'Close' });
  await send.click();
  await expect(tested.getByText('Waiting for an answer.')).toBeVisible();
  await looksRight(page);
  // What came of it is then in the list, and does not open again
  await close.click();
  await expect(page.getByText('Answered 500.')).toBeVisible();
  await expect(tested).toBeHidden();
  await send.click();
  await expect(tested.getByText('Answered 500')).toBeVisible();
  await looksRight(page);
  await close.click();

  await happens(page, `stop-webhook?path=${path}`);
  await page.goto(page.url().replace(/developers.*/, 'overview'));
  // The bell leads to the tab where it can be resumed
  await page.getByRole('button', { name: 'Notifications, 1 unread' }).click();
  await expect(page.getByRole('menuitem', { name: 'A webhook was paused' })).toBeFocused();
  await looksRight(page);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Paused by ChurnGrid')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: `Resume ${which}` }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();

  // One that comes while its page is open is not on the page yet, so it stays unread
  let marked = 0;
  await page.route('**/notifications/read', (route) => {
    marked += 1;
    return route.continue();
  });
  await page.route('**/notifications', async (route) => {
    const response = await route.fetch();
    const { notes } = await response.json();
    await route.fulfill({ response, json: { notes: [{ ...notes[0], read: false }], unread: 1 } });
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('button', { name: 'Notifications, 1 unread' })).toBeVisible();
  expect(marked).toBe(0);
});

test('a notification comes by email, and a refused address is shown to whoever can do something about it', async ({
  page,
}) => {
  const { email } = await toWebhooks(page);
  const path = `/quiet-${randomUUID().slice(0, 8)}`;
  await page.getByRole('button', { name: 'Add a webhook' }).click();
  const form = page.getByRole('dialog', { name: 'Add a webhook' });
  await form.getByLabel('Address').fill(`https://hooks.harbour.example:8443${path}`);
  await form.getByLabel('A source changes shape').check();
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'I have copied it' }).click();
  const at = page.url().replace(/developers.*/, '');

  await happens(page, `stop-webhook?path=${path}`);
  const told = async () => (await mailsTo(page, email)).find((m) => m.subject === 'A webhook was paused in ChurnGrid');
  // Not at once, because somebody may see it in the console first
  expect(await told()).toBeUndefined();
  await happens(page, `time-for-mail?to=${email}`);
  await expect.poll(told, { timeout: 30_000 }).toBeTruthy();
  const mail = await told();
  // It names nothing that somebody typed, and leads to where it is put right
  expect(mail?.text).not.toContain(path);
  await page.goto(mail?.text.match(/^https?:\S+$/m)?.[0] ?? '');
  await expect(page.getByText('Paused by ChurnGrid')).toBeVisible();

  await happens(page, `refuse-mail?to=${email}`);
  await page.getByRole('button', { name: /^Resume / }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await happens(page, `stop-webhook?path=${path}`);
  await happens(page, `time-for-mail?to=${email}`);
  await expect(async () => {
    await page.goto(`${at}team`);
    await expect(page.getByText('Emails to them are refused')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await looksRight(page);
  await page.goto('/account#emails');
  await expect(page.getByText(`Emails to ${email} are refused`)).toBeVisible();
  await looksRight(page);
});
