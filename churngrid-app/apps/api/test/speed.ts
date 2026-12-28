/**
 * The limits of the plan, measured on this machine from the copies to the page and to another system. No part of the
 * checks, for it needs a quiet machine:
 *
 * - a scoring run of 100,000 records with their reasons in under 5 minutes (NFR-2)
 * - one score by ID through the public API, 95 in 100 within 300 ms and 99 in 100 within 800 ms (NFR-1)
 * - the pages of a workspace with 250 sources (NFR-6)
 *
 * `SPEED=on npx vitest run apps/api`
 */
import type { AddressInfo } from 'node:net';
import { newId } from '@churngrid/contract';
import { Health } from '@churngrid/health';
import { Keys } from '@churngrid/keys';
import { Records } from '@churngrid/maps';
import { Batches, Lists, SingleScores } from '@churngrid/scores';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { csv } from '../../../packages/maps/test/start.ts';
import { clients, HEAD } from '../../../packages/models/test/clients.ts';
import { CALLS, calls } from '../../../packages/scores/test/calls.ts';
import { startScores } from '../../../packages/scores/test/start.ts';
import { looked, send, settled } from '../../../packages/sources/test/start.ts';
import { makePublic } from '../src/v1.ts';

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
    // Over HTTP with a key, four at once, and no client is asked for twice. The first wakes everything up
    const { db } = a.s.t;
    const keys = new Keys(db);
    const { key } = await keys.make(who, { name: 'Speed', can: ['scores:write'], days: 30, addresses: [] });
    const single = new SingleScores(a.engined, a.s.copies);
    const batches = new Batches(a.engined, a.s.copies);
    const about = { address: 'https://churngrid.example' };
    const app = new Hono().route(
      '/v1',
      makePublic({
        keys,
        lists: new Lists({ db }),
        records: new Records(a.engined, async () => {}),
        batches,
        single,
        ...about,
      }),
    );
    const server = await new Promise<ReturnType<typeof serve>>((done) => {
      const made = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => done(made));
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/goals/${goal}/scores`;
    const score = async (record_id: string) => {
      const at = performance.now();
      const headers = { authorization: `Bearer ${key}` };
      // biome-ignore lint/style/noRestrictedGlobals: a server on this machine
      const answer = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ record_id }) });
      expect(await answer.json()).toMatchObject({ record_id });
      return performance.now() - at;
    };
    const ids = page.squares.map((s) => s.id);
    const step = Math.floor(ids.length / 500);
    const some = Array.from({ length: 500 }, (_, n) => ids[n * step] ?? '');
    say(`The first score: ${(await score(ids.at(-1) ?? '')).toFixed(0)} ms`);
    const waits: number[] = [];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let id = some.pop(); id; id = some.pop()) waits.push(await score(id));
      }),
    );
    server.close();
    waits.sort((x, y) => x - y);
    const [half = 0, most = 0, nearly = 0] = [0.5, 0.95, 0.99].map((share) => waits[Math.floor(share * waits.length)]);
    say(
      `One score over the API: half in ${half.toFixed(0)} ms, 95% in ${most.toFixed(0)}, 99% in ${nearly.toFixed(0)}`,
    );
    expect(page.scoring.problem).toBeNull();
    expect(page.run?.records).toBeGreaterThan(100_000);
    expect(took).toBeLessThan(300);
    expect(most).toBeLessThan(300);
    expect(nearly).toBeLessThan(800);
  } finally {
    await a.stop();
  }
});

it('opens the pages of a workspace with 250 sources in under half a second (NFR-6)', { timeout: 300_000 }, async () => {
  const a = await startScores();
  try {
    const { who, goal } = await a.live();
    // The calls once more under 248 other names, with everything that is known about them
    await a.s.t.asAdmin(async (sql) => {
      const [calls] = await sql<{ id: string }[]>`
        select id from churngrid.sources where workspace_id = ${who.workspaceId} and name = 'Calls'`;
      const from = calls?.id ?? '';
      for (let n = 0; n < 248; n++) {
        const [id, table, name] = [newId('source'), newId('table'), `Calls ${n + 1}`];
        const same = async (of: string, change: object) =>
          sql`insert into churngrid.${sql(of)} select (jsonb_populate_record(t, ${sql.json(change as never)})).*
                from churngrid.${sql(of)} t where ${sql(of === 'sources' ? 'id' : 'source_id')} = ${from}`;
        await same('sources', { id, name });
        await same('source_tables', { id: table, source_id: id, label: name });
        await same('schema_versions', { source_id: id });
        await same('snapshots', { id: newId('snapshot'), source_id: id });
      }
    });
    const health = new Health(a.s.parts, a.s.copies);
    expect((await a.s.sources.list(who)).sources).toHaveLength(250);
    const slow: string[] = [];
    for (const [what, ask] of Object.entries({
      Sources: () => a.s.sources.list(who),
      'Data map': () => a.maps.page(who, goal),
      'Data health': () => health.page(who, goal),
      Overview: () => a.scores.overview(who),
    })) {
      const at = performance.now();
      await ask();
      const took = performance.now() - at;
      say(`${what} with 250 sources: ${took.toFixed(0)} ms`);
      if (took > 500) slow.push(what);
    }
    expect(slow).toEqual([]);
  } finally {
    await a.stop();
  }
});
