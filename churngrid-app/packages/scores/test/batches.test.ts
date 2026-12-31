import { createHash } from 'node:crypto';
import type { Value } from '@churngrid/contract';
import { eq, schema } from '@churngrid/db';
import { MOST_WAYS } from '@churngrid/sources';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { fault, looked, send, somebody, trail } from '../../sources/test/start.ts';
import { Batches, SingleScores, tidyBatches } from '../src/index.ts';
import { startScores } from './start.ts';

const { singleScores, uploads } = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let made: Awaited<ReturnType<typeof a.live>>;
let batches: Batches;
beforeAll(async () => {
  a = await startScores();
  batches = new Batches(a.engined, a.s.copies);
});
afterAll(() => a?.stop());

const GOOD = {
  ...{ 'Client ID': 'NEW-1', 'Company Name': 'Quayside Joinery Ltd', 'Support Plan': 'None', Seats: 12 },
  ...{ 'Client Since': '2025-03-14', 'Monthly Fee': 480 },
};
const lines = (...all: (object | string)[]) =>
  (async function* () {
    for (const each of all) yield Buffer.from(`${typeof each === 'string' ? each : JSON.stringify(each)}\n`);
  })();
const print = (text: string) => createHash('sha256').update(text).digest();
const together = (all: (object | string)[], retry?: { key: string; asked: string }, who = made.who) =>
  batches.send(who, {
    goal: made.goal,
    lines: lines(...all),
    again: retry && print(retry.key),
    retry: () => retry && { key: print(retry.key), asked: print(retry.asked) },
  });
const ended = async (id: string) => {
  await expect
    .poll(async () => (await batches.one(made.who, id)).status, { timeout: 60_000 })
    .toMatch(/^(done|failed)$/);
  return batches.one(made.who, id);
};
const read = (batch: string, more: { limit?: number; cursor?: string } = {}) =>
  batches.read(made.who, { goal: made.goal, batch, limit: 200, reasons: 'all', ...more });
/** Which of its files are in storage. */
const stored = async (batch: string) => {
  const all = ['records.jsonl', 'scores.parquet', 'scores.csv'] as const;
  const there = all.map((file) =>
    a.s.store.open(made.who, { kind: 'batch', batch, file }).then(
      () => [file],
      () => [],
    ),
  );
  return (await Promise.all(there)).flat();
};
const upload = async (name: string, head: string[], rows: Value[][]) => {
  const id = await send(a.s, made.who, name, csv(head, rows));
  await looked(a.s, made.who, id);
  return id;
};

it('scores each as it would be scored by itself, and says what is wrong with the others', async () => {
  made = await a.live();
  const rows = [{ 'Client Ref': 'NEW-2', 'Call Date': '2026-01-05', Minutes: 4 }];
  const second = { record: { ...GOOD, 'Client ID': 'NEW-2', Seats: 90 }, related: { Calls: rows } };
  const sent = await together([
    { record: GOOD },
    { record: { ...GOOD, 'Client ID': 'NEW-3', Seats: 'many' } },
    '',
    'not a record',
    second,
    { record: GOOD },
  ]);
  expect(sent).toMatchObject({ batch_id: expect.stringMatching(/^bat_/), records: 5 });
  // The worker may have begun already
  expect(sent.status).toMatch(/^(waiting|running)$/);
  await ended(sent.batch_id);
  const all = await read(sent.batch_id);
  expect(all).toMatchObject({ status: 'done', records: 5, scored: 2, model_version: 1, model_tested: true });
  expect(all.next_cursor).toBeNull();
  expect(all.results.map(({ row, record_id, problems }) => [row, record_id, problems?.[0]])).toEqual([
    [1, 'NEW-1', undefined],
    [2, 'NEW-3', { field: 'Seats', message: 'Enter a number.' }],
    [4, null, { field: null, message: 'This is not JSON.' }],
    [5, 'NEW-2', undefined],
    [6, 'NEW-1', { field: null, message: 'This ID was sent before, as number 1.' }],
  ]);
  const single = new SingleScores(a.engined, a.s.copies);
  for (const [at, one] of [
    [0, { record: GOOD, related: {} }],
    [3, second],
  ] as const) {
    const alone = await single.score(made.who, { sent: one });
    const own = all.results[at];
    expect(own).toMatchObject({ band: alone.band, warnings: alone.warnings });
    expect(own?.probability).toBeCloseTo(alone.chance, 3);
    expect(own?.reasons?.map((r) => [r.fact, r.value]).sort()).toEqual(
      alone.reasons.map((r) => [r.fact, r.value]).sort(),
    );
    expect(own?.value_at_risk?.amount).toBe(Math.round(alone.value ?? 0));
  }
  // The two that were asked for here, and none of those sent together
  const kept = await a.s.t.db.withTenant(made.who, (tx) => tx.select().from(singleScores));
  expect(kept).toHaveLength(2);

  const first = await read(sent.batch_id, { limit: 2 });
  expect(first.next_cursor).toBe('2');
  const next = await read(sent.batch_id, { limit: 3, cursor: '2' });
  expect([...first.results, ...next.results]).toEqual(all.results);
  expect(next.next_cursor).toBeNull();
  // Reading it is written down once, however many pages it has
  expect((await trail(a.s, made.who)).filter((t) => t.includes('sent together read'))).toHaveLength(1);
});

it('says of one way too many to write an ID that it is, and scores the others (FR-175)', async () => {
  const ids = Array.from({ length: MOST_WAYS + 2 }, (_, i) => `NEW${'-'.repeat(i)}5`);
  const { batch_id: id } = await together([...ids, 'NEW-6'].map((id) => ({ record: { ...GOOD, 'Client ID': id } })));
  await ended(id);
  const { scored, results } = await read(id);
  expect(scored).toBe(MOST_WAYS + 1);
  const message = 'This ID was sent in 20 other ways already. Write it as it is in your data.';
  expect(results.slice(MOST_WAYS, MOST_WAYS + 3)).toMatchObject([
    { record_id: null, problems: [{ field: 'Client ID', message }] },
    { record_id: null, problems: [{ field: 'Client ID', message }] },
    { record_id: 'NEW-6' },
  ]);
});

it('does nothing twice for a request that is sent again (FR-121)', async () => {
  const retry = { key: 'nightly', asked: 'one' };
  const all = [{ record: { ...GOOD, 'Client ID': 'AGAIN' } }];
  const [one, two] = await Promise.all([together(all, retry), together(all, retry)]);
  expect(two.batch_id).toBe(one.batch_id);
  await ended(one.batch_id);
  expect(await together(all, retry)).toMatchObject({ batch_id: one.batch_id, status: 'done' });
  // However many are waiting, and whatever is live
  await a.s.t.asAdmin((sql) => sql`update churngrid.model_versions set stage = 'retired' where stage = 'live'`);
  expect(await together(all, retry)).toMatchObject({ batch_id: one.batch_id });
  await a.s.t.asAdmin((sql) => sql`update churngrid.model_versions set stage = 'live' where stage = 'retired'`);
  expect(await fault(together(all, { ...retry, asked: 'two' }))).toContain('was sent with a different request');
  expect((await batches.list(made.who, { goal: made.goal })).files.filter((f) => f.id === one.batch_id)).toHaveLength(
    1,
  );
  expect(await stored(one.batch_id)).toHaveLength(3);
});

it('takes ten at once and no more, however they arrive', async () => {
  const all = Array.from({ length: 12 }, (_, n) => together([{ record: { ...GOOD, 'Client ID': `W-${n}` } }]));
  const done = await Promise.allSettled(all);
  const refused = done.flatMap((d) => (d.status === 'rejected' ? [String(d.reason.message)] : []));
  // The worker may have finished some meanwhile
  expect(refused.length).toBeLessThanOrEqual(2);
  for (const why of refused) expect(why).toContain('10 files or batches are waiting');
  await Promise.all(done.flatMap((d) => (d.status === 'fulfilled' ? [ended(d.value.batch_id)] : [])));

  // Those that no worker will ever finish
  const stuck = (from: number, to: number) =>
    a.s.t.asAdmin(
      (sql) => sql`insert into churngrid.batches (id, org_id, workspace_id, goal_id, person, route, job_id)
      select 'bat_' || lpad(n::text, 26, '0'), ${made.who.orgId}, ${made.who.workspaceId}, ${made.goal}, 'nobody', 'test', 'none'
      from generate_series(${from}::int, ${to}::int) n`,
    );
  await stuck(1, 9);
  const late = batches.send(made.who, {
    goal: made.goal,
    lines: (async function* () {
      yield Buffer.from(`${JSON.stringify({ record: GOOD })}\n`);
      // There was room when it began
      await stuck(10, 10);
    })(),
    again: undefined,
    retry: () => undefined,
  });
  expect(await fault(late)).toContain('10 files or batches are waiting');
  expect(await fault(together([{ record: GOOD }]))).toContain('10 files or batches are waiting');
  await a.s.t.asAdmin((sql) => sql`delete from churngrid.batches where job_id = 'none'`);
  await ended((await together([{ record: GOOD }])).batch_id);
});

it('keeps nothing of what it refuses', async () => {
  const written = vi.spyOn(a.engined.store, 'write');
  await expect(together([{ record: { Seats: 1 } }, '[]'])).rejects.toMatchObject({
    kind: 'the-record-has-problems',
    errors: [{ field: 'Client ID', message: 'Line 1: Every record needs an ID.' }, { message: /^Line 2: / }],
  });
  expect(await fault(together([]))).toBe('Send a line of JSON for each record.');
  const broken = batches.send(made.who, {
    goal: made.goal,
    lines: (async function* () {
      yield Buffer.from(`${JSON.stringify({ record: GOOD })}\n`);
      throw new Error('The connection was lost');
    })(),
    retry: () => undefined,
  });
  await expect(broken).rejects.toThrow('The connection was lost');
  const tried = written.mock.calls.map(([, item]) => (item.kind === 'batch' ? item.batch : ''));
  written.mockRestore();
  expect(tried).toHaveLength(3);
  for (const batch of tried) expect(await stored(batch)).toEqual([]);
  const left = await a.s.t.asAdmin((sql) => sql`select id from churngrid.batches where job_id is null`);
  expect(left).toHaveLength(0);
});

it('scores the rows of a file by the names of its columns (FR-91)', async () => {
  const id = await upload(
    'new leads.csv',
    ['client id', 'Company Name', 'SEATS', 'Client Since', 'Monthly Fee', 'Colour'],
    [
      ['F-1', '=cmd()', 12, '2025-03-14', 480, 'red'],
      ['F-2', 'Fern Ltd', 'many', '2025-03-14', 480, 'red'],
      ['', 'Nobody Ltd', 3, '2025-03-14', 480, 'red'],
      ['F-1', 'Twice Ltd', 3, '2025-03-14', 480, 'red'],
      ['F-5', 'Hazel Ltd', 3, '2025-03-14', 480, 'red'],
    ],
  );
  const { id: file } = await batches.file(made.who, { goal: made.goal, upload: id });
  expect((await batches.list(made.who, { goal: made.goal })).main).toEqual({ table: 'Clients', id: 'Client ID' });
  const page = await ended(file);
  expect(page).toMatchObject({
    ...{ name: 'new leads.csv', status: 'done', records: 5, person: made.who.actor.id },
    result: { version: 1, scored: 2, missing: ['Support Plan'], unused: ['Colour'], sheet: null, others: ['Calls'] },
  });
  expect(page.result?.riskiest.map((r) => r.id).sort()).toEqual(['F-1', 'F-5']);
  // As a spreadsheet numbers them, with the headings in the first
  expect(page.result?.wrong.map((w) => [w.row, w.problems[0]?.message])).toEqual([
    [3, 'Enter a number.'],
    [4, 'Every row needs an ID.'],
    [5, 'This ID was sent before, as number 2.'],
  ]);
  let text = '';
  for await (const piece of await batches.copy(made.who, file)) text += Buffer.from(piece).toString('utf8');
  const [head, first, ...others] = text.split('\r\n');
  expect(head).toMatch(/^\ufeffrow,record_id,name,probability,band/);
  expect(first).toMatch(/^2,F-1,'=cmd\(\),0\.\d{4},(high|medium|low),/);
  expect(others).toHaveLength(4);
  const [used] = await a.s.t.db.withTenant(made.who, (tx) => tx.select().from(uploads).where(eq(uploads.id, id)));
  expect(used?.expiresAt.getTime()).toBeLessThan(Date.now());
  expect(await fault(batches.file(made.who, { goal: made.goal, upload: id }))).toBeDefined();
  // Nothing in the trail names anybody, or the file
  expect((await trail(a.s, made.who)).join()).not.toMatch(/F-1|Fern|leads/);

  const other = await upload('other.csv', ['Number', 'Seats'], [['F-1', 3]]);
  await expect(batches.file(made.who, { goal: made.goal, upload: other })).rejects.toMatchObject({
    errors: [{ field: 'file', message: expect.stringContaining('No column is called “Client ID”') }],
  });
});

it('is known to its own workspace only, and all of it goes when somebody says so or after a week', async () => {
  const [one, two] = [await together([{ record: GOOD }]), await together([{ record: GOOD }])];
  const stranger = await somebody(a.s.t.db);
  for (const work of [
    () => batches.one(stranger, one.batch_id),
    () => batches.copy(stranger, one.batch_id),
    () => batches.remove(stranger, one.batch_id),
  ])
    expect(await fault(work())).toContain('This is not here.');
  await batches.remove(made.who, one.batch_id);
  await ended(two.batch_id);
  expect(await fault(batches.one(made.who, one.batch_id))).toContain('This is not here.');
  await a.s.t.asAdmin((sql) => sql`update churngrid.batches set until = now() where id = ${two.batch_id}`);
  expect(await fault(batches.one(made.who, two.batch_id))).toContain('deleted after 7 days');
  await tidyBatches(a.s.parts, new AbortController().signal);
  await expect
    .poll(async () => [...(await stored(one.batch_id)), ...(await stored(two.batch_id))], { timeout: 20_000 })
    .toEqual([]);
});
