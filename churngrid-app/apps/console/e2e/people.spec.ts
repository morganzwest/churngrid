import {
  alert,
  code,
  confirmed,
  linkTo,
  mailsTo,
  newEmail,
  readKey,
  SECOND,
  setUp,
  signedIn,
  signIn,
  signUp,
} from './people.ts';
import { expect, looksRight, test } from './test.ts';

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

test('a link opens its page once somebody has signed in, and only that once', async ({ page }) => {
  const { email, key } = await signedIn(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/account#emails');
  await expect(page).toHaveURL('/sign-in');
  await signIn(page, email);
  await page.getByLabel('Digit 1').click();
  await page.keyboard.type(code(key, 1));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/account#emails');
  await expect(page.getByRole('heading', { name: 'Emails' })).toBeInViewport();
  await page.goto('/workspaces');
  await expect(page.getByRole('heading', { name: 'Harbour IT Support' })).toBeVisible();
  // Where one person was is not for the next one in the same tab
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/account#emails');
  await expect(page).toHaveURL('/sign-in');
  await signedIn(page);
  await expect(page.getByRole('heading', { name: 'Harbour IT Support' })).toBeVisible();
  await expect(page).toHaveURL('/workspaces');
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
  const { key, codes, used } = await setUp(page);
  await context.clearCookies();

  await signIn(page, email);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(SECOND);
  await looksRight(page);
  await expect(page.getByLabel('Digit 1')).toBeFocused();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter all six digits.')).toBeVisible();
  // The one that set the app up cannot be used again, and the boxes are emptied for the next
  await page.keyboard.type(used);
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
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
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
