/** A version that is live, on top of what the tests of versions start, with calls of each client in a second table. */
import { GoingLive } from '@churngrid/models';
import type { WithEngine } from '@churngrid/recipes';
import { expect } from 'vitest';
import { clients, HEAD } from '../../models/test/clients.ts';
import { startModels } from '../../models/test/start.ts';
import type { Workspace } from '../../sources/test/start.ts';
import { afterLive, allWork, Scores } from '../src/index.ts';
import { CALLS, COUNT, calls } from './calls.ts';

export const ADDRESS = 'https://churngrid.example';
/** `work` is for packages that build on this one, and do something after each run. */
export async function startScores(work: typeof allWork = allWork) {
  let engined: WithEngine | undefined;
  const a = await startModels((o) => {
    engined = o;
    return work({ ...o, address: ADDRESS });
  });
  if (!engined) throw new Error('No engine was started');
  const goingLive = new GoingLive(a.s.parts, afterLive);
  const scores = new Scores(a.s.parts, a.s.copies);

  async function trained(who: Workspace, goal: string) {
    const page = await a.checked(who, goal);
    expect(page.checks.filter((c) => c.level === 'stop')).toEqual([]);
    await a.models.train(who, { goal, methods: ['logistic_regression'], note: '' });
    expect(await a.ended(who)).toMatchObject({ status: 'done' });
  }
  const putLive = (who: Workspace, goal: string, number: number, seen: number | null) =>
    goingLive.put(who, { goal, number, seen, approval: false, reason: 'It finds more of them' });
  /** The page once nobody is being scored any more. */
  async function scored(who: Workspace, timeout = 120_000) {
    await expect.poll(async () => (await scores.overview(who)).working, { timeout, interval: 200 }).toBe(false);
    return scores.overview(who);
  }
  /** Clients and their calls, with a version that is live and one run. */
  async function live(there?: Workspace) {
    const { who, goal } = await a.newcomer(there);
    await a.add(
      who,
      'Clients',
      HEAD.slice(0, -1),
      clients({ count: COUNT }).map((row) => row.slice(0, -1)),
    );
    const other = await a.add(who, 'Calls', CALLS, calls());
    await a.maps.suggest(who, { goal });
    await a.ready(who);
    await a.maps.save(who, { goal, note: 'First data map' });
    await trained(who, goal);
    await putLive(who, goal, 1, null);
    return { who, goal, calls: other, page: await scored(who) };
  }
  return { ...a, engined, goingLive, scores, trained, putLive, scored, live };
}
