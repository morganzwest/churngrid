import { clients } from '../../../packages/models/test/clients.ts';
import { COUNT, calls } from '../../../packages/scores/test/calls.ts';
import { workbook } from './files.ts';
import { choose, main, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, type Page, phone, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/], actionTimeout: 15_000 });
test.setTimeout(400_000);

const HEAD = ['Account ID', 'Company Name', 'Support Plan', 'Seats', 'Account Since', 'Monthly Fee', 'First Late On'];
/** The same made-up firms as elsewhere, asked something else, and named without a word of the other question. */
const accounts = () =>
  workbook('harbour-credit.xlsx', {
    Accounts: [
      [...HEAD, 'Account Manager'],
      ...clients({ count: COUNT }).map((row, n) => [
        ...row.slice(0, -1).map((v) => String(v ?? '').replace('Client', 'Harbour')),
        ['Priya Nair', 'Tom Reed', 'Ana Costa'][n % 3] ?? '',
      ]),
    ],
    Calls: [['Account Ref', 'Call Date', 'Minutes'], ...calls()],
  });

/** Everything somebody could read or hear on the page as it is, line by line. */
const said = async (page: Page) => {
  const quiet = await page.evaluate(() => {
    const names = ['aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title', 'alt'];
    return [...document.querySelectorAll('*')].flatMap((e) => names.map((name) => e.getAttribute(name) ?? ''));
  });
  return [await page.title(), ...(await page.locator('body').innerText()).split('\n'), ...quiet].filter(Boolean);
};
const OTHER = /\b(clients?|customers?|leavers?|churn)\b|\b(may|who|that|have|has) (leave|left|stay(ed)?)\b/i;
/** Fails on any word of the question about clients that leave, but for what is said on purpose. */
const ownWords = async (page: Page, where: string, meant = '') => {
  // What the people themselves have called their workspace is theirs, and an address is not read as words
  const lines = [...new Set(await said(page))].filter(
    (line) => OTHER.test(line.replace('UK clients', '').replace(/https?:\S+/, '')) && !meant.includes(line),
  );
  expect.soft(lines, where).toEqual([]);
};
/** The page, and behind each of its tabs. */
const everyTab = async (page: Page, where: string) => {
  await expect(title(page)).toBeVisible();
  await expect(main(page).getByText('One moment.')).toHaveCount(0, slow);
  await page.waitForLoadState('networkidle');
  const wrong = main(page).getByText('The request was not understood.');
  await ownWords(page, where);
  for (const tab of await main(page).getByRole('tab').all()) {
    const name = await tab.textContent();
    // The list of all questions names the others on purpose
    if (name === 'All questions') continue;
    await tab.click();
    // Some are in the address, so they open a moment later
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await page.waitForLoadState('networkidle');
    await expect(main(page).getByText('One moment.')).toHaveCount(0, slow);
    await ownWords(page, `${where}, ${name}`);
    // Somebody forgot to say which question
    await expect.soft(wrong, `${where}, ${name}`).toHaveCount(0);
  }
  await expect.soft(wrong, where).toHaveCount(0);
};

test('a second question goes from its words to its scores, and no page speaks of the first', async ({ page }) => {
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');

  await page.goto(`${base}/settings`);
  await expect(title(page)).toHaveText('Question and bands');
  await looksRight(page);
  await page.getByRole('tab', { name: 'All questions' }).click();
  await looksRight(page);
  await page.getByRole('button', { name: 'New question' }).click();
  await looksRight(page);
  await dialog(page)
    .getByRole('button', { name: /^Accounts that may pay late/ })
    .click();
  await expect(page.getByLabel('Name of this question')).toHaveValue('Accounts that may pay late');
  await expect(page).toHaveURL(/\/setup\?.*question=goal_/);
  // What it can begin from names the other questions
  const others = await main(page)
    .getByRole('button', { name: /^(Clients|Deals|Something)/ })
    .allInnerTexts();
  await ownWords(page, 'the first step of the setup', others.join('\n'));
  await page.goto(`${base}/settings`);
  await expect(page).toHaveURL(/\?question=goal_/);

  // What is typed stays while another tab is open, and nobody loses it by leaving without a word
  await page.getByLabel('One of them is called').fill('payer');
  await page.getByRole('tab', { name: 'Risk bands' }).click();
  await page.getByRole('tab', { name: 'Question', exact: true }).click();
  await expect(page.getByLabel('One of them is called')).toHaveValue('payer');
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('link', { name: 'Data map' }).click();
  await expect(dialog(page)).toContainText('Leave without saving?');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Stay' }).click();
  if (phone(page)) await page.getByRole('button', { name: 'Close the menu' }).first().click();
  await page.getByLabel('One of them is called').fill('account');

  // Refused where the words are, and saved with what is right
  await page.getByLabel('Several are called').fill('');
  await page.getByRole('button', { name: 'Save the question' }).click();
  await expect(page.getByLabel('Several are called')).toBeFocused();
  await looksRight(page);
  await page.getByLabel('Several are called').fill('accounts');
  await choose(page, 'Looks ahead', '60 days');
  await page.getByRole('button', { name: 'Save the question' }).click();
  await expect(page.getByText('Question saved')).toBeVisible();
  await expect(page.getByText(/Looks 60 days ahead instead of 30/)).toBeVisible();
  for (const empty of [
    'overview',
    'clients',
    'reports',
    'score',
    'map',
    'recipe',
    'health',
    'train',
    'versions',
    ...['versions/compare', 'history', 'runs', 'actions', 'impact', 'forecast', 'monitor'],
  ]) {
    await page.goto(`${base}/${empty}`);
    await everyTab(page, `${empty}, before there is anything`);
  }

  await page.goto(`${base}/sources`);
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(accounts());
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText(/^100% of 3,200 rows find their account/)).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  await page.goto(`${base}/train`);
  const train = main(page).getByRole('button', { name: 'Train', exact: true });
  await expect(train).toBeEnabled(slow);
  for (const box of await main(page).getByRole('checkbox').all()) await box.uncheck();
  await main(page)
    .getByRole('checkbox', { name: /logistic/i })
    .check();
  await train.click();
  // Of several questions, it says which
  await expect(page.getByText('Version 1 of “Accounts that may pay late” is ready to check')).toBeVisible({
    timeout: 120_000,
  });
  await page.goto(`${base}/versions/1`);
  await page.getByRole('button', { name: 'Put live' }).click();
  await ownWords(page, 'the window for going live');
  await dialog(page).getByLabel('Why').fill('A first look');
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(main(page).getByText('Live', { exact: true })).toBeVisible();

  await page.goto(`${base}/overview`);
  await expect(title(page)).toHaveText(/^(\d+|No) accounts? (is|are) at high risk$/, { timeout: 60_000 });
  const all = [
    ...[
      'overview',
      'clients',
      'reports',
      'score',
      'map',
      'recipe',
      'health',
      'train',
      'versions',
      'versions/1',
      ...['versions/compare', 'history', 'runs', 'actions', 'impact', 'forecast', 'monitor'],
    ],
    ...['settings', 'sources', 'connections', 'hubspot', 'developers', 'team', 'sign-on'],
  ];
  for (const each of all) {
    await page.goto(`${base}/${each}`);
    await everyTab(page, each);
  }
  await page.goto(`${base}/clients`);
  const first = main(page)
    .getByRole('link', { name: /^Harbour \d+ Ltd$/ })
    .first();
  await first.click();
  await expect(page.getByText('First score')).toBeVisible();
  await everyTab(page, 'one account');
  await page.goto(`${base}/sources`);
  await main(page)
    .getByRole('link', { name: /^harbour.credit/i })
    .click();
  await everyTab(page, 'one source');
  await page.goto(`${base}/recipe`);
  await main(page)
    .getByRole('button', { name: /^Show / })
    .last()
    .click();
  await expect(dialog(page).getByRole('heading').first()).toBeVisible();
  await expect(dialog(page).getByText('One moment.')).toHaveCount(0, slow);
  await ownWords(page, 'one step of the recipe');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await ownWords(page, 'the notifications');
  await page.keyboard.press('Escape');

  // The lines between the bands move every screen, and an older version of them can come back
  await page.goto(`${base}/settings`);
  await page.getByRole('tab', { name: 'Risk bands' }).click();
  await expect(page.getByText(/^With these lines, /)).toBeVisible();
  const high = page.getByRole('slider', { name: 'High risk from' });
  await high.focus();
  await page.keyboard.press('End');
  await expect(page.getByText(/^With these lines, 0 accounts would be at high risk/)).toBeVisible();
  await looksRight(page);
  await page.getByRole('button', { name: 'Save the bands' }).click();
  await expect(page.locator('.toast', { hasText: 'Bands saved' })).toBeVisible();
  await page.goto(`${base}/overview`);
  await expect(title(page)).toHaveText('No accounts are at high risk');

  // The first question is still there, with nothing of the second
  if (phone(page)) await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('button', { name: /^Accounts that may pay late/ }).click();
  await looksRight(page);
  await page.getByRole('menuitem', { name: 'Clients who may leave' }).click();
  await expect(page.locator('.toast', { hasText: 'Now showing “Clients who may leave”' })).toBeVisible();
  await expect(page.getByText('Finish setting up')).toBeVisible();
  await expect(main(page)).not.toContainText(/accounts?\b/i);
  await page.goto(`${base}/versions?question=goal_nobody`);
  await expect(title(page)).toHaveText('Question not found');
  await looksRight(page);
});
