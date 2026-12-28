import { randomUUID } from 'node:crypto';
import { workbook } from './files.ts';
import { main, save } from './firm.ts';
import { dialog, slow, started } from './sources.ts';
import { expect, looksRight, type Page, test } from './test.ts';

test.use({ expected: [/status of (404|409|422)/] });
test.use({ actionTimeout: 15_000 });
test.setTimeout(240_000);

const day = (n: number) => String(1 + (n % 28)).padStart(2, '0');
const SAID = [
  'Rang Sarah Webb on 07700 900123. The answers have been slow again and they are waiting for a call back.',
  'Asked for a copy of the last invoice, which I sent to sarah.webb@harbour.example this morning.',
  'Happy with the new starter set-up. They would like a quote for two more laptops before the summer.',
];
/** Made-up clients, and what somebody made up about them. */
const firm = (own: string) =>
  workbook('harbour-notes.xlsx', {
    Clients: [
      ['Client ID', 'Company Name', 'Client Since', 'Monthly Fee', 'Leaving Date'],
      ...Array.from({ length: 40 }, (_, n) => [
        `C-${1000 + n}`,
        `Harbour client ${n}`,
        `2023-01-${day(n)}`,
        100 + n * 3,
        n % 5 ? '' : `2025-06-${day(n)}`,
      ]),
    ] as (string | number)[][],
    Notes: [
      ['Client ID', 'Written', 'Note'],
      ...Array.from({ length: 90 }, (_, n) => [
        `C-${1000 + (n % 40)}`,
        `2025-0${1 + (n % 5)}-${day(n)}`,
        `${SAID[n % 3]} Reference ${own}-${n}.`,
      ]),
    ],
  });
interface StandIn {
  key: string;
  asked: { state: { note: string } }[];
}
/** The stand-in for Jev: the key that somebody would copy from its site, and what it was sent. Other tests use it too. */
const jev = async (page: Page, own = '') => {
  const { key, asked }: StandIn = await (await page.request.get('http://127.0.0.1:53012/jev')).json();
  return { key, sent: asked.map((a) => a.state.note).filter((note) => note.includes(own)) };
};

test('Jev is allowed with a key and a limit, asked a question that was tried first, and switched off', async ({
  page,
}) => {
  const own = randomUUID().slice(0, 4);
  await started(page);
  const base = new URL(page.url()).pathname.replace(/\/sources$/, '');
  await page.getByRole('button', { name: 'Add a source' }).click();
  await dialog(page)
    .getByRole('button', { name: /^Upload a file/ })
    .click();
  await dialog(page).locator('input[type=file]').setInputFiles(firm(own));
  await dialog(page).getByRole('button', { name: 'Add 2 tables' }).click(slow);
  await expect(page.getByText('Working', { exact: true })).toBeVisible(slow);
  await page.goto(`${base}/map`);
  await page.getByRole('button', { name: 'Suggest a data map' }).click();
  // It is not saved before every row has been counted
  await expect(page.getByText('100% of 90 rows find their client')).toBeVisible(slow);
  await save(page, 'Save data map');
  await expect(page.getByText('Version 1, saved')).toBeVisible(slow);

  // Off, and the recipe says where to go
  await page.goto(`${base}/recipe`);
  const add = main(page).getByRole('button', { name: 'Add a question' });
  await add.click(slow);
  await expect(dialog(page)).toContainText('Allow Jev first');
  await looksRight(page);
  await dialog(page).getByRole('link', { name: 'Open Connections' }).click();
  await expect(page.getByText('No text leaves ChurnGrid.')).toBeVisible();

  // It says where the text goes. A wrong key is not kept, nor is a limit that makes no sense
  await main(page).getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(dialog(page)).toContainText('mainly in the United States');
  await looksRight(page);
  await dialog(page).getByLabel('API key').fill('not-the-right-key');
  await dialog(page).getByLabel('Monthly limit in pounds').fill('0');
  await dialog(page).getByRole('button', { name: 'Allow Jev' }).click();
  await expect(dialog(page).getByText('Enter whole pounds')).toBeVisible();
  await dialog(page).getByLabel('Monthly limit in pounds').fill('£15');
  await dialog(page).getByRole('button', { name: 'Allow Jev' }).click();
  await expect(dialog(page).getByText('Jev does not accept this key.')).toBeVisible(slow);
  await looksRight(page);
  await dialog(page)
    .getByLabel('API key')
    .fill((await jev(page)).key);
  await dialog(page).getByRole('button', { name: 'Allow Jev' }).click();
  await expect(page.getByText('Allowed', { exact: true })).toBeVisible(slow);
  await expect(page.getByText('£0.00 of £15')).toBeVisible();
  await main(page).getByLabel('Monthly limit in pounds').fill('25');
  await main(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('£0.00 of £25')).toBeVisible();
  await looksRight(page);

  // A question is tried on a few notes before it can be added
  await page.goto(`${base}/recipe`);
  await add.click(slow);
  await dialog(page).getByRole('combobox', { name: 'Question' }).click();
  await page.getByRole('option', { name: 'Write my own' }).click();
  await dialog(page).getByLabel('Short name').fill('Says when they leave');
  await dialog(page).getByLabel('What do you want to know?').fill('How many days until they leave?');
  await dialog(page).getByRole('button', { name: 'Try it' }).click();
  await expect(dialog(page).getByText('Jev is weak at sums')).toBeVisible();
  await looksRight(page);
  await dialog(page).getByRole('combobox', { name: 'Question' }).click();
  await page.getByRole('option', { name: 'Client sounds unhappy' }).click();
  await dialog(page).getByRole('button', { name: 'Try it' }).click();
  await expect(dialog(page).getByText('% sure').first()).toBeVisible(slow);
  await expect(dialog(page)).toContainText(
    '90 notes are sent, and new ones as they come. That costs less than a penny',
  );
  await looksRight(page);
  expect((await jev(page, own)).sent).toHaveLength(5);
  await dialog(page).getByRole('button', { name: 'Add to the recipe' }).click();
  await expect(page.getByRole('switch', { name: 'Client sounds unhappy' })).toBeChecked(slow);
  await looksRight(page);
  await page.getByRole('button', { name: 'Show Client sounds unhappy' }).click();
  await expect(dialog(page).getByRole('table').first()).toBeVisible(slow);
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();

  // Each note once, and nothing in it that says who it is about
  await page.goto(`${base}/connections`);
  await expect(page.getByText('Answers about 90 notes are kept, without the text.')).toBeVisible(slow);
  await expect(page.getByText('Less than a penny of £25')).toBeVisible();
  const { sent } = await jev(page, own);
  expect(sent).toHaveLength(90);
  expect(new Set(sent).size).toBe(90);
  expect(sent.join()).not.toMatch(/Sarah|Webb|07700|@/);

  // Without its join the question waits. The join sends notes, so it asks first
  await page.goto(`${base}/recipe`);
  const join = page.getByRole('switch', { name: /^Join Notes/ });
  await join.click(slow);
  await expect(page.getByText('Not used, because “Join Notes').first()).toBeVisible(slow);
  await join.click();
  await expect(dialog(page)).toContainText('A name can still slip through.');
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Switch on' }).click();
  await expect(page.getByText('Not used, because “Join Notes')).toHaveCount(0, slow);

  // It goes when somebody says so, and Jev too
  await page.getByRole('button', { name: 'Remove Client sounds unhappy' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No question is asked yet.')).toBeVisible(slow);
  await page.goto(`${base}/connections`);
  await main(page).getByRole('button', { name: 'Switch off' }).click();
  await looksRight(page);
  await dialog(page).getByRole('button', { name: 'Switch off' }).click();
  await expect(page.getByText('No text leaves ChurnGrid.')).toBeVisible();
});
