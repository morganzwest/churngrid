import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { workbook } from './files.ts';
import { choose, main, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';
import { instead } from './watching.ts';

test.use({ expected: [/status of (404|409|422)/] });
test.use({ actionTimeout: 15_000 });
test.setTimeout(300_000);
const trained = { timeout: 120_000 };

test('data is checked, a version is trained, told about on another page and looked at', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.goto(`${base}/versions`);
  await expect(page.getByText('No versions yet')).toBeVisible();
  await looksRight(page);
  await page.getByRole('link', { name: 'Go to training' }).click();
  await expect(page.getByText('Map your data first')).toBeVisible();
  await looksRight(page);

  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  const rows = clients().map((row) => row.map((v) => (v ?? '') as string | number));
  await dialog(page)
    .locator('input[type=file]')
    .setInputFiles(workbook('harbour-training.xlsx', { Clients: [HEAD, ...rows] }));
  await dialog(page).getByRole('button', { name: 'Add 1 table' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText('260 different clients.')).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  // Something gives the answer away, and has to go first
  await page.goto(`${base}/train`);
  const train = main(page).getByRole('button', { name: 'Train', exact: true });
  await expect(page.getByText('“Handover pack” gives the answer away', { exact: true })).toBeVisible(slow);
  await expect(train).toBeDisabled();
  await looksRight(page);
  await page.getByRole('button', { name: 'Leave it out' }).click();
  await expect(page.getByText('Nothing gives the answer away')).toBeVisible(slow);
  await expect(page.getByText('Uses data map v2 and recipe v2.')).toBeVisible();
  await expect(train).toBeEnabled(slow);
  await looksRight(page);

  // Without a method there is nothing to do
  for (const box of await main(page).getByRole('checkbox').all()) await box.uncheck();
  await train.click();
  await expect(page.getByText('Choose at least one method.')).toBeVisible();
  for (const box of await main(page).getByRole('checkbox').all()) await box.check();
  await page.getByLabel('What is new in this version').fill('First try');
  await train.click();
  await expect(page.getByRole('progressbar', { name: 'Training' })).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(main(page).getByText('Training cancelled. Nothing was saved.')).toBeVisible(slow);

  await page.getByLabel('What is new in this version').fill('Without the handover pack');
  await train.click();
  await expect(page.getByRole('progressbar', { name: 'Training' })).toBeVisible();
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Versions', exact: true }).click();
  await expect(title(page)).toHaveText('Versions');
  await expect(page.getByText('Version 1 is ready to check')).toBeVisible(trained);

  await page.goto(`${base}/versions`);
  await expect(page.getByText('Without the handover pack')).toBeVisible();
  await looksRight(page);
  await page.getByRole('link', { name: 'Version 1', exact: true }).click();
  await expect(title(page)).toHaveText('Version 1');
  await expect(page.getByText('Of its riskiest tenth')).toBeVisible();
  // One bare fact decides who leaves in these clients, so a rule finds as many, and the page says so first
  await expect(page.getByText('A simple rule does as well.')).toBeVisible();
  await expect(page.getByRole('img', { name: /^How many of the clients that left are found/ })).toBeVisible();
  await looksRight(page);
  await expect(page.getByText(/No group stands out|Too few to tell/).first()).toBeVisible();
  await page.getByText(/^Show all \d+ groups$/).click();
  await expect(page.getByRole('region', { name: 'How it did for each group' })).toBeVisible();
  await looksRight(page);
  const contacts = page.getByRole('slider', { name: 'Contacts' });
  const before = await contacts.getAttribute('aria-valuetext');
  await contacts.press('ArrowRight');
  expect(await contacts.getAttribute('aria-valuetext')).not.toBe(before);
  for (const [tab, words] of [
    ['What drives it', 'Support plan'],
    ['Where it came from', 'Data map'],
    ['Technical detail', 'Area under the ROC curve'],
  ] as const) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tabpanel').getByText(words).first()).toBeVisible();
    await looksRight(page);
  }
  await groupsStandOut(page);
  await untestedIsConfirmed(page);
  // Going live needs a reason, and says what it replaces
  await page.getByRole('button', { name: 'Put live' }).click();
  await expect(dialog(page).getByText('Nothing. No version is live yet')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(dialog(page).getByText('Write a short reason, at least a few words.')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByLabel('Why').fill('Better than nothing until there is more data');
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(main(page).getByText('Live', { exact: true })).toBeVisible();
  await page.goto(`${base}/versions`);
  await expect(page.getByText('Better than nothing until there is more data')).toBeVisible();
  await expect(page.getByText('Live now')).toBeVisible();
  await page.getByRole('switch', { name: 'A second person has to approve each version' }).click();
  await expect(page.getByRole('switch', { name: 'A second person has to approve each version' })).toBeChecked();
  await looksRight(page);
  // From today's scores back to the copies, and each step opens what was used
  await page.goto(`${base}/history`);
  const behind = main(page).getByRole('region', { name: 'Behind the newest scores' });
  await expect(behind.getByText('Without the handover pack')).toBeVisible(trained);
  await looksRight(page);
  await behind
    .getByRole('button', { name: /of Clients$/ })
    .first()
    .click();
  await expect(dialog(page).getByText('v1', { exact: true })).toBeVisible();
  await looksRight(page);
  await page.keyboard.press('Escape');
  await expect(main(page).getByRole('link', { name: /^Risk bands v\d/ })).toBeVisible();
  await choose(page, 'Show', 'Recipe');
  await expect(page).toHaveURL(/show=recipe/);
  await expect(main(page).getByText('In use')).toHaveCount(1);
  await behind.getByRole('link', { name: /Recipe/ }).click();
  await expect(dialog(page).getByText('This is the version in use.')).toBeVisible();
  await looksRight(page);

  // Two versions side by side, and what would change today
  await page.goto(`${base}/versions/compare`);
  await expect(page.getByText('Two versions are needed')).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/train`);
  await page.getByLabel('What is new in this version').fill('The same again');
  await expect(train).toBeEnabled(slow);
  await train.click();
  await expect(page.getByText('Version 2 is ready to check')).toBeVisible(trained);
  await page.goto(`${base}/versions`);
  await main(page).getByRole('link', { name: 'Compare', exact: true }).click();
  await expect(page.getByText('What would change with version 2 in place of version 1.')).toBeVisible();
  await expect(main(page).getByText(/^Nothing. Both learned with the same question/)).toBeVisible();
  await expect(main(page).getByRole('button', { name: 'Put version 2 live' })).toBeEnabled();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Swap the two' }).click();
  await expect(page.getByText('What would change with version 1 in place of version 2.')).toBeVisible();
  await main(page).getByRole('button', { name: 'Swap the two' }).click();
  await main(page).getByRole('button', { name: 'Score with both' }).click();
  await expect(main(page).getByText(/would move to another risk band/)).toBeVisible(trained);
  await looksRight(page);
  await page.goto(`${base}/versions/9`);
  await expect(page.getByText('There is no such version here.')).toBeVisible();
});

/** The same page as if nobody could test this version. Going live asks to confirm it, beside the reason (FR-183). */
async function untestedIsConfirmed(page: Page): Promise<void> {
  await instead(page, '/versions/one', (said: object) => ({ ...said, quality: 'too_few' }));
  const sent: { untested: boolean }[] = [];
  const errors = [{ field: 'untested', message: 'Tick this to confirm it.' }];
  await page.route('**/versions/live', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 422, json: { status: 422, detail: 'Some of this needs changing.', errors } });
  });
  await page.reload();
  await expect(page.getByText('Too few to judge.')).toBeVisible();
  await page.getByRole('button', { name: 'Put live' }).click();
  await expect(dialog(page).getByText(/^Version 1 is untested: too few clients that left/)).toBeVisible();
  const box = dialog(page).getByRole('checkbox', { name: /^I know that nobody could test this version/ });
  await dialog(page).getByLabel('Why').fill('A first look until more of them have left');
  const button = dialog(page).getByRole('button', { name: 'Put live' });
  await button.click();
  await expect(dialog(page).getByText('Tick this to confirm it.')).toBeVisible();
  await expect(box).toBeFocused();
  await looksRight(page);
  await box.check();
  await button.click();
  await expect.poll(() => sent.map((s) => s.untested)).toEqual([false, true]);
  await page.unrouteAll();
  await page.reload();
}

/** The same page as if the engine had found groups. No clients this few would have one for certain. */
async function groupsStandOut(page: Page): Promise<void> {
  const group = { fact: 'column:sector', label: 'Sector', unit: 'none', low: null, high: null, enough: true };
  const counts = {
    rows: 300,
    records: 60,
    yes: 97,
    yes_records: 31,
    expected: 41,
    found: 12,
    ranking: 0.71,
    others: 0.7,
  };
  const none = { findings: [], place: null };
  const law = { ...group, ...counts, value: 'Law', findings: ['more_left'], place: 1 };
  const care = { ...group, ...counts, value: 'Care', yes: 12, ranking: 0.52, others: 0.68 };
  const others = [
    {
      ...group,
      ...counts,
      ...none,
      value: 'Retail',
      yes: 4,
      yes_records: 2,
      ranking: null,
      others: null,
      enough: false,
    },
    { ...group, ...counts, ...none, label: 'Monthly fee', unit: 'money', value: null, low: 1200 },
    { ...group, ...counts, ...none, value: 'not known' },
    { ...group, ...counts, ...none, value: null },
  ];
  let groups: unknown[] | undefined = [{ ...care, ...none }, law, ...others];
  await page.route('**/versions/one?*', async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    body.result.by_group = groups;
    await route.fulfill({ response: answer, json: body });
  });
  await page.reload();
  await expect(page.getByText('Not for 1 group. Take care with the scores there.')).toBeVisible();
  await expect(
    page.getByText('a chance of 14% on average, and 32% really left. The score may be too low'),
  ).toBeVisible();
  await expect(page.getByText('Based on 60 clients in the test, and 31 of them left.')).toBeVisible();
  await page.getByText('Show all 6 groups').click();
  for (const name of ['Sector: Retail', 'Monthly fee: £1,200 or more'])
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  // One whose sector is called that, and those whose sector is blank
  await expect(page.getByText('Sector: not known', { exact: true })).toHaveCount(2);
  await looksRight(page);

  // Two things about one group, and more groups than are shown first
  groups = [
    ...others.map((each, i) => (i === 1 ? { ...each, findings: ['fewer_left'], place: 3 } : each)),
    law,
    { ...care, findings: ['harder_to_tell', 'fewer_left'], place: 2 },
  ];
  await page.reload();
  await expect(
    page.getByText('it puts the right one first 52 times in 100. In the other groups it is 68.'),
  ).toBeVisible();
  await expect(page.getByText('and 4.0% really left. The score may be too high')).toBeVisible();
  await expect(page.getByText('1 more stands out. All 3 come first under “Show all 6 groups”.')).toBeVisible();
  await looksRight(page);

  // A version from before this was looked at
  groups = undefined;
  await page.reload();
  await expect(page.getByText('This version was made before ChurnGrid looked at that.')).toBeVisible();
  await page.unroute('**/versions/one?*');
  await page.reload();
  await expect(page.getByText('This version was made before')).toHaveCount(0);
}
