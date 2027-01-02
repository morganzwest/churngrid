/** A saved data map and the real engine, on top of what the tests of data maps start. */
import type { FactsPreview, Shown } from '@churngrid/contract';
import { Inside, Outside } from '@churngrid/egress';
import { Enrich } from '@churngrid/enrich';
import { startCompaniesHouse, startEngine, startJev, startTogether, stopIfFails } from '@churngrid/testing';
import { expect } from 'vitest';
import { startMaps } from '../../maps/test/start.ts';
import type { Started, Workspace } from '../../sources/test/start.ts';
import { allWork, queueUpdate, type RecipePage, Recipes } from '../src/index.ts';

/** `work` is for a package that can do more. */
export async function startRecipes(work = allWork) {
  const engines: Awaited<ReturnType<typeof startEngine>>[] = [];
  const [house, jev] = await startTogether([startCompaniesHouse(), startJev()]);
  const outsideOf = ({ guard, tokens }: Started['parts']) =>
    new Outside({ guard, tokens, ca: `${house.ca}\n${jev.ca}` });
  const others = { stop: () => Promise.all([...engines, house, jev].map((one) => one.stop())) };
  const a = await stopIfFails([others], () =>
    startMaps(async ({ parts, publicKey, guard }) => {
      guard.serve(house);
      guard.serve(jev);
      const engine = await startEngine(publicKey);
      engines.push(engine);
      const all = work({ ...parts, engine: new Inside(engine.address), outside: outsideOf(parts) });
      return { all, saved: queueUpdate };
    }),
  );
  const parts = { ...a.s.parts, outside: outsideOf(a.s.parts) };
  const [recipes, enrich] = [new Recipes(parts), new Enrich(parts)];

  /** The page once the engine has said everything about it. */
  async function cooked(who: Workspace): Promise<RecipePage> {
    // The very answer that says so, because it is the last that the console asks for
    let page = await recipes.page(who);
    await expect
      .poll(
        async () => {
          page = await recipes.page(who);
          return page.working;
        },
        { timeout: 60_000, interval: 20 },
      )
      .toBe(false);
    return page;
  }
  const looked = async <T>(ask: (again: boolean) => Promise<{ found: T | null; problem: string | null }>) => {
    let last = await ask(false);
    await expect
      .poll(
        async () => {
          last = await ask(false);
          return Boolean(last.found || last.problem);
        },
        { timeout: 60_000, interval: 100 },
      )
      .toBe(true);
    if (!last.found) throw new Error(last.problem ?? '');
    return last.found;
  };
  return {
    ...a,
    recipes,
    enrich,
    house,
    jev,
    cooked,
    show: (who: Workspace, goal: string, step: string): Promise<Shown> =>
      looked((again) => recipes.look(who, { goal, step, again })),
    facts: (who: Workspace, goal: string): Promise<FactsPreview> =>
      looked((again) => recipes.look(who, { goal, step: null, again })),
    stop: async () => {
      try {
        await a.stop();
      } finally {
        await others.stop();
      }
    },
  };
}
