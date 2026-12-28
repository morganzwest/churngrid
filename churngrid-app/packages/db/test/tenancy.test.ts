import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '@churngrid/contract';
import { ACTOR, makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, migrate, schema, sql, type Tenant } from '../src/index.ts';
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
  it('every table looks empty', async () => {
    for (const table of tables)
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
