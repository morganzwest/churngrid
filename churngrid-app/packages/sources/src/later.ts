import type { Later } from '@churngrid/contract';
import { and, asc, eq, inArray, lte, or, schema, sql, type Tx } from '@churngrid/db';
import { savedMaps } from './blocked.ts';
import { Copies } from './copies.ts';
import { placeOf, readManifest } from './manifest.ts';
import type { Parts, Workspace } from './parts.ts';
import { tidyId } from './tidied.ts';

const { recordChanges, sourceTables } = schema;
type Values = (typeof recordChanges.$inferSelect)['given'];

/** Puts what was sent about one record over whatever was sent about it before. `fresh` is for one that no source had. */
export async function sendLater(
  tx: Tx,
  { orgId, workspaceId }: Workspace,
  { table, key, record, given, fresh }: { table: string; key: string; record: string; given: Values; fresh: boolean },
): Promise<{ at: Date; size: number; fresh: boolean }> {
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
      fresh,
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
        // It has been scored by now because of what was sent before
        fresh: sql`case when ${same} then ${recordChanges.fresh} else excluded.fresh end`,
      },
    })
    .returning({ at: recordChanges.at, size: recordChanges.size, fresh: recordChanges.fresh });
  if (!made) throw new Error('A record that was not kept');
  return made;
}
/** Everything that was sent about a table and no copy has replaced yet, or only about one record. */
export async function sentLater(tx: Tx, table: string, key: string, record?: string): Promise<Later | undefined> {
  const its = and(eq(recordChanges.tableId, table), eq(recordChanges.key, key));
  const rows = await tx
    .select({ record: recordChanges.recordId, values: recordChanges.given })
    .from(recordChanges)
    .where(record === undefined ? its : and(its, eq(recordChanges.recordId, record)))
    .orderBy(asc(recordChanges.recordId));
  return rows.length > 0 ? { key, rows } : undefined;
}
/** How many wait for a copy that has them, and how many bytes they take. Also only of the `fresh` ones. */
export async function howMuchLater(tx: Tx, table: string, fresh?: true): Promise<{ records: number; size: number }> {
  const [found] = await tx
    .select({
      records: sql<number>`count(*)::integer`,
      size: sql<number>`coalesce(sum(${recordChanges.size}), 0)::integer`,
    })
    .from(recordChanges)
    .where(and(eq(recordChanges.tableId, table), fresh && eq(recordChanges.fresh, fresh)));
  return found ?? { records: 0, size: 0 };
}

/** `stays` are in no copy, so nothing else knows of them. Nothing of `goes` is kept. */
interface NotCopied<T> {
  stays: T[];
  goes: T[];
}
/**
 * Which of the IDs that were sent a copy does not have. One that it writes another way would become a second record, and
 * one that was only in the copy before has just left the source, so both go.
 */
export async function notCopied(
  sent: string[],
  now: AsyncIterable<string>,
  before: AsyncIterable<string>,
): Promise<NotCopied<string>> {
  const [stays, goes] = [new Set(sent), new Set<string>()];
  const alike = new Map<string, string[]>();
  for (const id of sent) alike.set(tidyId(id), [...(alike.get(tidyId(id)) ?? []), id]);
  for await (const id of now)
    for (const one of alike.get(tidyId(id)) ?? []) {
      const first = stays.delete(one);
      if (one === id) goes.delete(one);
      else if (first) goes.add(one);
    }
  if (stays.size > 0)
    for await (const id of before) for (const one of alike.get(tidyId(id)) ?? []) if (stays.delete(one)) goes.add(one);
  return { stays: [...stays], goes: [...goes] };
}
interface Sent {
  table: string;
  record: string;
}
/** The same for all that was sent about some tables, each with its new copy and the one before that. */
export async function newInTables(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  tables: { id: string; now: string; before: string | undefined }[],
  signal: AbortSignal,
): Promise<NotCopied<Sent>> {
  const copies = new Copies(o.store, 0);
  const all: NotCopied<Sent> = { stays: [], goes: [] };
  const maps = await o.db.withTenant(tenant, savedMaps);
  for (const { id: table, now, before } of tables) {
    const sent = await o.db.withTenant(tenant, (tx) =>
      tx
        .select({ key: recordChanges.key, record: recordChanges.recordId, fresh: recordChanges.fresh })
        .from(recordChanges)
        .where(eq(recordChanges.tableId, table)),
    );
    const left = new Set(sent.flatMap((s) => (s.fresh ? [] : s.record)));
    // Nobody sends them by another column any more, so nothing keeps those from going
    const keys = maps.flatMap((m) => (m.main === table && sent.some((s) => s.key === m.id) ? m.id : []));
    for (const key of new Set(keys)) {
      const manifestAt = (at: string) => readManifest(o.store, tenant, table, at);
      const has = ({ columns }: Awaited<ReturnType<typeof manifestAt>>) => columns.some((c) => c.name === key);
      const copy = await manifestAt(now);
      // Nobody can be told by it any more
      if (!has(copy)) continue;
      const idsOf = async function* (of: typeof copy | undefined) {
        if (!of || !has(of)) return;
        for await (const { [key]: id } of copies.each(tenant, placeOf(of), [key])) {
          signal.throwIfAborted();
          if (id !== null && id !== undefined) yield String(id).trim();
        }
      };
      const earlier = before && before !== now ? await manifestAt(before) : undefined;
      const { stays, goes } = await notCopied(
        sent.flatMap((s) => (s.key === key ? s.record : [])),
        idsOf(copy),
        idsOf(earlier),
      );
      // One that was scored before had left the source already
      for (const record of stays) all[left.has(record) ? 'goes' : 'stays'].push({ table, record });
      for (const record of goes) all.goes.push({ table, record });
    }
  }
  return all;
}
/**
 * A copy says how things are now, except of records that it does not have. What came after it was asked for may not be in
 * it yet. Gives back whose tables they were.
 */
export async function dropLater(
  tx: Tx,
  source: string,
  until: Date,
  { stays, goes }: NotCopied<Sent> = { stays: [], goes: [] },
): Promise<string[]> {
  const its = inArray(
    recordChanges.tableId,
    tx.select({ id: sourceTables.id }).from(sourceTables).where(eq(sourceTables.sourceId, source)),
  );
  const oneOf = (some: Sent[]) =>
    sql`(${recordChanges.tableId}, ${recordChanges.recordId}) in (select "table", record from jsonb_to_recordset(${JSON.stringify(some)}::jsonb) one("table" text, record text))`;
  const copied = sql`not ${oneOf(stays)}`;
  const gone = await tx
    .delete(recordChanges)
    .where(and(its, or(oneOf(goes), and(lte(recordChanges.at, until), copied))))
    .returning({ table: recordChanges.tableId });
  // Of what is left, some columns may have been sent before
  const old = sql`array(select name from jsonb_each_text(${recordChanges.times}) sent(name, at) where at::numeric <= ${until.getTime() / 1000}::numeric)`;
  const less = await tx
    .update(recordChanges)
    .set({ given: sql`${recordChanges.given} - ${old}`, times: sql`${recordChanges.times} - ${old}` })
    .where(and(its, copied, sql`cardinality(${old}) > 0`))
    .returning({ table: recordChanges.tableId });
  return [...new Set([...gone, ...less].map((g) => g.table))];
}
