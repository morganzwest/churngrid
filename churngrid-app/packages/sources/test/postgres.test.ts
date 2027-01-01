/** Signing in to somebody's own database, and the first copy: real servers over TLS, through a real guard. */
import { ConnectProblem, newId } from '@churngrid/contract';
import { schema } from '@churngrid/db';
import { PASSWORD, THEIR_HOST, type TheirDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type SignIn, tidy } from '../src/index.ts';
import { CONNECT } from '../src/problems.ts';
import { connector, type Dialect } from './connector.ts';
import { everything, fault, settled, somebody, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

type Their = Awaited<ReturnType<typeof startTheirs>>;
let their: Their;
let s: Their['s'];
let now: TheirDatabase;
let old: TheirDatabase;
let who: Workspace;
beforeAll(async () => {
  their = await startTheirs(() => who, [{}, { version: '13' }]);
  s = their.s;
  [now, old] = their.theirs as [TheirDatabase, TheirDatabase];
});
afterAll(() => their?.stop());
beforeEach(async () => {
  who = await somebody(s.t.db);
});

const DIALECT: Dialect = {
  moment: 'timestamptz',
  bytes: ['bytea', "'1'", "'0'"],
  newUser: (user, password) => `create role ${user} login password '${password}'`,
  nobody: () => '',
  writer: (user, table) => `grant select, insert on ${table} to ${user}`,
  forget: (user) => `drop owned by ${user}; drop role ${user}`,
  rename: (table, from, to) => `alter table ${table} rename ${from} to ${to}`,
  master: { user: 'postgres', password: PASSWORD },
  impostors: [
    // What a real server without TLS answers
    ['not-encrypted', (socket) => socket.once('data', () => socket.write('N'))],
    ['broken-off', (socket) => socket.once('data', () => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'))],
    ['broken-off', (socket) => socket.once('data', () => socket.destroy())],
  ],
};
for (const version of ['18', '13'])
  describe(`version ${version}`, () =>
    connector(DIALECT, { their: () => their, db: () => (version === '18' ? now : old), who: () => who }));

describe('a database', () => {
  it('gives its password to nobody, and keeps it only sealed', async () => {
    const source = await their.add(now, ['clients']);
    const everywhere = await s.t.asAdmin(async (admin) => {
      const tables = await admin<{ name: string }[]>`
        select table_schema || '.' || table_name as name from information_schema.tables
         where table_schema in ('churngrid', 'people') and table_type = 'BASE TABLE'`;
      const texts = await Promise.all(tables.map(({ name }) => admin.unsafe(`select x::text from ${name} x`)));
      return JSON.stringify(texts);
    });
    expect(everywhere).toContain(THEIR_HOST);
    expect(everywhere).not.toContain(now.password);
    expect(JSON.stringify([s.log, s.guard.log, await s.connections.about(who, source.id)])).not.toContain(now.password);
    // It is deleted with the source, and the copies stay for a while
    const sealed = () => s.t.db.withTenant(who, (tx) => tx.select().from(schema.sealedValues));
    expect(await sealed()).toHaveLength(1);
    await s.sources.remove(who, source.id);
    expect(await sealed()).toEqual([]);
    expect(await s.t.db.withTenant(who, (tx) => tx.select().from(schema.connections))).toEqual([]);
    expect(await fault(s.sources.sync(who, source.id))).toContain('nothing at this address');
  });

  it('shows what was found only to whoever asked, and keeps none of it', async () => {
    const [unused, used] = [await their.connect(their.signIn(now)), await their.connect(their.signIn(now))];
    const other: Workspace = { ...who, actor: { ...who.actor, id: newId('user') } };
    expect(await fault(s.connections.state(other, unused.id))).toContain('nothing at this address');
    expect(await fault(s.connections.drop(other, unused.id))).toContain('nothing at this address');
    const { id } = await s.sources.add(who, {
      connection: used.id,
      name: 'Operations',
      tables: everything(used).slice(0, 1),
    });
    await settled(s, who, id);
    expect(await fault(s.connections.state(who, used.id))).toContain('nothing at this address');
    const look = (of: string) =>
      s.store.readAll(who, { kind: 'look', of, number: 1 }).then(
        () => 'there',
        () => 'gone',
      );
    expect([await look(unused.id), await look(used.id)]).toEqual(['there', 'there']);
    await s.t.asAdmin((admin) => admin`update churngrid.connections set expires_at = now() where id = ${unused.id}`);
    await tidy(s.parts, new AbortController().signal);
    expect([await look(unused.id), await look(used.id)]).toEqual(['gone', 'gone']);
    // The one that is used still works
    expect(await their.sync(id)).toMatchObject({ status: 'ok' });
    expect(await s.t.db.withTenant(who, (tx) => tx.select().from(schema.sealedValues))).toHaveLength(1);
  });

  it('may use any names and types', async () => {
    await old.run((owner) =>
      owner.unsafe(`
      create schema "Sales; drop"; create type mood as enum ('happy', 'cross'); create domain fee as numeric(8,2);
      create table "Sales; drop"."Kunden ""A""" ("Kunde Nr." bigint primary key, "drop table x;--" text, stimmung mood,
        betrag fee, tags text[], extra jsonb, bild bytea, wert double precision, gesamt numeric, dauer interval,
        zeit time, wann timestamp, ort inet);
      insert into "Sales; drop"."Kunden ""A""" values
        (1, E'one\\n"two", three', 'happy', 12.50, '{a,"b,c"}', '{"a": 1}', '\\x00', 'Infinity', 'NaN', '2 days', '10:30', '2026-01-02 03:04:05.678', '10.0.0.1'),
        (2, E'\\\\.', null, -3, null, null, null, 1e20, 0.1, null, null, 'infinity', null),
        (3, '', 'cross', 0, '{}', 'null', null, 0.1, 12345678901234567890.12, null, null, '0044-03-15 BC', null);
      create table parts_of (id int, year int) partition by list (year);
      create table parts_of_2025 partition of parts_of for values in (2025);
      insert into parts_of select i, 2025 from generate_series(1, 50) i;
      create view busy as select id, seats from clients where seats > 30;
      create materialized view plans as select plan, count(*) from clients group by plan;
      create table empty_one (id int, note text);
      create table no_columns ();
      grant usage on schema "Sales; drop" to ${old.user};
      grant select on "Sales; drop"."Kunden ""A""", parts_of, busy, plans, empty_one, no_columns to ${old.user};`),
    );
    const { found } = await their.connect(their.signIn(old));
    expect(found?.tables.map((t) => [t.name, t.rows])).toEqual([
      ['busy', 1125],
      ['clients', 5000],
      ['empty_one', 0],
      ['invoices', 30_000],
      ['parts_of', 50],
      ['plans', 3],
      ['Sales; drop.Kunden "A"', 3],
    ]);
    const odd = found?.tables.at(-1);
    expect(odd?.columns.map((c) => c.name)).not.toContain('bild');
    expect(odd?.first_rows).toEqual([
      [
        '1',
        'one\n"two", three',
        'happy',
        '12.50',
        '{a,"b,c"}',
        '{"a": 1}',
        null,
        'NaN',
        '2 days',
        '10:30:00',
        '2026-01-02T03:04:05',
        '10.0.0.1',
      ],
      ['2', '\\.', null, '-3.00', null, null, '100000000000000000000', '0.1', null, null, null, null],
      [
        '3',
        null,
        'cross',
        '0.00',
        '{}',
        'null',
        '0.1',
        '12345678901234567890.12',
        null,
        null,
        '0044-03-15T00:00:00',
        null,
      ],
    ]);
    const page = await their.add(old, ['Sales; drop.Kunden "A"', 'empty_one', 'busy']);
    expect(page).toMatchObject({ status: 'ok', rows: 1128 });
  });
});

describe('rows that are hidden from a sign-in', () => {
  const half = (table: string) => `create table ${table} (id int primary key, region text, updated_at timestamptz);
    insert into ${table} select i, case when i % 2 = 0 then 'north' else 'south' end, now() - interval '3 days'
      from generate_series(1, 40) i;
    alter table ${table} enable row level security;`;
  for (const version of ['18', '13'])
    it(`are found in tables and views, and only there (version ${version})`, async () => {
      const db = version === '18' ? now : old;
      const { user } = db;
      const staff = `staff_${db.database}`;
      const all = `all_${db.database}`;
      await db.sql(`create role ${staff}; grant ${staff} to ${user}; create role ${all} login bypassrls password 'Made-up-42';
        ${half('s_north')} create policy p on s_north for select to ${user} using (region = 'north');
        ${half('s_none')}
        ${half('s_others')} create policy p on s_others for select to ${all} using (true);
        ${half('s_less')} create policy p on s_less using (true);
        create policy q on s_less as restrictive for select to ${user} using (region = 'north');
        ${half('s_forced')} alter table s_forced force row level security; alter table s_forced owner to ${user};
        ${half('s_every')} create policy p on s_every for select to ${staff} using (true);
        create policy q on s_every for select to ${user} using (region = 'north');
        ${half('s_owned')} alter table s_owned owner to ${user};
        ${half('s_off')} alter table s_off disable row level security; create policy p on s_off using (false);
        create view s_view as select * from s_north;
        create function s_count() returns bigint language sql stable as 'select count(*) from public.s_north';
        create view s_function as select id, s_count() as n from s_every;
        ${version === '18' ? `create view s_invoker with (security_invoker) as select * from s_north; create view s_behind as select * from s_invoker;` : ''}
        grant select on all tables in schema public to ${user}, ${all}`);
      const look = async (more: Partial<SignIn> = {}) => {
        const { found } = await their.connect(their.signIn(db, more));
        const tables = found?.tables.filter((t) => t.name?.startsWith('s_')) ?? [];
        return { tables: tables.map((t) => [t.name, t.rows, t.sight]), out: found?.left_out.map((t) => t.name) };
      };
      const invokers = (rows: number, sight?: string) =>
        version === '18' ? ['s_behind', 's_invoker'].map((name) => [name, rows, sight]) : [];
      const [behind, invoker] = invokers(20, 'part');
      expect(await look()).toEqual({
        tables: [
          ...(behind ? [behind] : []),
          ['s_every', 40, undefined],
          ['s_forced', 0, 'part'],
          ...(invoker ? [invoker] : []),
          ['s_less', 20, 'part'],
          ['s_none', 0, 'part'],
          ['s_north', 20, 'part'],
          ['s_off', 40, undefined],
          ['s_others', 0, 'part'],
          ['s_owned', 40, undefined],
          ['s_view', 40, undefined],
        ],
        out: ['s_function'],
      });
      // One that is held to no policy is given every row of them, and hears nothing about it
      const free = await look({ user: all, password: 'Made-up-42' });
      expect(free.out).toEqual([]);
      expect(free.tables).toHaveLength(version === '18' ? 12 : 10);
      expect(free.tables.every(([, rows, sight]) => rows === 40 && sight === undefined)).toBe(true);
      await db.sql(`drop view s_function; drop function s_count();
        ${version === '18' ? 'drop view s_behind; drop view s_invoker;' : ''} drop view s_view;
        drop table s_north, s_none, s_others, s_less, s_forced, s_every, s_owned, s_off;
        drop owned by ${all}; drop role ${all}; drop role ${staff}`);
    });

  it('stop a copy until somebody says that the others will do', async () => {
    const { user } = now;
    await now.sql(`${half('visits')} alter table visits disable row level security; grant select on visits to ${user}`);
    const { id } = await their.add(now, ['visits']);
    expect((await s.sources.one(who, id)).tables).toMatchObject([{ rows: 40, sight: null }]);
    // As for a source from before ChurnGrid looked for it
    await now.sql(`alter table visits enable row level security;
      create policy p on visits for select to ${user} using (region = 'north')`);
    const stopped = await their.sync(id);
    expect(stopped).toMatchObject({
      status: 'failed',
      hidden: stopped.tables[0]?.id,
      copies: [{ number: 1, rows: 40 }],
    });
    expect(stopped.problem?.title).toBe('Some rows of “visits” are hidden from this sign-in');
    expect(stopped.problem?.text).toContain('BYPASSRLS');
    // The password was right, so it is asked again when it is due
    expect(stopped.dueAt).not.toBeNull();

    const table = stopped.hidden ?? '';
    expect(await fault(s.sources.partly(who, { id, table: newId('table') }))).toContain('nothing at this address');
    expect(await fault(s.sources.partly(await somebody(s.t.db), { id, table }))).toContain('nothing at this address');
    await s.sources.partly(who, { id, table });
    const part = await settled(s, who, id);
    expect(part).toMatchObject({ status: 'ok', rows: 20, hidden: null, tables: [{ rows: 20, sight: 'part' }] });
    expect(await their.record(id, '1')).toEqual([]);
    expect(await fault(s.sources.partly(who, { id, table }))).toContain('nothing at this address');

    // Other rows, and as many of them. Asking only for what changed would not notice
    await now.sql(`alter policy p on visits using (region = 'south')`);
    expect(await their.sync(id)).toMatchObject({ status: 'ok', rows: 20, asked: 20 });
    expect(await their.record(id, '1')).toMatchObject([{ region: 'south' }]);
    expect(await their.record(id, '2')).toEqual([]);

    // Another sign-in may see fewer rows, so somebody has to say it again
    const again = await their.connect(their.signIn(now));
    await s.sources.reconnect(who, { id, connection: again.id });
    expect(await settled(s, who, id)).toMatchObject({ status: 'failed', hidden: table, rows: 20 });

    // Once its sign-in may see every row, nothing is said any more
    await now.sql('alter policy p on visits using (true)');
    expect(await their.sync(id)).toMatchObject({ status: 'ok', rows: 40, tables: [{ rows: 40, sight: null }] });
    await now.sql('drop table visits');
  });

  it('are agreed to for the right one of two tables whose long names begin the same', async () => {
    // As long as PostgreSQL lets a name be. What is said about it has room for the first 60 characters
    const [one, two] = ['1', '2'].map((n) => `${'visits_'.repeat(9).slice(0, 62)}${n}`) as [string, string];
    for (const table of [one, two])
      await now.sql(`${half(table)} alter table ${table} disable row level security;
        grant select on ${table} to ${now.user}`);
    const { id, tables } = await their.add(now, [one, two]);
    expect(tables.map((t) => t.label)).toEqual([one, two]);
    await now.sql(`alter table ${two} enable row level security`);
    expect(await their.sync(id)).toMatchObject({ status: 'failed', hidden: tables[1]?.id });
    expect(await fault(s.sources.partly(who, { id, table: tables[0]?.id ?? '' }))).toContain('nothing at this address');
    await now.sql(`drop table ${one}, ${two}`);
  });

  it('cannot be agreed to for a view that reaches them through a function', async () => {
    const { user } = now;
    await now.sql(`${half('stays')} alter table stays disable row level security;
      create function how_many() returns bigint language sql stable as 'select count(*) from public.stays';
      create view nights as select id, how_many() as n from stays;
      grant select on stays, nights to ${user}`);
    const { id } = await their.add(now, ['nights']);
    await now.sql(`alter table stays enable row level security;
      create policy p on stays for select to ${user} using (region = 'north')`);
    const stopped = await their.sync(id);
    expect(stopped).toMatchObject({ status: 'failed', hidden: null, copies: [{ number: 1, rows: 40 }] });
    expect(stopped.problem?.title).toBe('Rows that “nights” needs may be hidden from this sign-in');
    expect(stopped.problem?.text).toContain('cannot be copied in part');
    const [view] = stopped.tables;
    expect(await fault(s.sources.partly(who, { id, table: view?.id ?? '' }))).toContain('nothing at this address');
    await now.sql('drop view nights; drop function how_many(); drop table stays');
  });

  it('are agreed to when the table is chosen, and not by leaving it out of the answer', async () => {
    await now.sql(`${half('calls')} create policy p on calls for select to ${now.user} using (region = 'north');
      grant select on calls to ${now.user}`);
    const state = await their.connect(their.signIn(now));
    const [calls] = everything(state).filter((t) => t.name === 'calls');
    if (!calls) throw new Error('It was not found');
    const { partly, ...silent } = calls;
    expect(partly).toBe(true);
    const add = (tables: (typeof calls)[]) => s.sources.add(who, { connection: state.id, name: 'Calls', tables });
    expect(await fault(add([silent]))).toContain('Some rows of “calls” may be hidden from this sign-in');
    const { id } = await add([calls]);
    expect(await settled(s, who, id)).toMatchObject({ status: 'ok', rows: 20, tables: [{ sight: 'part' }] });
    await now.sql('drop table calls');
  });
});

describe('a connection that fails', () => {
  it('has words for everything that can go wrong', () => {
    expect(Object.keys(CONNECT).sort()).toEqual([...ConnectProblem.options].sort());
  });
  it('is refused before anybody is asked when the form is wrong', async () => {
    const begin = (more: Partial<SignIn>) => fault(s.connections.start(who, their.signIn(now, more)));
    expect(await begin({ host: ' ' })).toBe('Enter a host name.');
    for (const host of ['postgres://db.example', 'db.example/x', 'me@db.example', 'db example'])
      expect(await begin({ host })).toContain('only the host name');
    for (const host of ['tcp:db.example,1433', 'db.example:5432'])
      expect(await begin({ host })).toContain('The port has a field of its own');
    expect(await begin({ host: 'pc\\sqlexpress' })).toContain('the name of the instance');
    for (const host of ['-x', 'dé.example', 'a'.repeat(254)])
      expect(await begin({ host })).toBe('This is not a host name.');
    for (const port of [0, 22, 443, 1023, 65_536, Number.NaN])
      expect(await begin({ port })).toContain('from 1024 to 65535');
    for (const port of [3389, 6443, 8080, 5901]) expect(await begin({ port })).toContain('another kind of service');
    expect(await begin({ database: '' })).toBe('Enter the database name.');
    expect(await begin({ user: 'a\0options\0-c x' })).toBe('This is not a user name.');
    expect(await begin({ password: '' })).toBe('Enter the password.');
    expect(await begin({ authority: 'hello' })).toContain('not a certificate');
    expect(await begin({ authority: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' })).toContain(
      'private key',
    );
    expect(await s.t.db.withTenant(who, (tx) => tx.select().from(schema.jobs))).toEqual([]);
  });
  it('leaves an account alone after five refusals, whoever asks', async () => {
    const source = await their.add(now, ['clients']);
    for (let i = 0; i < 4; i++) await their.connect(their.signIn(now, { password: `wrong ${i}` }));
    // A sign-in that works starts the count again
    await their.connect(their.signIn(now));
    for (let i = 0; i < 5; i++) await their.connect(their.signIn(now, { password: `wrong ${i}` }));
    const seen = s.guard.log.length;
    const wait = 'The database refused this sign-in five times. Try again in 15 minutes';
    expect(await fault(s.connections.start(who, their.signIn(now)))).toContain(wait);
    // From another workspace of the organisation too, and for the source that has the right password
    const workspaceId = newId('workspace');
    await s.t.db.withTenant({ orgId: who.orgId, actor: who.actor }, (tx) =>
      tx.insert(schema.workspaces).values({ id: workspaceId, orgId: who.orgId, name: 'Another' }),
    );
    expect(await fault(s.connections.start({ ...who, workspaceId }, their.signIn(now)))).toContain(wait);
    const after = await their.sync(source.id);
    expect(after).toMatchObject({ status: 'failed', copies: [{ number: 1 }] });
    expect(after.problem?.text).toContain(wait);
    expect(s.guard.log).toHaveLength(seen);
    // It is that one account which waits, not the server or everybody on it
    const other = await their.connect(their.signIn(now, { user: 'somebody_else' }));
    expect(other).toMatchObject({ status: 'refused', problem: { field: CONNECT['sign-in-refused'].field } });
    await s.t.asAdmin((admin) => admin`update churngrid.connection_tries set until = now()`);
    expect(await their.sync(source.id)).toMatchObject({ status: 'ok', problem: null });
  });
  it('is not for looking around: thirty tests an hour for one organisation', async () => {
    const begin = () => fault(s.connections.start(who, their.signIn(now, { host: 'nowhere.example' })));
    const all = [];
    for (let i = 0; i < 31; i++) all.push(await begin());
    expect(all.filter(Boolean)).toEqual([expect.stringContaining('many connections in the last hour')]);
    expect(all[30]).toBeTruthy();
  });
});
