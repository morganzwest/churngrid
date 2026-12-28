import { choose } from './firm.ts';
import { signedIn } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ expected: [/status of (401|403|409|422)/] });

const started = async (page: Page) => {
  await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('UK clients');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview');
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Developers' }).click();
};
/** The key on the screen, and what the API says to it by way of the sample shown beside it. */
const copied = async (page: Page) => {
  const dialog = page.getByRole('dialog', { name: 'Copy the new key' });
  await expect(dialog).toBeVisible();
  const [key = '', sample = ''] = await dialog.locator('pre').allTextContents();
  expect(key).toMatch(/^cg_[\w-]{43}$/);
  const [, url = ''] = /"(\S+)" \\\n {2}-H "Authorization: Bearer \$CHURNGRID_KEY"$/.exec(sample) ?? [];
  expect(sample).toContain(`export CHURNGRID_KEY="${key}"`);
  // By itself, as another system would, without the cookies of the page
  // biome-ignore lint/style/noRestrictedGlobals: a test, to our own server
  const ask = async () => fetch(url, { headers: { authorization: `Bearer ${key}` } });
  return { dialog, key, ask };
};

test('a key is made, used, replaced and revoked', async ({ page }) => {
  await started(page);
  await expect(page.getByText('No keys yet')).toBeVisible();
  await looksRight(page);

  await page.getByRole('button', { name: 'Create a key' }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key' });
  await expect(form.getByLabel('Name')).toBeFocused();
  await looksRight(page);
  await form.getByLabel('Only from these addresses').fill('harbour');
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(form.getByText('Enter a name.')).toBeVisible();
  await expect(form.getByText('Choose at least one.')).toBeVisible();
  await expect(form.getByText('“harbour” is not an address.')).toBeVisible();
  await expect(form.getByLabel('Name')).toBeFocused();
  await looksRight(page);
  // What was wrong the last time is not there when the form opens again
  await form.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Create a key' }).click();
  await expect(form.getByText('Enter a name.')).toHaveCount(0);
  await form.getByLabel('Name').fill('CRM nightly job');
  await form.getByLabel('Score a record').check();
  await form.getByLabel('Read scores and runs').check();
  await form.getByLabel('Only from these addresses').fill('');
  await form.getByRole('button', { name: 'Create' }).click();

  const first = await copied(page);
  await looksRight(page);
  // It is shown once, so nothing but its own button puts it away
  // A browser lets a page refuse Escape only once
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.click(2, 2);
  await expect(first.dialog).toBeVisible();
  const answer = await first.ask();
  expect(answer.status).toBe(200);
  expect(await answer.json()).toMatchObject({ name: 'CRM nightly job', permissions: ['scores:write', 'scores:read'] });
  await first.dialog.getByRole('button', { name: 'I have copied it' }).click();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  // The button that opened the form has gone, so the keyboard carries on from the title
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await looksRight(page);

  await page.getByRole('button', { name: 'Create a key' }).click();
  await form.getByLabel('Name').fill('crm nightly job');
  await form.getByLabel('Score a record').check();
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(form.getByText('Another active key has this name. Choose')).toBeVisible();
  await form.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Replace CRM nightly job' }).click();
  await looksRight(page);
  await page.getByRole('button', { name: 'Create the new key' }).click();
  const second = await copied(page);
  expect(second.key).not.toBe(first.key);
  for (const { ask } of [first, second]) expect((await ask()).status).toBe(200);
  await second.dialog.getByRole('button', { name: 'I have copied it' }).click();
  await expect(page.getByText('Being replaced')).toBeVisible();
  await looksRight(page);

  await page.getByRole('button', { name: 'Revoke the old CRM nightly job' }).click();
  await looksRight(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('CRM nightly job revoked')).toBeVisible();
  await expect(page.getByText('Revoked', { exact: true })).toBeVisible();
  expect((await first.ask()).status).toBe(401);
  expect((await second.ask()).status).toBe(200);
});

test('the guide shows how to make a first call, and the page can make it', async ({ page }) => {
  await started(page);
  await page.getByRole('button', { name: 'Create a key' }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key' });
  await form.getByLabel('Name').fill('Guide');
  await form.getByLabel('Score a record').check();
  await form.getByLabel('Read scores and runs').check();
  await form.getByRole('button', { name: 'Create' }).click();
  const { dialog, key } = await copied(page);
  await dialog.getByRole('button', { name: 'I have copied it' }).click();

  await page.getByRole('tab', { name: 'Guide' }).click();
  const sample = page.getByRole('tabpanel').locator('pre').first();
  await expect(sample).toContainText('curl ');
  await looksRight(page);
  await page.getByRole('group', { name: 'Language of the first call' }).getByRole('button', { name: 'Python' }).click();
  await expect(sample).toContainText('from urllib.request');
  await choose(page, 'Call', 'Scoring runs, newest first');
  await expect(sample).toContainText('/v1/goals/clients-who-may-leave/runs');
  await choose(page, 'Call', 'Score one record now, with the reasons');
  await expect(sample).toContainText('data=json.dumps({"record_id":"C-1002"})');
  await looksRight(page);
  await choose(page, 'Call', 'What this key can do, and when it ends');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download as OpenAPI' }).click();
  const file = await (await download).createReadStream();
  const text = Buffer.concat(await file.toArray()).toString();
  // It names the address that the sample does
  const { servers } = JSON.parse(text);
  await expect(sample).toContainText(`${servers[0].url}/key`);

  await page.getByRole('tab', { name: 'Try it' }).click();
  await expect(page.getByText('Nothing sent yet')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Answered 401')).toBeVisible();
  await looksRight(page);
  // Only what is pasted is hidden
  await page.getByLabel('Key', { exact: true }).fill(key);
  await expect(page.getByLabel('Key', { exact: true })).toHaveCSS('-webkit-text-security', 'disc');
  await expect(page.locator('pre').first()).toHaveCSS('-webkit-text-security', 'none');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Answered 200')).toBeVisible();
  await expect(page.getByRole('tabpanel').locator('pre')).toContainText('"scores:read"');
  await looksRight(page);
  // What is typed is what is sent
  await choose(page, 'Call', 'Score one record now, with the reasons');
  await expect(page.getByText('Nothing sent yet')).toBeVisible();
  await page.getByLabel('Body').fill('{"record_id":');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('tabpanel').locator('pre')).toContainText('Send the body as JSON.');
  await page.getByLabel('Body').fill('{"record_id": "C-1002"}');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Answered 409')).toBeVisible();
  await expect(page.getByRole('tabpanel').locator('pre')).toContainText('Put a version live before asking for scores.');
  await looksRight(page);
});
