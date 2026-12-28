import { and, eq, inArray, isNull, ne, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { tell } from '@churngrid/notifications';
import { CannotDo, type Handler, type Work } from '@churngrid/queue';
import { afterRows, forgetBatch } from '@churngrid/scores';
import { block, forgetLooks, type Workspace } from '@churngrid/sources';
import type { Item } from '@churngrid/storage';
import { z } from 'zod';
import { exported } from './export.ts';
import { eraseDataset, eraseTable, type Kept, rowsIn, type WithKeeper } from './files.ts';
import { batchesWith, findRecord, foundFor, learnedFrom, RECORD, type Traced, versionsOf } from './find.ts';
import { sweep } from './old.ts';
import { eraseKept, eraseRest } from './rows.ts';

const { datasets, jobs, modelVersions, recordRequests, runs } = schema;
export const LOOK = 'find-record';
/** The queue runs nothing else of the workspace beside it. */
export const ERASE = 'erase';
/** How many days somebody has to replace a version that learned from an erased record (FR-154). */
export const DAYS = 30;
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
  versions: { goal: string; number: number }[];
}
export const called = (number: number | null) => `ERA-${String(number ?? 0).padStart(3, '0')}`;

async function requestOf(o: WithKeeper, work: Work): Promise<Request & { recordId: string }> {
  const { request } = Refs.parse(work.refs);
  const [row] = await o.db.withTenant(work.tenant, (tx) =>
    tx.select().from(recordRequests).where(eq(recordRequests.id, request)),
  );
  const { recordId } = row ?? {};
  if (!row || !recordId) throw new CannotDo('This request is no longer here.');
  return { ...row, recordId };
}

/** Looks for everything about one record, before anybody confirms anything, or for a copy of all of it (FR-152). */
export const look = (o: WithKeeper): Handler => ({
  async run(work) {
    const { tenant } = work;
    const asked = await requestOf(o, work);
    const wants = { goal: asked.goalId, record: asked.recordId };
    const record = await findRecord(o, work, wants, asked.kind === 'export' ? MOST_SHOWN : 0);
    const found = await foundFor(o, work, record);
    if (
      found.scores + found.single + found.actions + found.later + found.batches === 0 &&
      !found.tables.some((t) => t.all > 0)
    )
      throw new CannotDo(NOBODY);
    if (asked.kind === 'export')
      await o.store.write(tenant, { kind: 'export', request: asked.id }, await exported(o, tenant, record, found), {
        replace: true,
      });
    return {
      save: async (tx) => {
        const still = await tx
          .update(recordRequests)
          .set({ state: 'ready', found })
          .where(and(eq(recordRequests.id, asked.id), eq(recordRequests.state, 'looking')))
          .returning({ id: recordRequests.id });
        // Somebody closed it in the meantime
        if (!still[0]) await o.store.remove(tenant, { kind: 'export', request: asked.id });
      },
    };
  },
  async stopped(tx, _tenant, _how, problem, refs) {
    await ended(tx, refs, problem);
  },
});
/** Rows of one table in a copy of everything about a record. */
export const MOST_SHOWN = 10_000;
const NOBODY =
  'Nothing with this ID is in any copy, score or list here. IDs are compared exactly as the table writes them.';

async function ended(tx: Tx, refs: unknown, problem: string | null): Promise<Request | undefined> {
  const [row] = await tx
    .update(recordRequests)
    .set({ state: 'failed', problem: problem ?? 'It was stopped.', endedAt: sql`now()` })
    .where(eq(recordRequests.id, Refs.parse(refs).request))
    .returning();
  return row;
}

/**
 * Takes one record out of everything (FR-153). Any part can be done again after it has stopped half way. The tables come
 * last, and the main one last of all, because they say what everything else is searched for.
 */
export const erase = (o: WithKeeper): Handler => ({
  async run(work) {
    const { tenant } = work;
    const asked = await requestOf(o, work);
    await alone(o, work);
    work.progress(2, 'Looking for every row');
    await sweep(o, tenant);
    await forgetLooks(o, tenant);
    const record = await findRecord(o, work, { goal: asked.goalId, record: asked.recordId });
    const learned = await work.stage('versions', () => markVersions(o, work, record));
    // Before anything goes, so that nothing that arrives in the meantime is kept
    const went = await work.stage(
      'records',
      async () => {
        await o.db.withTenant(tenant, (tx) => block(tx, o.vault, tenant, asked.id, record.gone));
        await forgetExports(o, tenant, asked.id, record);
        return { ...(await o.keeper.withTenant(tenant, (tx) => eraseKept(tx, record))) };
      },
      (tx) => eraseRest(tx, asked.id, record),
    );
    // Other questions can be about some of its rows, which are only known while the tables are whole
    work.progress(10, 'Erasing it from what versions learned from');
    await eraseDatasets(o, work, record);
    work.progress(20, 'Erasing it from the scoring runs');
    const { together } = await work.stage('batches', async () => {
      const its = await batchesWith(o, work, record);
      for (const id of its) await forgetBatch(o, tenant, id);
      return { together: its.length };
    });
    const { files } = await work.stage('runs', () => eraseRuns(o, work, record));
    const tables = [...record.tables];
    const done = { rows: 0, copies: 0, tables: 0 };
    for (const [i, [table, meant]] of tables.entries()) {
      work.progress(40 + (55 * i) / tables.length, 'Writing the copies again');
      const { rows, copies } = await work.stage(table, () => eraseTable(o, work, asked.id, table, meant));
      done.rows += rows;
      if (rows > 0) done.tables++;
      done.copies = Math.max(done.copies, copies);
    }
    const counts: Counts = {
      ...{ rows: done.rows, tables: done.tables, copies: done.copies, scores: went.scores + went.single },
      ...{ runs: files, datasets: learned.sets, batches: together, versions: learned.versions },
    };
    return {
      save: async (tx) => {
        await tx
          .update(recordRequests)
          .set({ state: 'done', recordId: null, found: null, problem: null, counts, endedAt: sql`now()` })
          .where(eq(recordRequests.id, asked.id));
        await afterRows(tx, tenant, [...record.tables.keys()]);
        for (const id of learned.ids) await tell(tx, tenant, { kind: 'model.replace', ref: id });
        await append(tx, tenant, {
          type: 'privacy.erased',
          text: `${called(asked.number)}: one record erased, ${counts.rows.toLocaleString('en-GB')} rows and ${counts.scores.toLocaleString('en-GB')} scores`,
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
    if (row)
      await append(tx, tenant, {
        type: 'privacy.erased',
        text: `${called(row.number)} did not finish. Start it again from Privacy`,
        goal: row.goalId,
      });
  },
});

/** Whoever held one of these has died, and may not save anything any more should they come back. */
const alone = (o: WithKeeper, { id, tenant }: Work) =>
  o.db.withTenant(tenant, (tx) =>
    tx
      .update(jobs)
      .set({ status: 'waiting', lease: null, leaseUntil: null })
      .where(and(eq(jobs.status, 'running'), ne(jobs.id, id))),
  );

async function eraseDatasets(o: WithKeeper, work: Work, record: Traced): Promise<void> {
  for (const [goal, ids] of record.ids)
    for (const { dataset, result } of await versionsOf(o, work.tenant, goal))
      await work.stage(dataset, async () => {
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

/** Marks every version that learned from it, while its dataset still says so (FR-154). Gives the live ones too. */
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
    ids: learned.filter((v) => v.stage === 'live').map((v) => v.id),
    sets: new Set(learned.map((v) => v.dataset)).size,
    versions: learned.map(({ goalId, number }) => ({ goal: goalId, number })),
  };
}

async function forgetExports(o: WithKeeper, tenant: Workspace, request: string, { ids }: Traced): Promise<void> {
  const every = [...new Set([...ids.values()].flat())];
  const rows = await o.db.withTenant(tenant, (tx) =>
    tx
      .select({ id: recordRequests.id })
      .from(recordRequests)
      .where(and(inArray(recordRequests.recordId, every), ne(recordRequests.id, request))),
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
