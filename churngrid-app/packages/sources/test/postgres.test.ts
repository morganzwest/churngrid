/** Signing in to somebody's own database, and the first copy: real servers over TLS, through a real guard. */
import { createServer } from 'node:net';
import { ConnectProblem, newId } from '@churngrid/contract';
import { schema } from '@churngrid/db';
import { PASSWORD, THEIR_HOST, type TheirDatabase } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type SignIn, tidy } from '../src/index.ts';
import { CONNECT } from '../src/problems.ts';
import { everything, fault, settled, somebody, trail, type Workspace } from './start.ts';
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

describe('a database', () => {
  it.each(['18', '13'])('of version %s is looked at, copied, and read one record at a time', async (version) => {
    const db = version === '18' ? now : old;
    const state = await their.connect(their.signIn(db));
    expect(state).toMatchObject({ status: 'ready', name: db.database, found: { can_write: false, left_out: [] } });
    const [clients, invoices] = state.found?.tables ?? [];
    expect(clients).toMatchObject({ name: 'clients', rows: 5000, about: true, looked_at: 2000 });
    expect(clients?.columns.map((c) => [c.name, c.type])).toEqual([
      ['id', 'id'],
      ['Company Name', 'text'],
      ['contact_email', 'long_text'],
      ['plan', 'category'],
      ['monthly_fee', 'number'],
      ['seats', 'number'],
      ['is_active', 'yes_no'],
      ['signed_on', 'date'],
      ['updated_at', 'date'],
    ]);
    expect(clients?.columns.filter((c) => c.flag).map((c) => c.name)).toEqual(['contact_email']);
    expect(invoices?.columns.map((c) => c.type)).toEqual(['id', 'id', 'date', 'number', 'yes_no']);

    const { id } = await s.sources.add(who, { connection: state.id, name: 'Operations', tables: everything(state) });
    const page = await settled(s, who, id);
    expect(page).toMatchObject({ kind: 'postgres', status: 'ok', problem: null, rows: 35_000 });
    expect(page.detail).toBe(
      `${THEIR_HOST}${their.at.get(db) === 5432 ? '' : `:${their.at.get(db)}`} / ${db.database}`,
    );
    // Both by the client, although one table calls it `id`
    expect(page.tables.map((t) => [t.label, t.key, t.rows])).toEqual([
      ['clients', 'id', 5000],
      ['invoices', 'client_id', 30_000],
    ]);
    expect(await their.record(id, '17')).toMatchObject([
      { id: '17', 'Company Name': 'Client 17', monthly_fee: 117, seats: 17, is_active: true, signed_on: '2021-01-18' },
    ]);
  });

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

  it('is warned about when its sign-in could change something', async () => {
    const writer = `writer_${now.database}`;
    await now.run((owner) =>
      owner.unsafe(`create role ${writer} login password 'made-up'; grant select, insert on invoices to ${writer}`),
    );
    expect((await their.connect(their.signIn(now, { user: writer, password: 'made-up' }))).found?.can_write).toBe(true);
    await now.run((owner) => owner.unsafe(`drop owned by ${writer}; drop role ${writer}`));
    // Whoever runs the server may do anything, without a word about it on any table
    const master = await their.connect(their.signIn(now, { user: 'postgres', password: PASSWORD }));
    expect(master.found?.can_write).toBe(true);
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

describe('a connection that fails', () => {
  it('says how far it got, and never what the server said', async () => {
    const nobody = `nobody_${now.database}`;
    await now.run((owner) => owner.unsafe(`create role ${nobody} login password 'made-up'`));
    Object.assign(s.guard.names, {
      'inside.example': ['10.0.0.5'],
      'meta.example': ['169.254.169.254'],
      'other.example': s.guard.names[THEIR_HOST],
    });
    const web = createServer((socket) =>
      socket.on('error', () => {}).once('data', () => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')),
    );
    const mute = createServer((socket) => socket.on('error', () => {}).once('data', () => socket.destroy()));
    // What a real server without TLS answers
    const bare = createServer((socket) => socket.on('error', () => {}).once('data', () => socket.write('N')));
    const ports = await Promise.all(
      [web, mute, bare].map(async (server) => {
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        return s.guard.open((server.address() as { port: number }).port);
      }),
    );
    const cases: [ConnectProblem, Partial<SignIn>][] = [
      ['name-not-found', { host: 'nowhere.example' }],
      ['address-refused', { host: 'inside.example' }],
      ['address-refused', { host: 'meta.example' }],
      ['address-refused', { host: '127.0.0.1' }],
      ['address-refused', { host: '::ffff:10.0.0.1' }],
      ['no-answer', { port: 6000 - 1 - 100 }],
      ['not-encrypted', { port: ports[2] ?? 0 }],
      ['broken-off', { port: ports[0] ?? 0 }],
      ['broken-off', { port: ports[1] ?? 0 }],
      ['certificate-refused', { authority: '' }],
      ['certificate-refused', { authority: old.certificate }],
      ['certificate-refused', { host: 'other.example' }],
      ['sign-in-refused', { password: 'wrong' }],
      ['sign-in-refused', { user: 'no_such_user' }],
      ['no-such-database', { database: 'elsewhere' }],
      ['nothing-readable', { user: nobody, password: 'made-up' }],
    ];
    const got = await Promise.all(
      cases.map(async ([, more]) => (await their.connect(their.signIn(now, more))).problem),
    );
    const wanted = cases.map(([failed]) => {
      const { field, ...refusal } = CONNECT[failed];
      return { field, refusal };
    });
    expect(got).toEqual(wanted);
    expect((await trail(s, who)).every((text) => text.startsWith('Connection refused: '))).toBe(true);
    for (const server of [web, mute, bare]) server.close();
    await now.run((owner) => owner.unsafe(`drop role ${nobody}`));
  });
  it('has words for everything that can go wrong', () => {
    expect(Object.keys(CONNECT).sort()).toEqual([...ConnectProblem.options].sort());
  });
  it('is refused before anybody is asked when the form is wrong', async () => {
    const begin = (more: Partial<SignIn>) => fault(s.connections.start(who, their.signIn(now, more)));
    expect(await begin({ host: ' ' })).toBe('Enter a host name.');
    for (const host of ['postgres://db.example', 'db.example/x', 'me@db.example', 'db example'])
      expect(await begin({ host })).toContain('only the host name');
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
