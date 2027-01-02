/**
 * A row in every table, for each of some workspaces and for their organisations. Where a table points to another one, its
 * row points to the row of the same workspace there, so that whatever goes with something else really does. The tables
 * are read from the database, so one that is added later is in here without anybody thinking of it.
 */
import { randomBytes } from 'node:crypto';
import { newId } from '@churngrid/contract';
import type { TestDatabase } from '@churngrid/testing';

type Admin = Pick<Parameters<Parameters<TestDatabase['asAdmin']>[0]>[0], 'unsafe'>;
type Row = Record<string, unknown>;
interface Column {
  table: string;
  name: string;
  type: string;
  optional: boolean;
}
interface Key {
  table: string;
  columns: string[];
  other: string;
  others: string[];
}
/** What the installation itself does. Nothing of any organisation is in them. */
const OF_THE_INSTALLATION = ['migrations', 'notes_kept', 'programs', 'schedules'];
/**
 * Made before, by whatever makes a workspace, seals something and asks for a deletion. A made-up entry would not fit its
 * trail, and nothing could be sealed with a made-up key.
 */
const THERE_ALREADY = ['organisations', 'workspaces', 'deletions', 'ledger_entries', 'org_keys'];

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

/** Every table with its columns, except for the parts of one that is split by month. */
export async function tablesOf(admin: Admin): Promise<Map<string, Column[]>> {
  const columns = await admin.unsafe<Column[]>(`
    select c.table_name as table, c.column_name as name, c.data_type as type, c.is_nullable = 'YES' as optional
      from information_schema.columns c join pg_class p on p.oid = to_regclass('churngrid.' || quote_ident(c.table_name))
     where c.table_schema = 'churngrid' and not p.relispartition and c.is_generated = 'NEVER' and c.is_identity = 'NO'`);
  const tables = new Map<string, Column[]>();
  for (const c of columns) tables.set(c.table, [...(tables.get(c.table) ?? []), c]);
  return tables;
}
/** The column that says whose workspace a row is. The audit trail calls it its chain. */
export const workspaceIn = (all: Column[]) => all.find((c) => c.name === 'workspace_id' || c.name === 'chain');

export async function fillEveryTable(
  admin: Admin,
  organisations: { orgId: string; workspaceIds: string[] }[],
): Promise<void> {
  const tables = await tablesOf(admin);
  const keys = await admin.unsafe<Key[]>(`
    select c.conrelid::regclass::text as table, c.confrelid::regclass::text as other,
           (select array_agg(a.attname::text order by k.n) from unnest(c.conkey) with ordinality k(num, n)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num) as columns,
           (select array_agg(a.attname::text order by k.n) from unnest(c.confkey) with ordinality k(num, n)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num) as others
      from pg_constraint c
     where c.connamespace = 'churngrid'::regnamespace and c.contype = 'f' and c.conparentid = 0`);
  for (const key of keys) {
    key.table = key.table.replace('churngrid.', '');
    key.other = key.other.replace('churngrid.', '');
  }
  // What a value may be does not matter here, only what it belongs to. The days that a deletion waits do matter
  const checks = await admin.unsafe<{ table: string; name: string }[]>(`
    select conrelid::regclass::text as table, conname as name from pg_constraint
     where connamespace = 'churngrid'::regnamespace and contype = 'c' and conparentid = 0 and coninhcount = 0
       and conrelid <> 'churngrid.deletions'::regclass`);
  for (const { table, name } of checks) await admin.unsafe(`alter table ${table} drop constraint "${name}"`);

  let n = 1000;
  const rows = new Map<string, Row>();
  const at = (table: string, org: string, workspace: string | null) => `${table} ${org} ${workspace ?? ''}`;
  const places = organisations.flatMap(({ orgId, workspaceIds }) =>
    [null, ...workspaceIds].map((workspace) => ({ orgId, workspace })),
  );
  for (const { orgId, workspace } of places) {
    rows.set(at('organisations', orgId, null), { id: orgId });
    rows.set(at('org_keys', orgId, null), { org_id: orgId, version: 1 });
    if (workspace) rows.set(at('workspaces', orgId, workspace), { id: workspace, org_id: orgId });
    for (const [table, all] of tables) {
      if ([...OF_THE_INSTALLATION, ...THERE_ALREADY].includes(table)) continue;
      const inside = workspaceIn(all);
      // One for each workspace, and one for the organisation where a table is about that
      if (workspace ? !inside : inside && !inside.optional && inside.name !== 'chain') continue;
      const row: Row = Object.fromEntries(all.map((c) => [c.name, valueFor(c.type, ++n)]));
      if ('org_id' in row) row.org_id = orgId;
      // This one is in the names of files, which have to be real
      if (table === 'connections') row.id = newId('connection');
      if (inside) row[inside.name] = inside.name === 'chain' ? (workspace ?? orgId) : workspace;
      rows.set(at(table, orgId, workspace), row);
    }
  }
  // Each time a row may begin to point to another one that points on, so this goes round until nothing changes
  for (let changed = true; changed; ) {
    changed = false;
    for (const { orgId, workspace } of places)
      for (const { table, columns, other, others } of keys) {
        const row = rows.get(at(table, orgId, workspace));
        const its = rows.get(at(other, orgId, workspace)) ?? rows.get(at(other, orgId, null));
        // A row of the organisation itself is in no workspace
        if (!row || !its || columns.some((c) => c === 'workspace_id' && row[c] === null)) continue;
        if (table === other) continue;
        for (const [i, column] of columns.entries()) {
          const value = its[others[i] ?? ''];
          if (row[column] === value) continue;
          row[column] = value;
          changed = true;
        }
      }
  }
  // Nothing shares a sealed value with something else, because whoever is done with it throws it away
  for (const { orgId, workspace } of places)
    for (const { table, columns } of keys.filter((k) => k.other === 'sealed_values')) {
      const row = rows.get(at(table, orgId, workspace));
      const sealed = rows.get(at('sealed_values', orgId, workspace));
      if (!row || !sealed) continue;
      const id = `${sealed.id}-${table}-${columns[0]}`;
      row[columns[0] ?? ''] = id;
      rows.set(`sealed_values ${id}`, { ...sealed, id });
    }
  // Without this, each table would have to wait for those that it points to
  await admin.unsafe('set session_replication_role = replica');
  for (const [key, row] of rows) {
    const table = key.split(' ')[0] ?? '';
    if (THERE_ALREADY.includes(table)) continue;
    const names = Object.keys(row)
      .map((c) => `"${c}"`)
      .join(', ');
    await admin.unsafe(
      `insert into churngrid."${table}" (${names})
       select ${names} from jsonb_populate_record(null::churngrid."${table}", $1::text::jsonb)`,
      [JSON.stringify(row)],
    );
  }
  await admin.unsafe('set session_replication_role = origin');
}

/** The rows of every table in which one of these IDs is written anywhere, as text. */
export async function whereIs(admin: Admin, ids: string[]): Promise<{ table: string; row: string }[]> {
  const found: { table: string; row: string }[] = [];
  for (const table of (await tablesOf(admin)).keys())
    for (const id of ids)
      for (const { row } of await admin.unsafe<{ row: string }[]>(
        `select t::text as row from churngrid."${table}" t where strpos(t::text, $1) > 0`,
        [id],
      ))
        found.push({ table, row });
  return found;
}
