import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '@churngrid/contract';
import {
  ACTOR,
  makeDatabase,
  makeTenant,
  oneAtATime,
  PASSWORD,
  postgresServer,
  startDatabase,
  type TestDatabase,
} from '@churngrid/testing';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, migrate, prepareRoles, schema, sql, type Tenant } from '../src/index.ts';
import * as people from '../src/people.ts';
import { overClient } from '../src/tenant.ts';

let t: TestDatabase;
let harbour: Required<Tenant>;
let tidewell: Required<Tenant>;
beforeAll(async () => {
  t = await startDatabase();
  harbour = await makeTenant(t.db, 'Harbour IT Support');
  tidewell = await makeTenant(t.db, 'Tidewell Payroll');
});
afterAll(() => t?.stop());

const code = (work: Promise<unknown>) =>
  work.then(
    () => 'allowed',
    (e) => e.cause?.code ?? e.code ?? String(e),
  );
const tablesIn = (from: object) => Object.values(from).filter((x) => is(x, Table)) as Table[];
const tables = tablesIn(schema);
const identity = tablesIn(people);
/** What is written down for after a restore. Only the worker reads it, with a role of its own. */
const CLOSED: Table[] = [schema.notesKept, schema.notesWaiting];

describe('a tenant', () => {
  it('sees its own rows and nobody else’s', async () => {
    const mine = await t.db.withTenant(harbour, async (tx) => [
      await tx.select().from(schema.organisations),
      await tx.select().from(schema.workspaces),
    ]);
    expect(mine.map((rows) => rows.length)).toEqual([1, 1]);
    expect(mine[0]?.[0]?.name).toBe('Harbour IT Support');
  });
  it('sees one moment when it asks for that, and changes nothing', async () => {
    const rename = (name: string) => t.db.withTenant(harbour, (tx) => tx.update(schema.workspaces).set({ name }));
    const names = (oneMoment: boolean, name: string) =>
      t.db.withTenant(
        harbour,
        async (tx) => {
          const [first] = await tx.select().from(schema.workspaces);
          await rename(name);
          const [second] = await tx.select().from(schema.workspaces);
          return first?.name === second?.name;
        },
        { oneMoment },
      );
    expect(await names(true, 'Ireland')).toBe(true);
    expect(await names(false, 'Wales')).toBe(false);
    const change = t.db.withTenant(harbour, (tx) => tx.delete(schema.workspaces), { oneMoment: true });
    expect(await code(change)).toBe('25006');
  });
  it('cannot read, change, delete or add another’s, even when asking by ID', async () => {
    await t.db.withTenant(harbour, async (tx) => {
      expect(await tx.select().from(schema.workspaces).where(eq(schema.workspaces.id, tidewell.workspaceId))).toEqual(
        [],
      );
      expect(
        await tx
          .update(schema.workspaces)
          .set({ name: 'x' })
          .where(eq(schema.workspaces.id, tidewell.workspaceId))
          .returning(),
      ).toEqual([]);
      expect(
        await tx.delete(schema.organisations).where(eq(schema.organisations.id, tidewell.orgId)).returning(),
      ).toEqual([]);
    });
    const add = t.db.withTenant(harbour, (tx) =>
      tx.insert(schema.workspaces).values({ id: newId('workspace'), orgId: tidewell.orgId, name: 'mine now' }),
    );
    expect(await code(add)).toBe('42501');
    const move = t.db.withTenant(harbour, (tx) => tx.update(schema.workspaces).set({ orgId: tidewell.orgId }));
    expect(await code(move)).toBe('42501');
  });
  it('is forgotten as soon as the transaction ends, on the same connection', async () => {
    const one = postgres(t.urls.app, { max: 1 });
    try {
      expect(await overClient(one).withTenant(harbour, (tx) => tx.select().from(schema.workspaces))).toHaveLength(1);
      expect(await one`select * from churngrid.workspaces`).toHaveLength(0);
      const [left] = await one`select churngrid.org_id() as org, churngrid.workspace_id() as workspace`;
      expect(left).toEqual({ org: null, workspace: null });
    } finally {
      await one.end();
    }
  });
  it('must be a real ID', () => {
    for (const orgId of ['', '%', "x' or true --", tidewell.workspaceId])
      expect(() => t.db.withTenant({ orgId, actor: ACTOR }, async () => 1)).toThrow();
  });
  it('stays apart from others under load', async () => {
    const seen = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        t.db.withTenant(i % 2 ? harbour : tidewell, async (tx) => {
          await tx.execute(sql`select pg_sleep(0.002)`);
          return (await tx.select().from(schema.organisations)).map((o) => o.id === (i % 2 ? harbour : tidewell).orgId);
        }),
      ),
    );
    expect(seen.every((rows) => rows.length === 1 && rows[0])).toBe(true);
  });
});

describe('without a tenant', () => {
  it('the tables about people cannot be read at all', async () => {
    expect(identity).toHaveLength(11);
    for (const table of identity) {
      const name = getTableName(table);
      expect(await code(t.db.withTenant(harbour, (tx) => tx.select().from(table))), name).toBe('42501');
      expect(await code(t.db.withoutTenant((tx) => tx.delete(table))), name).toBe('42501');
    }
  });
  it('the role for people ends with its work, and sees no tenant', async () => {
    await t.db.withTenant(harbour, async (tx) => {
      const inside = await people.asPeople(tx, () => tx.execute(sql`select current_user as name`));
      expect(inside[0]?.name).toBe('churngrid_auth');
      expect((await tx.execute(sql`select current_user as name`))[0]?.name).toBe('churngrid_app');
    });
    const cross = t.db.withTenant(harbour, (tx) => people.asPeople(tx, () => tx.select().from(schema.workspaces)));
    expect(await code(cross)).toBe('42501');
  });
  it('what is written down for after a restore cannot be read at all, nor inside a tenant', async () => {
    for (const table of CLOSED) {
      const name = getTableName(table);
      expect(await code(t.db.withoutTenant((tx) => tx.select().from(table))), name).toBe('42501');
      expect(await code(t.db.withTenant(harbour, (tx) => tx.select().from(table))), name).toBe('42501');
    }
  });
  it('every other table looks empty', async () => {
    for (const table of tables.filter((one) => !CLOSED.includes(one)))
      expect(await t.db.withoutTenant((tx) => tx.select().from(table)), getTableName(table)).toEqual([]);
  });
});

describe('the application role', () => {
  it.each([
    ['switch a policy off', 'alter table churngrid.workspaces disable row level security'],
    ['stop forcing it', 'alter table churngrid.workspaces no force row level security'],
    ['drop a policy', 'drop policy tenant on churngrid.workspaces'],
    ['add a looser policy', 'create policy open on churngrid.workspaces using (true)'],
    ['skip row security', 'set row_security = off; select * from churngrid.workspaces'],
    ['become the owner', 'set role churngrid_owner'],
    ['become the audit writer', 'set role churngrid_ledger'],
    ['make a table', 'create table churngrid.mine (id int)'],
    ['make a table in public', 'create table public.mine (id int)'],
    ['empty a table', 'truncate churngrid.workspaces cascade'],
    ['read the migrations', 'select * from churngrid.migrations'],
  ])('cannot %s', async (_, statement) => {
    const app = postgres(t.urls.app, { max: 1, onnotice: () => {} });
    try {
      expect(await code(app.unsafe(statement))).toBe('42501');
    } finally {
      await app.end();
    }
  });
});

describe('the role of the backups', () => {
  const asBackups = <T>(work: (client: postgres.Sql) => Promise<T>) =>
    t.asAdmin(async (admin) => {
      // Tests give it no password. This makes PostgreSQL treat the whole session as its own
      await admin`set session authorization churngrid_backup`;
      return work(admin);
    });
  it('says how the backups are doing, and cannot speak for the worker', async () => {
    await asBackups((c) => c`select churngrid.program_told('v1.4.0', '{"last": null}')`);
    await t.db.withoutTenant((tx) => tx.execute(sql`select churngrid.program_told('v1.4.0', '{}')`));
    const rows = await t.db.withoutTenant((tx) => tx.select().from(schema.programs));
    expect(rows.map(({ name, told }) => [name, told]).sort()).toEqual([
      ['backup', { last: null }],
      ['worker', {}],
    ]);
  });
  it('opens no table, and nothing else that works with the rights of another role', async () => {
    const found = await t.asAdmin(
      (admin) => admin<{ what: string }[]>`
        select p.proname as what from pg_proc p
         where p.pronamespace = 'churngrid'::regnamespace and p.prosecdef
           and has_function_privilege('churngrid_backup', p.oid, 'execute')
        union all
        select c.relname from pg_class c
         where c.relnamespace = 'churngrid'::regnamespace and c.relkind in ('r', 'p', 'v')
           and has_table_privilege('churngrid_backup', c.oid, 'select, insert, update, delete')`,
    );
    expect(found.map((f) => f.what)).toEqual(['program_told']);
  });
  it('has its row to itself: the application cannot write one', async () => {
    const written = t.db.withoutTenant((tx) =>
      tx.execute(sql`insert into churngrid.programs (name, release) values ('backup', 'x')`),
    );
    expect(await code(written)).toBe('42501');
  });
});

describe('migrations', () => {
  const folder = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'churngrid-migrations-'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };
  it('do nothing the second time', async () => {
    expect(await migrate(t.urls.owner)).toEqual([]);
  });
  it.each([
    ['with no protection', 'create table churngrid.notes (id text)', /notes \(row-level security is off\)/],
    [
      'that is not forced',
      'create table churngrid.notes (id text); alter table churngrid.notes enable row level security',
      /not forced/,
    ],
    [
      'with no policy',
      'create table churngrid.notes (id text); alter table churngrid.notes enable row level security; alter table churngrid.notes force row level security',
      /has no policy/,
    ],
    ['hidden behind a view', 'create view churngrid.everything as select * from churngrid.workspaces', /everything/],
  ])('refuse a table %s, and undo everything', async (_, text, message) => {
    await expect(migrate(t.urls.owner, folder({ '9000_notes.sql': text }))).rejects.toThrow(message);
    const admin = postgres(t.urls.admin, { max: 1 });
    expect(await admin`select 1 from pg_class where relname in ('notes', 'everything')`).toHaveLength(0);
    await admin.end();
  });
  it('refuse one that was edited after it ran', async () => {
    await expect(migrate(t.urls.owner, folder({ '0000_roles_and_tenants.sql': 'select 1' }))).rejects.toThrow(
      /changed after it ran/,
    );
  });
  it('keep what was there when IDs that are only like an erased one began to count (0047)', async () => {
    const { admin, drop } = await makeDatabase(await postgresServer());
    const owner = admin.replace('postgres:', 'churngrid_owner:');
    const from = join(import.meta.dirname, '..', 'migrations');
    const earlier = readdirSync(from).filter((name) => name < '0047');
    try {
      await oneAtATime(admin, () => prepareRoles(admin, { owner: PASSWORD, app: PASSWORD, privacy: PASSWORD }));
      await migrate(owner, folder(Object.fromEntries(earlier.map((n) => [n, readFileSync(join(from, n), 'utf8')]))));
      const server = postgres(admin, { max: 1, onnotice: () => {} });
      // Without the rows that these ones belong to
      await server`set session_replication_role = replica`;
      const { orgId, workspaceId } = harbour;
      const ours = server`${orgId}, ${workspaceId}`;
      await server`insert into churngrid.scores
        (org_id, workspace_id, goal_id, run_id, at, record_id, rank, chance, reasons)
        select ${ours}, 'goal', 'run', now(), id, 1, 0.5, '[]' from unnest(array['C-07', 'c 7', 'C-8']) id`;
      await server`insert into churngrid.suppressed_ids
        (org_id, workspace_id, request_id, table_id, column_name, own, tidied, hash)
        values (${ours}, 'request', 'table', 'ID', true, false, sha256('C-07'))`;
      await server`insert into churngrid.record_requests (id, org_id, workspace_id, goal_id, kind, state, record_id, found, person)
        values (${newId('recordRequest')}, ${ours}, 'goal', 'erasure', 'ready', 'C-07', '{"name": null}', 'somebody')`;
      expect(await migrate(owner)).toContain('0047_near_ids.sql');
      const alike = await server`select record_id from churngrid.scores where record_like = churngrid.like_id('C 007')`;
      expect(alike.map((r) => r.record_id).sort()).toEqual(['C-07', 'c 7']);
      expect(await server`select near, allowed from churngrid.suppressed_ids`).toMatchObject([
        { near: false, allowed: false },
      ]);
      expect(await server`select state, alike from churngrid.record_requests`).toMatchObject([
        { state: 'ready', alike: null },
      ]);
      await server.end();
    } finally {
      await drop();
    }
  });
  it('know which single scores are about nearly the same ID, also those from before (0050)', async () => {
    const { admin, drop } = await makeDatabase(await postgresServer());
    const owner = admin.replace('postgres:', 'churngrid_owner:');
    const from = join(import.meta.dirname, '..', 'migrations');
    const earlier = readdirSync(from).filter((name) => name < '0050');
    try {
      await oneAtATime(admin, () => prepareRoles(admin, { owner: PASSWORD, app: PASSWORD, privacy: PASSWORD }));
      await migrate(owner, folder(Object.fromEntries(earlier.map((n) => [n, readFileSync(join(from, n), 'utf8')]))));
      const server = postgres(admin, { max: 1, onnotice: () => {} });
      await server`set session_replication_role = replica`;
      await server`insert into churngrid.single_scores
        (id, org_id, workspace_id, goal_id, version_id, record_id, person, route, sent, chance, answer)
        select 'scr_' || lpad(n::text, 26, '0'), ${harbour.orgId}, ${harbour.workspaceId}, 'goal', 'version', id, 'somebody', 'api', true, 0.5, '{}'
          from unnest(array['C-07', 'c 7', 'C-8', null]) with ordinality ids(id, n)`;
      expect(await migrate(owner)).toContain('0050_many_ways.sql');
      const alike =
        await server`select record_id from churngrid.single_scores where record_like = churngrid.like_id('C 007')`;
      expect(alike.map((r) => r.record_id).sort()).toEqual(['C-07', 'c 7']);
      await server.end();
    } finally {
      await drop();
    }
  });
  it('write down which organisation runs the installation, so that no other takes it over (0052)', async () => {
    const { admin, drop } = await makeDatabase(await postgresServer());
    const owner = admin.replace('postgres:', 'churngrid_owner:');
    const from = join(import.meta.dirname, '..', 'migrations');
    const earlier = readdirSync(from).filter((name) => name < '0052');
    try {
      await oneAtATime(admin, () => prepareRoles(admin, { owner: PASSWORD, app: PASSWORD, privacy: PASSWORD }));
      await migrate(owner, folder(Object.fromEntries(earlier.map((n) => [n, readFileSync(join(from, n), 'utf8')]))));
      const server = postgres(admin, { max: 1, onnotice: () => {} });
      // The age counts, and not the order of the IDs
      const [second, first] = [newId('organisation'), newId('organisation')];
      await server`insert into churngrid.organisations (id, name, created_at) values
        (${second}, 'Tidewell Payroll', now()), (${first}, 'Harbour IT Support', now() - interval '1 day')`;
      expect(await migrate(owner)).toContain('0052_deletions.sql');
      const runs = () => server`select id from churngrid.organisations where runs_installation`;
      expect(await runs()).toMatchObject([{ id: first }]);
      await server`insert into churngrid.organisations (id, name) values (${newId('organisation')}, 'Fernhill Gyms')`;
      await server`delete from churngrid.organisations where id = ${first}`;
      expect(await runs()).toHaveLength(0);
      await server.end();
    } finally {
      await drop();
    }
  });
  it('write down who was erased or shut out before, as far back as a backup goes (0053)', async () => {
    const { admin, drop } = await makeDatabase(await postgresServer());
    const owner = admin.replace('postgres:', 'churngrid_owner:');
    const from = join(import.meta.dirname, '..', 'migrations');
    const earlier = readdirSync(from).filter((name) => name < '0053');
    try {
      await oneAtATime(admin, () => prepareRoles(admin, { owner: PASSWORD, app: PASSWORD, privacy: PASSWORD }));
      await migrate(owner, folder(Object.fromEntries(earlier.map((n) => [n, readFileSync(join(from, n), 'utf8')]))));
      const server = postgres(admin, { max: 1, onnotice: () => {} });
      const [org, ws, goal] = [newId('organisation'), newId('workspace'), newId('goal')];
      const [marta, gone, out] = [newId('user'), newId('user'), newId('user')];
      await server`insert into churngrid.organisations (id, name) values (${org}, 'Harbour IT Support')`;
      await server`insert into churngrid.workspaces (id, org_id, name) values (${ws}, ${org}, 'UK clients')`;
      await server`insert into churngrid.goals (id, org_id, workspace_id) values (${goal}, ${org}, ${ws})`;
      for (const [id, status] of [
        [marta, 'active'],
        [out, 'suspended'],
      ] as const) {
        await server`insert into churngrid.users (id, email, name) values (${id}, ${`${id}@harbour.example`.toLowerCase()}, 'Marta Ellis')`;
        await server`insert into churngrid.memberships (org_id, user_id, role, status)
          values (${org}, ${id}, ${id === marta ? 'owner' : 'analyst'}, ${status})`;
      }
      // One that is done no longer has the ID. Only the trail does
      const requests = [newId('recordRequest'), newId('recordRequest'), newId('recordRequest')];
      for (const [i, days] of [40, 2, 1].entries())
        await server`insert into churngrid.record_requests
          (id, org_id, workspace_id, goal_id, kind, state, record_id, number, person, confirmed_at) values
          (${requests[i] ?? ''}, ${org}, ${ws}, ${goal}, 'erasure', ${i === 2 ? 'waiting' : 'done'}, ${i === 2 ? 'C-3' : null},
           ${i + 1}, ${marta}, now() - ${days} * interval '1 day')`;
      await server.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${org}, true), set_config('app.workspace_id', ${ws}, true)`;
        for (const n of [1, 2])
          await tx`select churngrid.ledger_append('privacy.erased', '{}', null, ${`ERA-00${n} was confirmed`}, ${`C-${n}`}, null)`;
        await tx`select set_config('app.workspace_id', '', true)`;
        await tx`select churngrid.ledger_append('member.removed', '{}', null, 'Removed someone from the team', ${gone}, null)`;
      });
      // The oldest backup is 30 days old, so the first one is of no use to anybody
      await server`insert into churngrid.programs (name, release, told)
        values ('backup', 'v1', jsonb_build_object('from', now() - interval '30 days'))`;

      expect(await migrate(owner)).toContain('0053_notes.sql');
      const notes =
        await server`select kind, ref, body ->> 'record' as record from churngrid.notes_waiting order by seq`;
      expect(notes).toHaveLength(5);
      expect(notes).toEqual(
        expect.arrayContaining([
          { kind: 'erasure', ref: requests[1], record: 'C-2' },
          { kind: 'erasure', ref: requests[2], record: 'C-3' },
          { kind: 'member-suspended', ref: out, record: null },
          { kind: 'member-removed', ref: gone, record: null },
          // It has no key yet. This note makes one, which then is in every backup from here on
          { kind: 'member-in', ref: marta, record: null },
        ]),
      );
      // An update is no restore
      expect(await server`select churngrid.went_back() as back`).toMatchObject([{ back: false }]);
      await server.end();
    } finally {
      await drop();
    }
  });
  it('make the same tables that the code describes', async () => {
    const admin = postgres(t.urls.admin, { max: 1 });
    const rows = await admin<{ table: string; column: string; type: string; optional: boolean }[]>`
      select table_name as table, column_name as column,
             case data_type when 'ARRAY' then ltrim(udt_name, '_') || '[]' else data_type end as type, is_nullable = 'YES' as optional
        from information_schema.columns where table_schema = 'churngrid' and table_name <> 'migrations'
         -- A month of a table is a table of its own to PostgreSQL
         and not exists (select 1 from pg_class c where c.oid = to_regclass('churngrid.' || quote_ident(table_name)) and c.relispartition)`;
    await admin.end();
    const real = rows.map((r) => `${r.table}.${r.column} ${r.type}${r.optional ? '?' : ''}`).sort();
    const described = [...tables, ...identity]
      .flatMap((table) =>
        Object.values(getTableColumns(table)).map(
          (c) => `${getTableName(table)}.${c.name} ${c.getSQLType()}${c.notNull ? '' : '?'}`,
        ),
      )
      .sort();
    expect(described).toEqual(real);
  });
});
