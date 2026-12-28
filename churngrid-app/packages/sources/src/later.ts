import type { Later } from '@churngrid/contract';
import { and, asc, eq, inArray, lte, schema, sql, type Tx } from '@churngrid/db';
import type { Workspace } from './parts.ts';

const { recordChanges, sourceTables } = schema;
type Values = (typeof recordChanges.$inferSelect)['given'];

/** Puts what was sent about one record over whatever was sent about it before. */
export async function sendLater(
  tx: Tx,
  { orgId, workspaceId }: Workspace,
  { table, key, record, given }: { table: string; key: string; record: string; given: Values },
): Promise<{ at: Date; size: number }> {
  const same = sql`${recordChanges.key} = excluded.key`;
  // When this was written, for others may have been first while the transaction waited
  const at = sql`statement_timestamp()`;
  const now = sql`extract(epoch from ${at})`;
  const [made] = await tx
    .insert(recordChanges)
    .values({
      orgId,
      workspaceId,
      tableId: table,
      recordId: record,
      key,
      given,
      at,
      times: sql`(select jsonb_object_agg(name, ${now}) from jsonb_object_keys(${JSON.stringify(given)}::jsonb) name)`,
    })
    .onConflictDoUpdate({
      target: [recordChanges.workspaceId, recordChanges.tableId, recordChanges.recordId],
      set: {
        key,
        // By another ID it was somebody else
        given: sql`case when ${same} then ${recordChanges.given} || excluded.given else excluded.given end`,
        times: sql`case when ${same} then ${recordChanges.times} || excluded.times else excluded.times end`,
        at,
      },
    })
    .returning({ at: recordChanges.at, size: recordChanges.size });
  if (!made) throw new Error('A record that was not kept');
  return made;
}
/** Everything that was sent about a table since it was copied, or only about one record. */
export async function sentLater(tx: Tx, table: string, key: string, record?: string): Promise<Later | undefined> {
  const its = and(eq(recordChanges.tableId, table), eq(recordChanges.key, key));
  const rows = await tx
    .select({ record: recordChanges.recordId, values: recordChanges.given })
    .from(recordChanges)
    .where(record === undefined ? its : and(its, eq(recordChanges.recordId, record)))
    .orderBy(asc(recordChanges.recordId));
  return rows.length > 0 ? { key, rows } : undefined;
}
/** How many wait for the next copy, and how many bytes they take. */
export async function howMuchLater(tx: Tx, table: string): Promise<{ records: number; size: number }> {
  const [found] = await tx
    .select({
      records: sql<number>`count(*)::integer`,
      size: sql<number>`coalesce(sum(${recordChanges.size}), 0)::integer`,
    })
    .from(recordChanges)
    .where(eq(recordChanges.tableId, table));
  return found ?? { records: 0, size: 0 };
}
/** A copy says how things are now. What came after it was asked for may not be in it yet. Gives back whose tables they were. */
export async function dropLater(tx: Tx, source: string, until: Date): Promise<string[]> {
  const its = tx.select({ id: sourceTables.id }).from(sourceTables).where(eq(sourceTables.sourceId, source));
  const gone = await tx
    .delete(recordChanges)
    .where(and(inArray(recordChanges.tableId, its), lte(recordChanges.at, until)))
    .returning({ table: recordChanges.tableId });
  // Of what is left, some columns may have been sent before
  const old = sql`array(select name from jsonb_each_text(${recordChanges.times}) sent(name, at) where at::numeric <= ${until.getTime() / 1000}::numeric)`;
  const less = await tx
    .update(recordChanges)
    .set({ given: sql`${recordChanges.given} - ${old}`, times: sql`${recordChanges.times} - ${old}` })
    .where(and(inArray(recordChanges.tableId, its), sql`cardinality(${old}) > 0`))
    .returning({ table: recordChanges.tableId });
  return [...new Set([...gone, ...less].map((g) => g.table))];
}
