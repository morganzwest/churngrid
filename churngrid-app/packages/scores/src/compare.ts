import { Fault, idOf, newId } from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, schema, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { patiently } from '@churngrid/models';
import { cancel, enqueue, type Handler, NotYet } from '@churngrid/queue';
import type { WithEngine } from '@churngrid/recipes';
import { goal, live } from '@churngrid/settings';
import { Copies, type Workspace } from '@churngrid/sources';
import { z } from 'zod';
import { newestFor, sameMoment, scoreWith } from './with.ts';
import { type Band, bandOf } from './words.ts';
import { notStopped } from './work.ts';

const { datasets, jobs, modelVersions, runs, scores } = schema;
export const COMPARE = 'compare';
/** Those that moved the furthest. */
const SHOWN = 10;
const RANK: Record<Band, number> = { low: 0, medium: 1, high: 2 };

const Refs = z.object({
  goal: idOf('goal'),
  first: z.int(),
  second: z.int(),
  /** Where the scores of each lie until they are compared. They are nobody's scores, and are not kept. */
  runs: z.tuple([idOf('run'), idOf('run')]),
});
const Result = z.object({
  /** Those that both versions score. */
  records: z.int(),
  /** Those that only one of them scores, because their data maps differ. */
  onlyFirst: z.int(),
  onlySecond: z.int(),
  up: z.int(),
  down: z.int(),
  /** By their ID only. It stays until the next comparison in the workspace. */
  moved: z.array(z.object({ id: z.string(), first: z.number(), second: z.number() })),
});
export interface Compared {
  working: boolean;
  /** Cancelled, and not yet over. */
  stopping: boolean;
  cancelled: boolean;
  /** Two others are being compared, and it is one at a time. */
  others: boolean;
  progress: number;
  problem: string | null;
  /** Null until somebody has asked. */
  result:
    | (Omit<z.infer<typeof Result>, 'moved'> & {
        at: Date;
        moved: { id: string; name: string; first: number; second: number }[];
      })
    | null;
}
const OPEN = inArray(jobs.status, ['waiting', 'running']);
type Pair = { goal: string; first: number; second: number };

/** What would change for today's records with another version (FR-99). */
export class Comparing {
  readonly #db: Db;
  readonly #store: WithEngine['store'];
  constructor({ db, store }: Pick<WithEngine, 'db' | 'store'>) {
    this.#db = db;
    this.#store = store;
  }

  async page(tenant: Workspace, form: Pair): Promise<Compared> {
    return this.#db.withTenant(tenant, async (tx) => {
      await goal(tx, form.goal);
      const [last] = await tx
        .select()
        .from(jobs)
        .where(eq(jobs.kind, COMPARE))
        .orderBy(desc(jobs.createdAt), desc(jobs.id))
        .limit(1);
      const working = last?.status === 'waiting' || last?.status === 'running';
      const none = { working: false, stopping: false, cancelled: false, others: false, progress: 0, problem: null };
      if (!last || !isOf(last, form)) return { ...none, others: working, result: null };
      const found = last.status === 'done' && last.finishedAt ? Result.parse(last.result) : null;
      return {
        ...none,
        working,
        stopping: working && last.cancelAsked,
        cancelled: last.status === 'cancelled',
        progress: last.progress,
        problem: last.problem,
        result: found &&
          last.finishedAt && { ...found, at: last.finishedAt, moved: await named(tx, form.goal, found.moved) },
      };
    });
  }

  /** Scores everyone with both, puts the two side by side and keeps neither. One at a time, because that is heavy. */
  async start(tenant: Workspace, form: Pair): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      if (form.first === form.second) throw new Fault('not-allowed', 'Choose two different versions.');
      for (const number of [form.first, form.second]) await versionOf(tx, id, number);
      // The trail holds everybody else in this workspace back until this is there to be seen
      await append(tx, tenant, {
        type: 'model.compared',
        text: `Comparison of versions ${form.first} and ${form.second} started`,
        goal: id,
        detail: { first: form.first, second: form.second },
      });
      const [open] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.kind, COMPARE), OPEN));
      if (open)
        throw new Fault('not-allowed', 'Two versions are being compared already. Wait until that has finished.');
      await tx.delete(jobs).where(eq(jobs.kind, COMPARE));
      await enqueue(tx, tenant, { kind: COMPARE, refs: { ...form, goal: id, runs: [newId('run'), newId('run')] } });
    });
  }
  /** Leaves nothing behind. */
  async stop(tenant: Workspace, form: Pair): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      // The trail before the job, in the same order as whoever starts one
      await append(tx, tenant, {
        type: 'model.compared',
        text: `Comparison of versions ${form.first} and ${form.second} cancelled`,
        goal: id,
        detail: { first: form.first, second: form.second },
      });
      const open = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.kind, COMPARE), OPEN))
        .for('update');
      const its = open.find((job) => isOf(job, form));
      if (!its || !(await cancel(tx, its.id))) throw new Fault('not-allowed', 'Nothing is being compared now.');
      // Nobody is at work on one that waits, so nobody else would clear what an earlier try has left
      if (its.status === 'waiting') await clear(this.#store, tenant, its.refs);
    });
  }
}

const isOf = ({ refs }: { refs: unknown }, { goal, first, second }: Pair) => {
  const of = Refs.parse(refs);
  return of.goal === goal && of.first === first && of.second === second;
};
const clear = (store: WithEngine['store'], tenant: Workspace, refs: unknown) =>
  Promise.all(Refs.parse(refs).runs.map((run) => store.removeRun(tenant, run)));

async function versionOf(tx: Tx, goalId: string, number: number) {
  const [found] = await tx
    .select({ version: modelVersions, dataset: datasets })
    .from(modelVersions)
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.number, number)));
  if (!found) throw new Fault('not-found', 'There is no such version here.');
  return found;
}
/** By the name of the newest scores, or the ID of somebody who is not in them. */
async function named<T extends { id: string }>(tx: Tx, goalId: string, moved: T[]): Promise<(T & { name: string })[]> {
  const [newest] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(eq(runs.goalId, goalId))
    .orderBy(desc(runs.at), desc(runs.id))
    .limit(1);
  const ids = moved.map((m) => m.id);
  const known =
    newest && ids.length > 0
      ? await tx
          .select({ id: scores.recordId, name: scores.name })
          .from(scores)
          .where(and(eq(scores.goalId, goalId), eq(scores.runId, newest.id), inArray(scores.recordId, ids)))
      : [];
  return moved.map((m) => ({ ...m, name: known.find((k) => k.id === m.id)?.name ?? m.id }));
}

export const comparing = (o: WithEngine): Record<string, Handler> => {
  const copies = new Copies(o.store);
  return {
    [COMPARE]: {
      async run(work) {
        const { tenant } = work;
        const refs = Refs.parse(work.refs);
        const tidy = () => clear(o.store, tenant, work.refs);
        // A try before this one may have left files, and nothing is ever written over
        await tidy();
        try {
          work.progress(0, 'Reading the newest copies');
          const both = [];
          for (const number of [refs.first, refs.second]) {
            const { version, dataset } = await o.db.withTenant(tenant, (tx) => versionOf(tx, refs.goal, number));
            const gone = `A table or column that version ${number} needs is not there any more.`;
            both.push({ version, ...(await newestFor(o, tenant, { goal: refs.goal, dataset, gone })) });
          }
          const [one, two] = both as [(typeof both)[0], (typeof both)[0]];
          // Before either is scored, so that a workspace where something always changes still gets an answer
          if (!sameMoment(one, two)) throw new NotYet();
          const chances: Map<string, number>[] = [];
          for (const [i, { version, data }] of [one, two].entries()) {
            const run = refs.runs[i] as string;
            const score = () =>
              scoreWith(o, work, { version, data, run, rows: false }, (percent, doing) =>
                work.progress(50 * i + percent / 2, doing),
              );
            // What the first one said should not go to waste
            await (i === 0 ? score() : patiently(work.signal, score));
            // A number for each of at most some hundred thousand records
            const all = new Map<string, number>();
            for await (const rows of copies.allOfRun(tenant, run, ['record_id', 'probability']))
              for (const row of rows) all.set(String(row.record_id), Number(row.probability));
            chances.push(all);
          }
          const bands = await o.db.withTenant(tenant, (tx) => live(tx, refs.goal, 'bands'));
          if (!bands) throw new Error('A question without bands');
          const [first, second] = chances as [Map<string, number>, Map<string, number>];
          const result = moves(first, second, (chance) => RANK[bandOf(chance, bands.body)]);
          await tidy();
          return { result, save: (tx) => notStopped(tx, work.id) };
        } catch (error) {
          // Whoever took the work over has files here of their own
          if (work.signal.aborted) throw error;
          await tidy();
          throw error;
        }
      },
      stopped: async (_tx, tenant, _how, _problem, refs) => void (await clear(o.store, tenant, refs)),
    },
  };
};

/** Who would be in another band, and who of them moves the furthest. */
export function moves(first: Map<string, number>, second: Map<string, number>, band: (chance: number) => number) {
  const moved = [];
  const total = { records: 0, onlyFirst: first.size, onlySecond: 0, up: 0, down: 0 };
  for (const [id, now] of second) {
    const before = first.get(id);
    if (before === undefined) {
      total.onlySecond += 1;
      continue;
    }
    total.records += 1;
    total.onlyFirst -= 1;
    const by = band(now) - band(before);
    if (by === 0) continue;
    total[by > 0 ? 'up' : 'down'] += 1;
    moved.push({ id, first: before, second: now });
  }
  moved.sort((a, b) => Math.abs(b.second - b.first) - Math.abs(a.second - a.first) || (a.id < b.id ? -1 : 1));
  return { ...total, moved: moved.slice(0, SHOWN) };
}
