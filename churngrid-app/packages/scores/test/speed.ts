/**
 * How long a whole scoring run takes, against the limit of the plan (NFR-2): 100,000 records with their reasons in under
 * 5 minutes, from the copies to the page. No part of the checks, for it needs a quiet machine:
 *
 * `SPEED=on npx vitest run packages/scores`
 */
import { expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { clients, HEAD } from '../../models/test/clients.ts';
import { looked, send, settled } from '../../sources/test/start.ts';
import { CALLS, calls } from './calls.ts';
import { startScores } from './start.ts';

const say = (words: string) => process.stdout.write(`${words}\n`);
it('scores 100,000 clients with their reasons in under five minutes', { timeout: 900_000 }, async () => {
  const a = await startScores();
  try {
    const { who } = await a.live();
    // A version learns from few of them as well, so only the run has to do with them all. A third have left by now
    const count = 160_000;
    const sheets = [
      {
        name: 'Clients',
        bytes: csv(
          HEAD.slice(0, -1),
          clients({ count }).map((row) => row.slice(0, -1)),
        ),
      },
      { name: 'Calls', bytes: csv(CALLS, calls(count)) },
    ];
    for (const { name, bytes } of sheets) {
      const { sources } = await a.s.sources.list(who);
      const id = sources.find((s) => s.name === name)?.id ?? '';
      const upload = await send(a.s, who, `${name}.csv`, bytes);
      await looked(a.s, who, upload);
      await a.s.sources.replace(who, { id, upload });
      await settled(a.s, who, id);
    }
    // The run after the first of the two may still have had the calls of before
    await a.scored(who);
    const goal = (await a.scores.overview(who)).goal.id;
    const started = performance.now();
    await a.scores.scoreEveryone(who, { goal });
    const page = await a.scored(who, 600_000);
    const took = (performance.now() - started) / 1000;
    say(`${page.run?.records.toLocaleString()} clients scored with their reasons in ${took.toFixed(0)} s`);
    for (const [what, ask] of Object.entries({
      Overview: () => a.scores.overview(who),
      'A page of clients': () => a.scores.clients(who, { search: 'nt 19', sort: 'chance', down: true, page: 3 }),
      'One client': () => a.scores.client(who, { record: page.first[0]?.id ?? '' }),
      'Its rows': () => a.scores.rows(who, { record: page.first[0]?.id ?? '' }),
    })) {
      const at = performance.now();
      await ask();
      say(`${what}: ${(performance.now() - at).toFixed(0)} ms`);
    }
    expect(page.scoring.problem).toBeNull();
    expect(page.run?.records).toBeGreaterThan(100_000);
    expect(took).toBeLessThan(300);
  } finally {
    await a.stop();
  }
});
