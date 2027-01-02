import { erasureName } from '@churngrid/contract';
import { and, eq, inArray, isNotNull, isNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { over, tell } from '@churngrid/notifications';
import { CannotDo, type Handler, job, type Work } from '@churngrid/queue';
import { eraseFromReports } from '@churngrid/reports';
import { afterRows, COMPARE, forgetBatch, SCORE } from '@churngrid/scores';
import { goal } from '@churngrid/settings';
import { block, forgetLooks, type Workspace } from '@churngrid/sources';
import type { Item } from '@churngrid/storage';
import { z } from 'zod';
import { alikeTo, RECORD, writtenNow } from './alike.ts';
import { many } from './clear.ts';
import { exported } from './export.ts';
import { eraseDataset, eraseTable, type Kept, rowsIn, type WithKeeper } from './files.ts';
import {
  askedAbout,
  batchesWith,
  findRecord,
  foundFor,
  idsNamed,
  learnedFrom,
  type Traced,
  versionsOf,
} from './find.ts';
import { sweep } from './old.ts';
import { eraseActions, eraseKept, eraseLinks, eraseRest, namesOne, type Went } from './rows.ts';
import { passing, type Said, saidOf, undecided } from './said.ts';

const { datasets, jobs, modelVersions, recordRequests, runs, suppressedIds } = schema;
export const LOOK = 'find-record';
/** The queue runs nothing else of the workspace beside it. */
export const ERASE = 'erase';
/** How many days somebody has to replace a version that learned from an erased record (FR-154). */
const DAYS = 30;
const Refs = z.object({ request: z.string() });
export type Request = typeof recordRequests.$inferSelect;

/** What an erasure came to. It names nobody. */
export interface Counts {
  rows: number;
  tables: number;
  copies: number;
  scores: number;
  runs: number;
  datasets: number;
  /** Files and batches that were scored together. */
  batches: number;
  reports: number;
  versions: { goal: string; number: number }[];
}

async function requestOf(o: WithKeeper, work: Work): Promise<Request & { recordId: string }> {
  const { request } = Refs.parse(work.refs);
  const [row] = await o.db.withTenant(work.tenant, (tx) =>
    tx.select().from(recordRequests).where(eq(recordRequests.id, request)),
  );
  const { recordId } = row ?? {};
  if (!row || !recordId) throw new CannotDo('This request is no longer here.');
  return { ...row, recordId };
}

/**
 * Looks for everything about one record, before anybody confirms anything, or for a copy of all of it (FR-152). It stops
 * for a person as soon as another ID could mean the same record (FR-175).
 */
export const look = (o: WithKeeper): Handler => ({
  async run(work) {
    const { tenant } = work;
    const asked = await requestOf(o, work);
    const wanted = {
      show: asked.kind === 'export' ? MOST_SHOWN : 0,
      far: (share: number) => work.progress(5 + 75 * share, 'Looking through every copy'),
    };
    const by = async (record: string) => {
      const about = await askedAbout(o, tenant, { goal: asked.goalId, record });
      const said = saidOf(record, await alikeTo(o, work, about), asked.alike as Said[] | null);
      if (said.length > 0 && !said.some((s) => s.id === record)) return { instead: said.map((s) => s.id) };
      const open = undecided(said);
      const late = asked.alike ? passing(open) : [];
      if (open.length > late.length) return { record, said };
      const traced = await findRecord(o, work, { goal: asked.goalId, record }, said, wanted);
      if (asked.kind === 'erasure') traced.late = lateIn(about.goals, late);
      work.progress(80, 'Looking through what versions learned from');
      const found = await foundFor(o, work, traced);
      const { scores, single, actions, later, batches, reports, tables, versions } = found;
      return scores + single + actions + later + batches + reports.length + tables.length + versions.length > 0
        ? { record, said, traced, found }
        : undefined;
    };
    work.progress(5, 'Looking through every copy');
    const first = await by(asked.recordId);
    const its = first && !('instead' in first) ? first : await byName(first?.instead ?? []);
    // Not thrown, because a job keeps its problem for good, and this one can have IDs in it
    if (typeof its === 'string')
      return {
        save: async (tx) => {
          await ended(tx, work.refs, its);
        },
      };
    async function byName(instead: string[]) {
      const ids = await idsNamed(o, work, { goal: asked.goalId, name: asked.recordId });
      const { question } = await o.db.withTenant(tenant, (tx) => goal(tx, asked.goalId));
      // All of it has to fit in what a request keeps
      const short = (one: string) => (one.length > 50 ? `${one.slice(0, 50)}…` : one);
      const list = (of: string[]) => `${of.slice(0, 5).map(short).join(', ')}${of.length > 5 ? ' and others' : ''}`;
      if (ids.length > 1)
        return `More than one ${question.noun} has this name. Type the ID of the one you mean: ${list(ids)}.`.slice(
          0,
          500,
        );
      const named = ids[0] ? await by(ids[0]) : undefined;
      if (named && !('instead' in named)) return named;
      return instead.length > 0
        ? `No ${question.noun} here has this ID exactly as written. ${instead.length === 1 ? 'This is' : 'These are'} like it: ${list(instead)}. Type the one you mean.`.slice(
            0,
            500,
          )
        : `No ${question.noun} here has this as its ID or its name, exactly as written. There can still be rows about them in a table that writes the name in another way. Find the ID in your own system, and try again with that.`;
    }
    const { record, said, traced, found } = its;
    const looked = async (tx: Tx, more: Pick<Partial<Request>, 'state' | 'found'>) => {
      const still = await tx
        .update(recordRequests)
        .set({ recordId: record, alike: said, ...more })
        .where(and(eq(recordRequests.id, asked.id), eq(recordRequests.state, 'looking')))
        .returning({ id: recordRequests.id });
      return still.length > 0;
    };
    // Only once something is found it is an ID and nothing else that somebody typed, so it can be written down (FR-112)
    const written = { goal: asked.goalId, ref: record };
    // It ends here until somebody has said whose each ID is, and then begins again
    if (!traced || !found)
      return {
        save: async (tx) => {
          if (await looked(tx, { state: 'choosing' }))
            await append(tx, tenant, {
              type: 'record.viewed',
              text: 'IDs that are like one record were looked up',
              ...written,
            });
        },
      };
    if (asked.kind === 'export')
      await o.store.write(tenant, { kind: 'export', request: asked.id }, await exported(o, tenant, traced, found), {
        replace: true,
      });
    return {
      save: async (tx) => {
        // Somebody closed it in the meantime
        if (!(await looked(tx, { state: 'ready', found })))
          return o.store.remove(tenant, { kind: 'export', request: asked.id });
        await append(tx, tenant, {
          type: asked.kind === 'export' ? 'privacy.exported' : 'record.viewed',
          text: asked.kind === 'export' ? 'A copy of everything about one record was made' : LOOKED,
          ...written,
        });
      },
    };
  },
  async stopped(tx, tenant, _how, problem, refs) {
    const row = await ended(tx, refs, problem);
    // It may have been written just before somebody closed it, and then nothing says that it is there
    await o.store.remove(tenant as Workspace, { kind: 'export', request: row?.id ?? Refs.parse(refs).request });
  },
});
/** In the questions that were searched for them. Elsewhere the same ID can be somebody else. */
const lateIn = (goals: string[], late: Said[]) => new Map(goals.map((g) => [g, late.map((s) => s.id)]));
/** Different rows of one table in a copy of everything about a record. */
const MOST_SHOWN = 10_000;
const LOOKED = 'Everything about one record was looked up, before erasing it';

async function ended(tx: Tx, refs: unknown, problem: string | null): Promise<Request | undefined> {
  const [row] = await tx
    .update(recordRequests)
    .set({ state: 'failed', problem: problem ?? 'It was stopped.', endedAt: sql`now()` })
    .where(eq(recordRequests.id, Refs.parse(refs).request))
    .returning();
  return row;
}

const NOTHING: Counts = {
  ...{ rows: 0, tables: 0, copies: 0, scores: 0, runs: 0, datasets: 0, batches: 0, reports: 0 },
  versions: [],
};
type Learned = Awaited<ReturnType<typeof markVersions>>;
/**
 * What the parts that are done came to, on top of what an earlier try did before it stopped. That one ended for good, so
 * the parts begin again, but what went then does not go twice.
 */
export function tally(before: Counts | null, stages: Record<string, unknown>): Counts {
  const all = structuredClone(before ?? NOTHING);
  const its = <T>(name: string) => stages[name] as T | undefined;
  for (const [name, value] of Object.entries(stages))
    if (name.startsWith(TABLE)) {
      const { rows, copies } = value as { rows: number; copies: number };
      all.rows += rows;
      all.tables += rows > 0 ? 1 : 0;
      all.copies = Math.max(all.copies, copies);
    }
  const went = its<Went>('records');
  all.scores += (went?.scores ?? 0) + (went?.single ?? 0);
  all.runs += its<{ files: number }>('runs')?.files ?? 0;
  all.batches += its<{ together: number }>('batches')?.together ?? 0;
  all.reports += its<{ changed: number }>('reports')?.changed ?? 0;
  all.datasets += Object.entries(stages).filter(([name, erased]) => name.startsWith(DATASET) && erased !== 0).length;
  const learned = its<Learned>('versions');
  const known = new Set(all.versions.map((v) => `${v.goal} ${v.number}`));
  all.versions.push(...(learned?.versions ?? []).filter((v) => !known.has(`${v.goal} ${v.number}`)));
  return all;
}
const TABLE = 'table ';
const DATASET = 'dataset ';

/** Nobody has said yet whose an ID is that is like the one of an erasure. */
class Unsaid extends Error {}
/** The erasure is over, and somebody has to look again (FR-175). It keeps no ID, so nothing stands in the way of that. */
const unsaid = (tenant: Workspace, asked: Request) => ({
  async save(tx: Tx) {
    // Everything else begins once it is blocked
    const begun = await tx.$count(suppressedIds, eq(suppressedIds.requestId, asked.id));
    const what = begun > 0 ? 'What an earlier try left was not erased' : 'Nothing was erased';
    const name = erasureName(asked.number);
    const problem = `${what}, because another ID like this one has come since somebody searched. Search again, and say whose it is. The audit trail has the ID, under ${name}.`;
    await tx
      .update(recordRequests)
      .set({ state: 'failed', recordId: null, found: null, alike: null, problem, endedAt: sql`now()` })
      .where(eq(recordRequests.id, asked.id));
    await over(tx, asked.id, 'erasure.failed');
    await tell(tx, tenant, { kind: 'erasure.stopped', ref: asked.id });
    await append(tx, tenant, {
      type: 'privacy.erased',
      text: `${name} stopped, because another ID like this one had come. ${what}`,
      goal: asked.goalId,
      ref: asked.recordId,
    });
  },
});

/**
 * Takes one record out of everything (FR-153). Any part can be done again after it has stopped half way. The tables come
 * last, and the main one last of all, because they say what everything else is searched for.
 */
export const erase = (o: WithKeeper): Handler => ({
  async run(work) {
    const { tenant } = work;
    const asked = await requestOf(o, work);
    // Once the ID is gone from here, nothing else could say who has to be erased again after a restore
    await o.notes?.write();
    await alone(o, work);
    work.progress(2, 'Looking for every row');
    await sweep(o, tenant);
    await forgetLooks(o, tenant);
    const of = { goal: asked.goalId, record: asked.recordId };
    const until = asked.confirmedAt ?? undefined;
    const about = await askedAbout(o, tenant, of, until);
    // Whatever came since somebody looked is not theirs to erase by surprise, nor to be left behind in silence
    const said = saidOf(of.record, await alikeTo(o, work, about), asked.alike as Said[] | null);
    const late = passing(undecided(said));
    if (undecided(said).length > late.length) return unsaid(tenant, asked);
    const record = await findRecord(o, work, of, said, { ...(until && { until }) });
    record.late = lateIn(about.goals, late);
    const stages: Record<string, unknown> = {};
    const part: Work['stage'] = async (name, run, save) => {
      const value = await work.stage(name, run, save);
      stages[name] = value;
      return value;
    };
    // Before anything goes, so that nothing that arrives in the meantime is kept. From there on no other ID like it comes
    try {
      await part('block', async () => {
        await o.db.withTenant(tenant, async (tx) => {
          await block(tx, o.vault, tenant, asked.id, record.gone);
          const open = undecided(saidOf(of.record, await writtenNow(tx, o.vault, tenant, about), said));
          if (open.length > passing(open).length) throw new Unsaid();
        });
        return {};
      });
    } catch (error) {
      if (error instanceof Unsaid) return unsaid(tenant, asked);
      throw error;
    }
    await part('versions', () => markVersions(o, work, record));
    await part(
      'records',
      async () => {
        await forgetExports(o, tenant, asked.id, record);
        return { ...(await o.keeper.withTenant(tenant, (tx) => eraseKept(tx, record))) };
      },
      (tx) => eraseRest(tx, asked.id, record),
    );
    // Other questions can be about some of its rows, which are only known while the tables are whole
    work.progress(10, 'Erasing it from what versions learned from');
    await eraseDatasets(o, work, record, part);
    work.progress(20, 'Erasing it from the scoring runs');
    await eraseScored(o, work, record, part);
    const tables = [...record.tables];
    for (const [i, [table, meant]] of tables.entries()) {
      work.progress(40 + (55 * i) / tables.length, 'Writing the copies again');
      await part(`${TABLE}${table}`, async () => {
        // The rows under these names are gone already, and once this table is, nobody knows any more whose they were
        const its = record.owners.get(table);
        if (its) await o.keeper.withTenant(tenant, (tx) => eraseLinks(tx, its));
        return eraseTable(o, work, asked.id, table, meant);
      });
    }
    const counts = tally(asked.counts as Counts | null, stages);
    return {
      save: async (tx) => {
        await tx
          .update(recordRequests)
          .set({
            ...{ state: 'done', recordId: null, found: null, alike: null },
            ...{ problem: null, counts, endedAt: sql`now()` },
          })
          .where(eq(recordRequests.id, asked.id));
        // Somebody may have saved one from a page that they had opened before its scores went
        await eraseActions(tx, record.ids);
        await afterRows(tx, tenant, [...record.tables.keys()]);
        await over(tx, asked.id, 'erasure.failed');
        await tell(tx, tenant, { kind: 'erasure.done', ref: asked.id });
        for (const { goal, number } of counts.versions) {
          const [live] = await tx
            .select({ id: modelVersions.id })
            .from(modelVersions)
            .where(
              and(eq(modelVersions.goalId, goal), eq(modelVersions.number, number), eq(modelVersions.stage, 'live')),
            );
          if (live) await tell(tx, tenant, { kind: 'model.replace', ref: live.id, goal });
        }
        await append(tx, tenant, {
          type: 'privacy.erased',
          text: `${erasureName(asked.number)}: one record erased, ${many(counts.rows, 'row', 'rows')} and ${many(counts.scores, 'score', 'scores')}`,
          goal: asked.goalId,
          // It points to nobody any more (FR-155)
          ref: asked.recordId,
          detail: { ...counts, request: asked.id },
        });
      },
    };
  },
  async stopped(tx, tenant, _how, problem, refs) {
    const row = await ended(tx, refs, problem);
    if (!row) return;
    const done = row.jobId ? await job(tx, row.jobId) : undefined;
    const counts = tally(row.counts as Counts | null, (done?.stages ?? {}) as Record<string, unknown>);
    await tx.update(recordRequests).set({ counts }).where(eq(recordRequests.id, row.id));
    await tell(tx, tenant as Workspace, { kind: 'erasure.failed', ref: row.id });
    await append(tx, tenant, {
      type: 'privacy.erased',
      text: `${erasureName(row.number)} did not finish. Start it again from Privacy`,
      goal: row.goalId,
    });
  },
});

/**
 * Whoever held one of these has died, and may not save anything any more should they come back. A copy that stopped
 * between two tables has rows in files that no list of copies has yet, so it begins again, without the record. Scores of
 * somebody who died or was stopped are in no list either, and whoever tries again writes them anew.
 */
export async function alone(o: WithKeeper, { id, tenant }: Work): Promise<void> {
  const begun = await o.db.withTenant(tenant, async (tx) => {
    await tx
      .update(jobs)
      .set({ status: 'waiting', lease: null, leaseUntil: null })
      .where(and(eq(jobs.status, 'running'), ne(jobs.id, id)));
    return tx
      .select({ id: jobs.id, snapshot: sql<string | null>`${jobs.stages} -> 'start' ->> 'snapshot'` })
      .from(jobs)
      .where(and(eq(jobs.kind, 'copy'), eq(jobs.status, 'waiting'), sql`${jobs.stages} ? 'start'`));
  });
  const scored = await o.db.withTenant(tenant, (tx) =>
    tx
      .select({ refs: jobs.refs })
      .from(jobs)
      // Not by its tries. A worker that is told to stop gives a job back with as many as it had
      .where(and(inArray(jobs.kind, [SCORE, COMPARE]), eq(jobs.status, 'waiting'), isNotNull(jobs.startedAt))),
  );
  for (const { refs } of scored) {
    const { run, runs = [] } = refs as { run?: string; runs?: string[] };
    for (const its of run ? [run] : runs) await o.store.removeRun(tenant, its);
  }
  for (const { id, snapshot } of begun) {
    if (snapshot) await o.store.removeCopy(tenant, snapshot);
    await o.db.withTenant(tenant, (tx) => tx.update(jobs).set({ stages: {} }).where(eq(jobs.id, id)));
  }
}

/** Out of every file that scoring made. */
export async function eraseScored(o: WithKeeper, work: Work, record: Traced, part: Work['stage']) {
  const { tenant } = work;
  const { together } = await part('batches', async () => {
    const its = await batchesWith(o, work, record);
    for (const id of its) await forgetBatch(o, tenant, id);
    return { together: its.length };
  });
  const { files } = await part('runs', () => eraseRuns(o, work, record));
  const { changed } = await part('reports', async () => ({ changed: await eraseFromReports(o, tenant, record.ids) }));
  return { batches: together, runs: files, reports: changed };
}

async function eraseDatasets(o: WithKeeper, work: Work, record: Traced, part: Work['stage']): Promise<void> {
  for (const [goal, ids] of record.ids)
    for (const { dataset, result } of await versionsOf(o, work.tenant, goal))
      await part(`${DATASET}${dataset}`, async () => {
        const before = result as { rows: number; fingerprint: string };
        const { erased, ...now } = await eraseDataset(o, work, dataset, ids);
        if (now.fingerprint !== before.fingerprint)
          await o.keeper.withTenant(work.tenant, (tx) =>
            tx
              .update(datasets)
              .set({ result: { ...before, ...now } })
              .where(eq(datasets.id, dataset)),
          );
        return erased;
      });
}

/** Marks every version that learned from it, while its dataset still says so (FR-154). */
async function markVersions(o: WithKeeper, work: Work, record: Traced) {
  const learned = await learnedFrom(o, work, record);
  const ids = learned.map((v) => v.id);
  if (ids.length > 0)
    await o.keeper.withTenant(work.tenant, (tx) =>
      tx
        .update(modelVersions)
        .set({ replaceBy: sql`now() + make_interval(days => ${DAYS})` })
        // An earlier date stays: it still learned from whoever was erased then
        .where(and(inArray(modelVersions.id, ids), isNull(modelVersions.replaceBy))),
    );
  return {
    versions: learned.map(({ goalId, number }) => ({ goal: goalId, number })),
  };
}

export async function forgetExports(o: WithKeeper, tenant: Workspace, request: string, { ids }: Traced): Promise<void> {
  const every = [...new Set([...ids.values()].flat())];
  const rows = await o.db.withTenant(tenant, (tx) =>
    tx
      .select({ id: recordRequests.id })
      .from(recordRequests)
      .where(and(namesOne(every), ne(recordRequests.id, request))),
  );
  for (const { id } of rows) await o.store.remove(tenant, { kind: 'export', request: id });
}

/** The answers of every run, and the rows beside the newest of them. */
async function eraseRuns(o: WithKeeper, work: Work, record: Traced): Promise<{ files: number }> {
  const { tenant } = work;
  let files = 0;
  const all = await o.db.withTenant(tenant, (tx) =>
    tx
      .select({ id: runs.id, goalId: runs.goalId, results: runs.results, rows: runs.rows, records: runs.records })
      .from(runs),
  );
  for (const [goal, ids] of record.ids) {
    const its = all.filter((r) => r.goalId === goal);
    const answers = its.map(({ id }): Kept => ({ item: { kind: 'run', run: id }, rows: null }));
    const meant = [{ column: RECORD, exact: ids, tidy: [] }];
    const { files: written } = await rowsIn(o, work, answers, { key: RECORD, meant, erase: true });
    await o.keeper.withTenant(tenant, async (tx) => {
      for (const [i, run] of its.entries()) {
        const now = written[i]?.written;
        if (now) await tx.update(runs).set({ results: now }).where(eq(runs.id, run.id));
      }
    });
    files += written.filter((w) => w.erased > 0).length;
  }
  // Here the client can also be a row beside somebody else's record, in a question about something else
  for (const run of all.filter((r) => r.rows)) {
    const kept: NonNullable<typeof run.rows> = [];
    for (const beside of run.rows ?? []) {
      const own = record.ids.get(run.goalId) ?? [];
      const meant = [
        ...(own.length > 0 ? [{ column: RECORD, exact: own, tidy: [] }] : []),
        ...(record.tables.get(beside.table) ?? []).flatMap((m) => {
          const at = beside.columns.indexOf(m.column);
          return at < 0 ? [] : [{ ...m, column: `c${at}` }];
        }),
      ];
      const item: Item = { kind: 'run', run: run.id, table: beside.table };
      const {
        files: [file],
      } = await rowsIn(o, work, [{ item, rows: beside.rows }], { key: RECORD, meant, erase: true });
      kept.push(file?.fingerprint ? { ...beside, rows: file.rows, size: file.written?.size ?? beside.size } : beside);
    }
    await o.keeper.withTenant(tenant, (tx) => tx.update(runs).set({ rows: kept }).where(eq(runs.id, run.id)));
  }
  return { files };
}
