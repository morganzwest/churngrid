import { type CameBackItem, type InstallationPage, PARTS, type Part } from '@churngrid/contract';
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
const open = async (
  page: Page,
  answer: () => InstallationPage,
  as: { role?: string; runs?: boolean; back?: boolean } = {},
) => {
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

test('an Owner sees who came back with a restore, and keeps them out with one press', async ({ page }) => {
  const item = { open: false, erase: null, workspace: null };
  let found: CameBackItem[] = [
    { ...item, kind: 'member', id: 'usr_1', what: 'removed', name: 'Robin Hale', more: 'robin@harbour.example' },
    { ...item, kind: 'key', id: 'key_1', what: 'revoked', name: 'Billing', more: 'cg_1234…', workspace: 'UK clients' },
    {
      ...{
        ...item,
        kind: 'erasure',
        id: 'prq_1',
        what: 'no-question',
        name: 'ERA-002',
        more: null,
        workspace: 'UK clients',
      },
      erase: { record: 'C-1035', same: [], table: 'Clients', column: 'Client ID' },
    },
  ];
  const sent: unknown[] = [];
  await page.route('**/came-back', (route) => route.fulfill({ json: { found } }));
  await page.route('**/came-back/*', (route) => {
    sent.push(route.request().postDataJSON());
    found = route.request().url().endsWith('/apply') ? found.filter((i) => i.kind === 'erasure') : [];
    return route.fulfill({ json: { left: 0, saved: true } });
  });
  // Also where somebody else runs the installation
  await open(page, () => well, { runs: false, back: true });
  await expect(page.getByText('Robin Hale', { exact: true })).toBeVisible();
  await expect(
    page.getByText('has to be erased again by hand: C-1035 in the column Client ID of Clients'),
  ).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Keep all of them out' }).click();
  await expect(page.getByText('Robin Hale')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Keep all of them out' })).toHaveCount(0);
  await page.getByRole('button', { name: 'It is done (ERA-002)' }).click();
  await expect(page.getByText('ERA-002')).toHaveCount(0);
  expect(sent).toEqual([{}, { kind: 'erasure', id: 'prq_1', back: false }]);
});

test('until a restore was compared an Owner sees what it waits for, and then the workspace opens', async ({ page }) => {
  const problem = 'Some of the list is not there. “After a restore” in docs/RUNNING.md says what to do.';
  const parts = well.parts.map((p) => (p.name === 'worker' ? { ...p, state: 'fails' as const, problem } : p));
  let held = true;
  await inWorkspace(page);
  // As the API answers then: no workspace is named, and only the Installation can be read
  await page.route('**/api/organisations', async (route) => {
    const real = await route.fetch();
    const { organisations } = await real.json();
    const now = (o: object) => (held ? { ...o, held, runs: true, workspaces: [] } : o);
    await route.fulfill({ response: real, json: { organisations: organisations.map(now) } });
  });
  await page.route('**/api/organisations/*/installation', (route) => route.fulfill({ json: { ...well, parts } }));
  const inside = page.url();
  for (const address of ['/workspaces', inside]) {
    await page.goto(address);
    await expect(page.getByText('ChurnGrid went back to an earlier backup.')).toBeVisible();
    await expect(page.getByText(problem)).toBeVisible();
    await expect(page.getByText('Workspace not found')).toHaveCount(0);
    await expect(page.getByText('No workspaces yet')).toHaveCount(0);
    await looksRight(page);
  }
  held = false;
  // It looks again by itself
  await expect(page.getByText('ChurnGrid went back to an earlier backup.')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Not open yet');
});
