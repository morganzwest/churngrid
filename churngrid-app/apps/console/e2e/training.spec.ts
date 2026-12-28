import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { workbook } from './files.ts';
import { main, save } from './firm.ts';
import { dialog, slow, started, title } from './sources.ts';
import { expect, looksRight, phone, test } from './test.ts';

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
  await expect(page.getByText('“Handover pack” gives the answer away')).toBeVisible(slow);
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
  await expect(page.getByRole('img', { name: /^Share of the clients who left that are found/ })).toBeVisible();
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
  await page.goto(`${base}/versions/9`);
  await expect(page.getByText('There is no such version here.')).toBeVisible();
});
