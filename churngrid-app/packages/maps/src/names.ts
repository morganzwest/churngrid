import { createHash } from 'node:crypto';
import type { DataMap, Join, NameLinks } from '@churngrid/contract';
import { and, asc, count, desc, eq, inArray, isNull, notInArray, or, schema, sql, type Tx } from '@churngrid/db';
import { over } from '@churngrid/notifications';
import { aboutOf, whatOf } from './counts.ts';
import type { Workspace } from './parts.ts';

const { nameGuesses, nameLinks } = schema;
const PAGE = 20;
/** Approved, decided or nothing close, and still to be looked at. */
export type NameState = 'yes' | 'no' | 'wait';
export type NameCounts = Record<NameState, number> & {
  /** Rows of the table that find their record this way. */
  found: number;
};
export interface NameRow {
  name: string;
  rows: number;
  close: (typeof nameGuesses.$inferSelect)['close'];
  records: { id: string; name: string; alike: number }[];
  /** What was decided. No record: it is none of them. */
  link: { record: string | null; person: string; at: Date } | null;
}
/** Which of the decisions the draft holds. Every other one belongs to a version, or is only there to be put back. */
const now = and(isNull(nameLinks.until), eq(nameLinks.dropped, false));
const ofVersion = (version: number) =>
  and(sql`${nameLinks.since} <= ${version}`, or(isNull(nameLinks.until), sql`${nameLinks.until} > ${version}`));
const byName = (map: DataMap) => map.joins.filter((j) => j.by === 'name');
/** Decisions that say something about this map. */
const aboutIt = (map: DataMap) => {
  const all = byName(map).map((j) => aboutOf(map, j));
  return all.length > 0 ? inArray(nameLinks.about, all) : sql`false`;
};
const others = (map: DataMap) => {
  const all = byName(map).map((j) => aboutOf(map, j));
  return all.length > 0 ? notInArray(nameLinks.about, all) : undefined;
};

const state = sql<NameState>`case when ${nameLinks.id} is null then case when ${nameGuesses.close} = 'none' then 'no' else 'wait' end
  when ${nameLinks.record} is null then 'no' else 'yes' end`;
/** Every name in a joined table, beside what was decided about it: in the draft, or in one version. */
async function guesses(tx: Tx, goalId: string, map: DataMap, join: Join, version?: number) {
  // Straight after a hundred thousand decisions PostgreSQL still thinks there is one, and would compare each with each
  await tx.execute(sql`set local enable_nestloop = off`);
  return {
    link: and(
      eq(nameLinks.goalId, goalId),
      eq(nameLinks.about, aboutOf(map, join)),
      eq(nameLinks.name, nameGuesses.name),
      version === undefined ? now : ofVersion(version),
    ),
    here: eq(nameGuesses.what, whatOf(map, join)),
  };
}

export async function countNames(
  tx: Tx,
  goalId: string,
  map: DataMap,
  join: Join,
  version?: number,
): Promise<NameCounts> {
  const { link, here } = await guesses(tx, goalId, map, join, version);
  const rows = await tx
    .select({ state, names: count(), rows: sql<string>`sum(${nameGuesses.rows})` })
    .from(nameGuesses)
    .leftJoin(nameLinks, link)
    .where(here)
    .groupBy(sql`1`);
  const of = (wanted: NameState) => rows.find((r) => r.state === wanted);
  return {
    yes: of('yes')?.names ?? 0,
    no: of('no')?.names ?? 0,
    wait: of('wait')?.names ?? 0,
    found: Number(of('yes')?.rows ?? 0),
  };
}
/** How many of those to review have the very same name as one record. */
export async function countSame(tx: Tx, goalId: string, map: DataMap, join: Join): Promise<number> {
  const { link, here } = await guesses(tx, goalId, map, join);
  const [same] = await tx
    .select({ names: count() })
    .from(nameGuesses)
    .leftJoin(nameLinks, link)
    .where(and(here, eq(nameGuesses.close, 'same'), isNull(nameLinks.id)));
  return same?.names ?? 0;
}

/** One page of them, and how many there are with these words in their name. */
export async function listNames(
  tx: Tx,
  goalId: string,
  map: DataMap,
  join: Join,
  form: { state: NameState; page: number; search?: string | undefined },
): Promise<{ total: number; names: NameRow[] }> {
  const { link, here } = await guesses(tx, goalId, map, join);
  const words = form.search?.trim().toLowerCase();
  const fits = words ? sql`position(${words} in lower(${nameGuesses.name})) > 0` : undefined;
  const rows = await tx
    .select({ guess: nameGuesses, link: nameLinks, total: sql<number>`(count(*) over ())::int` })
    .from(nameGuesses)
    .leftJoin(nameLinks, link)
    .where(and(here, eq(state, form.state), fits))
    // What was approved last comes first, for whoever sees at once that it was wrong
    .orderBy(...(form.state === 'yes' ? [desc(nameLinks.decidedAt)] : []), asc(nameGuesses.position))
    .limit(PAGE)
    .offset(form.page * PAGE);
  return {
    total: rows[0]?.total ?? 0,
    names: rows.map(({ guess: { name, rows, close, records }, link }) => ({
      name,
      rows,
      close,
      records,
      link: link && { record: link.record, person: link.person, at: link.decidedAt },
    })),
  };
}
/** Whether any of these names, or of all there are, has something close and was not decided about. */
export async function anyWaits(tx: Tx, goalId: string, map: DataMap, join: Join, names?: string[]): Promise<boolean> {
  const { link, here } = await guesses(tx, goalId, map, join);
  const [one] = await tx
    .select({ name: nameGuesses.name })
    .from(nameGuesses)
    .leftJoin(nameLinks, link)
    .where(and(here, eq(state, 'wait'), names && sql`${nameGuesses.name} = any(${sql.param(names)}::text[])`))
    .limit(1);
  return one !== undefined;
}
/**
 * Whoever was told that names wait has nothing left to do once none does. A decision counts from when it is saved, and
 * until then it can still be thrown away.
 */
export async function overIfNone(tx: Tx, goalId: string, map: DataMap, table: string): Promise<void> {
  const join = byName(map).find((j) => j.on && j.table === table);
  if (join && ((await namesTouched(tx, goalId)) || (await anyWaits(tx, goalId, map, join)))) return;
  await over(tx, { ref: table, goal: goalId }, 'names.waiting');
}
export async function guessOf(tx: Tx, map: DataMap, join: Join, name: string) {
  const [guess] = await tx
    .select()
    .from(nameGuesses)
    .where(and(eq(nameGuesses.what, whatOf(map, join)), eq(nameGuesses.name, name)));
  return guess;
}

/** Leaves some decisions out of the draft. One that is saved stays with its versions. */
async function leaveOut(tx: Tx, which: ReturnType<typeof and>): Promise<void> {
  await tx.delete(nameLinks).where(and(which, isNull(nameLinks.since)));
  await tx.update(nameLinks).set({ dropped: true }).where(which);
}
export const undo = (tx: Tx, goalId: string, map: DataMap, join: Join, name: string): Promise<void> =>
  leaveOut(
    tx,
    and(eq(nameLinks.goalId, goalId), eq(nameLinks.about, aboutOf(map, join)), eq(nameLinks.name, name), now),
  );
export async function decide(
  tx: Tx,
  { orgId, workspaceId, actor }: Workspace,
  goalId: string,
  map: DataMap,
  join: Join,
  name: string,
  record: string | null,
): Promise<void> {
  await undo(tx, goalId, map, join, name);
  await tx.insert(nameLinks).values({
    orgId,
    workspaceId,
    goalId,
    mainId: map.main,
    tableId: join.table,
    about: aboutOf(map, join),
    name,
    record,
    person: actor.id,
  });
}
/** Every name that waits and is the same as that of exactly one record (FR-115). Gives how many there were. */
export async function approveSame(
  tx: Tx,
  { orgId, workspaceId, actor }: Workspace,
  goalId: string,
  map: DataMap,
  join: Join,
): Promise<number> {
  const { link, here } = await guesses(tx, goalId, map, join);
  const added = await tx.execute(sql`insert into ${nameLinks}
      (org_id, workspace_id, goal_id, main_id, table_id, about, name, record, person)
    select ${orgId}, ${workspaceId}, ${goalId}, ${map.main}, ${join.table}, ${aboutOf(map, join)},
           ${nameGuesses.name}, ${nameGuesses.records} -> 0 ->> 'id', ${actor.id}
      from ${nameGuesses}
     where ${here} and ${nameGuesses.close} = 'same' and not exists (select 1 from ${nameLinks} where ${link})`);
  return added.count;
}

/** Decisions made for other IDs or other names than those of the map now. Saving it leaves them out. */
export async function countOthers(tx: Tx, goalId: string, map: DataMap): Promise<number> {
  const [found] = await tx
    .select({ names: count() })
    .from(nameLinks)
    .where(and(eq(nameLinks.goalId, goalId), now, others(map)));
  return found?.names ?? 0;
}
export const dropOthers = (tx: Tx, goalId: string, map: DataMap): Promise<void> =>
  leaveOut(tx, and(eq(nameLinks.goalId, goalId), now, others(map)));

/** Back to what is saved. */
export async function discardNames(tx: Tx, goalId: string): Promise<void> {
  const mine = and(eq(nameLinks.goalId, goalId), isNull(nameLinks.until));
  await tx.delete(nameLinks).where(and(mine, isNull(nameLinks.since)));
  await tx
    .update(nameLinks)
    .set({ dropped: false })
    .where(and(mine, eq(nameLinks.dropped, true)));
}
/** What the draft holds becomes part of a version. Gives what changed, in numbers only (FR-112). */
export async function saveNames(tx: Tx, goalId: string, version: number) {
  const mine = and(eq(nameLinks.goalId, goalId), isNull(nameLinks.until));
  const added = await tx.execute<{ approved: number; refused: number }>(sql`with added as (
      update ${nameLinks} set since = ${version} where ${mine} and since is null returning record
    ) select (count(record))::int as approved, (count(*) - count(record))::int as refused from added`);
  const ended = await tx
    .update(nameLinks)
    .set({ until: version, dropped: false })
    .where(and(mine, eq(nameLinks.dropped, true)));
  return { approved: added[0]?.approved ?? 0, refused: added[0]?.refused ?? 0, ended: ended.count };
}
/** The draft then holds the decisions of an older version, as they were made. */
export async function restoreNames(tx: Tx, goalId: string, from: number): Promise<void> {
  await discardNames(tx, goalId);
  await tx
    .update(nameLinks)
    .set({ dropped: true })
    .where(and(eq(nameLinks.goalId, goalId), isNull(nameLinks.until), sql`${nameLinks.since} > ${from}`));
  await tx.execute(sql`insert into ${nameLinks}
      (org_id, workspace_id, goal_id, main_id, table_id, about, name, record, person, decided_at)
    select org_id, workspace_id, goal_id, main_id, table_id, about, name, record, person, decided_at from ${nameLinks}
     where goal_id = ${goalId} and since <= ${from} and until > ${from}`);
}

/** Approved names in each table that a map joins by name: of the draft, or of one version. */
export async function approvedIn(tx: Tx, goalId: string, map: DataMap, version?: number): Promise<Map<string, number>> {
  const rows = await tx
    .select({ about: nameLinks.about, names: count() })
    .from(nameLinks)
    .where(
      and(
        eq(nameLinks.goalId, goalId),
        aboutIt(map),
        sql`${nameLinks.record} is not null`,
        version === undefined ? now : ofVersion(version),
      ),
    )
    .groupBy(nameLinks.about);
  return new Map(
    byName(map).map((j) => [j.table, rows.find((r) => aboutOf(map, j).equals(r.about))?.names ?? 0] as const),
  );
}
/** Every decision that a version was saved with, for whoever joins the rows. */
export async function linksIn(tx: Tx, goalId: string, map: DataMap, version: number): Promise<NameLinks[]> {
  const all = [];
  for (const join of byName(map).filter((j) => j.on))
    all.push({
      table: join.table,
      links: await tx
        .select({ name: nameLinks.name, record: nameLinks.record })
        .from(nameLinks)
        .where(and(eq(nameLinks.goalId, goalId), eq(nameLinks.about, aboutOf(map, join)), ofVersion(version)))
        .orderBy(nameLinks.name),
    });
  return all;
}
/** Whether the draft has decisions that are not saved, or leaves out some that are. */
export async function namesTouched(tx: Tx, goalId: string): Promise<boolean> {
  const [one] = await tx
    .select({ id: nameLinks.id })
    .from(nameLinks)
    .where(
      and(
        eq(nameLinks.goalId, goalId),
        isNull(nameLinks.until),
        or(isNull(nameLinks.since), eq(nameLinks.dropped, true)),
      ),
    )
    .limit(1);
  return one !== undefined;
}
/** Of every decision the draft holds, or a version, which says with it which ones it was saved with. */
export async function namesFingerprint(tx: Tx, goalId: string, map: DataMap, version?: number): Promise<string | null> {
  const hash = createHash('sha256');
  const rows = await tx
    .select({ table: nameLinks.tableId, name: nameLinks.name, record: nameLinks.record })
    .from(nameLinks)
    .where(and(eq(nameLinks.goalId, goalId), version === undefined ? now : ofVersion(version), aboutIt(map)))
    .orderBy(sql`${nameLinks.tableId} collate "C"`, sql`${nameLinks.name} collate "C"`);
  for (const row of rows) hash.update(`${JSON.stringify([row.table, row.name, row.record])}\n`);
  return rows.length > 0 ? hash.digest('hex') : null;
}
