import {
  type Bands,
  type Fact,
  Fault,
  idOf,
  newId,
  ScoreManyResult,
  TrainResult,
  type Value,
} from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, isNotNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { hold } from '@churngrid/models';
import { over, tell } from '@churngrid/notifications';
import { CannotDo, cancel, enqueue, type Handler, NotYet, type Refs as QueueRefs } from '@churngrid/queue';
import { askOutside, dayOf, gathered, type WithEngine } from '@churngrid/recipes';
import { type Goal, goal, live, version } from '@churngrid/settings';
import { askService, Copies, type Workspace } from '@churngrid/sources';
import { emit } from '@churngrid/webhooks';
import { z } from 'zod';
import { bandOf, cut, reasonsIn, shortReasons, valueAtRisk } from './words.ts';

const { datasets, jobs, modelVersions, runs, scores, WHY } = schema;
type Run = typeof runs.$inferSelect;
export const KIND = 'score';
const HOUR = 3600;
/** Rows go into the database this many at a time. */
const BATCH = 2_000;

const Refs = z.object({ goal: idOf('goal'), why: z.enum(WHY), run: idOf('run') });

const jobsOf = (goalId: string) => and(eq(jobs.kind, KIND), sql`${jobs.refs} ->> 'goal' = ${goalId}`);
const open = inArray(jobs.status, ['waiting', 'running']);
/** The job that scores everyone for this question now, or did so last. */
export async function lastJob(tx: Tx, goalId: string) {
  const [last] = await tx
    .select()
    .from(jobs)
    .where(jobsOf(goalId))
    // Another may wait behind the one that is at work
    .orderBy(sql`array_position(array['running', 'waiting'], ${jobs.status})`, desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  return last;
}
/** Scores everyone soon. One that waits already will read the newest data too, and one at work may not have. */
export async function scoreAll(tx: Tx, tenant: Workspace, goalId: string, why: Run['why']): Promise<void> {
  const [waiting] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(jobsOf(goalId), eq(jobs.status, 'waiting'), eq(jobs.cancelAsked, false)))
    .limit(1)
    // It cannot begin before what this transaction has changed can be read
    .for('update');
  if (!waiting) await enqueue(tx, tenant, { kind: KIND, refs: { goal: goalId, why, run: newId('run') } });
}
/** Ends all of it, and leaves nothing behind. The scores of before stay. */
export async function stopAll(tx: Tx, tenant: Workspace, store: WithEngine['store'], question: Goal): Promise<void> {
  const nobody = () => new Fault('not-allowed', 'Nobody is being scored now.');
  const some = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(jobsOf(question.id), open));
  if (some.length === 0) throw nobody();
  // The trail before any job, in the same order as whoever saves a run
  const { nouns } = question.question;
  await append(tx, tenant, { type: 'scores.run', text: `Scoring all ${nouns} was stopped`, goal: question.id });
  const stopped = await tx
    .select()
    .from(jobs)
    .where(and(jobsOf(question.id), open))
    .orderBy(jobs.id)
    .for('update');
  for (const { id, status, refs } of stopped) {
    await cancel(tx, id);
    // Nobody is at work on one that waits, so nobody else would clear what an earlier try has left
    if (status === 'waiting') await store.removeRun(tenant, Refs.parse(refs).run);
  }
  // It ended by itself in the meantime
  if (stopped.length === 0) throw nobody();
}
/** What a version that goes live is followed by (FR-105). */
export async function afterLive(tx: Tx, tenant: Workspace, now: { goal: string }): Promise<void> {
  await scoreAll(tx, tenant, now.goal, 'live');
  // It may ask what the recipe of today does not. Everyone is scored again once the answers are there
  await askOutside(tx, tenant);
}

/** What a version was made with, and has to be asked with. */
export async function liveVersion(tx: Tx, goalId: string) {
  const [found] = await tx
    .select({ version: modelVersions, dataset: datasets })
    .from(modelVersions)
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.stage, 'live')));
  return found;
}
/** The settings that a version learned with. They never change. */
export async function settingsOf(tx: Tx, goalId: string, d: typeof datasets.$inferSelect) {
  const question = await version(tx, goalId, 'question', d.questionNumber);
  const map = await version(tx, goalId, 'map', d.mapNumber);
  const recipe = await version(tx, goalId, 'recipe', d.recipeNumber);
  if (!question || !map || !recipe) throw new Error('A version of the settings is gone');
  return { horizon: question.body.horizon, map, recipe: recipe.body };
}

/** After a new copy: every question whose live version looks at one of these tables. */
export async function copied(tx: Tx, tenant: Workspace, tables: string[]): Promise<void> {
  const found = await tx
    .select({ goalId: modelVersions.goalId, copies: datasets.copies })
    .from(modelVersions)
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .where(eq(modelVersions.stage, 'live'));
  for (const { goalId, copies } of found)
    if (copies.some((c) => tables.includes(c.table))) await scoreAll(tx, tenant, goalId, 'sync');
}

export const SYSTEM = { kind: 'system', id: 'system', route: 'Schedule', address: null } as const;
/** The hour, in UK time, from which everyone is scored for the day. The nightly copies are usually in by then. */
const FROM_HOUR = 5;
/**
 * Facts are as of today, so everyone is scored once on each day, even if nothing new was copied. The parts of the
 * tables for the months to come are made here too.
 */
export async function scoreDue(db: Db, now = new Date()): Promise<void> {
  const failed: unknown[] = [];
  const attempt = (work: Promise<unknown>) => work.catch((error) => failed.push(error));
  await attempt(db.withoutTenant((tx) => tx.execute(sql`select churngrid.months_ahead()`)));
  await attempt(db.withoutTenant((tx) => tx.execute(sql`select churngrid.retries_tidy()`)));
  const hour = Number(now.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit' }).slice(0, 2));
  if (hour >= FROM_HOUR) {
    const due = await db.withoutTenant((tx) =>
      tx.execute<{ org_id: string; workspace_id: string; goal_id: string }>(
        sql`select * from churngrid.scores_due(${dayOf(now)}::date::timestamp at time zone 'Europe/London')`,
      ),
    );
    for (const { org_id: orgId, workspace_id: workspaceId, goal_id } of due) {
      const tenant = { orgId, workspaceId, actor: SYSTEM };
      await attempt(db.withTenant(tenant, (tx) => scoreAll(tx, tenant, goal_id, 'schedule')));
    }
  }
  // One of them does not keep the others waiting, and whoever runs this still hears of it
  if (failed.length > 0) throw failed[0];
}

/** `address` is where this installation is, for whoever is told about a run. */
export type WithAddress = WithEngine & { address: string };
/** The files of a version, for the engine. */
export async function bundleOf(
  o: Pick<WithEngine, 'store'>,
  tenant: Workspace,
  model: typeof modelVersions.$inferSelect,
) {
  const pass = (file: 'manifest' | 'model') => o.store.pass(tenant, { kind: 'model', version: model.id, file }, HOUR);
  return {
    manifest: await pass('manifest'),
    model: await pass('model'),
    fingerprint: TrainResult.shape.fingerprint.parse((model.result as TrainResult).fingerprint),
  };
}

/** Called in the transaction that saves a run. */
export type AfterRun = (tx: Tx, tenant: Workspace, goalId: string) => Promise<void>;

export const score = (o: WithAddress, ran: AfterRun): Handler => {
  const copies = new Copies(o.store);
  return {
    async run(work) {
      const { tenant } = work;
      const refs = Refs.parse(work.refs);
      // A try before this one may have left files, and nothing is ever written over
      await o.store.removeRun(tenant, refs.run);
      const found = await o.db.withTenant(tenant, async (tx) => {
        if (!(await itsTurn(tx, work.id, refs.goal))) return;
        const now = await liveVersion(tx, refs.goal);
        return now && { ...now, settings: await settingsOf(tx, refs.goal, now.dataset) };
      });
      if (!found) return {};
      const { version: model, settings } = found;
      const { map, recipe, horizon } = settings;
      work.progress(0, 'Reading the newest copies');
      const { data } = await gathered(o, tenant, {
        goal: refs.goal,
        map: map.body.map,
        mapNumber: map.number,
        recipe,
        later: true,
      }).catch((error) => {
        throw error instanceof CannotDo ? new CannotDo(CHANGED) : error;
      });
      const result = ScoreManyResult.parse(
        await askService(
          o.engine,
          o.tokens,
          work,
          { for: 'engine', kind: 'score' },
          {
            do: 'score',
            bundle: await bundleOf(o, tenant, model),
            // The question may have been changed since, and this version still answers the one it learned
            prepared: { ...data, horizon },
            results: await o.store.passToWrite(tenant, { kind: 'run', run: refs.run }, HOUR),
            rows: await Promise.all(
              data.tables.map(async ({ table }) => ({
                table,
                file: await o.store.passToWrite(tenant, { kind: 'run', run: refs.run, table }, HOUR),
              })),
            ),
          },
          (percent, doing) => work.progress(percent * 0.8, doing),
        ),
      );
      work.progress(80, 'Putting them in order');
      const asked = await o.db.withTenant(tenant, async (tx) => ({
        question: (await goal(tx, refs.goal)).question,
        bands: await live(tx, refs.goal, 'bands'),
      }));
      if (!asked.bands) throw new Error('A question without bands');
      const bands = asked.bands.body;
      const list = await ranked(copies, tenant, refs.run, asked.question.value_months, bands);
      return {
        save: async (tx) => {
          const last = await before(tx, refs.goal);
          const earlier = await before(tx, refs.goal, result.as_of);
          const same = earlier?.versionId === model.id ? earlier : undefined;
          const ours = { orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: refs.goal };
          const [run] = await tx
            .insert(runs)
            .values({
              id: refs.run,
              ...ours,
              versionId: model.id,
              // Not when the transaction began, which can be some seconds ago
              at: sql`date_trunc('milliseconds', clock_timestamp())`,
              why: refs.why,
              person: tenant.actor.id,
              day: result.as_of,
              copied: data.tables.find((t) => t.table === map.body.map.main)?.copies.at(-1)?.taken ?? result.as_of,
              horizon,
              ...bands,
              records: result.scored,
              highRecords: list.high,
              mediumRecords: list.medium,
              value: list.value,
              unvalued: list.unvalued,
              startingPoint: result.starting_point,
              facts: result.facts,
              windows: result.windows,
              results: result.results,
              rows: result.rows,
              tables: data.tables.map(({ table, name, columns }) => ({ table, name, columns })),
              before: same?.id ?? null,
            })
            .returning();
          if (!run) throw new Error('The run was not added');
          const newly = await fill(tx, {
            copies,
            tenant,
            run,
            before: same,
            last,
            ranks: list.ranks,
            months: asked.question.value_months,
          });
          // Whoever puts a version live waits for this, or has done so by now. So does another run of this question
          await hold(tx, refs.goal);
          const now = await liveVersion(tx, refs.goal);
          const [newer] = await tx
            .select({ id: runs.id })
            .from(runs)
            .where(
              and(eq(runs.goalId, refs.goal), ne(runs.id, run.id), last && sql`${runs.at} > ${last.at.toISOString()}`),
            )
            .limit(1);
          if (now?.version.id !== model.id || newer) throw new NotYet();
          // One call for all of them. A large workspace has thousands, and an address takes only a few calls at a time
          if (newly > 0)
            await emit(tx, tenant, {
              type: 'score.high',
              goal: refs.goal,
              data: {
                run_id: run.id,
                became_high: newly,
                model_version: model.number,
                list: new URL(`/v1/goals/${refs.goal}/runs/${run.id}/scores?became_high=true`, o.address).href,
              },
            });
          await over(tx, refs.goal);
          await emit(tx, tenant, {
            type: 'run.finished',
            goal: refs.goal,
            data: { run_id: run.id, records: run.records, high: run.highRecords, model_version: model.number },
          });
          await append(tx, tenant, {
            type: 'scores.run',
            text: `${count(run.records, asked.question)} scored with version ${model.number}, ${run.highRecords.toLocaleString('en-GB')} at high risk`,
            goal: refs.goal,
            ref: run.id,
            detail: { version: model.number, results: result.results.fingerprint, high: bands.high },
          });
          await notStopped(tx, work.id);
          await forgetRows(tx, o, tenant, run);
          await ran(tx, tenant, refs.goal);
        },
      };
    },
    async stopped(tx, tenant, how, _problem, given: QueueRefs) {
      const refs = Refs.parse(given);
      await o.store.removeRun(tenant, refs.run);
      if (how !== 'failed') return;
      await tell(tx, tenant, { kind: 'run.failed', ref: refs.goal });
      await append(tx, tenant, {
        type: 'scores.run',
        text: 'Scoring everyone did not finish. The scores before it stay',
        goal: refs.goal,
      });
    },
  };
};
/** Just before the end of a job. Somebody may have been told a moment ago that it was stopped. */
export async function notStopped(tx: Tx, id: string): Promise<void> {
  const [mine] = await tx.select({ stop: jobs.cancelAsked }).from(jobs).where(eq(jobs.id, id)).for('update');
  if (mine?.stop) throw new NotYet();
}
export const CHANGED =
  'A table or column that the live version needs is not there any more. Check the data map, train a new version and put it live.';
const count = (n: number, { noun, nouns }: Goal['question']) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? noun : nouns}`;

/**
 * Two at once for one question would only do the same work twice. One that was asked for later reads newer data, so this one
 * has nothing left to do. Otherwise it waits for whichever is at work.
 */
async function itsTurn(tx: Tx, id: string, goalId: string): Promise<boolean> {
  const others = await tx
    .select({
      status: jobs.status,
      later: sql<boolean>`(${jobs.createdAt}, ${jobs.id}) > (select created_at, id from ${jobs} mine where mine.id = ${id})`,
    })
    .from(jobs)
    .where(and(jobsOf(goalId), open, ne(jobs.id, id), eq(jobs.cancelAsked, false)));
  if (others.some((o) => o.later)) return false;
  if (others.some((o) => o.status === 'running')) throw new NotYet();
  return true;
}

/** The newest run of a question, or the newest from before a day. */
async function before(tx: Tx, goalId: string, day?: string): Promise<Run | undefined> {
  const [found] = await tx
    .select()
    .from(runs)
    .where(and(eq(runs.goalId, goalId), day === undefined ? undefined : sql`${runs.day} < ${day}`))
    .orderBy(desc(runs.at), desc(runs.id))
    .limit(1);
  return found;
}

/** Only numbers of everybody are in memory at once, and the rest a few thousand records at a time. */
async function ranked(copies: Copies, tenant: Workspace, run: string, months: number, bands: Bands) {
  const chances: number[] = [];
  // Nobody whose amount is not known comes before somebody whose is
  const values: number[] = [];
  const total = { high: 0, medium: 0, low: 0 };
  let value: number | null = null;
  let unvalued = 0;
  for await (const rows of copies.allOfRun(tenant, run, ['probability', 'money', 'term']))
    for (const row of rows) {
      const chance = Number(row.probability);
      const risk = valueAtRisk(chance, number(row.money), number(row.term), months);
      if (risk === null) unvalued++;
      else value = (value ?? 0) + risk;
      total[bandOf(chance, bands)]++;
      chances.push(chance);
      values.push(risk ?? -1);
    }
  const order = Uint32Array.from(chances.keys());
  // They come sorted by ID, and that decides between two that are the same
  order.sort((a, b) => (values[b] ?? 0) - (values[a] ?? 0) || (chances[b] ?? 0) - (chances[a] ?? 0) || a - b);
  const ranks = new Uint32Array(order.length);
  for (const [place, at] of order.entries()) ranks[at] = place + 1;
  return { ranks, value, unvalued, high: total.high, medium: total.medium };
}
const number = (value: Value | undefined) => (typeof value === 'number' ? value : null);

/** Gives back how many were not at high risk in the run before, and are now. */
async function fill(
  tx: Tx,
  o: {
    copies: Copies;
    tenant: Workspace;
    run: Run;
    /** What the chances are compared with. */
    before: Run | undefined;
    /** The run before this one, whatever version made it. */
    last: Run | undefined;
    ranks: Uint32Array;
    months: number;
  },
): Promise<number> {
  const { tenant, run, before, last, ranks, months } = o;
  const facts: Fact[] = run.facts;
  const soonest = Math.min(...run.windows);
  let at = 0;
  let newly = 0;
  for await (const rows of o.copies.allOfRun(tenant, run.id)) {
    const made = rows.map((row) => {
      const chance = Number(row.probability);
      const [money, term] = [number(row.money), number(row.term)];
      return {
        record_id: row.record_id,
        name: row.name === null ? null : cut(String(row.name), 400),
        owner: row.owner === null ? null : cut(String(row.owner), 400),
        rank: ranks[at++],
        chance,
        soon: soonest < run.horizon ? number(row[`within_${soonest}`]) : null,
        money,
        term,
        value: valueAtRisk(chance, money, term, months),
        reasons: shortReasons(reasonsIn(facts, row)),
      };
    });
    // High risk may begin elsewhere since the run before. Moving that alone makes nobody newly high
    const was = last?.high ?? run.high;
    for (let from = 0; from < made.length; from += BATCH) {
      const [added] = await tx.execute<{ newly: number }>(sql`
        with added as (insert into ${scores} (org_id, workspace_id, goal_id, run_id, at, record_id, name, owner, rank, chance, soon,
                               was, money, term, value, reasons, newly_high)
        select ${tenant.orgId}, ${tenant.workspaceId}, ${run.goalId}, ${run.id}, ${run.at.toISOString()}::timestamptz,
               n.record_id, n.name, n.owner, n.rank, n.chance, n.soon, w.chance, n.money, n.term, n.value, n.reasons,
               n.chance >= ${run.high} and coalesce(l.chance, 0) < ${was}
               and (coalesce(l.chance, 0) < ${run.high} or n.chance >= ${was})
          from jsonb_to_recordset(${JSON.stringify(made.slice(from, from + BATCH))}::jsonb)
               as n(record_id text, name text, owner text, rank integer, chance double precision, soon double precision,
                    money double precision, term double precision, value double precision, reasons jsonb)
          left join ${scores} w on w.run_id = ${before?.id ?? ''} and w.record_id = n.record_id
               and w.at = ${(before?.at ?? run.at).toISOString()}::timestamptz
          left join ${scores} l on l.run_id = ${last?.id ?? ''} and l.record_id = n.record_id
               and l.at = ${(last?.at ?? run.at).toISOString()}::timestamptz
        returning newly_high)
        select (count(*) filter (where newly_high))::integer as newly from added`);
      newly += added?.newly ?? 0;
    }
  }
  return newly;
}

/** The rows beside older runs are not needed once newer ones are there. The answers of every run stay. */
async function forgetRows(tx: Tx, o: Pick<WithEngine, 'store'>, tenant: Workspace, run: Run): Promise<void> {
  const older = await tx
    .select({ id: runs.id, rows: runs.rows })
    .from(runs)
    .where(and(eq(runs.goalId, run.goalId), ne(runs.id, run.id), isNotNull(runs.rows)));
  for (const { id, rows } of older) {
    await tx.update(runs).set({ rows: null }).where(eq(runs.id, id));
    for (const { table } of rows ?? []) await o.store.remove(tenant, { kind: 'run', run: id, table });
  }
}
