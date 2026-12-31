import { createHmac, randomBytes } from 'node:crypto';
import type { Blocked, DataMap, Row as Values } from '@churngrid/contract';
import { and, desc, eq, inArray, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Vault } from '@churngrid/vault';
import { tidyId } from './tidied.ts';

const { privacyRules, settingVersions, sourceTables, suppressedIds } = schema;
const PURPOSE = 'privacy.blocked';

/** Values of one column that meant an erased record. */
export interface Gone {
  table: string;
  column: string;
  /** Whether they are about rows of this table itself, or of those that are joined to it by this column. */
  own: boolean;
  exact: string[];
  tidy: string[];
  /** IDs once they are tidied. One that comes later is most likely the same record, but only a person can say (FR-176). */
  near?: string[];
  /** IDs that are only like it, and that somebody said are somebody else, or that a copy had beside it. As they are written. */
  others?: string[];
}
/** As `blocking.py` works it out. */
export const hashOf = (key: Uint8Array, value: string) => createHmac('sha256', key).update(value, 'utf8').digest();

/** No later copy brings these back (FR-153). */
export async function block(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  request: string,
  gone: Gone[],
): Promise<void> {
  const { orgId, workspaceId } = tenant;
  await tx.insert(privacyRules).values({ orgId, workspaceId }).onConflictDoNothing();
  await tx.execute(sql`select pg_advisory_xact_lock(${turnOf(workspaceId)})`);
  const [rules] = await tx.select().from(privacyRules);
  let key = await keyOf(tx, vault, tenant, rules?.blocked);
  if (!key) {
    key = randomBytes(32);
    await tx.update(privacyRules).set({ blocked: await vault.seal(tx, tenant, PURPOSE, key.toString('base64')) });
  }
  const rows = gone.flatMap(({ table, column, own, ...values }) =>
    (['exact', 'tidy', 'near', 'others'] as const).flatMap((how) =>
      (values[how] ?? []).map((value) => ({
        orgId,
        workspaceId,
        requestId: request,
        tableId: table,
        columnName: column,
        own,
        tidied: how === 'tidy' || how === 'near',
        near: how === 'near',
        allowed: how === 'others',
        hash: hashOf(key, value),
      })),
    ),
  );
  for (let from = 0; from < rows.length; from += 1000)
    await tx
      .insert(suppressedIds)
      .values(rows.slice(from, from + 1000))
      .onConflictDoNothing();
}
/** Two that block take turns, so there is one key. Whoever keeps something about a record is waited for as well. */
const turnOf = (workspaceId: string) => sql`hashtextextended(${`blocked ${workspaceId}`}, 0)`;
const keyOf = async (tx: Tx, vault: Vault, tenant: Tenant, sealed: string | null | undefined) =>
  sealed ? Buffer.from(await vault.open(tx, tenant, PURPOSE, sealed), 'base64') : undefined;

/** With the promise that no erasure begins before this transaction ends. It then finds what was kept in it. */
async function keyNow(tx: Tx, vault: Vault, tenant: Required<Tenant>) {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${turnOf(tenant.workspaceId)})`);
  const [rules] = await tx.select().from(privacyRules);
  return keyOf(tx, vault, tenant, rules?.blocked);
}

type Blocks = Blocked['columns'][number];
type Row = Pick<
  typeof suppressedIds.$inferSelect,
  'tableId' | 'columnName' | 'own' | 'tidied' | 'near' | 'allowed' | 'hash'
>;
const listOf = (row: Pick<Row, 'tidied' | 'near' | 'allowed'>) =>
  row.allowed ? 'allowed' : row.near ? 'near' : row.tidied ? 'tidy' : 'exact';
/**
 * Which columns of a table are looked at. A source that was removed and added again has other IDs for its tables, so a
 * table of the same name counts as the same one. In a joined table that nobody had mapped before, it is the column that
 * a map joins it by. Whoever is somebody else there is so in the joined tables as well.
 */
export function columnsToBlock(
  table: { id: string; name: string },
  rows: Row[],
  names: Map<string, string>,
  maps: Pick<DataMap, 'main' | 'joins'>[],
): Blocked['columns'] {
  const nameOf = (id: string) => (id === table.id ? table.name : (names.get(id) ?? id));
  const same = (one: string, other: string) => one === other || nameOf(one) === nameOf(other);
  const joins = maps.flatMap(({ main, joins }) =>
    joins.filter((j) => j.by === 'id' && j.table === table.id).map((j) => ({ main, by: j.main, column: j.column })),
  );
  const found = new Map<string, Blocks>();
  const add = (column: string, row: Row) => {
    const its = found.get(column) ?? { column, exact: [], tidy: [], near: [], allowed: [] };
    found.set(column, its);
    const hash = Buffer.from(row.hash).toString('hex');
    const list = its[listOf(row)];
    if (!list.includes(hash)) list.push(hash);
  };
  for (const row of rows) {
    if (row.own && same(row.tableId, table.id)) add(row.columnName, row);
    if (!row.own || row.allowed)
      for (const { by, column, main } of joins) if (by === row.columnName && same(main, row.tableId)) add(column, row);
  }
  return [...found.values()].flatMap((c) =>
    c.exact.length + c.tidy.length + c.near.length > 0
      ? [{ ...c, allowed: c.tidy.length + c.near.length > 0 ? c.allowed : [] }]
      : [],
  );
}

/** Whether something is about a record that was `erased`, or about one that is only `alike` and that nobody has let in. */
export type LeftOut = 'erased' | 'alike' | undefined;
/** `blocking.py` decides the same for the rows of a copy. */
function leftOutBy(key: Uint8Array, { exact, tidy, near, allowed }: Blocks): (value: string) => LeftOut {
  const sets = { exact: new Set(exact), tidy: new Set(tidy), near: new Set(near), allowed: new Set(allowed) };
  const hashed = (value: string) => hashOf(key, value).toString('hex');
  return (value) => {
    const id = value.trim();
    if (id === '') return undefined;
    if (sets.exact.has(hashed(id))) return 'erased';
    if (sets.allowed.has(hashed(id))) return undefined;
    const short = hashed(tidyId(id));
    return sets.tidy.has(short) ? 'erased' : sets.near.has(short) ? 'alike' : undefined;
  };
}
/** What another system sends is left out as a row of a copy would be, and by which of its columns. */
export function leftOut({ key, columns }: Blocked, row: Values): { column: string; how: LeftOut } | undefined {
  const all = columns.map((c) => ({
    column: c.column,
    how: leftOutBy(Buffer.from(key, 'base64'), c)(String(row[c.column] ?? '')),
  }));
  return all.find((c) => c.how === 'erased') ?? all.find((c) => c.how);
}

/** What a table is called where it comes from. A file with only one is called like the file. */
const called = sql<string>`coalesce(${sourceTables.name}, ${sourceTables.label})`;

/** The data map of each question as it was saved last. */
export async function savedMaps(tx: Tx): Promise<DataMap[]> {
  const newest = await tx
    .selectDistinctOn([settingVersions.goalId], { map: sql<DataMap>`${settingVersions.body} -> 'map'` })
    .from(settingVersions)
    .where(eq(settingVersions.kind, 'map'))
    .orderBy(settingVersions.goalId, desc(settingVersions.number));
  return newest.map((b) => b.map);
}

/** For the reader, which leaves out every row with one of these. */
export async function blockedIn(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  { id, name, label }: { id: string; name: string | null; label: string },
): Promise<Blocked | undefined> {
  const key = await keyNow(tx, vault, tenant);
  if (!key) return;
  const rows = await tx.select().from(suppressedIds);
  // Only the data maps of now. A wrong join that somebody has put right would leave out rows of others for ever
  const maps = await savedMaps(tx);
  const ids = [...new Set([...rows.map((r) => r.tableId), ...maps.map((m) => m.main)])];
  const named = await tx
    .select({ id: sourceTables.id, name: called })
    .from(sourceTables)
    .where(inArray(sourceTables.id, ids));
  const columns = columnsToBlock({ id, name: name ?? label }, rows, new Map(named.map((n) => [n.id, n.name])), maps);
  return columns.length > 0 ? { key: key.toString('base64'), columns } : undefined;
}

export type Erased = (record: string) => LeftOut;
export const erasedBy = (key: Uint8Array, rows: Pick<Row, 'tidied' | 'near' | 'allowed' | 'hash'>[]): Erased => {
  const blocks: Blocks = { column: '', exact: [], tidy: [], near: [], allowed: [] };
  for (const row of rows) blocks[listOf(row)].push(Buffer.from(row.hash).toString('hex'));
  return leftOutBy(key, blocks);
};

/** A source that was removed and added again has other IDs for its tables, and it is still the same table. */
const calledLike = (table: string) =>
  sql`${called} = (select coalesce(t.name, t.label) from ${sourceTables} t where t.id = ${table})`;
/** This table, and those that were the same one before. */
export const sameTables = (table: string) => sql`(select id from ${sourceTables} where ${calledLike(table)})`;
/** Which records of this table were erased, if any. Nothing about them is kept again, whoever sends it. */
export async function erasedIn(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  { table, column }: { table: string; column: string },
): Promise<Erased | undefined> {
  const key = await keyNow(tx, vault, tenant);
  if (!key) return;
  const rows = await tx
    .select({
      ...{ hash: suppressedIds.hash, tidied: suppressedIds.tidied },
      ...{ near: suppressedIds.near, allowed: suppressedIds.allowed },
    })
    .from(suppressedIds)
    .innerJoin(sourceTables, eq(sourceTables.id, suppressedIds.tableId))
    .where(and(calledLike(table), eq(suppressedIds.columnName, column), eq(suppressedIds.own, true)));
  return rows.length > 0 ? erasedBy(key, rows) : undefined;
}

/** The tables of now that keep out IDs that are only like an erased one. */
export async function nearlyErased(tx: Tx): Promise<Set<string>> {
  const rows = await tx.execute<{ id: string }>(sql`
    select id from ${sourceTables} where ${called} in (
      select coalesce(t.name, t.label) from ${sourceTables} t join ${suppressedIds} s on s.table_id = t.id where s.near)`);
  return new Set(rows.map((r) => r.id));
}
/**
 * Somebody said that this ID of a table is somebody else, although it is like an erased one (FR-176). Gives why it cannot
 * be let in: it was `erased` itself, or nothing keeps it out.
 */
export async function letIn(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  { table, id }: { table: string; id: string },
): Promise<'erased' | 'not out' | undefined> {
  const key = await keyNow(tx, vault, tenant);
  if (!key) return 'not out';
  const rows = (
    await tx
      .select({ row: suppressedIds })
      .from(suppressedIds)
      .innerJoin(sourceTables, eq(sourceTables.id, suppressedIds.tableId))
      .where(and(calledLike(table), eq(suppressedIds.own, true)))
  ).map((r) => r.row);
  // One table can hold the records of two questions, each with an ID of its own
  const columns = [...new Set(rows.flatMap((r) => (r.near ? r.columnName : [])))].map((column) => {
    const its = rows.filter((r) => r.columnName === column);
    return { its, how: erasedBy(key, its)(id) };
  });
  if (columns.some((c) => c.how === 'erased')) return 'erased';
  const short = hashOf(key, tidyId(id));
  const near = columns.flatMap(({ its, how }) =>
    how === 'alike' ? its.filter((r) => r.near && short.equals(r.hash)) : [],
  );
  if (near.length === 0) return 'not out';
  await tx
    .insert(suppressedIds)
    .values(near.map((r) => ({ ...r, tidied: false, near: false, allowed: true, hash: hashOf(key, id) })))
    .onConflictDoNothing();
  return undefined;
}
