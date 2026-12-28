import { randomUUID } from 'node:crypto';
import { addDomain, goTo, started } from './settings.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of 403/] });

const SCHEMAS = 'urn:ietf:params:scim:schemas:core:2.0';
/** Plays a company's directory, which knows only the address and the token that the page gave. */
const directoryOf = (page: Page, token: string) => async (method: string, path: string, data: object) => {
  const answer = await page.request.fetch(`/scim/v2${path}`, {
    method,
    data,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
  return answer.json();
};
const pick = async (page: Page, group: string, role: string) => {
  await page.getByRole('combobox', { name: `Role that ${group} gives` }).click();
  await page.getByRole('option', { name: role, exact: true }).click();
};

test('a directory is connected, adds people, and gives them roles', async ({ page }) => {
  await started(page);
  await goTo(page, 'Sign-on and SCIM');
  const make = page.getByRole('button', { name: 'Make a token' });
  await expect(make).toBeDisabled();
  const domain = `firm-${randomUUID().slice(0, 8)}.example`;
  await addDomain(page, domain);
  await page.getByRole('button', { name: `Check the DNS for ${domain}` }).click();
  await expect(page.getByText('Proved', { exact: true })).toBeVisible();
  await expect(page.getByText('They appear here once your directory has sent them.')).toBeVisible();
  await make.click();
  const shown = page.getByRole('dialog', { name: 'Your directory token' });
  const token = (await shown.locator('code').textContent()) ?? '';
  expect(token).toMatch(/^scim_[\w-]{43}$/);
  await looksRight(page);
  await shown.getByRole('button', { name: 'I have copied it' }).click();
  await expect(page.getByText(token)).toBeHidden();
  await expect(page.getByRole('region', { name: 'Directory tokens' }).getByText('Never')).toBeVisible();

  const directory = directoryOf(page, token);
  const add = (userName: string, displayName: string) =>
    directory('POST', '/Users', { schemas: [`${SCHEMAS}:User`], userName, displayName });
  const [ines, tom] = [await add(`ines@${domain}`, 'Ines Porter'), await add(`tom@${domain}`, 'Tom Ashdown')];
  const names = ['Data team', 'IT administrators', ...Array.from({ length: 10 }, (_, i) => `Office ${i + 1}`)];
  for (const displayName of names) {
    const members = displayName === 'Data team' ? [{ value: ines.id }, { value: tom.id }] : [];
    await directory('POST', '/Groups', { schemas: [`${SCHEMAS}:Group`], displayName, members });
  }
  await page.reload();
  await expect(page.getByText('The first 10 of 12. Search to find the others.')).toBeVisible();
  await page.getByLabel('Find a group').fill('nobody');
  await expect(page.getByText('No group has this in its name.')).toBeVisible();
  await page.getByLabel('Find a group').fill('t');
  await pick(page, 'IT administrators', 'Admin');
  await expect(
    page.getByText('Whoever runs your directory or has a token can then make anyone in your proved domains an Admin.'),
  ).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await pick(page, 'Data team', 'Analyst');
  const sure = page.getByRole('dialog', { name: 'Give Data team the role Analyst?' });
  await expect(sure.getByText('The 2 people in it get this role at once')).toBeVisible();
  await sure.getByRole('button', { name: 'Give the role' }).click();
  await expect(page.getByText('Data team now gives the role Analyst')).toBeVisible();
  await page.getByRole('heading', { name: 'Which group gives which role' }).scrollIntoViewIfNeeded();
  await looksRight(page);

  await directory('PATCH', `/Users/${tom.id}`, {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
    Operations: [{ op: 'replace', path: 'active', value: false }],
  });
  await goTo(page, 'Team');
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(row('Ines Porter').getByText('Set by your directory')).toBeVisible();
  await expect(row('Ines Porter').getByRole('combobox')).toHaveText('Analyst');
  await expect(row('Tom Ashdown').getByText('Suspended')).toBeVisible();
  await looksRight(page);
  await goTo(page, 'Audit trail');
  await page.getByRole('tab', { name: 'Organisation and sign-ins' }).click();
  await expect(page.getByText('Suspended someone', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Directory', { exact: true }).first()).toBeVisible();
  await looksRight(page);

  await goTo(page, 'Sign-on and SCIM');
  await page.getByRole('button', { name: /^Remove the token scim_/ }).click();
  await looksRight(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Token removed')).toBeVisible();
  const after = await page.request.get('/scim/v2/Users', { headers: { authorization: `Bearer ${token}` } });
  expect(after.status()).toBe(401);
});
