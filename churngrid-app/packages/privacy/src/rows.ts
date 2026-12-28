import type { DataMap, Recipe } from '@churngrid/contract';
import { and, eq, inArray, isNotNull, isNull, ne, or, schema, sql, type Tx } from '@churngrid/db';
import { companyNumber, noteKey } from '@churngrid/enrich';
import { namesFingerprint } from '@churngrid/maps';
import { fingerprintOf } from '@churngrid/settings';
import type { Traced } from './find.ts';
import { without, withoutSpellings } from './words.ts';

const {
  actions,
  companyAnswers,
  dataChecks,
  hubspotCalls,
  jevAnswers,
  jobs,
  matchCounts,
  modelVersions,
  nameLinks,
  promotions,
  recordChanges,
  recipeAnswers,
  recordRequests,
  settingDrafts,
  settingVersions,
  singleScores,
  watches,
  webhookCalls,
  workspaces,
} = schema;
/** The longest note that any of these tables takes. */
const LONGEST = 400;
const list = (values: string[]) => sql`${sql.param(values)}::text[]`;

export interface Went {
  scores: number;
  single: number;
  links: number;
  calls: number;
}
/** What the application itself can never change. Run by the keeper. Doing it again does no harm. */
export async function eraseKept(tx: Tx, { ids, words }: Pick<Traced, 'ids' | 'words'>): Promise<Went> {
  const went: Went = { scores: 0, single: 0, links: 0, calls: 0 };
  for (const [goal, its] of ids) {
    // The counts of each run go with its scores, so that they are never half right
    const [gone] = await tx.execute<{ n: number }>(sql`
      with gone as (
        delete from churngrid.scores s where s.goal_id = ${goal} and s.record_id = any(${list(its)})
        returning s.run_id, s.chance, s.value
      ), sums as (
        select r.id, count(*) as n, count(*) filter (where g.chance >= r.high) as high,
               count(*) filter (where g.chance < r.high and g.chance >= r.medium) as medium,
               coalesce(sum(g.value), 0) as value, count(*) filter (where g.value is null) as unvalued
          from gone g join churngrid.runs r on r.id = g.run_id group by r.id
      ), put as (
        update churngrid.runs r
           set records = r.records - s.n, high_records = r.high_records - s.high,
               medium_records = r.medium_records - s.medium, unvalued = r.unvalued - s.unvalued,
               value = case when r.records - s.n > r.unvalued - s.unvalued then greatest(0, r.value - s.value) end
          from sums s where r.id = s.id
      ) select count(*)::integer as n from gone`);
    went.scores += gone?.n ?? 0;
    const about = (of: typeof singleScores | typeof hubspotCalls) =>
      and(eq(of.goalId, goal), inArray(of.recordId, its));
    went.single += (await tx.delete(singleScores).where(about(singleScores))).count;
    went.calls += (await tx.delete(hubspotCalls).where(about(hubspotCalls))).count;
    const { count: links } = await tx
      .delete(nameLinks)
      .where(and(eq(nameLinks.goalId, goal), inArray(nameLinks.record, its)));
    went.links += links;
    await cleanSettings(tx, goal, words, links > 0);
  }
  const clean = (text: string) => without(text, words).slice(0, LONGEST);
  for (const row of await tx.select().from(settingVersions)) {
    const note = clean(row.note);
    if (note !== row.note)
      await tx
        .update(settingVersions)
        .set({ note })
        .where(
          and(
            eq(settingVersions.goalId, row.goalId),
            eq(settingVersions.kind, row.kind),
            eq(settingVersions.number, row.number),
          ),
        );
  }
  for (const { id, note } of await tx.select({ id: modelVersions.id, note: modelVersions.note }).from(modelVersions))
    if (clean(note) !== note)
      await tx
        .update(modelVersions)
        .set({ note: clean(note) })
        .where(eq(modelVersions.id, id));
  for (const { id, reason, refusal } of await tx.select().from(promotions))
    if (clean(reason) !== reason || (refusal && clean(refusal) !== refusal))
      await tx
        .update(promotions)
        .set({ reason: clean(reason), refusal: refusal && clean(refusal) })
        .where(eq(promotions.id, id));
  return went;
}

/** The names that a map was saved with, and the spellings that a recipe puts right. Each with its fingerprint. */
async function cleanSettings(tx: Tx, goal: string, words: string[], linked: boolean): Promise<void> {
  const all = await tx
    .select()
    .from(settingVersions)
    .where(and(eq(settingVersions.goalId, goal), inArray(settingVersions.kind, ['map', 'recipe'])));
  for (const { goalId, kind, number, body } of all) {
    let now: unknown;
    if (kind === 'recipe') now = withoutSpellings(body as Recipe, words);
    // Others may have gone long ago, with the source that they were about
    else if (linked) {
      const saved = body as { map: DataMap; names: string | null };
      const names = await namesFingerprint(tx, goalId, saved.map, number);
      if (names !== saved.names) now = { ...saved, names };
    }
    if (now)
      await tx
        .update(settingVersions)
        .set({ body: now, fingerprint: fingerprintOf(kind, now) })
        .where(
          and(eq(settingVersions.goalId, goalId), eq(settingVersions.kind, kind), eq(settingVersions.number, number)),
        );
  }
}

/** What the application can delete by itself: what others answered, what is worked out again, and what waits. */
export async function eraseRest(tx: Tx, request: string, record: Traced): Promise<void> {
  const { ids, words, companies, notes, tables } = record;
  const goals = [...ids.keys()];
  const every = [...new Set([...ids.values()].flat())];
  await tx
    .delete(webhookCalls)
    .where(
      and(
        isNotNull(webhookCalls.body),
        sql`${webhookCalls.body}::jsonb -> 'data' ->> 'record_id' = any(${list(every)})`,
      ),
    );
  const numbers = companies.flatMap((c) => companyNumber(c) ?? []);
  if (numbers.length > 0) await tx.delete(companyAnswers).where(inArray(companyAnswers.number, numbers));
  const keys = [...new Set(notes.map(noteKey))];
  for (let from = 0; from < keys.length; from += 1000)
    await tx.delete(jevAnswers).where(inArray(jevAnswers.note, keys.slice(from, from + 1000)));
  for (const { table, record: id } of record.later)
    await tx.delete(recordChanges).where(and(eq(recordChanges.tableId, table), eq(recordChanges.recordId, id)));
  // Its guesses of names go with a count
  const touched = [...tables.keys()];
  await tx.delete(matchCounts).where(or(inArray(matchCounts.mainId, touched), inArray(matchCounts.tableId, touched)));
  await tx.delete(recipeAnswers);
  await tx.delete(dataChecks).where(inArray(dataChecks.goalId, goals));
  // The run that follows looks again
  await tx.delete(watches).where(inArray(watches.goalId, goals));
  for (const [goal, its] of ids)
    await tx.delete(actions).where(and(eq(actions.goalId, goal), inArray(actions.recordId, its)));
  for (const { id, note } of await tx
    .select({ id: actions.id, note: actions.note })
    .from(actions)
    .where(ne(actions.note, '')))
    if (without(note, words) !== note)
      await tx
        .update(actions)
        .set({ note: without(note, words).slice(0, 500) })
        .where(eq(actions.id, id));
  for (const { goalId, body } of await tx.select().from(settingDrafts).where(eq(settingDrafts.kind, 'recipe'))) {
    const now = withoutSpellings(body as Recipe, words);
    if (now)
      await tx
        .update(settingDrafts)
        .set({ body: now })
        .where(and(eq(settingDrafts.goalId, goalId), eq(settingDrafts.kind, 'recipe')));
  }
  for (const { id, about } of await tx.select({ id: workspaces.id, about: workspaces.about }).from(workspaces))
    if (about && without(about, words) !== about)
      await tx
        .update(workspaces)
        .set({ about: without(about, words) })
        .where(eq(workspaces.id, id));
  for (const { id, refs } of await tx
    .select({ id: jobs.id, refs: jobs.refs })
    .from(jobs)
    .where(sql`${jobs.refs} ? 'note'`)) {
    const { note } = refs as { note: string };
    if (without(note, words) !== note)
      await tx
        .update(jobs)
        .set({ refs: { ...(refs as object), note: without(note, words) } })
        .where(eq(jobs.id, id));
  }
  // Whoever looked at it before, or asked for a copy of everything about it
  await tx
    .delete(recordRequests)
    .where(and(inArray(recordRequests.recordId, every), isNull(recordRequests.number), ne(recordRequests.id, request)));
}
