import { alert, code, signedIn, signIn } from './people.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (401|403|422)/] });

/** A device with a fingerprint reader, made of software. `yes` is whether the person puts a finger on it. */
const withReader = async (page: Page) => {
  const browser = await page.context().newCDPSession(page);
  await browser.send('WebAuthn.enable');
  const { authenticatorId } = await browser.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return (yes: boolean) => browser.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: yes });
};
const addPasskey = async (page: Page, name: string) => {
  await page.getByLabel('Name for a new passkey').fill(name);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
};
/** As if more than ten minutes had passed. The API answers so for the next change only. */
const askOnce = async (page: Page, path: string) => {
  let asked = false;
  await page.route(`**/api${path}`, async (route) => {
    if (asked) return route.fallback();
    asked = true;
    await route.fulfill({
      status: 403,
      contentType: 'application/problem+json',
      body: JSON.stringify({ type: 'https://docs.churngrid.example/problems/confirm-it-is-you', detail: 'Confirm.' }),
    });
  });
};

test('somebody chooses which emails they get', async ({ page }) => {
  await signedIn(page);
  await page.getByRole('link', { name: 'Your account' }).click();
  const names = page.getByRole('switch', { name: 'New spellings of names wait for approval' });
  await expect(names).toBeChecked();
  await names.click();
  await expect(page.getByText('You will not get these emails')).toBeVisible();
  await looksRight(page);
  await page.reload();
  await expect(page.getByRole('switch', { name: 'ChurnGrid paused a webhook' })).toBeChecked();
  await expect(names).not.toBeChecked();
  // Refused, it goes back to what it was
  await page.route('**/api/organisations/*/emails', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 403, contentType: 'application/problem+json', body: '{"detail":"Not now."}' })
      : route.fallback(),
  );
  await names.click();
  await expect(page.getByText('Not now.')).toBeVisible();
  await expect(names).not.toBeChecked();
});

test('a passkey is added, signs in alone, and can be removed', async ({ page, context }) => {
  const finger = await withReader(page);
  await signedIn(page);
  await page.getByRole('link', { name: 'Your account' }).click();
  await expect(page.getByText('None yet.')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('Give it a name you will recognise.')).toBeVisible();
  await expect(page.getByLabel('Name for a new passkey')).toBeFocused();
  await addPasskey(page, 'Work laptop');

  await context.clearCookies();
  await page.goto('/sign-in');
  await finger(false);
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(alert(page)).toContainText('No passkey was used');
  await finger(true);
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(page).toHaveURL('/workspaces');

  await page.goto('/account');
  await expect(page.getByText(/used just now/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('None yet.')).toBeVisible();
  await context.clearCookies();
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(alert(page)).toContainText('not accepted');
});

test('a risky change asks for a code first, and carries on after it', async ({ page }) => {
  await withReader(page);
  const { key } = await signedIn(page);
  await page.goto('/account');
  const dialog = page.getByRole('dialog', { name: 'Confirm that it is you' });

  await askOnce(page, '/account/recovery-codes');
  await page.getByRole('button', { name: 'Make new codes' }).click();
  await expect(dialog.getByLabel('Digit 1')).toBeFocused();
  await looksRight(page);
  // Thinking better of it changes nothing
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.unroute('**/api/account/recovery-codes');
  await askOnce(page, '/account/recovery-codes');
  await page.getByRole('button', { name: 'Make new codes' }).click();
  await dialog.getByLabel('Digit 1').click();
  await page.keyboard.type('000000');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('That code is not right')).toBeVisible();
  await page.keyboard.type(code(key, 1));
  await page.keyboard.press('Enter');
  const codes = page.getByRole('dialog', { name: 'Save your recovery codes' });
  await expect(codes.getByRole('listitem')).toHaveCount(8);
  await looksRight(page);
  await codes.getByRole('button', { name: 'I have saved them' }).click();

  await addPasskey(page, 'Work laptop');
  await page.unroute('**/api/account/recovery-codes');
  await askOnce(page, '/account/recovery-codes');
  await page.getByRole('button', { name: 'Make new codes' }).click();
  await dialog.getByRole('button', { name: 'Use a passkey' }).click();
  await expect(codes.getByRole('listitem')).toHaveCount(8);
});

test('codes move to a new phone, and other places are signed out', async ({ page, browser }) => {
  const { email, key } = await signedIn(page);
  const other = await browser.newContext({ baseURL: 'http://localhost:23010' });
  const elsewhere = await other.newPage();
  await signIn(elsewhere, email);
  await elsewhere.getByLabel('Digit 1').click();
  await elsewhere.keyboard.type(code(key, 1));
  await elsewhere.getByLabel('Trust this device for 30 days').check();
  await elsewhere.getByRole('button', { name: 'Sign in' }).click();
  await expect(elsewhere).toHaveURL('/workspaces');

  await page.goto('/account');
  await expect(page.getByRole('button', { name: 'Stop trusting' })).toBeVisible();
  await expect(page.getByText('This one')).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Move to a new phone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set up your new phone' });
  const next = ((await dialog.locator('p.mono').textContent()) ?? '').replaceAll(' ', '');
  expect(next).not.toBe(key);
  await looksRight(page);
  await dialog.getByLabel('Digit 1').click();
  await page.keyboard.type(code(next));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  const codes = page.getByRole('dialog', { name: 'Save your recovery codes' });
  await expect(codes.getByRole('listitem')).toHaveCount(8);
  await codes.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('None. You can trust one as you give a code.')).toBeVisible();
  await elsewhere.reload();
  await expect(elsewhere).toHaveURL('/sign-in');
  await other.close();

  // The page has the token of its new session, so it can still make changes
  await page.getByRole('button', { name: 'Make new codes' }).click();
  await expect(codes.getByRole('listitem')).toHaveCount(8);
});

test('one place, or every other one, can be signed out', async ({ page, browser }) => {
  const { email, codes } = await signedIn(page);
  for (const recovery of codes.slice(0, 2)) {
    const other = await browser.newContext({ baseURL: 'http://localhost:23010' });
    const elsewhere = await other.newPage();
    await signIn(elsewhere, email);
    await elsewhere.getByRole('button', { name: 'Use a recovery code' }).click();
    await elsewhere.getByLabel('Recovery code').fill(recovery);
    await elsewhere.getByRole('button', { name: 'Sign in' }).click();
    await expect(elsewhere).toHaveURL('/workspaces');
    await other.close();
  }
  await page.goto('/account');
  await expect(page.getByText('6 of 8 left.')).toBeVisible();
  const table = page.getByRole('region', { name: 'Your sessions' });
  const ends = table.getByRole('button', { name: 'Sign out' });
  await expect(ends).toHaveCount(2);
  await ends.first().click();
  await expect(ends).toHaveCount(1);
  await page.getByRole('button', { name: 'Sign out everywhere else' }).click();
  await expect(ends).toHaveCount(0);
});
