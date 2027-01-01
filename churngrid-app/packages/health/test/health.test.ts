/** Data health with everything behind it: a version that is live, and then files with faults in them. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { clients, HEAD } from '../../models/test/clients.ts';
import { CALLS, COUNT, calls } from '../../scores/test/calls.ts';
import { startScores } from '../../scores/test/start.ts';
import { answer, fault, looked, send, settled, trail, type Workspace } from '../../sources/test/start.ts';
import { Health } from '../src/index.ts';

let a: Awaited<ReturnType<typeof startScores>>;
let health: Health;
let who: Workspace;
let goal: string;
beforeAll(async () => {
  a = await startScores();
  health = new Health(a.s.parts, a.s.copies);
});
afterAll(() => a?.stop());
const replace = async (name: string, head: string[], rows: unknown[][]) => {
  const id = (await a.s.sources.list(who)).sources.find((s) => s.name === name)?.id ?? '';
  const upload = await send(a.s, who, `${name}.csv`, csv(head, rows));
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id, upload });
  return settled(a.s, who, id);
};
const titles = async () => (await health.page(who)).found?.problems.map((p) => p.title);

const THEIRS = HEAD.slice(0, -1);
const [ID, PLAN, SINCE, LEFT] = ['Client ID', 'Support Plan', 'Client Since', 'Leaving Date'].map((c) =>
  THEIRS.indexOf(c),
) as [number, number, number, number];
const day = (from: number) => new Date(Date.now() + from * 86_400_000).toISOString().slice(0, 10);
/** One client, once more or for the first time, without a plan. */
const again = (row: unknown[] | undefined, since: string, id = row?.[ID]) =>
  Object.assign([...(row ?? [])], { [ID]: id, [PLAN]: null, [SINCE]: since, [LEFT]: null });

it('finds nothing in data that is as it should be', async () => {
  ({ who, goal } = await a.live());
  const { live, found } = await health.page(who);
  expect(live).toEqual({ number: 1, map: 1 });
  expect(found).toMatchObject({ map: 1, problems: [], uncounted: [], large: null });
  expect(found?.sources).toMatchObject([
    { name: 'Clients', status: 'ok', late: false },
    { name: 'Calls', late: false },
  ]);
  expect(found?.cells?.filled).toBe(found?.cells?.all);
  expect(found?.rows).toEqual({ all: COUNT * 4, matched: COUNT * 4 });
  expect(found?.ideas).toEqual(['invoices', 'usage', 'satisfaction']);
});

it('says what is wrong, for how many who are still clients, and who they are', async () => {
  const rows = clients({ count: COUNT }).map((r) => r.slice(0, -1));
  const [staying, gone] = [rows.filter((r) => r[LEFT] === null), rows.filter((r) => r[LEFT] !== null)];
  const some = staying.slice(0, 14);
  for (const row of [...some, gone[0]]) if (row) row[PLAN] = null;
  // A name that a spreadsheet would run (T-4)
  if (some[4]) some[4][THEIRS.indexOf('Company Name')] = '=1+1';
  // The first of them is there once more with nothing missing, and so is not a gap
  const whole = Object.assign([...(some[0] ?? [])], { [PLAN]: 'Basic' });
  // One came back last week and is a client again. Another only begins next year, and is not one yet
  const back = again(gone[1], day(-7));
  const more = [whole, back, again(gone[1], day(300), 'C-9999')];
  await replace('Clients', THEIRS, [...rows, ...more]);
  await replace('Calls', CALLS, [...calls(), ['c 99999', '2026-01-05', 3], [null, '2026-01-05', 3]]);
  await a.ready(who);
  // The version leans on the plan most of all. Two rows of calls are next to nothing
  expect(await titles()).toEqual([
    '“Support Plan” is blank for 14 clients',
    '2 rows in Calls have no client',
    '2 clients appear more than once',
  ]);
  const { found } = await health.page(who);
  expect((found?.cells?.all ?? 0) - (found?.cells?.filled ?? 0)).toBe(14);
  expect(found?.rows).toEqual({ all: COUNT * 4 + 2, matched: COUNT * 4 });

  await a.scored(who);
  const form = { goal, column: 'Support Plan' };
  const [first, second] = [
    await health.concerned(who, { ...form, page: 0 }),
    await health.concerned(who, { ...form, page: 1 }),
  ];
  expect([first.found, first.rows.length, second.rows.length]).toEqual([14, 12, 2]);
  const all = [...first.rows, ...second.rows];
  expect(all.map((r) => r.id).toSorted()).toEqual([...some.slice(1), back].map((r) => String(r[ID])).toSorted());
  const chances = all.map((r) => r.risk?.chance ?? -1);
  expect(chances).toEqual(chances.toSorted((x, y) => y - x));
  expect(chances.at(-1)).toBeGreaterThan(0);
  const twice = await health.concerned(who, { goal, page: 0 });
  expect(twice.rows.map((r) => r.id).toSorted()).toEqual([whole, back].map((r) => String(r[ID])).toSorted());

  const { csv: text, ...many } = await health.copy(who, form);
  expect(many).toEqual({ rows: 14, all: 14 });
  // Whoever is first can be the one whose name looks like a formula
  const called = all[0]?.name?.replace(/^=/, "'=");
  expect(text.split('\r\n').slice(0, 2)).toEqual([
    'record_id,name,account_manager',
    `${all[0]?.id},${called},${all[0]?.owner ?? ''}`,
  ]);
  expect(text.split('\r\n')).toHaveLength(15);
  expect(text).toContain(`\r\n${some[4]?.[ID]},'=1+1,`);
  expect((await trail(a.s, who)).filter((e) => e.startsWith('A list'))).toEqual([
    'A list copied as CSV: records with a gap in one column',
  ]);
  expect(await fault(health.concerned(who, { goal, column: 'Seats', page: 0 }))).toMatch('Nobody is on this list');
});

it('goes by what is saved, and still checks what the live version needs', async () => {
  const before = await titles();
  await a.maps.change(who, { goal, change: { set: 'use', column: 'Support Plan', use: 'after' } });
  await a.ready(who);
  expect(await titles()).toEqual(before);
  await a.maps.save(who, { goal, note: 'Without the plan' });
  await a.ready(who);
  const { live, found } = await health.page(who);
  expect([live?.map, found?.map]).toEqual([1, 2]);
  expect(found?.problems.map((p) => p.title)).toEqual(before);
  expect((await health.concerned(who, { goal, column: 'Support Plan', map: 1, page: 0 })).found).toBe(14);
  expect(await fault(health.concerned(who, { goal, column: 'Support Plan', map: 3, page: 0 }))).toMatch('Nobody is on');
});

it('says that a source has stopped, and then what the live version can no longer find', async () => {
  const rows = clients({ count: COUNT }).map((r) => r.slice(0, -1).filter((_, n) => n !== PLAN));
  const page = await replace(
    'Clients',
    THEIRS.filter((_, n) => n !== PLAN),
    rows,
  );
  expect(page.status).toBe('changed');
  // The last good copy is still in use, with everything that was wrong with it
  expect((await titles())?.slice(0, 2)).toEqual(['Clients has stopped', '“Support Plan” is blank for 14 clients']);
  await a.s.sources.settle(who, answer(page));
  await settled(a.s, who, page.id);
  await a.ready(who);
  const { found } = await health.page(who);
  expect(found?.problems[0]).toMatchObject({
    ...{ kind: 'gone', title: '“Support Plan” is no longer in Clients', page: 'train', button: 'Open Train' },
  });
});

it('sees that a step of the recipe has lost its column, which the data map knows nothing of', async () => {
  const page = await replace(
    'Calls',
    CALLS.slice(0, -1),
    calls().map((row) => row.slice(0, -1)),
  );
  await a.s.sources.settle(who, answer(page));
  await settled(a.s, who, page.id);
  await a.ready(who);
  const { found } = await health.page(who);
  expect(found?.problems.find((p) => p.title === '“Minutes” is no longer in Calls')).toMatchObject({
    ...{ kind: 'gone', page: 'recipe', button: 'Open the recipe' },
    text: expect.stringContaining('Nobody can be scored'),
  });
});

it('has nothing to check without a data map, and nothing for another organisation', async () => {
  const { who: other } = await a.newcomer();
  expect(await health.page(other)).toMatchObject({ live: null, found: null, working: false });
  expect(await fault(health.page(other, goal))).toBeTruthy();
  expect(await fault(health.copy(other, { goal }))).toBeTruthy();
});
