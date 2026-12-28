import { createHmac, randomBytes } from 'node:crypto';
import type { Blocked, DataMap } from '@churngrid/contract';
import { and, eq, inArray, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import type { Vault } from '@churngrid/vault';

const { privacyRules, settingDrafts, settingVersions, sourceTables, suppressedIds } = schema;
const PURPOSE = 'privacy.blocked';

/** Values of one column that meant an erased record. */
export interface Gone {
  table: string;
  column: string;
  /** Whether they are about rows of this table itself, or of those that are joined to it by this column. */
  own: boolean;
  exact: string[];
  tidy: string[];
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
  // Two of them take turns, so that there is only ever one key
  const [rules] = await tx.select().from(privacyRules).for('update');
  let key = await keyOf(tx, vault, tenant, rules?.blocked);
  if (!key) {
    key = randomBytes(32);
    await tx.update(privacyRules).set({ blocked: await vault.seal(tx, tenant, PURPOSE, key.toString('base64')) });
  }
  const rows = gone.flatMap(({ table, column, own, ...values }) =>
    (['exact', 'tidy'] as const).flatMap((how) =>
      values[how].map((value) => ({
        orgId,
        workspaceId,
        requestId: request,
        tableId: table,
        columnName: column,
        own,
        tidied: how === 'tidy',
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
const keyOf = async (tx: Tx, vault: Vault, tenant: Tenant, sealed: string | null | undefined) =>
  sealed ? Buffer.from(await vault.open(tx, tenant, PURPOSE, sealed), 'base64') : undefined;

type Row = Pick<typeof suppressedIds.$inferSelect, 'tableId' | 'columnName' | 'own' | 'tidied' | 'hash'>;
/**
 * Which columns of a table are looked at. A source that was removed and added again has other IDs for its tables, so a
 * table of the same name counts as the same one. In a joined table that nobody had mapped before, it is the column that
 * a map joins it by.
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
  const found = new Map<string, { exact: Set<string>; tidy: Set<string> }>();
  for (const row of rows) {
    const columns = row.own
      ? same(row.tableId, table.id)
        ? [row.columnName]
        : []
      : joins.filter((j) => j.by === row.columnName && same(j.main, row.tableId)).map((j) => j.column);
    for (const column of columns) {
      const values = found.get(column) ?? { exact: new Set(), tidy: new Set() };
      found.set(column, values);
      values[row.tidied ? 'tidy' : 'exact'].add(Buffer.from(row.hash).toString('hex'));
    }
  }
  return [...found].map(([column, { exact, tidy }]) => ({ column, exact: [...exact], tidy: [...tidy] }));
}

/** What a table is called where it comes from. A file with only one is called like the file. */
const called = sql<string>`coalesce(${sourceTables.name}, ${sourceTables.label})`;

/** For the reader, which leaves out every row with one of these. */
export async function blockedIn(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  { id, name, label }: { id: string; name: string | null; label: string },
): Promise<Blocked | undefined> {
  const [rules] = await tx.select().from(privacyRules);
  const key = await keyOf(tx, vault, tenant, rules?.blocked);
  if (!key) return;
  const rows = await tx.select().from(suppressedIds);
  const bodies = await tx
    .select({ map: sql<DataMap>`${settingVersions.body} -> 'map'` })
    .from(settingVersions)
    .where(eq(settingVersions.kind, 'map'));
  const drafts = await tx
    .select({ map: sql<DataMap>`${settingDrafts.body} -> 'map'` })
    .from(settingDrafts)
    .where(eq(settingDrafts.kind, 'map'));
  const maps = [...bodies, ...drafts].map((b) => b.map);
  const ids = [...new Set([...rows.map((r) => r.tableId), ...maps.map((m) => m.main)])];
  const named = await tx
    .select({ id: sourceTables.id, name: called })
    .from(sourceTables)
    .where(inArray(sourceTables.id, ids));
  const columns = columnsToBlock({ id, name: name ?? label }, rows, new Map(named.map((n) => [n.id, n.name])), maps);
  return columns.length > 0 ? { key: key.toString('base64'), columns } : undefined;
}

/** Whether a record of this table was erased. Nothing about it is kept again, whoever sends it. */
export async function isErased(
  tx: Tx,
  vault: Vault,
  tenant: Required<Tenant>,
  { table, column, record }: { table: string; column: string; record: string },
): Promise<boolean> {
  const [rules] = await tx.select().from(privacyRules);
  const key = await keyOf(tx, vault, tenant, rules?.blocked);
  if (!key) return false;
  const [found] = await tx
    .select({ id: suppressedIds.requestId })
    .from(suppressedIds)
    .innerJoin(sourceTables, eq(sourceTables.id, suppressedIds.tableId))
    .where(
      and(
        sql`${called} = (select coalesce(t.name, t.label) from ${sourceTables} t where t.id = ${table})`,
        eq(suppressedIds.columnName, column),
        eq(suppressedIds.own, true),
        eq(suppressedIds.tidied, false),
        eq(suppressedIds.hash, hashOf(key, record.trim())),
      ),
    )
    .limit(1);
  return found !== undefined;
}
