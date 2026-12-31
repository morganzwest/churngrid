import type { DataMap, Recipe } from '@churngrid/contract';
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, schema, sql, type Tx } from '@churngrid/db';
import { companyNumber } from '@churngrid/enrich';
import { namesFingerprint } from '@churngrid/maps';
import { COMPARE } from '@churngrid/scores';
import { fingerprintOf } from '@churngrid/settings';
import { sentAbout, type Traced } from './find.ts';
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
/** Requests about one of these IDs, or that list it beside the one that they are about. */
export const namesOne = (ids: string[]) =>
  or(
    inArray(recordRequests.recordId, ids),
    sql`exists (select from jsonb_array_elements(${recordRequests.alike}) l where l ->> 'id' = any(${list(ids)}))`,
  );

/** Scores of runs, and those that were asked for one at a time. */
export interface Went {
  scores: number;
  single: number;
}
/** What the application itself can never change. Run by the keeper. Doing it again does no harm. */
export async function eraseKept(tx: Tx, record: Pick<Traced, 'ids' | 'late' | 'words' | 'identifying'>): Promise<Went> {
  const { ids, late, words, identifying } = record;
  const went: Went = { scores: 0, single: 0 };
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
    const { count } = await tx
      .delete(singleScores)
      .where(and(eq(singleScores.goalId, goal), inArray(singleScores.recordId, its)));
    went.single += count;
    // The ID can be HubSpot's own, and one that is still waiting has no other
    await tx
      .delete(hubspotCalls)
      .where(
        and(
          eq(hubspotCalls.goalId, goal),
          or(inArray(hubspotCalls.recordId, [...its, ...(late?.get(goal) ?? [])]), inArray(hubspotCalls.objectId, its)),
        ),
      );
  }
  // Of every question, because it can be joined to the records of another one
  for (const { goal } of await tx.selectDistinct({ goal: settingVersions.goalId }).from(settingVersions))
    await cleanSettings(tx, goal, 'recipe', (body) => withoutSpellings(body as Recipe, words, identifying));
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

/** The links by name of some records, and what each data map was saved with. */
export async function eraseLinks(tx: Tx, ids: Traced['ids']): Promise<void> {
  for (const [goal, its] of ids) {
    const { count } = await tx.delete(nameLinks).where(and(eq(nameLinks.goalId, goal), inArray(nameLinks.record, its)));
    // Others may have gone long ago, with the source that they were about
    if (count > 0)
      await cleanSettings(tx, goal, 'map', async (body, number) => {
        const saved = body as { map: DataMap; names: string | null };
        const names = await namesFingerprint(tx, goal, saved.map, number);
        return names === saved.names ? undefined : { ...saved, names };
      });
  }
}

/** Puts something else in every version of one kind, with its fingerprint. Undefined leaves one as it is. */
async function cleanSettings(
  tx: Tx,
  goal: string,
  kind: 'map' | 'recipe',
  clean: (body: unknown, number: number) => unknown,
): Promise<void> {
  const all = await tx
    .select()
    .from(settingVersions)
    .where(and(eq(settingVersions.goalId, goal), eq(settingVersions.kind, kind)));
  for (const { goalId, number, body } of all) {
    const now = await clean(body, number);
    if (now)
      await tx
        .update(settingVersions)
        .set({ body: now, fingerprint: fingerprintOf(kind, now) })
        .where(
          and(eq(settingVersions.goalId, goalId), eq(settingVersions.kind, kind), eq(settingVersions.number, number)),
        );
  }
}

/** What people do about these records. */
export async function eraseActions(tx: Tx, ids: Traced['ids']): Promise<void> {
  for (const [goal, its] of ids)
    await tx.delete(actions).where(and(eq(actions.goalId, goal), inArray(actions.recordId, its)));
}

/** What the application can delete by itself: what others answered, what is worked out again, and what waits. */
export async function eraseRest(tx: Tx, request: string, record: Traced): Promise<void> {
  const { ids, words, identifying, companies, notes, tables } = record;
  const goals = [...ids.keys()];
  const every = [...new Set([...ids.values()].flat())];
  for (const [goal, its] of ids)
    await tx
      .delete(webhookCalls)
      .where(
        and(
          isNotNull(webhookCalls.body),
          sql`${webhookCalls.body}::jsonb ->> 'goal' = ${goal}`,
          sql`${webhookCalls.body}::jsonb -> 'data' ->> 'record_id' = any(${list(its)})`,
        ),
      );
  const numbers = companies.flatMap((c) => companyNumber(c) ?? []);
  if (numbers.length > 0) await tx.delete(companyAnswers).where(inArray(companyAnswers.number, numbers));
  const keys = [...new Set(notes)];
  for (let from = 0; from < keys.length; from += 1000)
    await tx.delete(jevAnswers).where(inArray(jevAnswers.note, keys.slice(from, from + 1000)));
  // Looked for again: another system could send something until the record was blocked, a moment ago
  for (const { table, record: id } of await sentAbout(tx, tables))
    await tx.delete(recordChanges).where(and(eq(recordChanges.tableId, table), eq(recordChanges.recordId, id)));
  // Its guesses of names go with a count
  const touched = [...tables.keys()];
  await tx.delete(matchCounts).where(or(inArray(matchCounts.mainId, touched), inArray(matchCounts.tableId, touched)));
  await tx.delete(recipeAnswers);
  await tx.delete(dataChecks).where(inArray(dataChecks.goalId, goals));
  // The run that follows looks again
  await tx.delete(watches).where(inArray(watches.goalId, goals));
  // The last comparison of two versions lists who would move the furthest
  await tx.delete(jobs).where(and(eq(jobs.kind, COMPARE), notInArray(jobs.status, ['waiting', 'running'])));
  await eraseActions(tx, ids);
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
    const now = withoutSpellings(body as Recipe, words, identifying);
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
        .set({ about: without(about, words).slice(0, 200) })
        .where(eq(workspaces.id, id));
  for (const { id, refs } of await tx
    .select({ id: jobs.id, refs: jobs.refs })
    .from(jobs)
    .where(sql`${jobs.refs} ? 'note'`)) {
    const { note } = refs as { note: string };
    if (without(note, words) !== note)
      await tx
        .update(jobs)
        .set({ refs: { ...(refs as object), note: without(note, words).slice(0, LONGEST) } })
        .where(eq(jobs.id, id));
  }
  // Whoever looked at it before, or asked for a copy of everything about it, by its ID or by its name. Why a search failed
  // can have IDs in it, and nobody needs it again
  const typed = [...every, ...words].map((w) => w.toLowerCase());
  await tx
    .delete(recordRequests)
    .where(
      and(
        or(
          sql`lower(${recordRequests.recordId}) = any(${list(typed)})`,
          namesOne(every),
          eq(recordRequests.state, 'failed'),
        ),
        isNull(recordRequests.number),
        ne(recordRequests.id, request),
      ),
    );
  // An erasure that can still be tried again needs to know whom somebody told apart, but not by name
  await tx
    .update(recordRequests)
    .set({
      alike: sql`(select jsonb_agg(case when l ->> 'id' = any(${list(every)}) then l || '{"name": null}' else l end)
                 from jsonb_array_elements(${recordRequests.alike}) l)`,
    })
    .where(and(namesOne(every), ne(recordRequests.id, request), isNotNull(recordRequests.alike)));
}
