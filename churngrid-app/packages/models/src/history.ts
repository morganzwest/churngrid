import { Dataset, Fault, type SettingKind, TrainResult } from '@churngrid/contract';
import { and, type Db, desc, eq, inArray, schema, sql, type Tx } from '@churngrid/db';
import { goal, type Head, heads, version } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';

const { datasets, jobs, modelVersions, runs, snapshots, sources, sourceTables } = schema;

const SETTINGS = ['question', 'bands', 'policy', 'map', 'recipe'] as const;

/** One saved version of anything that has versions (FR-100). */
export interface Saved extends Head {
  kind: (typeof SETTINGS)[number] | 'model';
  /** The one that answers, or the one in use. */
  now: boolean;
}
/** One copy of one table, exactly as it was read. */
export interface CopyRead {
  number: number;
  at: Date;
  rows: number;
  fingerprint: string;
}
export interface TableRead {
  table: string;
  source: { id: string; name: string };
  /** The copies of a source that was removed are deleted 30 days later. What they were stays known (FR-48). */
  state: 'here' | 'removed' | 'deleted';
  copies: CopyRead[];
  /** Records that other systems had changed since the newest copy, and that a run read as well. */
  sent: number;
}
/** What made a version, from the copies on, and what a run of it read (FR-101). */
export interface Lineage {
  run: {
    id: string;
    at: Date;
    person: string;
    records: number;
    fingerprint: string;
    /** Null for a run from before this was written down. */
    copies: TableRead[] | null;
  } | null;
  version: Head;
  dataset: { fingerprint: string; at: Date; rows: number; records: number };
  recipe: Head;
  map: Head;
  question: Head;
  copies: TableRead[];
}

/** Everything that was ever saved about a question, and the way back from a score to the rows behind it. */
export class History {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  /** Every version of every setting and of the model, newest first. */
  async all(tenant: Workspace, goalId: string): Promise<{ saved: Saved[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, goalId);
      const saved: Saved[] = (await modelsOf(tx, id)).map((m) => ({ ...m, kind: 'model' }));
      for (const kind of SETTINGS)
        saved.push(...(await heads(tx, id, kind)).map((head, i) => ({ ...head, kind, now: i === 0 })));
      return { saved: saved.sort((a, b) => b.at.getTime() - a.at.getTime()) };
    });
  }

  /**
   * Behind one run, or one version. Behind today's scores when neither is named, and null when there are none. Then
   * `working` says that newer ones are on their way.
   */
  async lineage(
    tenant: Workspace,
    form: { goal: string; run?: string | undefined; number?: number | undefined },
  ): Promise<{ lineage: Lineage | null; working: boolean }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const wanted = form.number === undefined;
      const working = wanted && form.run === undefined && (await scoring(tx, id));
      const [run] = wanted
        ? await tx
            .select()
            .from(runs)
            .where(and(eq(runs.goalId, id), form.run === undefined ? undefined : eq(runs.id, form.run)))
            .orderBy(desc(runs.at))
            .limit(1)
        : [];
      if (wanted && !run) {
        if (form.run === undefined) return { lineage: null, working };
        throw new Fault('not-found', 'There is no such scoring run here.');
      }
      const [made] = await tx
        .select({ version: modelVersions, dataset: datasets })
        .from(modelVersions)
        .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
        .where(
          and(
            eq(modelVersions.goalId, id),
            run ? eq(modelVersions.id, run.versionId) : eq(modelVersions.number, form.number ?? 0),
          ),
        );
      if (!made) throw new Fault('not-found', 'There is no such version here.');
      const { dataset } = made;
      const { fingerprint, rows, records } = Dataset.parse(dataset.result);
      const setting = async (kind: SettingKind, number: number): Promise<Head> => {
        const found = await version(tx, id, kind, number);
        if (!found) throw new Error('A version of the settings is gone');
        const { body: _, mapNumber: __, ...head } = found;
        return head;
      };
      return {
        working,
        lineage: {
          run: run
            ? {
                id: run.id,
                at: run.at,
                person: run.person,
                records: run.records,
                fingerprint: run.results.fingerprint,
                copies: run.copies && (await tablesRead(tx, run.copies)),
              }
            : null,
          version: headOf(made.version, TrainResult.parse(made.version.result).fingerprint),
          dataset: { fingerprint, at: dataset.createdAt, rows, records },
          recipe: await setting('recipe', dataset.recipeNumber),
          map: await setting('map', dataset.mapNumber),
          question: await setting('question', dataset.questionNumber),
          copies: await tablesRead(tx, dataset.copies),
        },
      };
    });
  }
}

async function scoring(tx: Tx, goalId: string): Promise<boolean> {
  const open = inArray(jobs.status, ['waiting', 'running']);
  const its = and(eq(jobs.kind, 'score'), sql`${jobs.refs} ->> 'goal' = ${goalId}`, open);
  return (await tx.select({ id: jobs.id }).from(jobs).where(its).limit(1)).length > 0;
}

type ModelRow = Pick<typeof modelVersions.$inferSelect, 'number' | 'note' | 'person' | 'createdAt'>;
const headOf = ({ number, note, person, createdAt }: ModelRow, fingerprint: string): Head => ({
  number,
  note,
  person,
  at: createdAt,
  fingerprint,
});
/** Without the whole result, which can be large. */
async function modelsOf(tx: Tx, goalId: string): Promise<(Head & { now: boolean })[]> {
  const { number, note, person, createdAt, stage, result } = modelVersions;
  const rows = await tx
    .select({ number, note, person, createdAt, stage, fingerprint: sql<string>`${result} ->> 'fingerprint'` })
    .from(modelVersions)
    .where(eq(modelVersions.goalId, goalId));
  return rows.map((row) => ({ ...headOf(row, row.fingerprint), now: row.stage === 'live' }));
}

/** The copies by the numbers that people see, with what was in this table on each. */
async function tablesRead(
  tx: Tx,
  read: { table: string; copies: { at: string }[]; sent?: number }[],
): Promise<TableRead[]> {
  if (read.length === 0) return [];
  const names = await tx
    .select({
      id: sourceTables.id,
      label: sourceTables.label,
      source: { id: sources.id, name: sources.name },
      removed: sources.removedAt,
      cleared: sources.clearedAt,
    })
    .from(sourceTables)
    .innerJoin(sources, eq(sources.id, sourceTables.sourceId))
    .where(
      inArray(
        sourceTables.id,
        read.map((r) => r.table),
      ),
    );
  const ids = [...new Set(read.flatMap((r) => r.copies.map((c) => c.at)))];
  const { id, number, takenAt, tables } = snapshots;
  const taken = await tx.select({ id, number, takenAt, tables }).from(snapshots).where(inArray(id, ids));
  return read.map(({ table, copies, sent = 0 }) => {
    const named = names.find((n) => n.id === table);
    if (!named) throw new Error('A table without a source');
    return {
      table: named.label,
      source: named.source,
      sent,
      state: named.cleared ? 'deleted' : named.removed ? 'removed' : 'here',
      copies: [...new Set(copies.map((c) => c.at))].flatMap((at) => {
        const copy = taken.find((t) => t.id === at);
        const held = copy?.tables[table];
        return copy && held
          ? [{ number: copy.number, at: copy.takenAt, rows: held.rows, fingerprint: held.fingerprint }]
          : [];
      }),
    };
  });
}
