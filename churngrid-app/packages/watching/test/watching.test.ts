import { newId, type TrainResult } from '@churngrid/contract';
import { and, eq, schema, sql } from '@churngrid/db';
import type { Outside } from '@churngrid/egress';
import { suggest } from '@churngrid/models';
import { makeMember } from '@churngrid/testing';
import { Webhooks } from '@churngrid/webhooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startScores } from '../../scores/test/start.ts';
import { fault, somebody, type Workspace } from '../../sources/test/start.ts';
import { allWork, Watching } from '../src/index.ts';

const { actions, datasets, ledgerEntries, modelVersions, notifications, scores, webhookCalls } = schema;
let a: Awaited<ReturnType<typeof startScores>>;
let made: Awaited<ReturnType<typeof a.live>>;
let watching: Watching;
beforeAll(async () => {
  a = await startScores(allWork);
  watching = new Watching(a.s.parts);
});
afterAll(() => a?.stop());
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);
/** Once nothing is looked at, or trained, any more. */
async function settled(who: Workspace) {
  const working = async () => {
    const pages = [
      await watching.forecast(who, made.goal),
      await watching.monitor(who, made.goal),
      await watching.impact(who, { goal: made.goal, page: 0 }),
    ];
    return pages.some((p) => p.working);
  };
  await expect.poll(working, { timeout: 240_000, interval: 300 }).toBe(false);
}
const checked = async () => {
  await watching.check(made.who, { goal: made.goal });
  await settled(made.who);
  return watching.monitor(made.who, made.goal);
};
const entries = (type: string) =>
  inside(made.who, (tx) =>
    tx
      .select({ text: ledgerEntries.text, actor: ledgerEntries.actor })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.type, type))
      .orderBy(ledgerEntries.seq),
  );
/** What moves in the made-up company because time goes by. */
const AGED = ['Months since the start', 'Days since last call'];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** A version never changes but for its stage, so the database has to look away. */
const trainedLongAgo = () =>
  a.s.t.asAdmin(async (admin) => {
    await admin`alter table churngrid.model_versions disable trigger stage`;
    await admin`update churngrid.model_versions set created_at = (now() at time zone 'Europe/London')::date - 100 + time '12:00' where goal_id = ${made.goal}`;
    await admin`alter table churngrid.model_versions enable trigger stage`;
  });

it('looks ahead and back after a run', async () => {
  made = await a.live();
  const { who, page } = made;
  await settled(who);
  const forecast = await watching.forecast(who, made.goal);
  expect(forecast.look).toMatchObject({ working: false, problem: null, said: { version: 1 } });
  const said = forecast.look.said?.result;
  expect(said).toMatchObject({ missing: null, large: null, no_money: 0, records: page.run?.records });
  expect(said?.total).toBeGreaterThan(0);
  expect(said?.months.at(-1)?.expected).toBeLessThan(said?.total ?? 0);
  expect(said?.movers[0]).toMatchObject({ name: expect.stringMatching(/^Client \d+ Ltd$/) });
  expect(forecast.tested?.dates.length).toBeGreaterThan(0);

  const monitor = await watching.monitor(who, made.goal);
  expect(monitor).toMatchObject({
    live: { number: 1, age: 0, horizon: 90 },
    copied: daysAgo(0),
    dated: true,
    past: { said: { result: { waiting: 1, runs: [] } }, problem: null },
    worth: null,
    newer: null,
    rules: { auto: true, drift_at: 0.25, every_days: 90, number: 1 },
  });
  // Nobody has joined for half a year, so everybody has been there for longer than those it learned from. It learned a
  // moment ago, and would learn the same again
  const changed = monitor.drift.said?.result.facts.filter((f) => f.state === 'changed').map((f) => f.label);
  expect(changed).toEqual(AGED);
  // One copy, and nothing that says when there will be another
  expect(await watching.impact(who, { goal: made.goal, page: 0 })).toMatchObject({
    live: 1,
    finished: 0,
    look: { said: null },
    seldom: { file: true, name: expect.any(String) },
  });
});

it('compares contacts with others who had the same chance, and past scores with what came of them', async () => {
  const { who, goal, page } = made;
  // As if the run and the first copy had been in the summer. Everybody who was scored is still there
  await a.s.t.asAdmin(async (admin) => {
    await admin`update churngrid.runs set day = ${daysAgo(120)} where id = ${page.run?.id ?? ''}`;
    await admin`update churngrid.snapshots set taken_at = now() - interval '200 days' where workspace_id = ${who.workspaceId}`;
  });
  const some = await inside(who, (tx) =>
    tx.select({ id: scores.recordId, chance: scores.chance }).from(scores).orderBy(scores.rank).limit(41),
  );
  const contact = (n: number, on: string) => ({
    ...{ id: newId('action'), orgId: who.orgId, workspaceId: who.workspaceId, goalId: goal, person: who.actor.id },
    ...{ recordId: some[n]?.id ?? '', chance: some[n]?.chance ?? 0, owner: who.actor.id, due: on, doneOn: on },
    ...{ kind: n % 2 ? ('call' as const) : ('review' as const), status: 'done' as const, outcome: 'left' as const },
  });
  await inside(who, (tx) =>
    tx
      .insert(actions)
      .values([
        ...some.slice(1).map((_, n) => contact(n + 1, daysAgo(118))),
        contact(1, daysAgo(2)),
        contact(0, daysAgo(150)),
      ]),
  );
  const { past } = await checked();
  // The scores are from then, whenever somebody asks what they add up to
  expect((await watching.forecast(who, made.goal)).look.said?.day).toBe(daysAgo(120));
  expect(past.said?.result.runs).toEqual([
    expect.objectContaining({ day: daysAgo(120), version: 1, scored: page.run?.records, left: 0, high_left: 0 }),
  ]);
  const impact = await watching.impact(who, { goal: made.goal, page: 0 });
  expect(impact).toMatchObject({ finished: 42, found: 40, size: 15, horizon: 90, seldom: { file: true } });
  // Nothing new has come since that old copy, and that was seen today
  expect(impact.copied).toBe(daysAgo(0));
  // Nobody has left, whatever somebody wrote down when they finished it
  expect(impact.look.said?.result.all).toMatchObject({ contacts: 40, left: 0, answer: 'too_early' });
  expect(impact.look.said?.result.not_used).toMatchObject({ early: 1, no_copy: 0, not_scored: 1 });
  expect(impact.look.said?.result).not.toHaveProperty('compared');
  expect(impact.compared).toHaveLength(15);
  expect(impact.compared[0]).toMatchObject({
    name: expect.stringMatching(/^Client \d+ Ltd$/),
    on: daysAgo(118),
    left: false,
  });
  const pages = await Promise.all([0, 1, 2].map((n) => watching.impact(who, { goal: made.goal, page: n })));
  expect(new Set(pages.flatMap((p) => p.compared.map((c) => c.id))).size).toBe(40);
  expect((await entries('model.checked')).map((e) => e.text)).toEqual(['Monitoring check started by hand']);
});

it('suggests a new version by the rules, trains it if it may, and never puts it live', async () => {
  const { who, goal } = made;
  await new Webhooks({
    ...a.s.parts,
    outside: { connect: async () => ({ destroy() {} }) } as unknown as Outside,
  }).add(who, { url: 'https://hooks.harbour.example/churngrid', events: ['model.suggested'] });
  await trainedLongAgo();
  const lee = await makeMember(a.s.t, who.orgId, 'admin');
  const rules = { goal, drift_at: 0.25, every_days: 90 };
  expect(await watching.saveRules(who, { ...rules, seen: 1, auto: false })).toEqual({ number: 2 });
  expect(await checked()).toMatchObject({ worth: { facts: AGED, age: 100 }, newer: null, training: false });
  expect(await watching.saveRules(who, { ...rules, seen: 2, auto: true })).toEqual({ number: 3 });
  expect(await checked()).toMatchObject({ live: { number: 1 }, worth: { age: 100 }, newer: 2, training: false });
  const versions = await inside(who, (tx) =>
    tx
      .select({ version: modelVersions, contacted: sql`${datasets.result} -> 'contacted'` })
      .from(modelVersions)
      .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
      .orderBy(modelVersions.number),
  );
  expect(versions.map((v) => v.version.stage)).toEqual(['live', 'candidate']);
  expect(versions[1]?.version).toMatchObject({
    person: 'system',
    note: 'Suggested by ChurnGrid, because the data has changed',
  });
  const learned = versions[1]?.version.result as TrainResult | undefined;
  expect(learned?.methods.map((m) => m.method)).toEqual(['logistic_regression']);
  // Its rows know of the contacts (FR-95). The ones of version 1 were made before there were any
  expect(versions[0]?.contacted).toBe(0);
  expect(versions[1]?.contacted).toBeGreaterThan(0);
  expect((await entries('model.trained')).at(-1)).toEqual({
    text: 'Version 2 trained, as ChurnGrid suggests',
    actor: { kind: 'system', id: 'system', route: 'Schedule', address: null },
  });
  const told = await inside(who, (tx) => tx.select({ body: webhookCalls.body }).from(webhookCalls));
  expect(told.map((t) => JSON.parse(t.body ?? '').data)).toEqual([{ model_version: 2, model_tested: true }]);
  // Whoever can look at it hears of it, because nobody asked for it
  const notices = await inside(who, (tx) =>
    tx.select().from(notifications).where(eq(notifications.kind, 'model.ready')),
  );
  expect(notices).toMatchObject([{ userId: lee, ref: versions[1]?.version.id }]);
  // One waits for a person already
  await checked();
  expect(await inside(who, (tx) => tx.$count(modelVersions, and(eq(modelVersions.goalId, goal))))).toBe(2);
});

it('saves no rules over those of somebody else', async () => {
  const { who, goal } = made;
  const save = (seen: number, every_days: number) =>
    watching.saveRules(who, { goal, seen, auto: true, drift_at: 0.25, every_days });
  const { number: seen } = (await watching.monitor(who, goal)).rules;
  const late = 'Somebody else saved this while you were changing it.';
  // One after the other, both from the same page
  expect(await save(seen, 120)).toEqual({ number: seen + 1 });
  await expect(save(seen, 60)).rejects.toThrow(late);
  expect((await watching.monitor(who, goal)).rules).toMatchObject({ number: seen + 1, every_days: 120 });
  // And at the same moment
  const ends = await Promise.allSettled([save(seen + 1, 90), save(seen + 1, 90)]);
  expect(ends.map((e) => e.status).toSorted()).toEqual(['fulfilled', 'rejected']);
  expect(ends.find((e) => e.status === 'rejected')?.reason.message).toMatch(late);
  expect((await watching.monitor(who, goal)).rules).toMatchObject({ number: seen + 2, every_days: 90 });
});

it('trains nothing by itself soon after a training that failed or was stopped', async () => {
  const { who, goal } = made;
  const last = (status: string, days: number, stopped = false) =>
    a.s.t.asAdmin(async (admin) => {
      await admin`update churngrid.jobs set status = ${status}, created_at = now() - make_interval(days => ${days}),
          cancel_asked = ${stopped}, lease = case when ${status === 'running'} then 'made up' end,
          lease_until = case when ${status === 'running'} then now() + interval '1 hour' end,
          finished_at = case when ${status !== 'running'} then now() end
        where kind = 'train' and refs ->> 'goal' = ${goal}`;
    });
  await trainedLongAgo();
  const begins = () =>
    inside(who, async (tx) => {
      const begun = await suggest(tx, who, { goal, methods: ['logistic_regression'], note: '' });
      // Nothing is to be trained here
      if (begun) throw new Error('It begins');
      return 'It waits';
    }).catch((e: Error) => e.message);
  const all: string[] = [];
  for (const [status, days, stopped] of [
    ['failed', 6],
    ['failed', 8],
    ['cancelled', 8, true],
    ['cancelled', 31, true],
    ['done', 8, true],
    ['running', 31],
  ] as const) {
    await last(status, days, stopped);
    all.push(`${status} ${days} days ago: ${await begins()}`);
  }
  await last('done', 100);
  expect(all).toEqual([
    'failed 6 days ago: It waits',
    'failed 8 days ago: It begins',
    'cancelled 8 days ago: It waits',
    'cancelled 31 days ago: It begins',
    // Somebody stopped it in its last moment
    'done 8 days ago: It waits',
    'running 31 days ago: It waits',
  ]);
});

it('never puts what an older run said in the place of a newer one', async () => {
  const { who, goal } = made;
  await a.s.t.asAdmin(
    (admin) =>
      admin`update churngrid.watches set run_at = now() + interval '1 day', day = '2001-01-01' where goal_id = ${goal}`,
  );
  await checked();
  expect((await watching.forecast(who, made.goal)).look.said?.day).toBe('2001-01-01');
});

it('keeps everything from another workspace', async () => {
  const stranger = await somebody(a.s.t.db);
  const { goal } = made;
  for (const ask of [
    () => watching.forecast(stranger, goal),
    () => watching.monitor(stranger, goal),
    () => watching.impact(stranger, { goal, page: 0 }),
    () => watching.check(stranger, { goal }),
    () => watching.saveRules(stranger, { goal, seen: 1, auto: false, drift_at: 0.5, every_days: 30 }),
  ])
    expect(await fault(ask())).toBeDefined();
  expect(await inside(stranger, (tx) => tx.select().from(schema.watches))).toEqual([]);
  expect(await a.s.t.asAdmin((admin) => admin`select * from churngrid.unprotected()`)).toHaveLength(0);
});
