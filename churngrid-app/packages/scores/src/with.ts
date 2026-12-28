import { isDeepStrictEqual } from 'node:util';
import { ScoreManyResult, TrainResult } from '@churngrid/contract';
import { schema, type Tx } from '@churngrid/db';
import { CannotDo, type Work } from '@churngrid/queue';
import { gathered, type WithEngine } from '@churngrid/recipes';
import { version } from '@churngrid/settings';
import { askService, type Workspace } from '@churngrid/sources';

const { datasets, modelVersions } = schema;
const HOUR = 3600;

/** The settings that a version learned with. They never change. */
export async function settingsOf(tx: Tx, goalId: string, d: typeof datasets.$inferSelect) {
  const question = await version(tx, goalId, 'question', d.questionNumber);
  const map = await version(tx, goalId, 'map', d.mapNumber);
  const recipe = await version(tx, goalId, 'recipe', d.recipeNumber);
  if (!question || !map || !recipe) throw new Error('A version of the settings is gone');
  return { horizon: question.body.horizon, map, recipe: recipe.body };
}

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

/** The newest of what a version reads. `gone` is what to say when its data map no longer finds what it needs. */
export async function newestFor(
  o: WithEngine,
  tenant: Workspace,
  { goal, dataset, gone }: { goal: string; dataset: typeof datasets.$inferSelect; gone: string },
) {
  const { map, recipe, horizon } = await o.db.withTenant(tenant, (tx) => settingsOf(tx, goal, dataset));
  const { data, copies: read } = await gathered(o, tenant, {
    goal,
    map: map.body.map,
    mapNumber: map.number,
    recipe,
    later: true,
  }).catch((error) => {
    throw error instanceof CannotDo ? new CannotDo(gone) : error;
  });
  // The question may have been changed since, and this version still answers the one it learned
  return { data: { ...data, horizon }, map, read };
}
type Newest = Awaited<ReturnType<typeof newestFor>>;

/** Whether two read the same of the tables that they share: no sync ended and no change came in between them. */
export function sameMoment(a: Newest, b: Newest): boolean {
  const main = ({ data }: Newest) => data.tables.find((t) => t.table === data.map.main)?.later;
  return (
    a.data.today === b.data.today &&
    a.read.every(({ table, copies }) => {
      const other = b.read.find((t) => t.table === table);
      return !other || isDeepStrictEqual(copies.at(-1), other.copies.at(-1));
    }) &&
    // What was sent is found by the ID, so with another ID it is not the same
    (a.data.map.main !== b.data.map.main || a.data.map.id !== b.data.map.id || isDeepStrictEqual(main(a), main(b)))
  );
}

/**
 * Every active record with one version, into the files of a run. `rows` keeps what the version read of each record beside
 * the scores.
 */
export async function scoreWith(
  o: WithEngine,
  work: Work,
  form: { run: string; version: typeof modelVersions.$inferSelect; data: Newest['data']; rows: boolean },
  progress: (percent: number, doing?: string) => void,
) {
  const { tenant } = work;
  const { run, data, rows } = form;
  return ScoreManyResult.parse(
    await askService(
      o.engine,
      o.tokens,
      work,
      { for: 'engine', kind: 'score' },
      {
        do: 'score',
        bundle: await bundleOf(o, tenant, form.version),
        prepared: data,
        results: await o.store.passToWrite(tenant, { kind: 'run', run }, HOUR),
        rows: await Promise.all(
          (rows ? data.tables : []).map(async ({ table }) => ({
            table,
            file: await o.store.passToWrite(tenant, { kind: 'run', run, table }, HOUR),
          })),
        ),
      },
      progress,
    ),
  );
}
