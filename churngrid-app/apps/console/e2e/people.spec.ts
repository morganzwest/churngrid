import { randomUUID } from 'node:crypto';
import { expect, looksRight, type Page, test } from './test.ts';

const PASSWORD = 'otter candle bridge 42';
const newEmail = () => `person-${randomUUID().slice(0, 8)}@harbour.example`;
const mailsTo = async (page: Page, to: string): Promise<{ subject: string; text: string }[]> =>
  (await page.request.get(`http://127.0.0.1:53012/?to=${encodeURIComponent(to)}`)).json();
const lastLink = async (page: Page, to: string) =>
  (await mailsTo(page, to)).at(-1)?.text.match(/https?:\S+#\S+/)?.[0] ?? '';
const signUp = async (page: Page, email: string) => {
  await page.goto('/sign-up');
  await page.getByLabel('Organisation').fill('Harbour IT Support');
  await page.getByLabel('Your name').fill('Marta Ellis');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check your email');
};
const signIn = async (page: Page, email: string, password = PASSWORD) => {
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.keyboard.press('Enter');
};
const confirmed = async (page: Page) => {
  const email = newEmail();
  await signUp(page, email);
  await page.goto(await lastLink(page, email));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account is ready');
  return email;
};
const alert = (page: Page) => page.locator('main').getByRole('alert');

test.use({ expected: [/status of (401|410|422|429)/] });

test('somebody new makes an organisation, confirms their email and signs in', async ({ page, context }) => {
  await page.goto('/');
  await expect(page).toHaveURL('/sign-in');
  await looksRight(page);
  await page.getByRole('link', { name: 'Create an organisation' }).click();
  await looksRight(page);
  const email = newEmail();
  await signUp(page, email);
  await looksRight(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.goto(await lastLink(page, email));
  // The secret leaves the address bar at once
  await expect.poll(() => page.url()).not.toContain('#');
  await looksRight(page);
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await signIn(page, email);
  await expect(page).toHaveURL('/second-step');
  const [cookie] = (await context.cookies()).filter((c) => c.name.startsWith('__Host-'));
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' });
  expect(await page.evaluate(() => document.cookie)).not.toContain('__Host-');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/second-step');
  await expect(page).toHaveURL('/sign-in');
});

test('each fault is beside its field, and the first has the focus', async ({ page }) => {
  await page.goto('/sign-up');
  await page.getByLabel('Organisation').fill('Harbour');
  await page.getByLabel('Work email').fill('fernhill');
  await page.getByLabel('Password').fill('a stolen password');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await expect(page.getByLabel('Your name')).toBeFocused();
  await expect(page.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a full email address.')).toBeVisible();
  await expect(page.getByText(/list of stolen passwords/)).toBeVisible();
  // What was typed is still there
  await expect(page.getByLabel('Work email')).toHaveValue('fernhill');
  await looksRight(page);
});

test('a wrong password and an unknown email look the same, and five lock', async ({ page }) => {
  const email = await confirmed(page);
  const seen: string[] = [];
  for (const who of [email, newEmail()]) {
    await signIn(page, who, 'wrong password 1');
    seen.push((await alert(page).textContent()) ?? '');
  }
  expect(seen[0]).toBe('The email or password is not right.');
  expect(seen[1]).toBe(seen[0]);
  await looksRight(page);
  for (let i = 0; i < 4; i++) {
    await signIn(page, email, 'wrong password 1');
    await expect(alert(page)).toBeVisible();
  }
  await expect(alert(page)).toContainText('Too many tries. Wait 15 minutes');
  expect((await mailsTo(page, email)).at(-1)?.subject).toBe('Your ChurnGrid account is locked for 15 minutes');
});

test('a forgotten password is replaced, once', async ({ page }) => {
  const email = await confirmed(page);
  await page.goto('/forgot');
  await looksRight(page);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByText(`If ${email} has an account`)).toBeVisible();
  const link = await lastLink(page, email);
  await page.goto(link);
  await looksRight(page);
  await page.getByLabel('New password').fill('short');
  await page.getByRole('button', { name: 'Change my password' }).click();
  await expect(page.getByText('Use at least 12 characters.', { exact: false })).toBeVisible();
  await page.getByLabel('New password').fill('a brand new password 9');
  await page.getByRole('button', { name: 'Change my password' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your password is changed');
  await signIn(page, email);
  await expect(alert(page)).toContainText('not right');
  await signIn(page, email, 'a brand new password 9');
  await expect(page).toHaveURL('/second-step');
  await page.goto(link);
  await page.getByLabel('New password').fill('another new password 9');
  await page.getByRole('button', { name: 'Change my password' }).click();
  await expect(alert(page)).toContainText('used or is too old');
});

test('a page that needs an emailed link says so without one', async ({ page }) => {
  for (const path of ['/reset', '/confirm']) {
    await page.goto(path);
    await expect(alert(page)).toContainText('only works from the link in our email');
    await looksRight(page);
  }
});

test('a page that does not exist says so', async ({ page }) => {
  test.info().annotations.push({ type: 'expects', description: '404' });
  const answer = await page.request.get('/nothing-here');
  expect(answer.status()).toBe(404);
  expect(await answer.text()).toContain('This page does not exist');
});
