import { newId } from '@churngrid/contract';
import { and, eq, schema, sql } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { History, type TableRead } from '@churngrid/models';
import { fingerprintOf, save, version } from '@churngrid/settings';
import { Copies, placeOf, readManifest } from '@churngrid/sources';
import { makeMember } from '@churngrid/testing';
import { Webhooks } from '@churngrid/webhooks';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { csv } from '../../maps/test/start.ts';
import { fault, looked, send, settled, somebody, type Workspace } from '../../sources/test/start.ts';
import { allWork, Comparing, Lists, lastScore, scoreDue } from '../src/index.ts';
import { bandOf } from '../src/words.ts';
import { scoreAll } from '../src/work.ts';
import { CALLS, COUNT, calls } from './calls.ts';
import { ADDRESS, startScores } from './start.ts';

const { datasets, jobs, ledgerEntries, modelVersions, notifications, runs, scores, snapshots, webhookCalls } = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let made: Awaited<ReturnType<typeof a.live>>;
beforeAll(async () => {
  a = await startScores();
});
afterAll(() => a?.stop());
const entries = (who: Workspace, type: string) =>
  inside(who, (tx) =>
    tx
      .select({ text: ledgerEntries.text, ref: ledgerEntries.ref })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.type, type))
      .orderBy(ledgerEntries.seq),
  );
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);

it('scores everyone when a version goes live, and shows who to contact first and why', async () => {
  made = await a.live();
  const { who, page } = made;
  expect(page).toMatchObject({ live: 1, working: false, before: null, renewals: null, scoring: { problem: null } });
  const { run } = page;
  expect(run).toMatchObject({ version: 1, tested: true, why: 'A version going live', person: who.actor.id });
  expect(page.squares).toHaveLength(run?.records ?? 0);
  expect(page.squares.filter((s) => s.band === 'high')).toHaveLength(run?.high ?? 0);
  expect(page.first).toHaveLength(7);
  // By what could be lost, and not by chance alone
  const values = page.first.map((r) => r.value ?? 0);
  expect(values).toEqual([...values].sort((x, y) => y - x));
  expect(page.first.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(page.first[0]?.value).toBeCloseTo((page.first[0]?.chance ?? 0) * (page.first[0]?.money ?? 0) * 12, 4);
  expect(run?.value).toBeCloseTo(
    page.squares.reduce((sum, s) => sum + (s.value ?? 0), 0),
    3,
  );
  expect(page.first[0]?.reasons.length).toBeGreaterThan(1);
  expect(await entries(who, 'scores.run')).toEqual([
    { text: `${run?.records} records scored with version 1, ${run?.high} at high risk`, ref: run?.id },
  ]);
});

it('gives one record the score of the last run, or says why it has none', async () => {
  const { who, goal, page } = made;
  const [first] = page.first;
  if (!first) throw new Error('Nobody was scored');
  const one = (record: string, of = goal) => lastScore(a.s.parts.db, who, { goal: of, record });
  expect(await one(first.id)).toEqual({
    id: page.run?.id,
    chance: first.chance,
    band: first.band,
    reason: first.reasons.find((r) => r.points > 0)?.label ?? null,
    value: first.value,
    version: 1,
    tested: true,
  });
  expect(await one('nobody')).toMatchObject({ problem: expect.stringMatching(/^No client with this ID/) });
  const other = await somebody(a.s.t.db);
  expect(await lastScore(a.s.parts.db, other, { goal, record: first.id })).toEqual({
    problem: expect.stringMatching(/^No version is live/),
  });
  // Another version went live a moment ago, and has yet to score everyone
  const another = newId('modelVersion');
  const swap = (from: string, to: string) =>
    a.s.t.asAdmin(async (admin) => {
      await admin`update churngrid.model_versions set stage = ${from} where goal_id = ${goal} and number = 1`;
      if (to)
        await admin`insert into churngrid.model_versions
          select (jsonb_populate_record(v, jsonb_build_object('id', ${another}::text, 'number', 2, 'stage', ${to}::text))).*
          from churngrid.model_versions v where goal_id = ${goal} and number = 1`;
    });
  await swap('retired', 'live');
  expect(await one(first.id)).toMatchObject({ chance: first.chance, version: 1 });
  await a.s.t.asAdmin((admin) => admin`delete from churngrid.model_versions where id = ${another}`);
  await swap('live', '');
});

it('finds, filters and sorts', async () => {
  const { who } = made;
  const all = { search: '', sort: 'rank', down: false, page: 0 } as const;
  const first = await a.scores.clients(who, all);
  expect(first.rows.map((r) => r.rank)).toEqual(Array.from({ length: 15 }, (_, n) => n + 1));
  expect(first.found).toBe(made.page.run?.records);
  const second = await a.scores.clients(who, { ...all, page: 1 });
  expect(second.rows[0]?.rank).toBe(16);
  const one = first.rows[3];
  expect((await a.scores.clients(who, { ...all, search: ` ${one?.name.toUpperCase()} ` })).rows[0]).toEqual(one);
  // Not a pattern
  expect((await a.scores.clients(who, { ...all, search: '%' })).found).toBe(0);
  for (const band of ['high', 'medium', 'low'] as const) {
    const { rows, found } = await a.scores.clients(who, { ...all, band });
    expect(rows.every((r) => r.band === band)).toBe(true);
    if (band === 'high') expect(found).toBe(made.page.run?.high);
  }
  const likely = await a.scores.clients(who, { ...all, sort: 'chance', down: true });
  const chances = likely.rows.map((r) => r.chance);
  expect(chances).toEqual([...chances].sort((x, y) => y - x));
});

it('shows one client with every reason and its own rows, and writes down that it was opened', async () => {
  const { who, page } = made;
  const { id = '', chance = 0 } = page.first[0] ?? {};
  const client = await a.scores.client(who, { record: id });
  expect(client.client.chance).toBe(chance);
  // The start and every push add up to the chance (FR-87)
  const sum = client.client.reasons.reduce((all, r) => all + r.points, client.client.starting_point * 100);
  expect(sum).toBeCloseTo(chance * 100, 3);
  expect(client).toMatchObject({ changed: null, other: null, past: [{ version: 1 }] });
  const rows = await a.scores.rows(who, { record: id });
  expect(rows.main).toEqual(
    expect.arrayContaining([
      { column: 'Client ID', value: id, use: 'show' },
      { column: 'Company Name', value: client.client.name, use: 'show' },
      { column: 'Leaving Date', value: null, use: 'outcome' },
    ]),
  );
  // Matched by an ID that is written in another way, and kept by a column that is not the client's own ID
  expect(rows.tables).toMatchObject([{ name: 'Calls', more: false, known: true, byName: false }]);
  const [table] = rows.tables;
  expect(table?.rows).toHaveLength(4);
  expect(new Set(table?.rows.map((r) => r[table.columns.indexOf('Client Ref')]))).toEqual(
    new Set([`c ${id.slice(2)}`]),
  );
  const days = table?.rows.map((r) => String(r[table.columns.indexOf('Call Date')])) ?? [];
  expect(days).toEqual([...days].sort().reverse());

  // Every call once and on its day, and the score of today
  const timeline = await a.scores.timeline(who, { record: id });
  const callDays = timeline.past.flatMap((e) => (e.kind === 'row' ? [e.day] : []));
  expect(callDays).toEqual(days);
  expect(timeline.past.filter((e) => e.kind === 'score')).toMatchObject([{ chance, version: 1, days: 1 }]);
  expect(timeline).toMatchObject({ rowsKept: true, undated: [], tables: [{ name: 'Calls', cut: false, blank: 0 }] });

  expect(await entries(who, 'record.viewed')).toEqual([
    { text: 'One record opened', ref: id },
    { text: 'The rows of one record opened', ref: id },
    { text: 'The timeline of one record opened', ref: id },
  ]);
  expect(await fault(a.scores.client(who, { record: 'C-0' }))).toBe('No client with this ID was scored here.');
  expect(await a.scores.rows(who, { record: 'C-0' })).toEqual({ day: null, main: [], tables: [] });
  expect(await fault(a.scores.timeline(who, { record: 'C-0' }))).toBe('No client with this ID was scored here.');
  expect(await entries(who, 'record.viewed')).toHaveLength(3);
});

it('keeps everything from another workspace', async () => {
  const { page } = made;
  const stranger = await somebody(a.s.t.db);
  const run = page.run?.id ?? '';
  expect(await fault(a.scores.client(stranger, { goal: made.goal, record: page.first[0]?.id ?? '' }))).toBeDefined();
  expect(await fault(a.scores.timeline(stranger, { goal: made.goal, record: page.first[0]?.id ?? '' }))).toBeDefined();
  expect(await fault(a.scores.run(stranger, { run }))).toBe('There is no such run here.');
  expect(await fault(a.scores.copy(stranger, { run }))).toBe('There is no such run here.');
  expect(await inside(stranger, (tx) => tx.select().from(scores))).toEqual([]);
  // Nor straight from the part for this month
  const part = await inside(made.who, (tx) =>
    tx
      .execute(sql.raw(`select 1 from churngrid.scores_${new Date().toISOString().slice(0, 7).replace('-', '_')}`))
      .then(
        () => 'read',
        () => 'refused',
      ),
  ).catch(() => 'refused');
  expect(part).toBe('refused');
  expect(await a.s.t.asAdmin((admin) => admin`select * from churngrid.unprotected()`)).toHaveLength(0);
});

it('scores by hand, after a sync and every day, and compares runs of one version only', async () => {
  const { who, goal } = made;
  const { run: before, first } = made.page;
  // As if it had been yesterday
  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.runs set day = (day::date - 1)::text where id = ${before?.id ?? ''}`,
  );
  const both = await Promise.allSettled([a.scores.scoreEveryone(who, { goal }), a.scores.scoreEveryone(who, { goal })]);
  expect(both.some((b) => b.status === 'fulfilled')).toBe(true);
  let page = await a.scored(who);
  expect(page.run).toMatchObject({ why: 'By hand', high: before?.high });
  expect(page.before).toEqual({ day: page.trend[0]?.day, high: before?.high });
  expect(page.trend).toHaveLength(2);
  expect(page.first.every((r) => r.change !== null && Math.abs(r.change) < 0.2)).toBe(true);
  const client = await a.scores.client(who, { record: first[0]?.id ?? '' });
  expect(client.changed?.chance).toBe(first[0]?.chance);
  expect(client.past).toHaveLength(2);
  // Only the newest run still has everybody's rows
  const kept = await inside(who, (tx) => tx.select({ id: runs.id, rows: runs.rows }).from(runs));
  expect(kept.filter((r) => r.rows).map((r) => r.id)).toEqual([page.run?.id]);

  // Already done today
  const morning = new Date(`${new Date().toISOString().slice(0, 10)}T09:00:00Z`);
  const count = () => inside(who, (tx) => tx.$count(jobs, and(eq(jobs.kind, 'score'))));
  const jobsBefore = await count();
  await scoreDue(a.s.t.db, morning);
  expect(await count()).toBe(jobsBefore);
  await a.s.t.asAdmin((admin) => admin`update churngrid.jobs set created_at = created_at - interval '1 day'`);
  // Too early for the copies of the night
  await scoreDue(a.s.t.db, new Date(`${morning.toISOString().slice(0, 10)}T03:00:00Z`));
  expect(await count()).toBe(jobsBefore);
  await scoreDue(a.s.t.db, morning);
  await scoreDue(a.s.t.db, morning);
  expect(await count()).toBe(jobsBefore + 1);
  page = await a.scored(who);
  expect(page.run?.why).toBe('The daily run');

  const list = await a.scores.runs(who, { page: 0 });
  // Pressing twice at once is one run
  expect(list.found).toBe(3);
  expect(list.runs[0]).toMatchObject({ id: page.run?.id, version: 1 });
  const { csv, rows } = await a.scores.copy(who, { run: page.run?.id ?? '' });
  expect(rows).toBe(page.run?.records);
  expect(csv.split('\r\n')).toHaveLength(rows + 1);
  expect(csv.split('\r\n')[1]).toMatch(
    /^C-\d+,Client \d+ Ltd,0\.\d{4},(high|medium|low),[\d.]+,"?\w.*\([+-]\d.*,1,yes,\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d$/,
  );
  // A name that a spreadsheet would run is only text there (T-4)
  await a.s.t.asAdmin((sql) => sql`update churngrid.scores set name = '=1+1' where run_id = ${page.run?.id ?? ''}`);
  expect((await a.scores.copy(who, { run: page.run?.id ?? '' })).csv.split('\r\n')[1]).toMatch(/^C-\d+,'=1\+1,/);
});

it('tells in one call how many became high risk, and where to ask who they are', async () => {
  const { who, goal } = made;
  await inside(who, (tx) => save(tx, who, goal, 'bands', { body: { high: 0.05, medium: 0.02 }, note: 'Lower' }));
  const { id } = await new Webhooks({
    ...a.s.parts,
    outside: { connect: async () => ({ destroy() {} }) } as unknown as Outside,
  }).add(who, {
    url: 'https://hooks.harbour.example/churngrid',
    events: ['score.high', 'run.finished'],
  });
  const told = async () => {
    const calls = await inside(who, (tx) =>
      tx.select().from(webhookCalls).where(eq(webhookCalls.webhookId, id)).orderBy(webhookCalls.eventId),
    );
    await a.s.t.asAdmin((admin) => admin`delete from churngrid.webhook_calls`);
    return calls.map((c) => JSON.parse(c.body ?? '') as { type: string; data: Record<string, unknown> });
  };
  const again = async () => {
    await a.scores.scoreEveryone(who, { goal });
    return a.scored(who);
  };
  // Only the band has moved, and nobody's chance
  let page = await again();
  expect(page.run?.high).toBeGreaterThan(3);
  expect(await told()).toMatchObject([{ type: 'run.finished', data: { run_id: page.run?.id, high: page.run?.high } }]);

  const some = page.first.filter((f) => f.band === 'high').slice(0, 3);
  await a.s.t.asAdmin(
    (admin) =>
      admin`update churngrid.scores set chance = 0.01 where run_id = ${page.run?.id ?? ''} and record_id = any(${some.map((s) => s.id)})`,
  );
  page = await again();
  const calls = await told();
  const [high, finished] = ['score.high', 'run.finished'].map((type) => calls.find((c) => c.type === type));
  const list = `${ADDRESS}/v1/goals/${goal}/runs/${page.run?.id}/scores?became_high=true`;
  expect(high).toMatchObject({
    type: 'score.high',
    data: { run_id: page.run?.id, became_high: 3, model_version: 1, model_tested: true, list },
  });
  expect(finished?.type).toBe('run.finished');
  const { scores: newly } = await new Lists(a.s.t).scores(who, { goal, run: 'latest', became_high: 'true', limit: 50 });
  expect(newly.map((s) => s.record_id)).toEqual(some.map((s) => s.id));
  page = await again();
  expect((await told()).map((c) => c.type)).toEqual(['run.finished']);

  // High risk began elsewhere in the run before
  const top = page.first.reduce((a, b) => (b.chance > a.chance ? b : a));
  const before = (line: number, chance: number) =>
    a.s.t.asAdmin(async (admin) => {
      await admin`update churngrid.runs set high = ${line} where id = ${page.run?.id ?? ''}`;
      await admin`update churngrid.scores set chance = ${chance}
        where run_id = ${page.run?.id ?? ''} and record_id = ${top.id}`;
    });
  // Below that line then, and above both now
  await before(top.chance * 0.9, top.chance * 0.5);
  page = await again();
  expect((await told()).find((c) => c.type === 'score.high')?.data).toMatchObject({ became_high: 1 });
  // At high risk by the line of then
  await before(0.03, 0.04);
  await again();
  expect((await told()).map((c) => c.type)).toEqual(['run.finished']);
});

it('gets there when a run fails half way, and when two are asked for at once', async () => {
  const { who, goal } = made;
  // The database refuses the first scores that are written, and nothing after that
  await a.s.t.asAdmin(async (admin) => {
    await admin`create sequence churngrid.tried`;
    await admin`grant usage on sequence churngrid.tried to churngrid_app`;
    await admin.unsafe(`create function churngrid.refuse_once() returns trigger language plpgsql as $$
      begin if nextval('churngrid.tried') = 1 then raise exception 'Not now'; end if; return null; end $$`);
    await admin`create trigger refuse_once after insert on churngrid.scores for each statement
      execute function churngrid.refuse_once()`;
  });
  const before = await inside(who, (tx) => tx.$count(runs));
  await a.scores.scoreEveryone(who, { goal });
  await expect
    .poll(() => a.s.t.asAdmin((admin) => admin`select last_value, is_called from churngrid.tried`), {
      timeout: 60_000,
    })
    .toMatchObject([{ is_called: true }]);
  await inside(who, (tx) => scoreAll(tx, who, goal, 'sync'));
  const page = await a.scored(who);
  await a.s.t.asAdmin(async (admin) => {
    await admin`drop trigger refuse_once on churngrid.scores`;
    await admin`drop function churngrid.refuse_once()`;
    await admin`drop sequence churngrid.tried`;
  });
  expect(page.scoring.problem).toBeNull();
  expect(page.squares).toHaveLength(page.run?.records ?? 0);
  expect(await inside(who, (tx) => tx.$count(runs))).toBeGreaterThan(before);
  const kept = await inside(who, (tx) => tx.select({ id: runs.id }).from(runs).where(sql`rows is not null`));
  expect(kept).toEqual([{ id: page.run?.id }]);
  expect((await a.scores.rows(who, { record: page.first[0]?.id ?? '' })).tables[0]?.rows).toHaveLength(4);
});

it('tells people when it does not finish, until it has', async () => {
  const { who, goal } = made;
  await makeMember(a.s.t, who.orgId, 'analyst');
  const told = () =>
    inside(who, (tx) =>
      tx.select({ over: notifications.overAt }).from(notifications).where(eq(notifications.kind, 'run.failed')),
    );
  const { score } = allWork({ ...a.s.parts, engine: a.s.parts.reader, outside: {} as Outside, address: ADDRESS });
  await inside(who, async (tx) => score?.stopped?.(tx, who, 'failed', null, { goal, why: 'sync', run: newId('run') }));
  expect(await told()).toEqual([{ over: null }]);
  await a.scores.scoreEveryone(who, { goal });
  await a.scored(who);
  expect(await told()).toEqual([{ over: expect.any(Date) }]);
});

it('does not use the files of a version that somebody has changed, and says so', async () => {
  const { who, goal } = made;
  const { store } = a.s.parts;
  const given = store.pass.bind(store);
  const swapped = vi
    .spyOn(store, 'pass')
    .mockImplementation((tenant, place, seconds) =>
      given(tenant, place.kind === 'model' ? { ...place, file: 'manifest' } : place, seconds),
    );
  await a.scores.scoreEveryone(who, { goal });
  const { scoring } = await a.scored(who);
  swapped.mockRestore();
  // It is not the data map that somebody has to look at
  expect(scoring.problem).toMatch(/^The files of this version are not the ones that were made/);
  await a.scores.scoreEveryone(who, { goal });
  expect((await a.scored(who)).scoring.problem).toBeNull();
});

it('stops when somebody asks, and tries a failed day again a few times only', async () => {
  const { who, goal } = made;
  const before = (await a.scores.overview(who)).run;
  // Held where it is past its turn, and it gets no further before it was stopped
  let giveUp = (_: Error) => {};
  const held = new Promise<never>((_, reject) => {
    giveUp = reject;
  });
  const writing = vi.spyOn(a.s.parts.store, 'passToWrite').mockReturnValueOnce(held);
  await a.scores.scoreEveryone(who, { goal });
  await expect.poll(() => writing.mock.calls.length, { timeout: 20_000, interval: 20 }).toBe(1);
  // Another waits behind it, and both are meant. The worker looks at it now and then, to see whether it is its turn
  await inside(who, (tx) => scoreAll(tx, who, goal, 'sync'));
  const waiting = () => inside(who, (tx) => tx.$count(jobs, and(eq(jobs.kind, 'score'), eq(jobs.status, 'waiting'))));
  await expect.poll(waiting, { timeout: 20_000, interval: 20 }).toBe(1);
  await a.scores.stop(who, { goal });
  giveUp(new Error('Stopped'));
  const page = await a.scored(who);
  expect(page).toMatchObject({ run: before, scoring: { stopping: false, problem: null } });
  expect(await fault(a.scores.stop(who, { goal }))).toBe('Nobody is being scored now.');
  expect((await entries(who, 'scores.run')).at(-1)?.text).toBe('Scoring everyone was stopped');

  const due = () =>
    a.s.t.db.withoutTenant((tx) => tx.execute(sql`select * from churngrid.scores_due(now() - interval '1 minute')`));
  // Whoever stopped it meant it
  expect(await due()).toEqual([]);
  await a.s.t.asAdmin(
    (admin) => admin`update churngrid.jobs set created_at = now() - interval '1 day' where kind = 'score'`,
  );
  expect(await due()).toHaveLength(1);
  const failed = () =>
    a.s.t.asAdmin(
      (admin) => admin`insert into churngrid.jobs (id, org_id, workspace_id, kind, refs, actor, status, finished_at)
        select 'job_' || substr(id, 5, 20) || lpad((random() * 999999)::int::text, 6, '0'), org_id, workspace_id, kind, refs, actor, 'failed', now()
          from churngrid.jobs where kind = 'score' limit 1`,
    );
  await failed();
  await failed();
  expect(await due()).toHaveLength(1);
  await failed();
  expect(await due()).toEqual([]);
});

it('begins each month at the same moment, wherever the database thinks it is', async () => {
  const bounds = await a.s.t.asAdmin((admin) =>
    admin.begin(async (tx) => {
      const [next] = await tx<{ part: string }[]>`
        select max(inhrelid::regclass::text) as part from pg_inherits where inhparent = 'churngrid.scores'::regclass`;
      await tx.unsafe(`drop table ${next?.part}`);
      await tx`set local timezone = 'Pacific/Auckland'`;
      await tx`select churngrid.months_ahead()`;
      await tx`set local timezone = 'UTC'`;
      const [made] =
        await tx`select pg_get_expr(relpartbound, oid) as bound from pg_class where oid = ${next?.part ?? ''}::regclass`;
      return made?.bound;
    }),
  );
  expect(bounds).toMatch(/FROM \('\d{4}-\d\d-01 00:00:00\+00'\) TO \('\d{4}-\d\d-01 00:00:00\+00'\)/);
});

it('scores again when another version goes live, and does not compare the two', async () => {
  const { who, goal } = made;
  await a.s.t.asAdmin((admin) => admin`update churngrid.runs set day = (day::date - 1)::text`);
  await a.trained(who, goal);
  // While everyone is being scored with the one before it
  await a.scores.scoreEveryone(who, { goal });
  await a.putLive(who, goal, 2, 1);
  expect((await new History(a.s.t.db).lineage(who, { goal })).working).toBe(true);
  const page = await a.scored(who);
  expect(page).toMatchObject({ live: 2, before: null, run: { version: 2 } });
  expect(page.first.every((r) => r.change === null)).toBe(true);
  const client = await a.scores.client(who, { record: page.first[0]?.id ?? '' });
  expect(client).toMatchObject({ changed: null, other: { version: 1 } });
});

it('leads from every score, in five steps back, to the exact copies of the data', async () => {
  const { who, goal } = made;
  const history = new History(a.s.t.db);
  const every = await inside(who, (tx) => tx.select({ run: scores.runId, record: scores.recordId }).from(scores));
  const walked = new Set(every.map((s) => s.run));
  expect(every.length).toBeGreaterThan(200);
  expect(walked.size).toBeGreaterThan(1);
  const copies = new Copies(a.s.parts.store);
  for (const run of walked) {
    const { lineage } = await history.lineage(who, { goal, run });
    if (!lineage?.run) throw new Error('No way back');
    expect(lineage.run).toMatchObject({ id: run, records: every.filter((s) => s.run === run).length });
    // Each step is what is kept under that number, and its fingerprint is of what it holds
    const kept = await inside(who, async (tx) => {
      const [row] = await tx
        .select({ version: modelVersions, dataset: datasets })
        .from(runs)
        .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
        .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
        .where(eq(runs.id, run));
      if (!row) throw new Error('No version');
      const recipe = await version(tx, goal, 'recipe', row.dataset.recipeNumber);
      const map = await version(tx, goal, 'map', row.dataset.mapNumber);
      return { ...row, recipe, map, copies: await tx.select().from(snapshots) };
    });
    expect(lineage.version.number).toBe(kept.version.number);
    expect(lineage.dataset.fingerprint).toBe((kept.dataset.result as { fingerprint: string }).fingerprint);
    for (const step of ['recipe', 'map'] as const)
      expect(lineage[step].fingerprint).toBe(fingerprintOf(step, kept[step]?.body).toString('hex'));
    // And the rows of each copy are still there, as many as it says
    const read = [...lineage.copies, ...(lineage.run.copies ?? [])];
    expect(read.length).toBeGreaterThan(1);
    for (const { source, copies: some } of read) {
      expect(some.length).toBeGreaterThan(0);
      for (const { number, fingerprint, rows } of some) {
        const copy = kept.copies.find((c) => c.sourceId === source.id && c.number === number);
        const [table = ''] = Object.entries(copy?.tables ?? {}).find(([, t]) => t.fingerprint === fingerprint) ?? [];
        const place = placeOf(await readManifest(a.s.parts.store, who, table, copy?.id ?? ''));
        let found = 0;
        for await (const _ of copies.each(who, place, [])) found += 1;
        expect(found).toBe(rows);
      }
    }
  }
  const now = await history.lineage(who, { goal });
  expect(now.lineage?.version.number).toBe(2);
  expect((await history.lineage(who, { goal, number: 1 })).lineage).toMatchObject({
    run: null,
    version: { number: 1 },
  });
  // A newer copy is behind the scores that read it, and never behind older ones or what a version learned from
  const { source } = made.calls;
  const upload = await send(a.s, who, 'Calls.csv', csv(CALLS, calls().slice(200)));
  await looked(a.s, who, upload);
  await a.s.sources.replace(who, { id: source, upload });
  await settled(a.s, who, source);
  await a.scored(who);
  const { lineage: newer } = await history.lineage(who, { goal });
  const callsIn = (read: TableRead[] | null | undefined) =>
    read?.find((t) => t.source.id === source)?.copies.map((c) => [c.number, c.rows]);
  expect(callsIn(now.lineage?.run?.copies)).toEqual([[1, COUNT * 4]]);
  expect(callsIn(newer?.run?.copies)).toEqual([[2, COUNT * 4 - 200]]);
  expect(newer?.copies).toEqual(now.lineage?.copies);
  expect(await history.lineage(who, { goal, run: now.lineage?.run?.id })).toEqual(now);
  // What it was stays known when the source is gone, and a run from before this was written down says so
  const gone = (at: string | null) =>
    a.s.t.asAdmin((admin) => admin`update churngrid.sources set removed_at = ${at} where id = ${source}`);
  await gone(new Date().toISOString());
  const { lineage: removed } = await history.lineage(who, { goal });
  expect(removed?.run?.copies?.find((t) => t.source.id === source)?.state).toBe('removed');
  expect(callsIn(removed?.run?.copies)).toEqual(callsIn(newer?.run?.copies));
  await gone(null);
  await a.s.t.asAdmin((admin) => admin`update churngrid.runs set copies = null where id = ${newer?.run?.id ?? ''}`);
  expect((await history.lineage(who, { goal })).lineage).toMatchObject({
    run: { copies: null },
    version: { number: 2 },
  });
  const { saved } = await history.all(who, goal);
  expect(saved.filter((s) => s.kind === 'model').map((s) => s.number)).toEqual([2, 1]);
  expect(new Set(saved.map((s) => s.kind))).toEqual(new Set(['model', 'recipe', 'map', 'policy', 'bands', 'question']));
  // Nobody else finds any of it
  const [run] = walked;
  const other = await a.newcomer();
  expect(await fault(history.lineage(other.who, { goal, run }))).toBe('There is no such question.');
  expect(await fault(history.lineage(other.who, { goal: other.goal, run }))).toBe('There is no such scoring run here.');
  expect(await fault(history.all(other.who, goal))).toBe('There is no such question.');
});

it('says what would change today with another version, and leaves the scores as they are', async () => {
  const { who, goal } = made;
  const comparing = new Comparing(a.s.parts);
  // The third looks at the clients alone, so it cannot say the same
  await a.cooked(who);
  const calls = (await a.recipes.page(who)).steps.find((s) => s.title === 'Join Calls');
  if (!calls) throw new Error('No join');
  await a.recipes.change(who, { goal, change: { step: calls.id, on: false } });
  await a.recipes.save(who, { goal, note: 'Without calls', seen: (await a.cooked(who)).draft?.at ?? null });
  await a.trained(who, goal);
  const [pair, back] = [
    { goal, first: 2, second: 3 },
    { goal, first: 3, second: 2 },
  ];
  const nothing = { working: false, stopping: false, cancelled: false, others: false, progress: 0, problem: null };
  expect(await comparing.page(who, pair)).toEqual({ ...nothing, result: null });
  const kept = () => inside(who, (tx) => tx.select({ id: runs.id }).from(runs));
  const before = await kept();
  await comparing.start(who, pair);
  expect(await fault(comparing.start(who, back))).toMatch(/^Two versions are being compared/);
  expect(await comparing.page(who, back)).toEqual({
    ...nothing,
    others: true,
    result: null,
  });
  await expect.poll(async () => (await comparing.page(who, pair)).working, { timeout: 120_000 }).toBe(false);
  /** The files of the last one are gone from the store. */
  const tidied = async () => {
    const asked = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.kind, 'compare')));
    expect(asked).toHaveLength(1);
    const [job] = asked as unknown as { refs: { runs: string[] } }[];
    const made = job?.refs.runs ?? [];
    expect(made).toHaveLength(2);
    for (const id of made)
      await expect(
        (async () => {
          for await (const _ of new Copies(a.s.parts.store).allOfRun(who, id, ['record_id']));
        })(),
      ).rejects.toThrow();
  };
  const { result, problem } = await comparing.page(who, pair);
  expect(problem).toBeNull();
  const { run } = await a.scores.overview(who);
  if (!result) throw new Error('Nothing was compared');
  expect(result).toMatchObject({ records: run?.records, onlyFirst: 0, onlySecond: 0 });
  expect(result.up + result.down).toBeGreaterThan(0);
  expect(result.moved).toHaveLength(Math.min(10, result.up + result.down));
  // What the first one says of each is what it said when it scored everyone
  const bands = await inside(who, (tx) => version(tx, goal, 'bands'));
  if (!bands) throw new Error('No bands');
  for (const m of result.moved) {
    expect(m.name).toMatch(/^Client/);
    const [scored] = await inside(who, (tx) =>
      tx
        .select({ chance: scores.chance })
        .from(scores)
        .where(and(eq(scores.runId, run?.id ?? ''), eq(scores.recordId, m.id))),
    );
    expect(scored?.chance).toBeCloseTo(m.first, 6);
    expect(bandOf(m.second, bands.body)).not.toBe(bandOf(m.first, bands.body));
  }
  expect(await kept()).toEqual(before);
  expect(await entries(who, 'model.compared')).toEqual([{ text: 'Comparison of versions 2 and 3 started', ref: null }]);
  await tidied();
  // One that is cancelled leaves nothing, and takes the answer of the one before with it
  await comparing.start(who, back);
  await expect
    .poll(
      async () =>
        (await inside(who, (tx) => tx.select({ is: jobs.status }).from(jobs).where(eq(jobs.kind, 'compare'))))[0]?.is,
      { timeout: 60_000, interval: 20 },
    )
    .toBe('running');
  await comparing.stop(who, back);
  await expect.poll(async () => (await comparing.page(who, back)).working, { timeout: 60_000 }).toBe(false);
  expect(await comparing.page(who, back)).toMatchObject({ cancelled: true, result: null });
  expect((await entries(who, 'model.compared')).at(-1)?.text).toBe('Comparison of versions 3 and 2 cancelled');
  await tidied();
  expect(await comparing.page(who, pair)).toMatchObject({ result: null });
  expect(await fault(comparing.stop(who, pair))).toBe('Nothing is being compared now.');
  expect(await fault(comparing.start(who, { goal, first: 1, second: 1 }))).toBe('Choose two different versions.');
  expect(await fault(comparing.start(who, { goal, first: 1, second: 9 }))).toBe('There is no such version here.');
  const other = await a.newcomer();
  expect(await fault(comparing.start(other.who, pair))).toBe('There is no such question.');
  expect(await fault(comparing.page(other.who, pair))).toBe('There is no such question.');

  // A version says when the question has changed since it learned
  const { behind, goal: now } = await a.models.version(who, { goal, number: 3 });
  expect(behind).toBe(false);
  expect(await a.models.version(who, { goal, number: 2 })).toMatchObject({ behind: true, sameRecipe: false });
  await inside(who, (tx) =>
    save(tx, who, goal, 'question', { body: { ...now.question, horizon: 60 }, note: '60 days' }),
  );
  expect(await a.models.version(who, { goal, number: 3 })).toMatchObject({ behind: true, sameRecipe: true });
  // And not once it is as it was, whatever number that has
  await inside(who, async (tx) => {
    const map = await version(tx, goal, 'map');
    if (!map) throw new Error('No map');
    await save(tx, who, goal, 'question', { body: now.question, note: 'Restored from v1' });
    await save(tx, who, goal, 'map', { body: map.body, note: 'Restored from v1' });
  });
  expect((await a.models.version(who, { goal, number: 3 })).behind).toBe(false);
});

it('lists clients by the day they renew while there is no version', async () => {
  const { who, goal } = await a.newcomer();
  expect(await a.scores.overview(who)).toMatchObject({ live: null, run: null, renewals: null });
  const start = new Date().toISOString().slice(0, 10);
  await a.add(
    who,
    'Clients',
    ['Client ID', 'Company Name', 'Contract Start', 'Contract Months', 'Monthly Fee', 'Leaving Date'],
    Array.from({ length: 40 }, (_, n) => [
      `C-${n}`,
      `Client ${n} Ltd`,
      n === 7 ? start : `2024-0${1 + (n % 9)}-15`,
      12,
      100 + n,
      n % 4 === 0 ? '2025-01-01' : null,
    ]),
  );
  await a.maps.suggest(who, { goal });
  const { map } = await a.ready(who);
  expect(map).toMatchObject({ start: 'Contract Start', term: 'Contract Months' });
  await a.maps.save(who, { goal, note: 'First data map' });
  const { renewals } = await a.scores.overview(who);
  expect(renewals).toHaveLength(8);
  expect(renewals?.every((r) => Number(r.id.slice(2)) % 4 !== 0 && r.day >= start)).toBe(true);
  expect(await fault(a.scores.scoreEveryone(who, { goal }))).toBe('Put a version live first.');
});
