import { createHash } from 'node:crypto';
import { type DataMap, IdMatch, type Join, MatchResult, NameMatch } from '@churngrid/contract';
import { inArray, notInArray, schema, sql, type Tx } from '@churngrid/db';
import { mapsOf } from '@churngrid/settings';
import { fit } from './change.ts';
import type { Workspace } from './parts.ts';
import type { Copied } from './tables.ts';

const { matchCounts } = schema;
export type MainCount = MatchResult['main'];

const hash = (what: unknown) => createHash('sha256').update(JSON.stringify(what)).digest();

/** One thing to count. The same question is only counted once for the same copies. */
export interface Want {
  what: Buffer;
  copies: Buffer;
  /** Null for the main table itself. */
  join: Join | null;
}
export const whatOf = (map: DataMap, join: Join | null) =>
  hash(
    join
      ? [join.by, map.main, map.id, join.main, join.table, join.column]
      : ['main', map.main, map.id, map.outcome.kind === 'yes_no' ? map.outcome.column : null],
  );
/** What a decision about a name was made for. It has nothing to say about other IDs, or about names in another column. */
export const aboutOf = (map: Pick<DataMap, 'main' | 'id'>, join: Pick<Join, 'table' | 'column'>) =>
  hash([map.main, map.id, join.table, join.column]);
/** What a table could not be joined to. After a new copy, or with another ID, somebody may well try again. */
export const refusalOf = (map: DataMap, main: Copied, table: Copied): string =>
  hash([map.main, map.id, map.name, main.fingerprint, table.id, table.fingerprint]).toString('hex');
/** Everything the page says about a map that needs whole tables. */
export function wanted(map: DataMap, tables: Copied[]): Want[] {
  const main = tables.find((t) => t.id === map.main);
  return [null, ...map.joins].flatMap((join) => {
    const other = join && tables.find((t) => t.id === join.table);
    if (!main || other === undefined) return [];
    return [{ what: whatOf(map, join), copies: hash([main.fingerprint, other?.fingerprint ?? null]), join }];
  });
}

export interface Counts {
  main: MainCount | null;
  joins: Map<string, { id: IdMatch } | { name: NameMatch }>;
  missing: Want[];
}
export async function countsOf(tx: Tx, map: DataMap, tables: Copied[]): Promise<Counts> {
  const wants = wanted(map, tables);
  const rows = await tx
    .select()
    .from(matchCounts)
    .where(
      inArray(
        matchCounts.what,
        wants.map((w) => w.what),
      ),
    );
  const counts: Counts = { main: null, joins: new Map(), missing: [] };
  for (const want of wants) {
    const known = rows.find((r) => want.what.equals(r.what) && want.copies.equals(r.copies));
    if (!known) counts.missing.push(want);
    else if (!want.join) counts.main = MatchResult.shape.main.parse(known.result);
    else if (want.join.by === 'id') counts.joins.set(want.join.table, { id: IdMatch.parse(known.result) });
    else counts.joins.set(want.join.table, { name: NameMatch.parse(known.result) });
  }
  return counts;
}

/** Whether a table has one row for each record is counted, and a new copy can change it (FR-113). */
export const withSingle = (map: DataMap, { joins }: Counts): DataMap => ({
  ...map,
  joins: map.joins.map((j) => {
    const count = joins.get(j.table);
    return count ? { ...j, single: ('id' in count ? count.id : count.name).single } : j;
  }),
});

export async function keepCount(
  tx: Tx,
  { orgId, workspaceId }: Workspace,
  map: DataMap,
  { what, copies, join }: Want,
  result: MainCount | IdMatch | NameMatch,
): Promise<void> {
  await tx
    .insert(matchCounts)
    .values({ orgId, workspaceId, what, copies, mainId: map.main, tableId: join?.table ?? map.main, result })
    .onConflictDoUpdate({
      target: [matchCounts.orgId, matchCounts.workspaceId, matchCounts.what],
      set: { copies, result, countedAt: sql`now()` },
    });
}

/** Counts for maps that nobody has any more hold names of clients, so they do not stay. */
export async function clearCounts(tx: Tx, tables: Copied[]): Promise<void> {
  const maps = (await mapsOf(tx)).flatMap(({ saved, draft }) => [saved, draft]);
  const used = maps.flatMap((map) => {
    const now = map && fit(map, tables);
    return now ? wanted(now, tables).map((w) => w.what) : [];
  });
  await tx.delete(matchCounts).where(used.length > 0 ? notInArray(matchCounts.what, used) : undefined);
}
