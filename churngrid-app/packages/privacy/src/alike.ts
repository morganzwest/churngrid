import { AlikeResult, type Meant, MOST_FILES } from '@churngrid/contract';
import { and, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { like, scoredLike, sentAs, waitingAs } from '@churngrid/maps';
import type { Work } from '@churngrid/queue';
import { dayOf, type WithEngine } from '@churngrid/recipes';
import { listedInReports } from '@churngrid/reports';
import { askReader, erasedIn, sameTables, tidyId, type Workspace } from '@churngrid/sources';
import type { Item } from '@churngrid/storage';
import { copiesOf, heldOf, partsWithDays, some } from './files.ts';
import { type Like, Likes } from './said.ts';

const { actions, batches, datasets, hubspotCalls, modelVersions, runs, scores, settingVersions, singleScores } = schema;
const HOUR = 3600;
/** As the engine calls it, in its datasets and in its answers. */
export const RECORD = 'record_id';

/** One record, and everything that says whose it is. */
export interface Asked {
  main: string;
  /** The column that is its ID. */
  id: string;
  record: string;
  /** The questions about these records. */
  goals: string[];
  /** The column with its name. */
  name: string | null;
}

/** Every way to write one ID that is still somewhere, for a person to say whose each is (FR-175). */
export async function alikeTo(o: WithEngine, work: Work, asked: Asked): Promise<Like[]> {
  const { tenant } = work;
  const { main, id, record, goals } = asked;
  const found = new Likes(record, tidyId);
  const meant = (column: string) => ({ column, exact: [record], tidy: [tidyId(record)] });
  const copies = await copiesOf(o.db, tenant);
  const rows = partsWithDays(copies, main, await heldOf(o, tenant, copies, main));
  for (const one of await writtenIn(o, work, rows, meant(id), asked.name))
    found.add('copies', one.id, one.from, one.to, one.name);
  const { versions, files } = await o.db.withTenant(tenant, async (tx) => {
    const versions = await versionsBy(tx, asked);
    for (const one of await inRuns(tx, goals, versions, record))
      found.add('runs', one.id, dayOf(new Date(one.first)), dayOf(new Date(one.last)), one.name);
    await inDatabase(tx, o.vault, tenant, asked, found);
    // Of the last week
    const files = await tx
      .select({ id: batches.id, at: batches.at })
      .from(batches)
      .where(and(inArray(batches.goalId, goals), isNotNull(batches.result)));
    return { versions, files };
  });
  const dated = (item: Item, at: Date) => ({ item, from: dayOf(at), to: dayOf(at) });
  const learned = versions.map((v) => dated({ kind: 'dataset', dataset: v.dataset }, v.at));
  for (const one of await writtenIn(o, work, learned, meant(RECORD))) found.add('learned', one.id, one.from, one.to);
  const together = files.map((b) => dated({ kind: 'batch', batch: b.id, file: 'scores.parquet' }, b.at));
  for (const one of await writtenIn(o, work, together, meant(RECORD))) found.add('batches', one.id, one.from, one.to);
  for (const one of await listedInReports(o, tenant, goals)) found.add('reports', one.id, one.day, one.day, one.name);
  return found.all();
}

/** Those that can be written down while an erasure is getting ready. What it says is of this very moment. */
export async function writtenNow(tx: Tx, vault: WithEngine['vault'], tenant: Workspace, asked: Asked): Promise<Like[]> {
  const found = new Likes(asked.record, tidyId);
  await inDatabase(tx, vault, tenant, asked, found);
  return found.all();
}

async function inDatabase(
  tx: Tx,
  vault: WithEngine['vault'],
  tenant: Workspace,
  { main, id: column, record, goals, name }: Asked,
  found: Likes,
): Promise<void> {
  const by = { table: main, column, id: record };
  for (const { id, given, at } of await waitingAs(tx, by))
    found.add('waiting', id, dayOf(at), dayOf(at), name === null ? null : String(given[name] ?? '') || null);
  // The audit trail still has those that were erased before, and they are nobody any more
  const erased = await erasedIn(tx, vault, tenant, by);
  for (const { id, first, last } of await sentAs(tx, by))
    if (erased?.(id) !== 'erased') found.add('sent', id, dayOf(first), dayOf(last));
  const tables = [
    ['single', singleScores, singleScores.at, scoredLike(singleScores, record)],
    ['actions', actions, actions.createdAt, like(actions.recordId, record)],
    ['hubspot', hubspotCalls, hubspotCalls.at, like(hubspotCalls.recordId, record)],
  ] as const;
  for (const [where, table, at, its] of tables)
    for (const one of await tx
      .select({ id: table.recordId, first: sql<string>`min(${at})`, last: sql<string>`max(${at})` })
      .from(table)
      .where(and(inArray(table.goalId, goals), its))
      .groupBy(table.recordId))
      if (one.id !== null) found.add(where, one.id, dayOf(new Date(one.first)), dayOf(new Date(one.last)));
}

/** The versions of these questions that told records apart by this column. */
const versionsBy = (tx: Tx, { main, id, goals }: Asked) =>
  tx
    .select({ id: modelVersions.id, dataset: modelVersions.datasetId, at: modelVersions.createdAt })
    .from(modelVersions)
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .innerJoin(
      settingVersions,
      and(
        eq(settingVersions.goalId, modelVersions.goalId),
        eq(settingVersions.kind, 'map'),
        eq(settingVersions.number, datasets.mapNumber),
      ),
    )
    .where(
      and(
        inArray(modelVersions.goalId, goals),
        sql`${settingVersions.body} -> 'map' ->> 'main' in ${sameTables(main)}`,
        sql`${settingVersions.body} -> 'map' ->> 'id' = ${id}`,
      ),
    );
/** Everybody of every day was scored, so only an index makes this quick. */
export const inRuns = (tx: Tx, goals: string[], versions: { id: string }[], record: string) =>
  versions.length === 0
    ? []
    : tx
        .select({
          id: scores.recordId,
          name: sql<string | null>`(array_agg(${scores.name} order by ${scores.at} desc))[1]`,
          first: sql<string>`min(${scores.at})`,
          last: sql<string>`max(${scores.at})`,
        })
        .from(scores)
        .innerJoin(runs, and(eq(runs.id, scores.runId), eq(runs.goalId, scores.goalId)))
        .where(
          and(
            inArray(scores.goalId, goals),
            scoredLike(scores, record),
            inArray(
              runs.versionId,
              versions.map((v) => v.id),
            ),
          ),
        )
        .groupBy(scores.recordId);

/** Every way in which some files write these IDs, with the days of the first and the last file that has it. */
export async function writtenIn(
  o: WithEngine,
  work: Work,
  files: { item: Item; from: string; to: string }[],
  meant: Meant,
  name: string | null = null,
): Promise<{ id: string; name: string | null; from: string; to: string }[]> {
  const all = [];
  // The newest first, because of the names
  for (let to = files.length; to > 0; to -= MOST_FILES) {
    const group = files.slice(Math.max(0, to - MOST_FILES), to);
    const passes = await some(group, (f) => o.store.pass(work.tenant, f.item, HOUR));
    const asked = { do: 'alike', files: passes, meant, name } as const;
    for (const { first, last, ...one } of AlikeResult.parse(await askReader(o, work, asked, () => {})).found)
      all.push({ ...one, from: group[first]?.from ?? '', to: group[last]?.to ?? '' });
  }
  return all;
}
