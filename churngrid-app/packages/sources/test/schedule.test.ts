/** Tables that changed in somebody's own database, and copies that are made by the clock (FR-45 to FR-47). */
import { eq, schema, sql } from '@churngrid/db';
import { Notifications } from '@churngrid/notifications';
import { makeMember, type TheirDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { syncDue } from '../src/index.ts';
import { answer, fault, settled, somebody, trail, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

type Their = Awaited<ReturnType<typeof startTheirs>>;
let their: Their;
let s: Their['s'];
let db: TheirDatabase;
let who: Workspace;
beforeAll(async () => {
  their = await startTheirs(() => who, [{}]);
  s = their.s;
  [db] = their.theirs as [TheirDatabase];
});
afterAll(() => their?.stop());
beforeEach(async () => {
  who = await somebody(s.t.db);
});

const run = (text: string) => db.run((owner) => owner.unsafe(text));
const tables = async (name: string) => {
  await run(`create table ${name}_a (id int primary key, score int, updated_at timestamptz default now());
    create table ${name}_b (id int primary key, a_id int, note text, paid bool);
    insert into ${name}_a select i, i % 9 from generate_series(1, 200) i;
    insert into ${name}_b select i, i % 200, 'Note ' || i, i % 3 = 0 from generate_series(1, 300) i;
    grant select on ${name}_a, ${name}_b to ${db.user}`);
  return their.add(db, [`${name}_a`, `${name}_b`]);
};

describe('a database whose columns changed', () => {
  it('settles several tables at once, and then asks only for changes again', async () => {
    const { id } = await tables('drift');
    await run(`alter table drift_a rename score to rating; alter table drift_a add region text;
      alter table drift_b rename note to remark; alter table drift_b alter paid type text using case when paid then 'blue' else 'green' end`);
    const stopped = await their.sync(id);
    expect(stopped).toMatchObject({ status: 'changed', dueAt: null, copy: 1 });
    expect(stopped.change?.tables).toMatchObject([
      { label: 'drift_a', missing: [{ name: 'score', match: { name: 'rating', share: 100 } }] },
      {
        label: 'drift_b',
        missing: [{ name: 'note', match: { name: 'remark', share: 100 } }],
        retyped: [{ name: 'paid', share: 100, now: { type: 'category' } }],
      },
    ]);
    await s.sources.settle(who, answer(stopped));
    const done = await settled(s, who, id);
    expect(done).toMatchObject({ status: 'ok', copy: 2, dueAt: expect.any(Date) });
    expect(done.tables[0]?.added).toEqual([{ name: 'region', type: 'text', personal: false }]);
    await run(`update drift_a set rating = 77, updated_at = now() where id = 5`);
    const { asked } = await their.sync(id);
    // All of drift_b, which does not say when a row changed. All of drift_a too, because every row is an hour old at most
    expect(asked).toBeLessThanOrEqual(500);
    expect(await their.record(id, '5')).toMatchObject([{ score: 77 }]);

    await s.sources.include(who, { id, table: done.tables[0]?.id ?? '', columns: ['region'] });
    expect((await settled(s, who, id)).tables[0]?.columns.map((c) => c.name)).toContain('region');
    await run('drop table drift_a, drift_b');
  });

  it('goes on by itself once the source is put back as it was', async () => {
    const { id } = await tables('back');
    await run('alter table back_a rename score to rating');
    expect(await their.sync(id)).toMatchObject({ status: 'changed' });
    await run('alter table back_a rename rating to score');
    expect(await their.sync(id)).toMatchObject({ status: 'ok', change: null, copy: 1, dueAt: expect.any(Date) });
    await run('drop table back_a, back_b');
  });
});

describe('a schedule', () => {
  const due = (id: string) =>
    s.t.asAdmin((admin) => admin`update churngrid.sources set due_at = now() where id = ${id}`);
  const tick = () => syncDue(s.parts, new AbortController().signal);
  const jobs = () => s.t.db.withTenant(who, (tx) => tx.select().from(schema.jobs));
  const at = async (id: string) => {
    const [row] = await s.t.db.withTenant(who, (tx) =>
      tx
        .select({
          here: sql<string>`to_char(${schema.sources.dueAt} at time zone 'Europe/London', 'ID HH24:MI')`,
          hours: sql<number>`(extract(epoch from ${schema.sources.dueAt} - now()) / 3600)::float`,
        })
        .from(schema.sources)
        .where(eq(schema.sources.id, id)),
    );
    return row;
  };

  it('is at two in the morning, on Mondays, every hour or never', async () => {
    const { id, every } = await their.add(db, ['clients']);
    expect(every).toBe('day');
    const day = await at(id);
    expect(day?.here).toMatch(/ 02:00$/);
    expect(day?.hours).toBeGreaterThan(0);
    expect(day?.hours).toBeLessThanOrEqual(25);
    await s.sources.schedule(who, { id, every: 'week' });
    expect((await at(id))?.here).toBe('1 02:00');
    expect((await at(id))?.hours).toBeLessThanOrEqual(169);
    await s.sources.schedule(who, { id, every: 'hour' });
    expect((await at(id))?.hours).toBeCloseTo(1, 1);
    await s.sources.schedule(who, { id, every: 'hand' });
    expect((await at(id))?.hours).toBeNull();
    expect((await trail(s, who))[0]).toBe('Schedule changed from every hour to by hand only');
    // Nobody else can change this one
    expect(await fault(s.sources.schedule(await somebody(s.t.db), { id, every: 'day' }))).toContain('nothing at this');
  });

  it('starts what is due, once, and never beside another copy', async () => {
    const { id } = await their.add(db, ['clients']);
    const other = await their.add(db, ['invoices'], 'Other');
    await due(id);
    // As several workers would
    await Promise.all([tick(), tick(), tick()]);
    expect(await settled(s, who, id)).toMatchObject({ status: 'ok', copy: 1 });
    const made = await jobs();
    expect(made.filter((j) => j.kind === 'copy' && (j.refs as { auto?: boolean }).auto)).toHaveLength(1);
    expect(made.find((j) => (j.refs as { auto?: boolean }).auto)?.actor).toMatchObject({ route: 'Schedule' });
    expect((await at(id))?.hours).toBeGreaterThan(0);
    expect((await s.sources.one(who, other.id)).status).toBe('ok');
    // One that is still being made moves its turn to the next time
    await s.t.asAdmin(
      (admin) => admin`update churngrid.sources set status = 'syncing', due_at = now() where id = ${id}`,
    );
    await tick();
    expect(await jobs()).toHaveLength(made.length);
    expect((await at(id))?.hours).toBeGreaterThan(0);
  });

  it('tries again by itself when the database is away, and says so meanwhile', async () => {
    const { id } = await their.add(db, ['clients']);
    const room = (n: number) => run(`alter role ${db.user} connection limit ${n}`);
    await room(0);
    await due(id);
    await tick();
    await expect
      .poll(async () => (await s.sources.one(who, id)).problem?.title, { timeout: 20_000 })
      .toContain('no room');
    expect((await s.sources.one(who, id)).status).toBe('syncing');
    await room(-1);
    // Nobody has to wait for the next try
    await s.sources.sync(who, id);
    expect(await settled(s, who, id)).toMatchObject({ status: 'ok', problem: null });
    expect((await jobs()).filter((j) => j.kind === 'copy')).toHaveLength(2);

    await makeMember(s.t, who.orgId, 'analyst', who.actor.id);
    const told = () => new Notifications(s.t).list(who, 'analyst');
    await room(0);
    await due(id);
    await tick();
    const status = async () => (await s.sources.one(who, id)).status;
    // Without the waits. Pressing the button could come just after the end, and start another
    const hurry = setInterval(
      () => s.t.asAdmin((admin) => admin`update churngrid.jobs set run_after = now() where status = 'waiting'`),
      200,
    );
    await expect.poll(status, { timeout: 30_000 }).toBe('failed');
    clearInterval(hurry);
    const [last] = (await jobs()).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    await room(-1);
    expect(last).toMatchObject({ status: 'failed', tries: 4 });
    expect((await s.sources.one(who, id)).problem?.title).toContain('no room');
    expect((await trail(s, who)).join()).toContain('Copying failed after four tries');
    // Tomorrow is another day
    expect((await at(id))?.hours).toBeGreaterThan(0);
    expect(await told()).toMatchObject({ unread: 1, notes: [{ kind: 'source.failed', page: `sources/${id}` }] });
    await s.sources.sync(who, id);
    await settled(s, who, id);
    expect((await told()).unread).toBe(0);
  });

  it('stops for a sign-in that is refused, until it works again', async () => {
    const { id } = await their.add(db, ['clients']);
    await run(`alter role ${db.user} password 'something-else'`);
    await due(id);
    await tick();
    expect(await settled(s, who, id)).toMatchObject({ status: 'failed', every: 'day', dueAt: null });
    // Another rhythm does not start it either
    await s.sources.schedule(who, { id, every: 'hour' });
    expect((await s.sources.one(who, id)).dueAt).toBeNull();
    await run(`alter role ${db.user} password '${db.password}'`);
    expect(await their.sync(id)).toMatchObject({ status: 'ok', dueAt: expect.any(Date) });
  });
});
