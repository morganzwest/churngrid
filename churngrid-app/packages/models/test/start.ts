/** Clients that leave for a reason a model can find, on top of what the tests of recipes start. */
import { expect } from 'vitest';
import { startRecipes } from '../../recipes/test/start.ts';
import type { Workspace } from '../../sources/test/start.ts';
import { allWork, Models, type TrainPage } from '../src/index.ts';
import { clients, HEAD } from './clients.ts';

/** `work` is for a package that can do more. */
export async function startModels(work = allWork) {
  const a = await startRecipes(work);
  const models = new Models(a.s.parts);

  /** The page once the steps fit the data map and the data has been checked. */
  async function checked(
    who: Workspace,
    goal: string,
  ): Promise<TrainPage & { checks: NonNullable<TrainPage['checks']> }> {
    await a.cooked(who);
    await models.check(who, { goal, again: false });
    await expect.poll(async () => (await models.page(who)).checking, { timeout: 60_000, interval: 100 }).toBe(false);
    const page = await models.page(who);
    if (!page.checks || !page.fresh) throw new Error(page.problem ?? 'It was not checked');
    return { ...page, checks: page.checks };
  }
  async function ended(who: Workspace) {
    await expect
      .poll(async () => (await models.trainings(who))[0]?.status, { timeout: 120_000, interval: 200 })
      .toMatch(/done|failed|cancelled/);
    return (await models.trainings(who))[0];
  }
  /** A question with its clients and a saved data map. */
  async function mapped(rows = clients()) {
    const { who, goal } = await a.newcomer();
    const main = await a.add(who, 'Clients', HEAD, rows);
    await a.maps.suggest(who, { goal });
    const { map } = await a.ready(who);
    await a.maps.save(who, { goal, note: 'First data map' });
    return { who, goal, main, map };
  }
  return { ...a, models, checked, ended, mapped };
}
