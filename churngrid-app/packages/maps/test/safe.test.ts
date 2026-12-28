/** What must stay right when something else happens at the same time, and when there is very much of it. */
import { newId } from '@churngrid/contract';
import { eq, schema, sql } from '@churngrid/db';
import { tidy } from '@churngrid/sources';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fault, looked, send, settled, type Workspace } from '../../sources/test/start.ts';
import { matching } from '../src/index.ts';
import { COLUMNS, calls, clients, csv, startMaps } from './start.ts';

let a: Awaited<ReturnType<typeof startMaps>>;
beforeAll(async () => {
  a = await startMaps();
});
afterAll(() => a?.stop());

const CALLS = ['Called on', 'Company', 'Kind'];
async function withCalls() {
  const { who, goal } = await a.newcomer();
  const [main, call] = await Promise.all([a.add(who, 'Clients', COLUMNS, clients), a.add(who, 'Calls', CALLS, calls)]);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  return { who, goal, main, call };
}
async function replace(who: Workspace, source: string, file: string, bytes: Buffer) {
  const upload = await send(a.s, who, file, bytes, 2);
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: source, upload });
  return settled(a.s, who, source);
}

it('gives no name to another client when the ID it was approved with goes', async () => {
  const { who, goal, main, call } = await withCalls();
  await a.maps.approveSame(who, await a.naming(who, goal, call.table));
  await a.maps.save(who, { goal, note: 'First data map' });
  const page = await replace(
    who,
    main.source,
    'Clients.csv',
    csv(
      COLUMNS.slice(1),
      clients.map((c) => c.slice(1)),
    ),
  );
  await a.s.sources.settle(who, {
    id: main.source,
    change: page.change?.id ?? '',
    tables: (page.change?.tables ?? []).map((t) => ({
      id: t.id,
      missing: t.missing.map((m) => ({ name: m.name, now: null })),
      retyped: [],
      add: [],
    })),
  });
  expect((await settled(a.s, who, main.source)).status).toBe('ok');
  const now = await a.ready(who);
  expect(now.map.id).toBe('Accounts Ref');
  expect(now.joins[call.table]?.counted?.names).toMatchObject({ yes: 0, wait: 42 });
});

it('takes a decision only for the IDs that the person was looking at', async () => {
  const { who, goal } = await a.newcomer();
  // Two numbers for each client over the same range, so that one of either is always somebody's
  const two = clients.map((c, n) => [1000 + n, c[1], 1000 + ((n + 1) % clients.length), c[3], c[4], c[5]]);
  const [, { table }] = await Promise.all([a.add(who, 'Clients', COLUMNS, two), a.add(who, 'Calls', CALLS, calls)]);
  await a.maps.suggest(who, { goal });
  await a.ready(who);
  const seen = await a.naming(who, goal, table);
  await a.maps.change(who, { goal, change: { set: 'id', column: 'Accounts Ref' } });
  await a.ready(who);
  const late = 'Somebody changed how these names are matched. Look at them again, then decide.';
  expect(await fault(a.maps.decide(who, { ...seen, name: 'Birchalderr', record: '1001' }))).toBe(late);
  expect(await fault(a.maps.approveSame(who, seen))).toBe(late);
  expect((await a.maps.names(who, { table, state: 'yes', page: 0 })).total).toBe(0);
});

it('says that a table has several rows for a client as soon as it does, and restores no draft of somebody else', async () => {
  const { who, goal } = await a.newcomer();
  const tiers = clients.map((c, n) => [c[0], n % 2 ? 'Gold' : 'Blue']);
  const [, { table, source }] = await Promise.all([
    a.add(who, 'Clients', COLUMNS, clients),
    a.add(who, 'Tiers', ['Client ID', 'Tier'], tiers),
  ]);
  await a.maps.suggest(who, { goal });
  expect((await a.ready(who)).map.joins).toMatchObject([{ table, single: true, date: null }]);
  await a.maps.save(who, { goal, note: 'First data map' });
  await replace(who, source, 'Tiers.csv', csv(['Client ID', 'Tier'], [...tiers, ...tiers]));
  const page = await a.ready(who);
  expect(page).toMatchObject({ draft: null, map: { joins: [{ single: false }] } });
  expect(page.changed).toMatchObject([{ setting: 'Join: Tiers', after: expect.stringContaining('several rows') }]);
  expect(await a.maps.save(who, { goal, note: 'Several tiers' })).toEqual({ number: 2 });
  await a.ready(who);

  await a.maps.change(who, { goal, change: { set: 'owner', column: 'Company Name' } });
  expect(await fault(a.maps.restore(who, { goal, number: 1, seen: null }))).toMatch('Somebody changed this draft');
  const seen = (await a.maps.page(who)).draft?.at;
  expect(await a.maps.restore(who, { goal, number: 1, seen })).toEqual({ number: 3 });
  // What is restored is what somebody chose, and not what was counted then
  expect((await a.ready(who)).map.joins).toMatchObject([{ single: false }]);
});

it('keeps no count of rows that were replaced while it was counting', async () => {
  const { who, goal, call } = await withCalls();
  const work = {
    id: newId('job'),
    tenant: who,
    refs: { goal, find: [] },
    signal: new AbortController().signal,
    stage: <T>(_: string, run: () => Promise<T>) => run(),
    progress: () => {},
  };
  const { match } = matching(a.s.parts);
  await a.maps.change(who, { goal, change: { set: 'join-column', table: call.table, column: 'Kind' } });
  const { save } = (await match?.run(work)) ?? {};
  await replace(who, call.source, 'Calls.csv', csv(CALLS, [...calls, ['2025-03-01', 'Cedar Alder', 'a']]));
  await a.ready(who);
  await a.s.t.db.withTenant(who, async (tx) => save?.(tx));
  // The late one looks again, and does not put back what it saw
  expect((await a.ready(who)).joins[call.table]?.counted?.rows).toBe(calls.length + 1);
});

it('restores a map with a join that is off, and forgets the names of a main table that was removed', async () => {
  const { who, goal } = await a.newcomer();
  const [old, call] = await Promise.all([
    a.addFile(who, 'Old system', 'Clients.csv', csv(COLUMNS, clients)),
    a.add(who, 'Calls', CALLS, calls),
  ]);
  await a.maps.suggest(who, { goal, main: old.table });
  await a.ready(who);
  await a.maps.approveSame(who, await a.naming(who, goal, call.table));
  await a.maps.change(who, { goal, change: { set: 'join-on', table: call.table, on: false } });
  await a.maps.save(who, { goal, note: 'First data map' });
  await a.maps.change(who, { goal, change: { set: 'join-on', table: call.table, on: true } });
  await a.maps.undo(who, { ...(await a.naming(who, goal, call.table)), name: 'ALDERALDER LTD' });
  await a.maps.save(who, { goal, note: 'Calls too' });
  expect(await a.maps.restore(who, { goal, number: 1 })).toEqual({ number: 3 });
  const back = await a.ready(who);
  expect(back.map.joins[0]?.on).toBe(false);
  expect(back.joins[call.table]?.counted?.names?.yes).toBe(41);

  const now = await a.addFile(who, 'New system', 'Clients.csv', csv(COLUMNS, clients));
  // Two tables with one name say where they come from
  expect((await a.maps.page(who)).tables.map((t) => t.label).sort()).toEqual([
    'Calls',
    'Clients, from New system',
    'Clients, from Old system',
  ]);
  await a.maps.suggest(who, { goal, main: now.table });
  // The two hold the same clients, so one is suggested as more about the other
  await a.ready(who);
  await a.maps.change(who, { goal, change: { set: 'join-on', table: old.table, on: false } });
  await a.maps.save(who, { goal, note: 'From the new system' });
  await a.s.sources.remove(who, old.source);
  await a.s.t.asAdmin(
    (q) => q`update churngrid.sources set removed_at = now() - interval '31 days' where id = ${old.source}`,
  );
  await tidy(a.s.parts, new AbortController().signal);
  const left = () =>
    a.s.t.db.withTenant(who, (tx) => tx.select().from(schema.nameLinks).where(eq(schema.nameLinks.mainId, old.table)));
  expect(await left()).toEqual([]);
  // The version still says what it was, as far as anybody can know
  const { lines } = await a.maps.version(who, { number: 2 });
  expect(lines.find((l) => l.setting === 'Join: Calls')?.value).toContain('approvals that were deleted');
});

it('opens the page at once straight after twenty thousand names were approved', async () => {
  const { who, goal, call } = await withCalls();
  // As if the calls held that many, all of them the same as a client's
  await a.s.t.db.withTenant(who, (tx) =>
    tx.execute(sql`insert into churngrid.name_guesses (org_id, workspace_id, what, position, name, rows, close, records)
      select org_id, workspace_id, what, 1000 + n, 'Made up ' || n, 1, 'same', records
        from (select * from churngrid.name_guesses where close = 'same' limit 1) one, generate_series(1, 20000) n`),
  );
  expect(await a.maps.approveSame(who, await a.naming(who, goal, call.table))).toEqual({ approved: 20_041 });
  const began = performance.now();
  await a.maps.page(who);
  const { names, total } = await a.maps.names(who, { table: call.table, state: 'yes', page: 3 });
  expect({ names: names.length, total }).toEqual({ names: 20, total: 20_041 });
  // Compared one with each, they would take minutes
  expect(performance.now() - began).toBeLessThan(5000);
  expect(await a.maps.save(who, { goal, note: 'First data map' })).toEqual({ number: 1 });
});
