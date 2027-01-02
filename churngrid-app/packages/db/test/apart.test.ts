/** Every table with rows of three workspaces in it, asked without any filter, as after a mistake in a query (T-5). */
import { randomBytes } from 'node:crypto';
import { newId } from '@churngrid/contract';
import { makeTenant, startDatabase, type TestDatabase } from '@churngrid/testing';
import type postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sql, type Tenant } from '../src/index.ts';

let t: TestDatabase;
let mine: Required<Tenant>;
let beside: Required<Tenant>;
let theirs: Required<Tenant>;
type Row = { org_id: string } & Record<string, unknown>;
interface Column {
  table: string;
  name: string;
  type: string;
}
const tables = new Map<string, Column[]>();
/** Which column says whose workspace a row is. The audit trail calls it its chain. */
const workspaceIn = (all: Column[]) => all.find((c) => c.name === 'workspace_id' || c.name === 'chain')?.name;
/** Seen from every workspace of the organisation, because they are about the organisation or list what is in it. */
const OF_THE_ORGANISATION = [
  'came_back',
  'connection_tries',
  'deletions',
  'domains',
  'invitations',
  'memberships',
  'org_keys',
  'scim_group_members',
  'scim_groups',
  'scim_tokens',
  'sign_ons',
  'sso_connections',
  'workspaces',
];
/** People belong to no organisation. The part that works with tenants may not read these at all, only sign-in may. */
const OF_PEOPLE = [
  'authenticators',
  'challenges',
  'links',
  'mails',
  'passkeys',
  'recovery_codes',
  'sessions',
  'sign_ups',
  'tries',
  'trusted_devices',
  'users',
];
/** What the installation itself does by the clock, and how its programs are doing. Nothing of any tenant is in them. */
const OF_THE_INSTALLATION = ['programs', 'schedules'];

const valueFor = (type: string, n: number) => {
  if (type.startsWith('timestamp') || type === 'date') return new Date().toISOString();
  if (type === 'boolean') return false;
  if (type === 'jsonb' || type === 'json') return {};
  if (type === 'ARRAY') return [];
  if (type === 'bytea') return `\\x${randomBytes(32).toString('hex')}`;
  if (type === 'text' || type === 'character varying') return `made-up-${randomBytes(8).toString('hex')}`;
  if (type === 'inet') return '203.0.113.7';
  return n;
};
beforeAll(async () => {
  t = await startDatabase();
  mine = await makeTenant(t.db, 'Harbour IT Support');
  beside = { ...mine, workspaceId: newId('workspace') };
  theirs = await makeTenant(t.db, 'Tidewell Payroll');
  await t.asAdmin(async (admin) => {
    const columns = await admin<Column[]>`
      select c.table_name as table, c.column_name as name, c.data_type as type
        from information_schema.columns c join pg_class p on p.oid = to_regclass('churngrid.' || quote_ident(c.table_name))
       where c.table_schema = 'churngrid' and not p.relispartition and c.is_generated = 'NEVER' and c.is_identity = 'NO'`;
    for (const c of columns) tables.set(c.table, [...(tables.get(c.table) ?? []), c]);
    // Only who a row belongs to matters here, so nothing else about it has to make sense or to fit another table
    await admin`set session_replication_role = replica`;
    const checks = await admin<{ table: string; name: string }[]>`
      select conrelid::regclass::text as table, conname as name from pg_constraint
       where connamespace = 'churngrid'::regnamespace and contype in ('c', 'f') and conparentid = 0 and coninhcount = 0`;
    for (const { table, name } of checks) await admin.unsafe(`alter table ${table} drop constraint "${name}"`);
    let n = 0;
    for (const [table, all] of tables) {
      if (!all.some((c) => c.name === 'org_id')) continue;
      const apart = workspaceIn(all);
      // Both organisations and their first workspaces are there already
      for (const { orgId, workspaceId } of table === 'workspaces'
        ? [beside]
        : apart
          ? [mine, beside, theirs]
          : [mine, theirs]) {
        n++;
        const row = Object.fromEntries(all.map((c) => [c.name, valueFor(c.type, n)]));
        Object.assign(row, { org_id: orgId, ...(table === 'workspaces' ? { id: workspaceId } : {}) });
        if (apart) row[apart] = workspaceId;
        const names = all.map((c) => c.name);
        await admin`insert into churngrid.${admin(table)} (${admin(names)})
          select ${admin(names)} from jsonb_populate_record(null::churngrid.${admin(table)}, ${admin.json(row as postgres.JSONValue)})`;
      }
    }
  });
});
afterAll(() => t?.stop());

it('keeps every row of another tenant out of reach when a query has no filter (T-5)', async () => {
  const seen: Record<string, number> = {};
  const shared: string[] = [];
  const kept: string[] = [];
  const loose: string[] = [];
  for (const [table, all] of tables) {
    const at = sql`churngrid.${sql.identifier(table)}`;
    const allowed = await t.db
      .withTenant(mine, (tx) => tx.execute(sql`select 1 from ${at} limit 1`))
      .then(() => true)
      .catch((error: { cause?: { code: string } }) => {
        if (error.cause?.code !== '42501') throw error;
        return false;
      });
    if (!allowed) {
      kept.push(table);
      continue;
    }
    if (table !== 'organisations' && !all.some((c) => c.name === 'org_id')) {
      loose.push(table);
      continue;
    }
    // An organisation is its own tenant
    const org = sql.identifier(table === 'organisations' ? 'id' : 'org_id');
    const ours = async (work: ReturnType<typeof sql>) => {
      try {
        return await t.db.withTenant(mine, async (tx) => {
          const rows = await tx.execute<Row>(work);
          throw Object.assign(new Error('Nothing is really changed here'), { rows });
        });
      } catch (error) {
        const { rows, cause } = error as {
          rows?: Row[];
          cause?: { code: string };
        };
        // Some tables may not be read, changed or emptied by the application at all
        if (!rows && cause?.code !== '42501') throw error;
        return rows ?? [];
      }
    };
    const read = await ours(sql`select *, ${org} as org_id from ${at}`);
    const changed = await ours(sql`update ${at} set ${org} = ${org} returning *, ${org} as org_id`);
    const deleted = await ours(sql`delete from ${at} returning *, ${org} as org_id`);
    const apart = workspaceIn(all);
    for (const rows of [read, changed, deleted]) {
      expect(new Set(rows.map((r) => r.org_id)), table).toEqual(new Set(rows.length ? [mine.orgId] : []));
      // A few hold what is about the whole organisation as well, and the workspace beside it may see all of those
      if (apart && !OF_THE_ORGANISATION.includes(table))
        expect(new Set(rows.map((r) => r[apart])), table).toEqual(new Set(rows.length ? [mine.workspaceId] : []));
    }
    seen[table] = read.length;
    const inside = apart && read.length === 1;
    if (!inside && table !== 'organisations') shared.push(table);
  }
  // Whoever adds a table here has to say why it needs no tenant, or why every workspace may see it
  expect(shared.sort()).toEqual(OF_THE_ORGANISATION);
  // Which changes of the database were made concerns only the command that makes them, and what is written down outside
  // for after a restore only the worker
  expect(kept.sort()).toEqual([...OF_PEOPLE, 'migrations', 'notes_kept', 'notes_waiting'].sort());
  expect(loose.sort()).toEqual(OF_THE_INSTALLATION);
  // A table that shows nothing at all would prove nothing
  expect(
    Object.entries(seen)
      .filter(([, n]) => n === 0)
      .map(([table]) => table),
  ).toEqual([]);
});
