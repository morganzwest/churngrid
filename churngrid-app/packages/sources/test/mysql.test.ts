/** MySQL and MariaDB: real servers over TLS, through a real guard. */
import { type AnyDatabase, PASSWORD, startMysql } from '@churngrid/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connector, type Dialect } from './connector.ts';
import { settled, somebody, type Workspace } from './start.ts';
import { startTheirs } from './theirs.ts';

/** The first words of a server of an old version that has no TLS. */
const greeting = Buffer.concat([
  Buffer.from([10]),
  Buffer.from('5.7.44\0'),
  Buffer.from([1, 0, 0, 0]),
  Buffer.from('abcdefgh\0'),
  Buffer.from([0xff, 0xf7, 33, 2, 0, 0x0f, 0x80, 21, ...Array(10).fill(0)]),
  Buffer.from('ijklmnopqrst\0mysql_native_password\0'),
]);
const DIALECT: Dialect = {
  moment: 'timestamp',
  bytes: ['varbinary(8)', "'1'", "'0'"],
  newUser: (user, password) => `create user ${user} identified by '${password}'`,
  nobody: (user, database) => `grant create temporary tables on ${database}.* to ${user}`,
  writer: (user, table) => `grant select, insert on ${table} to ${user}`,
  forget: (user) => `drop user ${user}`,
  rename: (table, from, to) => `alter table ${table} rename column ${from} to ${to}`,
  master: { user: 'root', password: PASSWORD },
  impostors: [
    ['not-encrypted', (socket) => socket.write(Buffer.concat([Buffer.from([greeting.length, 0, 0, 0]), greeting]))],
    ['broken-off', (socket) => socket.end('SSH-2.0-OpenSSH_9.9\r\n')],
    ['broken-off', (socket) => socket.destroy()],
  ],
};

for (const family of ['mysql', 'mariadb'] as const)
  describe(family === 'mysql' ? 'MySQL' : 'MariaDB', () => {
    let their: Awaited<ReturnType<typeof startTheirs>>;
    let db: AnyDatabase;
    let who: Workspace;
    beforeAll(async () => {
      db = await startMysql(family);
      their = await startTheirs(() => who, [db]);
    });
    afterAll(() => their?.stop());
    beforeEach(async () => {
      who = await somebody(their.s.t.db);
    });
    connector(DIALECT, { their: () => their, db: () => db, who: () => who });

    it('may use any names and types', async () => {
      const shape = family === 'mysql' ? "json default ('{}')" : 'json';
      await db.sql(`set sql_mode = '';
        create table \`Kunden \`\`A"; drop\` (\`Kunde Nr.\` bigint unsigned primary key, \`drop table x;--\` text, mood enum('happy','cross'),
          extra ${shape}, bild blob, wert double, gesamt decimal(30,2), klein float, zeit time, tag date, wann datetime(6),
          kennung binary(16), einer bit(1), viele bit(12), jahr year, ort point);
        insert into \`Kunden \`\`A"; drop\` values
          (1, 'one\\n"two", three €', 'happy', '{"a": 1}', x'00', 1e20, -3, 0.1, '10:30', '2026-01-02', '2026-01-02 03:04:05.678',
           x'00112233445566778899AABBCCDDEEFF', 1, 5, 2026, point(1, 2)),
          (18446744073709551615, '', null, null, null, 1.7e308, 12345678901234567890.12, -0.1, null, '0000-00-00', '0000-00-00',
           null, 0, null, null, null);
        create view busy as select id, seats from clients where seats > 30;
        create table empty_one (id int, note text);
        create table no_columns (picture blob);
        create table many (n int primary key auto_increment, place int);
        insert into many (place) select i from counted order by i;
        analyze table many;
        ${['`Kunden ``A"; drop`', 'busy', 'empty_one', 'no_columns', 'many'].map((t) => `grant select on ${t} to ${db.user}`).join(';')}`);
      const state = await their.connect(their.signIn(db));
      const named = new Map(state.found?.tables.map((t) => [t.name, t]));
      expect([...named.keys()].sort()).toEqual([
        'Kunden `A"; drop',
        'busy',
        'clients',
        'empty_one',
        'invoices',
        'many',
      ]);
      expect([named.get('busy')?.rows, named.get('empty_one')?.rows]).toEqual([1125, 0]);
      const odd = named.get('Kunden `A"; drop');
      expect(odd?.columns.map((c) => c.name)).not.toContain('bild');
      expect(odd?.first_rows).toEqual([
        [
          ...['1', 'one\n"two", three €', 'happy', '{"a": 1}', '100000000000000000000.00000000000000000000'],
          ...['-3.00', '0.1', '10:30:00', '2026-01-02', '2026-01-02T03:04:05'],
          ...['00112233445566778899aabbccddeeff', 'Yes', '5', '2026'],
        ],
        [
          ...['18446744073709551615', null, null, null, '1.7e308', '12345678901234567890.12', '-0.1', null],
          ...[null, null, null, 'No', null, null],
        ],
      ]);
      // Not only its beginning, which is often the oldest
      const place = named.get('many')?.columns.find((c) => c.name === 'place');
      expect(Number(place?.high)).toBeGreaterThan(25_000);

      const tables = [odd, named.get('empty_one'), named.get('busy')].flatMap((t) => (t ? [t.name ?? ''] : []));
      expect(await their.add(db, tables)).toMatchObject({ status: 'ok', rows: 1127 });
    });

    it('takes a day of nothing but zeros for no day at all', async () => {
      await db.sql(`set sql_mode = ''; create table older (id int zerofill primary key, note text, updated_at datetime);
        insert into older select i, 'Old', now() - interval i day from counted where i <= 40;
        grant select on older to ${db.user}`);
      const { id } = await their.add(db, ['older']);
      expect(await their.record(id, '7')).toMatchObject([{ note: 'Old' }]);
      await db.sql(
        `set sql_mode = ''; delete from older where id = 1; insert into older values (41, 'New', '0000-00-00')`,
      );
      expect(await their.sync(id)).toMatchObject({ status: 'ok', rows: 40, asked: 40 });
      expect(await their.contents(id)).toBe(await their.afresh(db, 'older'));
      await db.sql('drop table older');
    });

    it('never takes a sample for the whole table', async () => {
      await db.sql(`create table sparse (id bigint primary key); insert into sparse select i * i * i from counted;
        analyze table sparse; create table flags (bits bit(20) primary key); insert into flags select i from counted;
        analyze table flags; grant select on sparse to ${db.user}; grant select on flags to ${db.user}`);
      const { found } = await their.connect(their.signIn(db));
      for (const name of ['sparse', 'flags']) {
        const table = found?.tables.find((t) => t.name === name);
        expect(table).toMatchObject({ about: true });
        expect(table?.rows).toBeGreaterThan(20_000);
      }
      await db.sql('drop table sparse; drop table flags');
    });

    it('knows what a sign-in may do in a roundabout way', async () => {
      const user = `odd_${db.database}`;
      const role = `crew_${db.database}`;
      const password = 'Made-up-42';
      await db.sql(
        `create user ${user} identified by '${password}'; grant select on ${db.database}.* to ${user}; create role ${role}`,
      );
      const writes = async () => (await their.connect(their.signIn(db, { user, password }))).found?.can_write;
      expect(await writes()).toBe(false);
      await db.sql(`grant delete on ${db.database}.* to ${role}; grant ${role} to ${user}`);
      // Not in use, but whoever has the password can change that
      expect(await writes()).toBe(true);
      await db.sql(`revoke ${role} from ${user}; grant create view on ${db.database}.* to ${user}`);
      expect(await writes()).toBe(true);
      await db.sql(`drop role ${role}; drop user ${user}`);
    });

    it('gives the same whatever the settings of the server are', async () => {
      const { id } = await their.add(db, ['clients']);
      const before = await their.contents(id);
      await db.sql(
        `set global time_zone = '+09:00'; set global sql_mode = 'ANSI_QUOTES,PAD_CHAR_TO_FULL_LENGTH,PIPES_AS_CONCAT';
          set global sql_select_limit = 100`,
      );
      expect(await their.afresh(db, 'clients')).toBe(before);
      await db.sql(
        `set global time_zone = 'SYSTEM'; set global sql_mode = default; set global sql_select_limit = default`,
      );
    });

    it('leaves an account alone that was refused five times', async () => {
      const { id } = await their.add(db, ['clients']);
      await db.sql(`alter user ${db.user} identified by 'something-else'`);
      for (let n = 0; n < 5; n++)
        expect((await their.sync(id)).problem?.title).toBe('The database refused the sign-in');
      await db.sql(`alter user ${db.user} identified by '${db.password}'`);
      expect((await their.sync(id)).problem?.text).toContain('refused this sign-in five times');
      expect(await settled(their.s, who, id)).toMatchObject({ status: 'failed', copies: [{ number: 1 }] });
    });
  });
