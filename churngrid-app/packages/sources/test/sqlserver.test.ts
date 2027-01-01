/** A real SQL Server over TLS, through a real guard. It is large, so it is only run by `pnpm check:sqlserver`. */
import { type AnyDatabase, SQL_PASSWORD, startSqlServer } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connector, type Dialect } from './connector.ts';
import { settled, somebody, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

/** What a server says that will not speak encrypted. */
const plain = Buffer.from([4, 1, 0, 26, 0, 0, 1, 0, 0, 0, 11, 0, 6, 1, 0, 17, 0, 1, 255, 16, 0, 0, 0, 0, 0, 2]);
const DIALECT: Dialect = {
  moment: 'datetime2',
  bytes: ['varbinary(8)', '0x31', '0x30'],
  newUser: (user, password) => `create login ${user} with password = '${password}'; create user ${user}`,
  nobody: (user) => `grant view definition to ${user}`,
  writer: (user, table) => `grant select, insert on ${table} to ${user}`,
  forget: (user) => `drop user ${user}; drop login ${user}`,
  rename: (table, from, to) => `exec sp_rename '${table}.${from}', '${to}', 'column'`,
  master: { user: 'sa', password: SQL_PASSWORD },
  impostors: [
    ['not-encrypted', (socket) => socket.once('data', () => socket.write(plain))],
    ['broken-off', (socket) => socket.end('SSH-2.0-OpenSSH_9.9\r\n')],
    ['broken-off', (socket) => socket.destroy()],
  ],
};

describe('SQL Server', () => {
  let their: Awaited<ReturnType<typeof startTheirs>>;
  let db: AnyDatabase;
  let who: Workspace;
  beforeAll(async () => {
    db = await startSqlServer();
    their = await startTheirs(() => who, [db]);
  }, 180_000);
  afterAll(() => their?.stop());
  beforeEach(async () => {
    who = await somebody(their.s.t.db);
  });
  connector(DIALECT, { their: () => their, db: () => db, who: () => who });

  it('may use any names and types', async () => {
    await db.sql(`exec('create schema [Büro ]]1]');
      create table [Büro ]]1].[Kunden "A"]]; drop] ([Kunde Nr.] bigint primary key, [drop table x;--] ntext, mood char(8),
        extra xml, bild varbinary(max), wert float, gesamt decimal(30,2), klein real, preis money, zeit time, tag date,
        wann datetime2(7), dort datetimeoffset, kennung uniqueidentifier, einer bit, winzig tinyint, ort geography,
        baum hierarchyid, stand rowversion, alt text);
      insert into [Büro ]]1].[Kunden "A"]]; drop] values
        (1, N'one' + nchar(10) + N'"two", three € 😀', 'happy', '<a>1</a>', 0x00, 1e20, -3, 0.1, 12.3456, '10:30', '2026-01-02',
          '2026-01-02 03:04:05.6789012', '2026-01-02 03:04:05 +09:00', '00112233-4455-6677-8899-AABBCCDDEEFF', 1, 255, null, '/1/',
          default, 'Zoë'),
        (9223372036854775807, N'half ' + nchar(0xD83D), null, null, null, -0.000001, 1234567890123456789012345678.12, null, -1,
          null, '0001-01-01', '9999-12-31', '0001-01-01 00:00 +00:00', null, 0, 0, null, null, default, '');
      grant select on [Büro ]]1].[Kunden "A"]]; drop] to ${db.user}`);
    await db.sql('create view busy as select id, seats from clients where seats > 30');
    await db.sql(`create table empty_one (id int, note text);
      create table no_columns (picture image);
      create table part (id int primary key, [seen.so] int, [unseen.so] int, [[id]]] int);
      insert into part values (1, 2, 3, 4);
      grant select on busy to ${db.user}; grant select on empty_one to ${db.user};
      grant select on no_columns to ${db.user}; grant select on part (id, [seen.so]) to ${db.user}`);
    const state = await their.connect(their.signIn(db));
    const named = new Map(state.found?.tables.map((t) => [t.name, t]));
    const kunden = 'Büro ]1.Kunden "A"]; drop';
    expect([...named.keys()].sort()).toEqual([kunden, 'busy', 'clients', 'empty_one', 'invoices', 'part']);
    expect([named.get('busy')?.rows, named.get('empty_one')?.rows]).toEqual([1125, 0]);
    expect(named.get('part')?.columns.map((c) => c.name)).toEqual(['id', 'seen.so']);
    const odd = named.get(kunden);
    expect(odd?.first_rows).toEqual([
      [
        ...['1', 'one\n"two", three € 😀', 'happy', '<a>1</a>', '100000000000000000000', '-3.00', '0.1', '12.3456'],
        ...['10:30:00', '2026-01-02', '2026-01-02T03:04:05', '2026-01-01T18:04:05'],
        ...['00112233-4455-6677-8899-aabbccddeeff', 'Yes', '255', 'Zoë'],
      ],
      [
        ...[
          '9223372036854775807',
          'half \uFFFD',
          null,
          null,
          '-0.000001',
          '1234567890123456789012345678.12',
          null,
          '-1.0000',
        ],
        ...[null, '0001-01-01', '9999-12-31T00:00:00', '0001-01-01T00:00:00', null, 'No', '0', null],
      ],
    ]);
    const tables = [odd, named.get('empty_one'), named.get('busy')].flatMap((t) => (t ? [t.name ?? ''] : []));
    expect(await their.add(db, tables)).toMatchObject({ status: 'ok', rows: 1127 });
  });

  it('leaves out what is masked, which would come as made-up values', async () => {
    await db.sql(`create table pay (id int primary key, half as amount / 2, day int, amount int masked with (function = 'default()'));
      insert into pay (id, day, amount) values (1, 2, 30);
      exec('create view pay_seen as select id, amount * 2 as twice from pay');
      grant select on pay to ${db.user}; grant select on pay_seen to ${db.user}`);
    const seen = async () => {
      const { found } = await their.connect(their.signIn(db));
      return found?.tables.filter((t) => t.name?.startsWith('pay')).map((t) => [t.name, t.columns.map((c) => c.name)]);
    };
    expect(await seen()).toEqual([['pay', ['id', 'day']]]);
    await db.sql(`grant unmask to ${db.user}`);
    expect(await seen()).toEqual([
      ['pay', ['id', 'half', 'day', 'amount']],
      ['pay_seen', ['id', 'twice']],
    ]);
    await db.sql(`revoke unmask from ${db.user}; drop view pay_seen; drop table pay`);
  });

  it('says where a security policy filters rows, and where it cannot tell', async () => {
    await db.sql(`create table regions (id int primary key, region varchar(10), updated_at datetime2);
      insert into regions select n, iif(n % 2 = 0, 'north', 'south'), dateadd(day, -n, '2026-01-01')
        from (select top 40 row_number() over (order by object_id) as n from sys.all_objects) x`);
    await db.sql(`exec('create view regions_seen as select id from regions');
      exec('create function only_north (@region varchar(10)) returns table with schemabinding as
              return select 1 as yes where @region = ''north''');
      grant select on regions to ${db.user}; grant select on regions_seen to ${db.user}`);
    const names = ['clients', 'regions', 'regions_seen'];
    const sights = async () => {
      const { found } = await their.connect(their.signIn(db));
      return names.map((name) => found?.tables.find((t) => t.name === name)?.sight);
    };
    // It is not told that there are policies, and so not that there are none
    expect(await sights()).toEqual(['unknown', 'unknown', 'unknown']);
    await db.sql(`grant view definition to ${db.user}`);
    expect(await sights()).toEqual([undefined, undefined, undefined]);
    await db.sql(
      `create security policy hide add filter predicate dbo.only_north(region) on dbo.regions with (state = on)`,
    );
    // Nothing says which views read from it
    expect(await sights()).toEqual([undefined, 'filtered', 'unknown']);
    const page = await their.add(db, ['regions']);
    expect(page).toMatchObject({ status: 'ok', rows: 20, tables: [{ sight: 'filtered' }] });
    // Every row again, because nothing says that the filter lets others through now
    expect(await their.sync(page.id)).toMatchObject({ status: 'ok', rows: 20, asked: 20 });
    await db.sql(`deny view definition on object::dbo.regions to ${db.user}`);
    expect((await sights())[0]).toBe('unknown');
    await db.sql(`revoke view definition on object::dbo.regions from ${db.user}`);
    await db.sql('alter security policy hide with (state = off)');
    expect(await sights()).toEqual([undefined, undefined, undefined]);
    await db.sql(`drop security policy hide; drop view regions_seen; drop function only_north; drop table regions;
      revoke view definition from ${db.user}`);
  });

  it('knows what a sign-in may do in a roundabout way', async () => {
    const user = `odd_${db.database}`;
    const password = 'Made-up-42';
    await db.sql(`create login ${user} with password = '${password}'; create user ${user};
      alter role db_datareader add member ${user}`);
    await db.sql('create procedure tidy_up as delete from clients where 1 = 0');
    // As Management Studio leaves it behind once somebody has opened its diagrams
    await db.sql('create procedure sp_renamediagram as select 1');
    await db.sql(`exec sp_addextendedproperty 'microsoft_database_tools_support', 1, 'schema', 'dbo', 'procedure', 'sp_renamediagram';
      grant execute on sp_renamediagram to public`);
    const writes = async () => (await their.connect(their.signIn(db, { user, password }))).found?.can_write;
    expect(await writes()).toBe(false);
    await db.sql(`exec('create schema office'); exec('create table office.desks (id int)')`);
    for (const [give, take] of [
      [`grant execute on tidy_up to ${user}`, `revoke execute on tidy_up from ${user}`],
      [`grant update (seats) on clients to ${user}`, `revoke update (seats) on clients from ${user}`],
      [`alter role db_ddladmin add member ${user}`, `alter role db_ddladmin drop member ${user}`],
      [`alter authorization on schema::office to ${user}`, 'alter authorization on schema::office to dbo'],
      [`alter authorization on office.desks to ${user}`, 'alter authorization on office.desks to schema owner'],
      [`alter server role securityadmin add member ${user}`, `alter server role securityadmin drop member ${user}`],
      [`create role helpers authorization ${user}`, 'drop role helpers'],
      [`alter server role serveradmin add member ${user}`, `alter server role serveradmin drop member ${user}`],
      [`alter server role bulkadmin add member ${user}`, `alter server role bulkadmin drop member ${user}`],
    ]) {
      await db.sql(`${give}`);
      expect(await writes(), give).toBe(true);
      await db.sql(`${take}`);
      expect(await writes(), take).toBe(false);
    }
    await db.sql(`drop procedure tidy_up; drop procedure sp_renamediagram; drop table office.desks; drop schema office;
      drop user ${user}; drop login ${user}`);
  });

  it('gives the same whether or not its rows can be read as they were at one moment', async () => {
    const { id } = await their.add(db, ['clients']);
    const before = await their.contents(id);
    await db.sql(`alter database ${db.database} set allow_snapshot_isolation on`);
    expect(await their.afresh(db, 'clients')).toBe(before);
  });

  it('says so when the server takes too long, and goes on with the next table', async () => {
    // Each row of this waits for a very large sum
    await db.sql(`create view slow as select count_big(*) as many from counted a, counted b, counted c`);
    await db.sql(`grant select on slow to ${db.user}`);
    const found = (await their.connect(their.signIn(db))).found;
    expect(found?.left_out).toEqual([{ name: 'slow', why: 'It could not be read, or not within ten seconds.' }]);
    expect(found?.tables.map((t) => t.name)).toContain('invoices');
    await db.sql('drop view slow');
  });

  it('leaves an account alone that was refused five times', async () => {
    const { id } = await their.add(db, ['clients']);
    await db.sql(`alter login ${db.user} with password = 'Something-else-7'`);
    for (let n = 0; n < 5; n++) expect((await their.sync(id)).problem?.title).toBe('The database refused the sign-in');
    await db.sql(`alter login ${db.user} with password = '${db.password}'`);
    expect((await their.sync(id)).problem?.text).toContain('refused this sign-in five times');
    expect(await settled(their.s, who, id)).toMatchObject({ status: 'failed', copies: [{ number: 1 }] });
  });
});
