/** A saved data map and the real engine, on top of what the tests of data maps start. */
import type { FactsPreview, Shown } from '@churngrid/contract';
import { Inside } from '@churngrid/egress';
import { startEngine } from '@churngrid/testing';
import { expect } from 'vitest';
import { startMaps } from '../../maps/test/start.ts';
import type { Workspace } from '../../sources/test/start.ts';
import { allWork, queueUpdate, type RecipePage, Recipes } from '../src/index.ts';

/** `work` is for a package that can do more. */
export async function startRecipes(work = allWork) {
  const engines: Awaited<ReturnType<typeof startEngine>>[] = [];
  const a = await startMaps(async ({ parts, publicKey }) => {
    const engine = await startEngine(publicKey);
    engines.push(engine);
    return { all: work({ ...parts, engine: new Inside(engine.address) }), saved: queueUpdate };
  });
  const recipes = new Recipes(a.s.parts);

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
    cooked,
    show: (who: Workspace, goal: string, step: string): Promise<Shown> =>
      looked((again) => recipes.look(who, { goal, step, again })),
    facts: (who: Workspace, goal: string): Promise<FactsPreview> =>
      looked((again) => recipes.look(who, { goal, step: null, again })),
    stop: async () => {
      await a.stop();
      for (const engine of engines) await engine.stop();
    },
  };
}
