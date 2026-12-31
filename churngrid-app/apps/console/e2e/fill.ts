/**
 * Fills a ChurnGrid that `pnpm try` started, by using it as people would: accounts, files, two versions, scores of two
 * dates, actions, a report, a key, a webhook and HubSpot. `pnpm try full` does both. The file it is given remembers what
 * is done, so that it can carry on where it stopped. Everybody and everything is made up.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import { choose, main, save } from './firm.ts';
import { setUp } from './people.ts';
import { dialog, title } from './sources.ts';
import { expect, type Page } from './test.ts';

const HERE = 'http://localhost:53000';
const MAILS = 'http://localhost:53002';
const PASSWORD = 'otter candle bridge 42';
const [MARTA, TOM, LENA] = ['marta@harbour.example', 'tom@harbour.example', 'lena@harbour.example'];
const FILES = resolve(import.meta.dirname, '../../../sample-data');
const [FIRST, NEWER] = ['1 First export, 27 November 2026', '2 Newer export, 24 December 2026'];
const TABLES = [
  ['clients.csv', 'Clients'],
  ['contracts.xlsx', 'Contracts'],
  ['invoices.csv', 'Invoices'],
  ['support-tickets.csv', 'Support tickets'],
  ['satisfaction-survey.tsv', 'Satisfaction survey'],
] as const;
const slow = { timeout: 120_000 };
const trained = { timeout: 400_000 };

const [, , memory = 'test-results/filled.json'] = process.argv;
mkdirSync(dirname(memory), { recursive: true });
interface Remembered {
  done: string[];
  base: string;
  // What a browser would keep
  kept?: Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>;
}
const say = (text: string) => process.stdout.write(`${text}\n`);
const state: Remembered = existsSync(memory) ? JSON.parse(readFileSync(memory, 'utf8')) : { done: [], base: '' };

const browser = await chromium.launch();
const look = { baseURL: HERE, locale: 'en-GB', timezoneId: 'Europe/London', viewport: { width: 1440, height: 1000 } };
const context = await browser.newContext({ ...look, ...(state.kept ? { storageState: state.kept } : {}) });
context.setDefaultTimeout(20_000);
const page = await context.newPage();
page.on('pageerror', (e) => say(`    The page said: ${e}`));

const step = async (name: string, work: () => Promise<void>) => {
  if (state.done.includes(name)) return;
  const began = Date.now();
  try {
    await work();
  } catch (error) {
    await page.screenshot({ path: `${memory}.png` });
    say(`  ${name}: stopped at ${page.url()}`);
    throw error;
  }
  state.done.push(name);
  state.kept = await context.storageState();
  writeFileSync(memory, JSON.stringify(state));
  say(`  ${name}, ${Math.round((Date.now() - began) / 1000)} s`);
};

const linkFor = async (to: string, where: string) => {
  let link = '';
  await expect
    .poll(async () => {
      const mails: { text: string }[] = await (
        await page.request.get(`${MAILS}/?to=${encodeURIComponent(to)}`, { headers: { accept: 'application/json' } })
      ).json();
      link =
        mails.map((m) => m.text.match(/https?:\S+#\S+/)?.[0] ?? '').findLast((l) => l.includes(`/${where}#`)) ?? '';
      return link;
    }, slow)
    .toBeTruthy();
  return link;
};
const signIn = async (on: Page, email: string) => {
  await on.goto('/sign-in');
  await on.getByLabel('Email').fill(email);
  await on.getByLabel('Password').fill(PASSWORD);
  await on.keyboard.press('Enter');
  await expect(on).toHaveURL('/second-step');
};
const upload = async (file: string, name: string) => {
  await page.goto(`${state.base}/sources`);
  await expect(title(page)).toHaveText('Sources');
  // It may have stopped just after this one
  await page.waitForTimeout(500);
  if (await main(page).getByRole('link', { name, exact: true }).count()) return;
  await page.getByRole('button', { name: 'Add a source' }).first().click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page)
    .locator('input[type=file]')
    .setInputFiles(resolve(FILES, FIRST, file));
  await dialog(page).getByLabel('Name this source').fill(name, slow);
  await dialog(page)
    .getByRole('button', { name: /^Add \d tables?$/ })
    .click();
  await expect(title(page)).toHaveText(name, slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
};
const train = async (number: number, note: string) => {
  await page.goto(`${state.base}/train`);
  const button = main(page).getByRole('button', { name: 'Train', exact: true });
  await expect(button).toBeEnabled(slow);
  await page.getByLabel('What is new in this version').fill(note);
  await button.click();
  await expect(page.getByText(`Version ${number} is ready to check`)).toBeVisible(trained);
};
const putLive = async (number: number, why: string) => {
  await page.goto(`${state.base}/versions/${number}`);
  await page.getByRole('button', { name: 'Put live' }).click();
  await dialog(page).getByLabel('Why').fill(why);
  await dialog(page).getByRole('button', { name: 'Put live' }).click();
  await expect(main(page).getByText('Live', { exact: true })).toBeVisible(slow);
};
const runs = () => main(page).getByRole('button', { name: /20\d\d at \d\d:\d\d$/ });

await step('Marta has an account', async () => {
  await page.goto('/sign-up');
  await page.getByLabel('Organisation').fill('Harbour IT Support');
  await page.getByLabel('Your name').fill('Marta Ellis');
  await page.getByLabel('Work email').fill(MARTA);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(title(page)).toHaveText('Check your email');
  await page.goto(await linkFor(MARTA, 'confirm'));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(title(page)).toHaveText('Your account is ready');
  await signIn(page, MARTA);
  await setUp(page);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page).toHaveURL('/workspaces');
});
await step('The workspace is there', async () => {
  await page.getByRole('button', { name: 'New workspace' }).click();
  await dialog(page).getByLabel('Name').fill('UK clients');
  await dialog(page).getByLabel('What it covers').fill('Support contracts in the south of England');
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await expect(title(page)).toHaveText('What do you want to know?');
  state.base = new URL(page.url()).pathname.replace(/\/setup.*$/, '');
  await main(page)
    .getByRole('button', { name: /^Clients who may leave/ })
    .click();
  await main(page).getByRole('button', { name: 'Continue' }).click();
  await expect(title(page)).toHaveText('Where is the data?');
});
for (const [file, name] of TABLES) await step(`${name} of November`, () => upload(file, name));
await step('The names are matched', async () => {
  await page.goto(`${state.base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  await expect(page.getByText(/of \d+ names approved/)).toBeVisible(slow);
  await page.getByRole('button', { name: 'Review matches' }).click();
  await dialog(page).getByRole('button', { name: 'Approve those together' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Approve all / })
    .click();
  await expect(dialog(page).getByRole('tab', { name: /^Approved \(\d{3}/ })).toBeVisible(slow);
  await dialog(page).getByRole('button', { name: 'Done' }).click();
});
await step('The data map', async () => {
  await page.goto(`${state.base}/map`);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);
});
await step('Version 1', () => train(1, 'First version, on the records of November'));
await step('Version 1 is live', async () => {
  await putLive(1, 'Finds far more of those who left than our own list did');
  await page.goto(`${state.base}/runs`);
  await expect(runs()).toHaveCount(1, slow);
});
await step('The setup is finished', async () => {
  await page.goto(`${state.base}/setup`);
  for (let i = 0; i < 8; i++) {
    const [on, finish] = ['Continue', 'Finish'].map((name) =>
      main(page).getByRole('button', { name, exact: true }).first(),
    );
    if (!on || !finish) return;
    await expect(on.or(finish)).toBeEnabled(slow);
    if (await finish.isVisible()) {
      await finish.click();
      break;
    }
    const was = await title(page).textContent();
    await on.click();
    await expect(title(page)).not.toHaveText(was ?? '', slow);
  }
  await expect(title(page)).toHaveText(/at high risk$/, slow);
});
// Nobody was asked in December, so the survey has nothing new
for (const [file, name] of TABLES)
  if (name !== 'Satisfaction survey')
    await step(`${name} of December`, async () => {
      await page.goto(`${state.base}/sources`);
      await main(page).getByRole('link', { name, exact: true }).click();
      await expect(title(page)).toHaveText(name, slow);
      await page.getByRole('button', { name: 'Replace the file' }).click();
      await dialog(page)
        .locator('input[type=file]')
        .setInputFiles(resolve(FILES, NEWER, file));
      await expect(page.getByRole('region', { name: 'Dated copies' }).getByText('v2')).toBeVisible(slow);
    });
await step('Version 2', () => train(2, 'Learns from December as well'));
await step('Version 2 is live', async () => {
  await page.goto(`${state.base}/runs`);
  await expect(runs().first()).toBeVisible(slow);
  const before = await runs().count();
  await putLive(2, 'Learns from a month more, and finds as many as version 1');
  await page.goto(`${state.base}/runs`);
  await expect.poll(() => runs().count(), slow).toBeGreaterThan(before);
  // As if everybody had first been scored at the end of last month
  await page.request.post(`${MAILS}/month-ago`, { headers: { 'x-churngrid-test': '1' } });
});
for (const [name, email, role] of [
  ['Tom Ashdown', TOM, 'Analyst'],
  ['Lena Fischer', LENA, 'Viewer'],
] as const)
  await step(`${name} has joined`, async () => {
    await page.goto(`${state.base}/team`);
    await page.getByRole('button', { name: 'Invite someone' }).click();
    await dialog(page).getByLabel('Name').fill(name);
    await dialog(page).getByLabel('Work email').fill(email);
    await dialog(page).getByRole('combobox', { name: /^Role/ }).click();
    await dialog(page).getByRole('option', { name: role }).click();
    await dialog(page).getByRole('button', { name: 'Send the invitation' }).click();
    await expect(dialog(page)).toBeHidden();
    const other = await browser.newContext(look);
    const theirs = await other.newPage();
    await theirs.goto(await linkFor(email, 'invite'));
    await theirs.getByLabel('Choose a password').fill(PASSWORD);
    await theirs.getByRole('button', { name: 'Join' }).click();
    await expect(title(theirs)).toHaveText('You have joined Harbour IT Support');
    await signIn(theirs, email);
    await setUp(theirs);
    await theirs.getByRole('button', { name: 'I have saved them' }).click();
    await expect(theirs).toHaveURL('/workspaces');
    await other.close();
  });
const PLANS = [
  ['Call the client', 'First replies have slowed since the autumn. Ask how the last fixes went.', 'Marta Ellis'],
  ['Book a service review', 'Several tickets were reopened. Bring the service lead.', 'Tom Ashdown'],
  ['Offer an early renewal', 'Their contract ends soon. Offer the present price for two years.', 'Tom Ashdown'],
  ['Fix open service issues', 'Two urgent tickets are still open.', 'Marta Ellis'],
  ['Review the price', 'They pay later than they used to. Fewer people may need cover.', 'Marta Ellis'],
  ['Call the client', 'Hardly any tickets lately. Find out whether they use somebody else.', 'Tom Ashdown'],
] as const;
for (const [n, [what, note, owner]] of PLANS.entries())
  await step(`Action ${n + 1}`, async () => {
    await page.goto(`${state.base}/clients`);
    await main(page)
      .getByRole('link', { name: / (Ltd|LLP|Limited)$/ })
      .nth(n)
      .click();
    await main(page).getByRole('button', { name: 'Create an action' }).click();
    await choose(page, 'What to do', what);
    await choose(page, 'Owner', new RegExp(`^${owner}`));
    await dialog(page).getByLabel('Note').fill(note);
    await dialog(page).getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('tab', { name: 'Actions (1)' })).toBeVisible(slow);
  });
await step('Some actions are done', async () => {
  await page.goto(`${state.base}/actions`);
  const row = (note: string) =>
    main(page)
      .getByRole('row')
      .filter({ hasText: note.slice(0, 20) });
  await row(PLANS[1][1]).hover();
  await row(PLANS[1][1]).getByRole('button', { name: 'Start' }).click();
  await expect(row(PLANS[1][1]).getByText('In progress')).toBeVisible();
  for (const [n, how] of [
    [0, 'Stayed'],
    [3, undefined],
  ] as const) {
    const one = row(PLANS[n][1]);
    await one.hover();
    await one.getByRole('button', { name: 'Finish' }).click();
    if (how) await dialog(page).getByRole('radio', { name: how }).check();
    await dialog(page).getByRole('button', { name: 'Finish' }).click();
    await expect(one).toHaveCount(0);
  }
});
await step('Who gets which email', async () => {
  await page.goto(`${state.base}/reports`);
  for (const [manager, who] of [
    ['Tom Ashdown', 'Tom Ashdown'],
    ['Lena Fischer', 'Lena Fischer'],
    ['Priya Nair', 'Marta Ellis'],
  ])
    await choose(page, `Who gets the list of ${manager}`, new RegExp(`^${who}`));
  await main(page)
    .getByRole('switch', { name: /^Email each account manager/ })
    .click();
  await expect(main(page).getByText(/^Next on Monday /)).toBeVisible();
});
await step('A monthly report', async () => {
  await page.goto(`${state.base}/reports`);
  await main(page).getByRole('tab', { name: 'Monthly report' }).click();
  await main(page).getByRole('switch', { name: 'Make the report on the 2nd of each month' }).click();
  await main(page)
    .getByRole('switch', { name: /^Marta Ellis/ })
    .click();
  await main(page).getByRole('button', { name: 'Make the report' }).click();
  await expect(
    main(page)
      .getByRole('link', { name: /20\d\d$/ })
      .first(),
  ).toBeVisible(slow);
});
await step('The data is checked', async () => {
  await page.goto(`${state.base}/monitor`);
  await main(page).getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText('The check is done')).toBeVisible(slow);
});
await step('Other systems', async () => {
  await page.goto(`${state.base}/developers`);
  await page.getByRole('button', { name: 'Create a key' }).click();
  await dialog(page).getByLabel('Name').fill('CRM nightly job');
  await dialog(page).getByLabel('Score records').check();
  await dialog(page).getByLabel('Read scores and runs').check();
  await dialog(page).getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'I have copied it' }).click();
  await page.getByRole('tab', { name: 'Webhooks' }).click();
  await page.getByRole('button', { name: 'Add a webhook' }).click();
  await dialog(page).getByLabel('Address').fill('https://hooks.harbour.example:8443/churngrid');
  await dialog(page).getByLabel('A source changes shape').check();
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('button', { name: 'I have copied it' }).click();
});
await step('HubSpot', async () => {
  await page.goto(`${state.base}/hubspot`);
  await page.getByRole('button', { name: 'Connect HubSpot' }).click();
  await page.getByLabel('Account number').fill('20260041');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Add a record type' }).click();
  await dialog(page).getByLabel('HubSpot property that holds the ID').click();
  await page.getByRole('option', { name: 'Client ID (client_id)' }).click();
  await dialog(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'client_id' })).toBeVisible();
});
await browser.close();
