import { randomUUID } from 'node:crypto';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { expect, type Page } from './test.ts';

const PASSWORD = 'otter candle bridge 42';
export const newEmail = () => `person-${randomUUID().slice(0, 8)}@harbour.example`;
export const mailsTo = async (page: Page, to: string): Promise<{ subject: string; text: string }[]> =>
  (await page.request.get(`http://127.0.0.1:23012/?to=${encodeURIComponent(to)}`)).json();
/** The link to one page. Waits for it, because another test may be collecting the emails at this moment. */
export const linkTo = async (page: Page, where: 'confirm' | 'reset' | 'invite', to: string) => {
  const find = async () =>
    (await mailsTo(page, to))
      .map((m) => m.text.match(/https?:\S+#\S+/)?.[0])
      .findLast((l) => l?.includes(`/${where}#`));
  await expect.poll(find).toBeTruthy();
  return (await find()) ?? '';
};
export const signUp = async (page: Page, email: string, organisation = 'Harbour IT Support') => {
  await page.goto('/sign-up');
  await page.getByLabel('Organisation').fill(organisation);
  await page.getByLabel('Your name').fill('Marta Ellis');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check your email');
};
export const signIn = async (page: Page, email: string, password = PASSWORD) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.keyboard.press('Enter');
};
export const confirmed = async (page: Page) => {
  const email = newEmail();
  await signUp(page, email);
  await page.goto(await linkTo(page, 'confirm', email));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account is ready');
  return email;
};
export const SECOND = 'Enter your six-digit code';
/** Reads the key beside the QR code, as somebody who cannot scan would. `steps` moves on to a later code. */
export const readKey = async (page: Page) => ((await page.locator('p.mono').textContent()) ?? '').replaceAll(' ', '');
export const code = (key: string, steps = 0) => codeAt(key, stepAt(new Date()) + steps);
export const setUp = async (page: Page) => {
  const key = await readKey(page);
  await page.getByLabel('Digit 1').click();
  const used = code(key);
  await page.keyboard.type(used);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Save your recovery codes');
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allTextContents();
  return { key, codes, used };
};
export const alert = (page: Page) => page.locator('main').getByRole('alert');
/** Somebody new, signed in with both steps and looking at their workspaces. */
export const signedIn = async (page: Page) => {
  const email = await confirmed(page);
  await signIn(page, email);
  await expect(page).toHaveURL('/second-step');
  const { key, codes } = await setUp(page);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page).toHaveURL('/workspaces');
  return { email, key, codes };
};
/** The same, in a new workspace, at the first step of its setup. */
export const inWorkspace = async (page: Page) => {
  const who = await signedIn(page);
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await dialog.getByLabel('Name').fill('UK clients');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What do you want to know?');
  return who;
};
