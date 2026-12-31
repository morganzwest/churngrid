import { createHmac, randomBytes } from 'node:crypto';
import type { Blocked, DataMap } from '@churngrid/contract';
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
  /** IDs once they are tidied, which another system cannot send but a copy can have: a source may have two like that. */
  near?: string[];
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
    (['exact', 'tidy', 'near'] as const).flatMap((how) =>
      (values[how] ?? []).map((value) => ({
        orgId,
        workspaceId,
        requestId: request,
        tableId: table,
        columnName: column,
        own,
        tidied: how !== 'exact',
        near: how === 'near',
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

type Row = Pick<typeof suppressedIds.$inferSelect, 'tableId' | 'columnName' | 'own' | 'tidied' | 'near' | 'hash'>;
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
  for (const row of rows.filter((r) => !r.near)) {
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

/**
 * Whether a record is one of those that were erased. `near` is for an ID that another system sends: one that is only
 * written in another way is the same record to it, unless the ID is known.
 */
export type Erased = (record: string, how?: 'exact' | 'tidy' | 'near') => boolean;
export function erasedBy(key: Uint8Array, rows: Pick<Row, 'tidied' | 'near' | 'hash'>[]): Erased {
  const nameOf = (how: string, hash: Uint8Array) => `${how} ${Buffer.from(hash).toString('hex')}`;
  const all = new Set(rows.map((r) => nameOf(r.near ? 'near' : r.tidied ? 'tidy' : 'exact', r.hash)));
  return (record, only) =>
    (only ? [only] : (['exact', 'tidy'] as const)).some((how) => {
      const id = record.trim();
      return all.has(nameOf(how, hashOf(key, how === 'exact' ? id : tidyId(id))));
    });
}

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
    .select({ hash: suppressedIds.hash, tidied: suppressedIds.tidied, near: suppressedIds.near })
    .from(suppressedIds)
    .innerJoin(sourceTables, eq(sourceTables.id, suppressedIds.tableId))
    .where(
      and(
        sql`${called} = (select coalesce(t.name, t.label) from ${sourceTables} t where t.id = ${table})`,
        eq(suppressedIds.columnName, column),
        eq(suppressedIds.own, true),
      ),
    );
  return rows.length > 0 ? erasedBy(key, rows) : undefined;
}
