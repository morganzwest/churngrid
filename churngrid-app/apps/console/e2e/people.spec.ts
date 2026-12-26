import { randomUUID } from 'node:crypto';
import { codeAt, stepAt } from '@churngrid/auth/totp';
import { expect, looksRight, type Page, test } from './test.ts';

const PASSWORD = 'otter candle bridge 42';
const newEmail = () => `person-${randomUUID().slice(0, 8)}@harbour.example`;
const mailsTo = async (page: Page, to: string): Promise<{ subject: string; text: string }[]> =>
  (await page.request.get(`http://127.0.0.1:53012/?to=${encodeURIComponent(to)}`)).json();
/** The link to one page. Waits for it, because another test may be collecting the emails at this moment. */
const linkTo = async (page: Page, where: 'confirm' | 'reset', to: string) => {
  const find = async () =>
    (await mailsTo(page, to))
      .map((m) => m.text.match(/https?:\S+#\S+/)?.[0])
      .findLast((l) => l?.includes(`/${where}#`));
  await expect.poll(find).toBeTruthy();
  return (await find()) ?? '';
};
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
  await page.goto(await linkTo(page, 'confirm', email));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account is ready');
  return email;
};
const SECOND = 'Enter your six-digit code';
/** Reads the key beside the QR code, as somebody who cannot scan would. `steps` moves on to a later code. */
const readKey = async (page: Page) => ((await page.locator('p.mono').textContent()) ?? '').replaceAll(' ', '');
const code = (key: string, steps = 0) => codeAt(key, stepAt(new Date()) + steps);
const setUp = async (page: Page) => {
  const key = await readKey(page);
  await page.getByLabel('Digit 1').click();
  await page.keyboard.type(code(key));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Save your recovery codes');
  const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allTextContents();
  return { key, codes };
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
  await page.goto(await linkTo(page, 'confirm', email));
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
  // Nothing else opens before the second step is set up
  await page.goto('/workspaces');
  await expect(page).toHaveURL('/second-step');
  await expect(page.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  await looksRight(page);
  const key = await readKey(page);
  await page.reload();
  await expect.poll(() => readKey(page)).toBe(key);
  await setUp(page);
  await looksRight(page);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page).toHaveURL('/workspaces');
  await expect(page.getByRole('heading', { name: 'Harbour IT Support' })).toBeVisible();
  await looksRight(page);
  await page.goto('/second-step');
  await expect(page).toHaveURL('/workspaces');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  for (const path of ['/second-step', '/workspaces']) {
    await page.goto(path);
    await expect(page).toHaveURL('/sign-in');
  }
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
  await expect
    .poll(async () => (await mailsTo(page, email)).at(-1)?.subject)
    .toBe('Your ChurnGrid account is locked for 15 minutes');
});

test('a code, a recovery code and a trusted device each sign in', async ({ page, context }) => {
  const email = await confirmed(page);
  await signIn(page, email);
  await expect(page).toHaveURL('/second-step');
  const { key, codes } = await setUp(page);
  await context.clearCookies();

  await signIn(page, email);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(SECOND);
  await looksRight(page);
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter all six digits.')).toBeVisible();
  // The one that set the app up cannot be used again, and the boxes are emptied for the next
  await page.keyboard.type(code(key));
  await page.keyboard.press('Enter');
  await expect(page.getByText('or it was used already')).toBeVisible();
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  await expect(page.getByLabel('Digit 6')).toHaveValue('');
  await looksRight(page);

  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await looksRight(page);
  await page.getByLabel('Recovery code').fill(codes[0] ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/workspaces');
  await context.clearCookies();

  await signIn(page, email);
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  // A clock a little ahead is allowed, so this one is new without a wait
  await page.keyboard.type(code(key, 1));
  await page.getByLabel('Trust this device for 30 days').check();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/workspaces');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await signIn(page, email);
  await expect(page).toHaveURL('/workspaces');
});

test('a forgotten password is replaced, once', async ({ page }) => {
  const email = await confirmed(page);
  await page.goto('/forgot');
  await looksRight(page);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByText(`If ${email} has an account`)).toBeVisible();
  const link = await linkTo(page, 'reset', email);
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
