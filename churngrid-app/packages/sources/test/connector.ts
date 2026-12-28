/** What a database of any kind has to do in the same way. Each kind runs these against a real server of its own. */
import { createServer, type Socket } from 'node:net';
import { type ConnectProblem, PORTS } from '@churngrid/contract';
import { type AnyDatabase, strangersCertificate, THEIR_HOST } from '@churngrid/testing';
import { describe, expect, it } from 'vitest';
import type { SignIn } from '../src/index.ts';
import { CONNECT } from '../src/problems.ts';
import { answer, everything, settled, trail, type Workspace } from './start.ts';
import type { startTheirs } from './theirs.ts';

/** How one kind says what the tests need. The rest is said in the same way everywhere. */
export interface Dialect {
  /** The type of a day with a time. */
  moment: string;
  /** The type of a few raw bytes, which are never copied, and two of them. */
  bytes: [string, string, string];
  /** Makes somebody who may sign in and read nothing. */
  nobody(user: string, database: string): string;
  /** Lets somebody write. */
  writer(user: string, table: string): string;
  forget(user: string): string;
  newUser(user: string, password: string): string;
  rename(table: string, from: string, to: string): string;
  /** Who runs the server. */
  master: { user: string; password: string };
  /** Servers that are something else, or have no TLS. */
  impostors: [ConnectProblem, (socket: Socket) => void][];
}
type Their = Awaited<ReturnType<typeof startTheirs>>;

const HOUR = 3_600_000;
const moment = (hoursAgo: number) =>
  `'${new Date(Date.now() - hoursAgo * HOUR).toISOString().slice(0, 19).replace('T', ' ')}'`;

export function connector(
  dialect: Dialect,
  given: { their: () => Their; db: () => AnyDatabase; who: () => Workspace },
): void {
  const { their, db, who } = given;
  const outside = () => their().at.get(db()) ?? 0;
  const run = (text: string) => db().sql(text);
  const signIn = (more: Partial<SignIn> = {}) => their().signIn(db(), more);
  const rows = (from: number, to: number, row: (i: number) => string) =>
    // Each on a line of its own, because the program that asks SQL Server cuts long lines in two
    Array.from({ length: to - from + 1 }, (_, i) => `(${row(from + i)})`).join(',\n');

  describe('a database of any kind', () => {
    it('is looked at, copied, and read one record at a time', async () => {
      const { s } = their();
      const state = await their().connect(signIn());
      expect(state).toMatchObject({ status: 'ready', name: db().database, found: { can_write: false, left_out: [] } });
      const [clients, invoices] = state.found?.tables ?? [];
      // How many there are is the server's own guess, which is quick and rarely quite right
      expect(clients).toMatchObject({ name: 'clients', about: true, looked_at: 2000 });
      expect(Math.abs((clients?.rows ?? 0) - 5000)).toBeLessThan(1000);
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

      const { id } = await s.sources.add(who(), {
        connection: state.id,
        name: 'Operations',
        tables: everything(state),
      });
      const page = await settled(s, who(), id);
      expect(page).toMatchObject({ kind: db().kind, status: 'ok', problem: null, rows: 35_000 });
      expect(page.detail).toBe(
        `${THEIR_HOST}${outside() === PORTS[db().kind] ? '' : `:${outside()}`} / ${db().database}`,
      );
      // Both by the client, although one table calls it `id`
      expect(page.tables.map((t) => [t.label, t.key, t.rows])).toEqual([
        ['clients', 'id', 5000],
        ['invoices', 'client_id', 30_000],
      ]);
      const seventeen = { id: '17', 'Company Name': 'Client 17', monthly_fee: 117, seats: 17, is_active: true };
      expect(await their().record(id, '17')).toMatchObject([{ ...seventeen, signed_on: '2021-01-18' }]);
    });

    it('is warned about when its sign-in could change something', async () => {
      const user = `writer_${db().database}`;
      const password = 'Made-up-42';
      await run(`${dialect.newUser(user, password)}; ${dialect.writer(user, 'invoices')}`);
      expect((await their().connect(signIn({ user, password }))).found?.can_write).toBe(true);
      await run(dialect.forget(user));
      // Whoever runs the server may do anything, without a word about it on any table
      expect((await their().connect(signIn(dialect.master))).found?.can_write).toBe(true);
    });

    it('says how far a connection got that fails, and never what the server said', async () => {
      const { s } = their();
      const user = `nobody_${db().database}`;
      const password = 'Made-up-42';
      await run(`${dialect.newUser(user, password)}; ${dialect.nobody(user, db().database)}`);
      Object.assign(s.guard.names, {
        'inside.example': ['10.0.0.5'],
        'meta.example': ['169.254.169.254'],
        'other.example': s.guard.names[THEIR_HOST],
      });
      const servers = dialect.impostors.map(([, act]) => createServer((socket) => act(socket.on('error', () => {}))));
      const ports = await Promise.all(
        servers.map(async (server) => {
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
        ...dialect.impostors.map(([failed], i): [ConnectProblem, Partial<SignIn>] => [failed, { port: ports[i] ?? 0 }]),
        ['certificate-refused', { authority: '' }],
        ['certificate-refused', { authority: await strangersCertificate() }],
        ['certificate-refused', { host: 'other.example' }],
        ['sign-in-refused', { password: 'wrong' }],
        ['sign-in-refused', { user: 'no_such_user' }],
        ['no-such-database', { database: 'elsewhere' }],
        ['nothing-readable', { user, password }],
      ];
      const got = await Promise.all(cases.map(async ([, more]) => (await their().connect(signIn(more))).problem));
      const wanted = cases.map(([failed]) => {
        const { field, ...refusal } = CONNECT[failed];
        return { field, refusal };
      });
      expect(got).toEqual(wanted);
      expect((await trail(s, who())).every((text) => text.startsWith('Connection refused: '))).toBe(true);
      for (const server of servers) server.close();
      await run(dialect.forget(user));
    });

    it('is asked only for what changed, and the copy is the same as one made afresh', async () => {
      const row = (i: number) => `${i}, ${i % 40}, 'Visit ${i}', ${moment(2 * i)}`;
      await run(
        `create table visits (id int primary key, seats int, note varchar(40), updated_at ${dialect.moment} null)`,
      );
      await run(`insert into visits values ${rows(1, 400, row)}; grant select on visits to ${db().user}`);
      const { id } = await their().add(db(), ['visits']);
      const same = async () => expect(await their().contents(id)).toBe(await their().afresh(db(), 'visits'));
      expect(await their().sync(id)).toMatchObject({ status: 'ok', same: true, copies: [{ number: 1 }], rows: 400 });

      await run(`update visits set seats = 99, updated_at = ${moment(0)} where id in (7, 300);
        insert into visits values (901, null, 'New one', ${moment(0)})`);
      const changed = await their().sync(id);
      expect(changed).toMatchObject({ rows: 401, copies: [{ number: 2 }, { number: 1 }] });
      // With the last hour once more, in case a change took long to arrive
      expect(changed.asked).toBeLessThanOrEqual(4);
      expect(await their().record(id, '7')).toMatchObject([{ seats: 99 }]);
      expect(await their().record(id, '901')).toMatchObject([{ note: 'New one', seats: null }]);
      await same();
      // A deleted row says nothing, but then the numbers do not add up and every row is asked for
      await run('delete from visits where id = 8');
      expect((await their().sync(id)).asked).toBe(400);
      expect(await their().record(id, '8')).toEqual([]);
      await same();
      await run('drop table visits');
    });

    it('puts rows in place of others only by the whole of a key', async () => {
      // A part of the key is left out, may not be read, or is kept without its parts of a second
      for (const [table, [type, one, other], may] of [
        ['pairs', dialect.bytes, ''],
        ['halves', ['int', '1', '0'], '(a, n, updated_at)'],
        ['moments', [`${dialect.moment}(3)`, "'2026-01-02 03:04:05.2'", "'2026-01-02 03:04:05.4'"], ''],
      ] as const) {
        const row = (i: number) => `${Math.ceil(i / 2)}, ${i % 2 ? one : other}, ${i}, ${moment(2 * i)}`;
        await run(`create table ${table} (a int, b ${type}, n int, updated_at ${dialect.moment} null, primary key (a, b));
          insert into ${table} values ${rows(1, 80, row)}; grant select ${may} on ${table} to ${db().user}`);
        const { id } = await their().add(db(), [table], table);
        await run(`update ${table} set n = 99, updated_at = ${moment(0)} where a = 1 and b = ${one};
          delete from ${table} where a = 5 and b = ${one}`);
        expect(await their().sync(id)).toMatchObject({ status: 'ok', rows: 79 });
        expect(await their().contents(id)).toBe(await their().afresh(db(), table));
        await run(`drop table ${table}`);
      }
    });

    it('stops when a column has another name, and goes on once somebody has said so', async () => {
      const row = (i: number) => `${i}, ${i % 9}, 'Note ${i}'`;
      await run(`create table scores (id int primary key, score int, note varchar(40));
        insert into scores values ${rows(1, 200, row)}; grant select on scores to ${db().user}`);
      const { id } = await their().add(db(), ['scores']);
      await run(dialect.rename('scores', 'score', 'rating'));
      const stopped = await their().sync(id);
      expect(stopped).toMatchObject({ status: 'changed', copy: 1 });
      expect(stopped.change?.tables).toMatchObject([
        { label: 'scores', missing: [{ name: 'score', match: { name: 'rating', share: 100 } }] },
      ]);
      await their().s.sources.settle(who(), answer(stopped));
      expect(await settled(their().s, who(), id)).toMatchObject({ status: 'ok', copy: 2 });
      expect(await their().record(id, '5')).toMatchObject([{ score: 5 }]);
      await run('drop table scores');
      expect((await their().sync(id)).problem?.title).toBe('There is no table called “scores” any more');
    });
  });
}
