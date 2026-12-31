import { type InstallationPage, PARTS, type Part } from '@churngrid/contract';
import { inWorkspace } from './people.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const well: InstallationPage = {
  at: at(0),
  parts: (Object.keys(PARTS) as Part['name'][]).map((name) => ({ name, state: 'works', problem: null })),
  mail: true,
  release: 'v1.4.0',
  since: at(19 * DAY),
  backups: {
    last: at(1),
    from: at(34 * DAY),
    drill: { at: at(12 * DAY), ok: true, faults: [] },
    free: { backups: 412e9, machine: 96e9 },
    problem: null,
  },
};
/**
 * The organisation that was made first runs the installation, and here many are made at once. So the browser is told that
 * it is this one, and how the parts are doing. The API's own answer is in `apps/api/test/api.test.ts`.
 */
const open = async (page: Page, answer: () => InstallationPage, as: { role?: string; runs?: boolean } = {}) => {
  await inWorkspace(page);
  await page.route('**/api/organisations', async (route) => {
    const real = await route.fetch();
    const { organisations } = await real.json();
    await route.fulfill({
      response: real,
      json: { organisations: organisations.map((o: object) => ({ ...o, runs: true, ...as })) },
    });
  });
  await page.route('**/installation', (route) =>
    route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ json: answer() }),
  );
  await page.goto(page.url().replace(/\/setup.*/, '/installation'));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Installation');
};

test('an Owner sees that everything works, and how old the last backup is', async ({ page }) => {
  await open(page, () => well);
  await expect(page.getByText('Every part works.')).toBeVisible();
  await expect(page.getByText('v1.4.0')).toBeVisible();
  await expect(page.getByText('12 days ago')).toBeVisible();
  await expect(page.getByText('Set up', { exact: true })).toBeVisible();
  await looksRight(page);
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await expect(page.getByRole('link', { name: 'Installation' })).toBeVisible();
});

test('a first backup that is still being made worries nobody', async ({ page }) => {
  const parts = well.parts.map((p) => (p.name === 'backup' ? { ...p, state: 'starts' as const } : p));
  await open(page, () => ({ ...well, parts, backups: null }));
  await expect(page.getByText('Every part works or is starting.')).toBeVisible();
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
});

test('a part that does not work comes with what to do, until it works again', async ({ page }) => {
  const problem = 'It has not said anything for 14 minutes.';
  const parts = well.parts.map((p) => (p.name === 'worker' ? { ...p, state: 'fails' as const, problem } : p));
  let now: InstallationPage = { ...well, parts, mail: false, release: null, since: null, backups: null };
  await open(page, () => now);
  await expect(page.locator('main').getByRole('alert')).toContainText('Worker: does not work.');
  await expect(page.getByText(problem)).toBeVisible();
  await expect(page.getByText('./churngrid restart worker')).toBeVisible();
  await expect(page.getByText('Not set up')).toBeVisible();
  await looksRight(page);
  now = well;
  await page.getByRole('button', { name: 'Look again' }).click();
  await expect(page.getByText('Every part works.')).toBeVisible();
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
});

test('nobody else sees how the installation is doing', async ({ page }) => {
  await open(page, () => well, { role: 'admin' });
  await expect(page.getByText('Owners can do this.')).toBeVisible();
  await looksRight(page);
});

test('a customer of the installation is told whose it is', async ({ page }) => {
  await open(page, () => well, { runs: false });
  await expect(page.getByText('This belongs to whoever runs ChurnGrid')).toBeVisible();
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await expect(page.getByRole('link', { name: 'Installation' })).toHaveCount(0);
});
