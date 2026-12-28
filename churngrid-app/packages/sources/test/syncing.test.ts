/** Copying the tables of a real database again and again, while they change. */
import { schema } from '@churngrid/db';
import { THEIR_HOST, type TheirDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fault, settled, somebody, trail, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

type Their = Awaited<ReturnType<typeof startTheirs>>;
let their: Their;
let s: Their['s'];
let now: TheirDatabase;
let other: TheirDatabase;
let who: Workspace;
beforeAll(async () => {
  their = await startTheirs(() => who, [{}, {}]);
  s = their.s;
  [now, other] = their.theirs as [TheirDatabase, TheirDatabase];
});
afterAll(() => their?.stop());
beforeEach(async () => {
  who = await somebody(s.t.db);
});

const run = (text: string) => now.run((owner) => owner.unsafe(text));
/** A source of one table with 5,000 rows, each with the time it last changed. */
const visits = async () => {
  await run(`drop table if exists visits; create table visits as select * from clients; alter table visits add primary key (id);
    alter table visits alter updated_at set default now(); update visits set updated_at = now() - id * interval '2 hours';
    analyze visits; grant select on visits to ${now.user}`);
  const { id } = await their.add(now, ['visits']);
  return { id, same: async () => expect(await their.contents(id)).toBe(await their.afresh(now, 'visits')) };
};

describe('a copy of a table', () => {
  it('asks only for what changed, and holds the same as one made afresh', async () => {
    const { id, same } = await visits();

    // Nothing to do. There is no new copy, and only the last hour's changes were asked for
    expect(await their.sync(id)).toMatchObject({
      status: 'ok',
      same: true,
      asked: 1,
      copies: [{ number: 1 }],
      rows: 5000,
    });

    await run(`update visits set seats = 99, updated_at = now() where id in (7, 4000);
      insert into visits (id, "Company Name") values (9001, 'New one')`);
    const changed = await their.sync(id);
    expect(changed).toMatchObject({ rows: 5001, copies: [{ number: 2 }, { number: 1 }] });
    expect(changed.asked).toBe(4);
    expect(await their.record(id, '7')).toMatchObject([{ seats: 99 }]);
    expect(await their.record(id, '9001')).toMatchObject([{ 'Company Name': 'New one', seats: null }]);
    await same();
  });

  it('asks for every row when the numbers do not add up', async () => {
    const { id, same } = await visits();
    // A deleted row says nothing by itself
    await run('delete from visits where id = 8');
    const fewer = await their.sync(id);
    expect(fewer.asked).toBe(4999);
    expect(fewer.rows).toBe(4999);
    expect(await their.record(id, '8')).toEqual([]);
    await same();

    // One went, one came, and one changed
    await run(`delete from visits where id = 9; insert into visits (id, "Company Name") values (9002, 'Another');
      update visits set plan = 'Basic', updated_at = now() where id = 10`);
    await their.sync(id);
    await same();
    expect(await their.record(id, '9')).toEqual([]);
  });

  it('asks for every row while one has no date, and once a week', async () => {
    const { id, same } = await visits();
    // A row that lost its date could change again without a word
    await run('update visits set seats = 5, updated_at = null where id = 12');
    expect((await their.sync(id)).asked).toBe(5000);
    await same();
    await run('update visits set updated_at = now() where id = 12');
    await their.sync(id);

    // Changed without a trace. A week after the last whole read, it is put right
    await run('update visits set seats = 1 where id = 11');
    await their.sync(id);
    expect(await their.record(id, '11')).toMatchObject([{ seats: 11 }]);
    await s.t.asAdmin(
      (admin) =>
        admin`update churngrid.source_tables set synced = jsonb_set(synced, '{wholeAt}', '"2026-01-01T00:00:00Z"')`,
    );
    expect((await their.sync(id)).asked).toBe(5000);
    expect(await their.record(id, '11')).toMatchObject([{ seats: 1 }]);
  });

  it('stops when a table or a column has gone, and keeps the last good one', async () => {
    await run(`create table notes (id int primary key, score int, extra text); insert into notes values (1, 5, 'a'), (2, 4, 'b');
      grant select on notes to ${now.user}`);
    const { id } = await their.add(now, ['notes']);
    await run('alter table notes rename score to rating');
    expect(await their.sync(id)).toMatchObject({
      status: 'changed',
      problem: { title: 'A column has gone from “notes”' },
      copies: [{ number: 1 }],
    });
    await run('alter table notes rename rating to score; alter table notes add colour text');
    expect(await their.sync(id)).toMatchObject({ status: 'ok', copies: [{ number: 1 }] });
    await run('drop table notes');
    expect(await their.sync(id)).toMatchObject({
      status: 'failed',
      problem: { title: 'There is no table called “notes” any more' },
    });
    expect(await their.record(id, '1')).toMatchObject([{ score: 5, extra: 'a' }]);
  });

  it('goes on with another sign-in, if it finds the same tables there', async () => {
    const source = await their.add(now, ['invoices']);
    const user = `second_${now.database}`;
    await now.run((owner) =>
      owner.unsafe(`create role ${user} login password 'made-up'; grant select on clients to ${user}`),
    );
    const second = their.signIn(now, { user, password: 'made-up' });
    const few = await their.connect(second);
    expect(await fault(s.sources.reconnect(who, { id: source.id, connection: few.id }))).toContain(
      'no table called “invoices”',
    );
    await now.run((owner) => owner.unsafe(`grant select on invoices to ${user}`));
    const next = await their.connect(second);
    await s.sources.reconnect(who, { id: source.id, connection: next.id });
    expect(await settled(s, who, source.id)).toMatchObject({ status: 'ok', copies: [{ number: 1 }] });
    expect((await s.connections.about(who, source.id)).now).toMatchObject({ user, host: THEIR_HOST });
    // Two were made and one is left, with the one nobody used
    const users = await s.t.db.withTenant(who, (tx) => tx.select().from(schema.connections));
    expect(users.map((c) => [c.username, c.status]).sort()).toEqual([
      [user, 'ready'],
      [user, 'used'],
    ]);
    expect((await trail(s, who)).join()).toContain('Sign-in to the database changed');
    await now.run((owner) => owner.unsafe(`drop owned by ${user}; drop role ${user}`));
  });

  it('reads every row of another database, whatever the last one said', async () => {
    // Nothing there is newer than what the first one said last, so only a whole read finds the difference
    await other.run((owner) =>
      owner.unsafe(
        "update clients set updated_at = now() - interval '9 days', seats = case id when 5 then 77 else seats end",
      ),
    );
    const { id } = await their.add(now, ['clients']);
    const next = await their.connect(their.signIn(other));
    await s.sources.reconnect(who, { id, connection: next.id });
    expect(await settled(s, who, id)).toMatchObject({ status: 'ok' });
    expect(await their.record(id, '5')).toMatchObject([{ seats: 77 }]);
    expect(await their.contents(id)).toBe(await their.afresh(other, 'clients'));
  });

  it('leaves an account alone once it was refused five times', async () => {
    const { id } = await their.add(now, ['clients']);
    const password = (value: string) => now.run((owner) => owner.unsafe(`alter role ${now.user} password '${value}'`));
    await password('something-else');
    for (let n = 0; n < 5; n++) expect((await their.sync(id)).problem?.title).toBe('The database refused the sign-in');
    // Even the right one is not tried now
    await password(now.password);
    expect((await their.sync(id)).problem?.text).toContain('refused this sign-in five times');
  });

  it('gives the same whatever the settings of the server are', async () => {
    const { id } = await their.add(now, ['clients']);
    const before = await their.contents(id);
    const set = {
      datestyle: 'sql, mdy',
      timezone: "'Asia/Tokyo'",
      extra_float_digits: '0',
      intervalstyle: 'iso_8601',
    };
    const all = (what: (name: string, value: string) => string) =>
      now.run((owner) =>
        owner.unsafe(
          Object.entries(set)
            .map(([n, v]) => `alter role ${now.user} ${what(n, v)}`)
            .join(';'),
        ),
      );
    await all((name, value) => `set ${name} = ${value}`);
    expect(await their.afresh(now, 'clients')).toBe(before);
    // Every row of the source that is already there, which knows how dates are written
    await s.t.asAdmin((admin) => admin`update churngrid.source_tables set synced = null`);
    expect(await their.sync(id)).toMatchObject({ status: 'ok', same: true });
    await all((name) => `reset ${name}`);
  });
});
