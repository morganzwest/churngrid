import { main } from './firm.ts';
import { dialog, slow } from './sources.ts';
import { expect, looksRight, type Page } from './test.ts';

/** Answers with something else than the API said, for what only months of use would bring. */
export const instead = (page: Page, path: string, change: (said: never) => object) =>
  page.route(
    ({ pathname }) => pathname.startsWith('/api/') && pathname.endsWith(path),
    async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: change((await answer.json()) as never) });
    },
  );

/** What to expect, whether the version still fits, and whether contact works. An action is open, and none is finished. */
export async function watching(page: Page, base: string) {
  await page.goto(`${base}/forecast`);
  await expect(main(page).getByText('Monthly revenue today')).toBeVisible(slow);
  await expect(main(page).getByText('Should hold 8 times in 10')).toBeVisible();
  await expect(main(page).getByText('How close would it have been?')).toBeVisible();
  await expect(main(page).getByText('Priya Nair')).toBeVisible();
  await looksRight(page);
  await instead(page, '/forecast', (page: ForecastSaid) => {
    const { result } = page.look.said;
    const [first, second] = result.movers;
    const others = { expected: 0.6 * result.total, low: 0.55 * result.total, high: 0.65 * result.total };
    result.large = { ...first, money: 0.34 * result.total, chance: 0.42, others, second };
    return page;
  });
  await page.reload();
  await expect(main(page).getByText(/brings in 34% of the money/)).toBeVisible();
  await expect(main(page).getByText('If it happens, in 6 months')).toBeVisible();
  await expect(main(page).getByText(/brings in much of the rest/)).toBeVisible();
  await looksRight(page);
  await page.unrouteAll();
  await instead(page, '/forecast', (page: ForecastSaid) => {
    page.look.said.result.missing = 'money';
    return page;
  });
  await page.reload();
  await expect(main(page).getByText('The live version does not know what each client pays')).toBeVisible();
  await looksRight(page);
  await page.unrouteAll();

  await page.goto(`${base}/impact`);
  await expect(main(page).getByText('No finished actions yet')).toBeVisible();
  await expect(main(page).getByText('Copy your data at least once a week.')).toBeVisible();
  await looksRight(page);
  await page.goto(`${base}/actions`);
  const rows = main(page).getByRole('row').filter({ hasText: 'Call the client' });
  const row = rows.first();
  await row.hover();
  await row.getByRole('button', { name: 'Finish' }).click();
  await dialog(page).getByRole('button', { name: 'Finish' }).click();
  await expect(rows).toHaveCount(1);

  await page.goto(`${base}/monitor`);
  await expect(main(page).getByText('Too early to train again.')).toBeVisible(slow);
  await expect(main(page).getByText('Too soon to tell')).toBeVisible();
  await looksRight(page);
  await main(page).getByRole('button', { name: 'Check now' }).click();
  await expect(main(page).getByText('Working on the check of your data.')).toBeVisible();
  await looksRight(page);
  await expect(page.getByText('The check is done')).toBeVisible(slow);
  const [score, days] = [
    'Suggest training when a change score reaches',
    'Or when the live version is this many days old',
  ];
  await main(page).getByLabel(score).fill('2');
  await main(page).getByLabel(days).fill('');
  await main(page).getByRole('button', { name: 'Save the rules' }).click();
  await expect(main(page).getByText('Enter a number from 0.1 to 1.')).toBeVisible();
  await expect(main(page).getByText('Enter whole days, from 7 to 730.')).toBeVisible();
  await looksRight(page);
  await main(page).getByLabel(score).fill('0,3');
  await main(page).getByLabel(days).fill('60');
  await main(page).getByRole('button', { name: 'Save the rules' }).click();
  await expect(page.locator('.toast', { hasText: 'Rules saved' })).toBeVisible();
  await expect(main(page).getByText(/^Last changed by /)).toBeVisible();
  await expect(main(page).getByLabel(score)).toHaveValue('0.3');

  // Two people change them from the same version. The second one loses nothing that was typed, and overwrites nothing
  const other = await page.context().newPage();
  const saving = async (by: Page) => {
    const answer = by.waitForResponse((r) => r.url().endsWith('/monitor/rules'));
    await main(by).getByRole('button', { name: 'Save the rules' }).click();
    return (await answer).status();
  };
  await other.goto(page.url());
  await main(other).getByLabel(days).fill('45');
  await main(page).getByLabel(score).fill('0.35');
  expect(await saving(page)).toBe(200);
  expect(await saving(other)).toBe(403);
  await expect(main(other).getByText(/^Somebody else saved this while you were changing it/)).toBeVisible();
  await expect(main(other).getByLabel(days)).toHaveValue('45');
  // Their page is read again while that is still there
  await main(other).getByRole('button', { name: 'Check now' }).click();
  await expect(main(other).getByText('Somebody else has changed these rules.')).toBeVisible();
  await expect(main(other).getByLabel(days)).toHaveValue('45');
  await expect(main(other).getByLabel(score)).toHaveValue('0.3');
  await looksRight(other);
  await main(other).getByRole('button', { name: 'Show theirs' }).click();
  await expect(main(other).getByLabel(score)).toHaveValue('0.35');
  await expect(main(other).getByLabel(days)).toHaveValue('60');
  await expect(main(other).getByText(/^Somebody else /)).toHaveCount(0);
  await expect(other.getByText('The check is done')).toBeVisible(slow);
  // With nothing typed, the new ones are simply shown
  await main(page).getByLabel(score).fill('0.3');
  expect(await saving(page)).toBe(200);
  await main(other).getByRole('button', { name: 'Check now' }).click();
  await expect(main(other).getByLabel(score)).toHaveValue('0.3');
  await expect(main(other).getByText('Somebody else has changed these rules.')).toHaveCount(0);
  await expect(main(other).getByText('Working on the check of your data.')).toHaveCount(0, slow);
  await other.close();
  await instead(page, '/monitor', (page: MonitorSaid) => {
    const run = { gone_from_data: 1, scored: 700, version: 1, expected: 31.4, left: 28, high: 40, high_left: 13 };
    return {
      ...page,
      worth: { facts: ['Monthly Fee', 'Calls in the last 90 days', 'Seats'], age: 93 },
      past: {
        ...page.past,
        said: {
          ...page.past.said,
          result: { waiting: 1, runs: ['2026-07-01', '2026-08-01'].map((day) => ({ ...run, id: day, day })) },
        },
      },
    };
  });
  await page.reload();
  await expect(main(page).getByText('A new version is worth training.')).toBeVisible();
  await expect(main(page).getByText('13 of 40').first()).toBeVisible();
  await looksRight(page);
  await page.unrouteAll();

  await page.goto(`${base}/impact`);
  await expect(main(page).getByText('Too early to say.')).toBeVisible(slow);
  await expect(main(page).getByText(/ends less than 104 days after the contact$/)).toBeVisible();
  await looksRight(page);
  await instead(page, '/impact', (page: ImpactSaid) => {
    const effect = (contacts: number, answer: string, similar: number, [low, high]: [number, number]) => ({
      ...{ contacts, answer, similar, low, high, contacted: 0.08, left: Math.round(contacts * 0.08) },
      ...{ difference: similar - 0.08, before: 0.141, similar_before: 0.139 },
    });
    const result = {
      all: effect(120, 'more_staying', 0.18, [0.02, 0.18]),
      kinds: [
        { kind: 'review', ...effect(94, 'no_clear_difference', 0.17, [-0.03, 0.21]) },
        { kind: 'call', ...effect(26, 'too_early', 0.19, [-0.06, 0.28]) },
      ],
      money: 540,
      not_used: { ...page.look.said.result.not_used, repeated: 4, leaving: 11 },
    };
    const compared = Array.from({ length: 15 }, (_, n) => ({
      ...{ id: `act_${n}`, record: `C-${1000 + n}`, name: `Client ${n} Ltd`, kind: n % 2 ? 'call' : 'review' },
      ...{ on: '2026-08-12', chance: 0.1 + n / 100, left: n === 3, similar: 3, similar_left: n % 3 },
    }));
    return { ...page, look: { ...page.look, said: { ...page.look.said, result } }, compared, found: 120 };
  });
  await page.reload();
  await expect(main(page).getByText('Contact is linked to more clients that stayed.')).toBeVisible();
  await expect(main(page).getByText('About 12 clients')).toBeVisible();
  await expect(main(page).getByText('1 to 15 of 120')).toBeVisible();
  await looksRight(page);
  await page.unrouteAll();
}
interface ForecastSaid {
  look: { said: { result: { total: number; movers: object[]; large: object | null; missing: string | null } } };
}
interface MonitorSaid {
  past: { said: object };
}
interface ImpactSaid {
  look: { said: { result: { not_used: object } } };
}
