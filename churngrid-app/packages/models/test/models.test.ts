import { eq, schema, sql } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { Notifications } from '@churngrid/notifications';
import { NoSuchFile } from '@churngrid/storage';
import { makeMember } from '@churngrid/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fault, somebody, trail, type Workspace } from '../../sources/test/start.ts';
import { Models } from '../src/index.ts';
import { hold } from '../src/state.ts';
import { clients } from './clients.ts';
import { startModels } from './start.ts';

const { datasets, jobs, modelVersions } = schema;
let a: Awaited<ReturnType<typeof startModels>>;
beforeAll(async () => {
  a = await startModels();
});
afterAll(() => a?.stop());
const ALL = ['boosted_trees', 'random_forest', 'logistic_regression'] as const;
const inside = <T>(who: Workspace, work: Parameters<typeof a.s.t.db.withTenant<T>>[1]) =>
  a.s.t.db.withTenant(who, work);

it('checks the data, leaves out what gives the answer away, trains a version and shows how good it is', async () => {
  const { who, goal } = await a.mapped();
  await makeMember(a.s.t, who.orgId, 'analyst', who.actor.id);
  // Nobody can train before the data was looked at
  expect(await fault(a.models.train(who, { goal, methods: [...ALL], note: '' }))).toBeDefined();
  let page = await a.checked(who, goal);
  const leak = page.checks.find((c) => c.title.includes('Handover pack'));
  expect(leak).toMatchObject({
    level: 'stop',
    title: '“Handover pack” gives the answer away',
    next: { do: 'leave-out', what: { kind: 'column', id: 'Handover Pack' } },
  });
  expect(page.checks.find((c) => /^\d+ clients with history$/.test(c.title))).toMatchObject({ level: 'ok' });
  expect(await fault(a.models.train(who, { goal, methods: [...ALL], note: '' }))).toContain(
    'Settle what stops training',
  );

  // Only what the check named can be left out this way, and an open draft does not bring it back
  expect(await fault(a.models.leaveOut(who, { goal, what: { kind: 'column', id: 'Seats' } }))).toContain('no longer');
  await a.maps.change(who, { goal, change: { set: 'use', column: 'Seats', use: 'show' } });
  expect(await a.models.leaveOut(who, { goal, what: { kind: 'column', id: 'Handover Pack' } })).toEqual({
    setting: 'map',
    number: 2,
  });
  const { map, draft } = await a.ready(who);
  expect(draft?.person).toBe(who.actor.id);
  expect(map.columns).toEqual(
    expect.arrayContaining([
      { name: 'Handover Pack', use: 'after' },
      { name: 'Seats', use: 'show' },
    ]),
  );
  expect(await a.models.page(who)).toMatchObject({ map: 2, fresh: false, drafts: true });
  page = await a.checked(who, goal);
  expect(page.checks.map((c) => c.level)).not.toContain('stop');
  expect(page.checks.map((c) => c.title)).toContain('Nothing gives the answer away');

  expect(await fault(a.models.train(who, { goal, methods: [], note: '' }))).toBe('Choose at least one method.');
  const begun = await Promise.allSettled([
    a.models.train(who, { goal, methods: [...ALL], note: ' Without the handover pack ' }),
    a.models.train(who, { goal, methods: [...ALL], note: 'At the same moment' }),
  ]);
  expect(begun.filter((b) => b.status === 'fulfilled')).toHaveLength(1);
  expect(await a.ended(who)).toMatchObject({ status: 'done', version: 1, problem: null, person: who.actor.id });
  expect(await new Notifications(a.s.t).list(who, 'analyst')).toMatchObject({
    notes: [{ kind: 'model.ready', about: '1', page: 'versions/1' }],
  });

  page = await a.checked(who, goal);
  expect(page.versions).toHaveLength(1);
  const version = await a.models.version(who, { number: 1 });
  expect(version).toMatchObject({
    number: 1,
    stage: 'candidate',
    person: who.actor.id,
    horizon: 90,
    settings: { question: 1, map: 2, recipe: 2 },
    copies: [{ table: 'Clients', copies: 1 }],
    high: 0.25,
  });
  expect(['weak', 'useful', 'good']).toContain(version.quality);
  expect(version.result.drives[0]?.label).toBe('Support plan');
  expect(version.result.methods.map((m) => m.method).sort()).toEqual([...ALL].sort());
  expect(version.facts.map((f) => f.label)).not.toContain('Handover pack');
  // The files that go with it are there, and are the ones that were made
  const [row] = await inside(who, (tx) => tx.select().from(modelVersions));
  for (const file of ['manifest', 'model'] as const)
    expect((await a.s.parts.store.readAll(who, { kind: 'model', version: row?.id ?? '', file })).length).toBe(
      version.result.sizes[file],
    );
  expect(await trail(a.s, who)).toEqual(
    expect.arrayContaining([
      'Version 1 trained',
      'Training started with gradient boosted trees, random forest and logistic regression',
      'A column left out after the check of the data',
    ]),
  );

  // The note is with the version, and not with the job any more
  const [job] = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.kind, 'train')));
  expect(job?.refs).not.toHaveProperty('note');

  // Nobody can keep the engine busy all day
  await inside(who, async (tx) => {
    for (let n = 0; n < 50; n++) await append(tx, who, { type: 'model.started', text: 'Training started' });
  });
  expect(await fault(a.models.train(who, { goal, methods: [...ALL], note: '' }))).toContain('At most 50');

  // Nobody else sees any of it
  const other = await somebody(a.s.t.db);
  expect(await inside(other, (tx) => tx.select().from(modelVersions))).toEqual([]);
  expect(await inside(other, (tx) => tx.select().from(datasets))).toEqual([]);
  expect(await a.models.trainings(other)).toEqual([]);
});

it('leaves nothing behind when it is cancelled', async () => {
  // Enough of them for it to take a while
  const { who, goal } = await a.mapped(clients({ count: 8000 }).map((c) => c.with(7, null)));
  await a.checked(who, goal);
  await a.models.train(who, { goal, methods: [...ALL], note: 'Without Brennan Legal' });
  const files = async () => {
    const [job] = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.kind, 'train')));
    const refs = job?.refs as { dataset: string; version: string };
    const there = (item: Parameters<typeof a.s.parts.store.readAll>[1]) =>
      a.s.parts.store.readAll(who, item).then(
        () => true,
        (e) => {
          if (e instanceof NoSuchFile) return false;
          throw e;
        },
      );
    return [
      await there({ kind: 'dataset', dataset: refs.dataset }),
      await there({ kind: 'model', version: refs.version, file: 'manifest' }),
      await there({ kind: 'model', version: refs.version, file: 'model' }),
    ];
  };
  // It says which method it is on, and by then the rows are there
  await expect
    .poll(async () => (await a.models.trainings(who))[0]?.doing, { timeout: 60_000, interval: 50 })
    .toMatch(/^(Gradient boosted trees|Boosted trees|Random forest|Logistic regression)/);
  expect((await files())[0]).toBe(true);
  const training = (await a.models.trainings(who))[0]?.id ?? '';
  expect(await fault(a.models.cancel(await somebody(a.s.t.db), { training }))).toContain('no longer here');
  await Promise.all([a.models.cancel(who, { training }), a.models.cancel(who, { training })]);
  expect(await a.ended(who)).toMatchObject({ status: 'cancelled', version: null });
  expect(await files()).toEqual([false, false, false]);
  const [job] = await inside(who, (tx) => tx.select().from(jobs).where(eq(jobs.kind, 'train')));
  expect(JSON.stringify(job)).not.toContain('Brennan');
  expect((await a.models.versions(who)).versions).toEqual([]);
  expect((await trail(a.s, who)).filter((t) => t === 'Training cancelled')).toHaveLength(1);
  expect(await fault(a.models.cancel(who, { training }))).toBe('This training has ended already.');
});

it('is either cancelled or done when somebody cancels in its last moment', async () => {
  const { who, goal } = await a.mapped(clients().map((c) => c.with(7, null)));
  await a.checked(who, goal);
  // A page is of one moment. This training begins while the page is being read
  const { db } = a.s.parts;
  const between: typeof db = {
    ...db,
    withTenant: (tenant, work, how) =>
      db.withTenant(
        tenant,
        async (tx) => {
          await tx.select().from(jobs);
          await a.models.train(who, { goal, methods: ['logistic_regression'], note: '' });
          return work(tx);
        },
        how,
      ),
  };
  expect(await new Models({ ...a.s.parts, db: between }).page(who)).toMatchObject({ training: null, working: false });
  const training = (await a.models.trainings(who))[0]?.id ?? '';
  let cancelled: Promise<string | undefined> | undefined;
  await inside(who, async (tx) => {
    // Whoever writes in the trail waits for this, and the version is saved just before
    await append(tx, who, { type: 'map.saved', text: 'Somebody is busy with the trail' });
    const saving = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    await expect.poll(async () => (await tx.execute(saving)).length, { timeout: 60_000, interval: 50 }).toBe(1);
    cancelled = fault(a.models.cancel(who, { training }));
    await new Promise((done) => setTimeout(done, 300));
  });
  expect(await cancelled).toBe('This training has ended already.');
  expect(await a.ended(who)).toMatchObject({ status: 'done', version: 1 });
  expect(await trail(a.s, who)).not.toContain('Training cancelled');

  // And the other way round: cancelled while the version waits to be saved
  await a.models.train(who, { goal, methods: ['logistic_regression'], note: '' });
  const next = (await a.models.trainings(who))[0]?.id ?? '';
  await inside(who, async (tx) => {
    await hold(tx, goal);
    const saving = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event = 'advisory'`;
    await expect.poll(async () => (await tx.execute(saving)).length, { timeout: 60_000, interval: 50 }).toBe(1);
    await a.models.cancel(who, { training: next });
  });
  expect(await a.ended(who)).toMatchObject({ status: 'cancelled', version: null });
  expect((await a.models.versions(who)).versions).toHaveLength(1);
});

it('says what is missing when there is too little to learn from', async () => {
  const { who, goal } = await a.mapped(clients({ count: 60 }).map((c) => c.with(7, null)));
  const page = await a.checked(who, goal);
  expect(page.checks.find((c) => c.title.endsWith('clients with history'))).toEqual({
    level: 'stop',
    title: expect.stringMatching(/^[1-6]\d clients/),
    text: 'At least 100 are needed. Add older records or another source.',
    next: { do: 'add-source' },
  });
});
