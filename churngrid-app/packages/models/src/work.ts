import { setTimeout as pause } from 'node:timers/promises';
import { contactsOf } from '@churngrid/actions';
import { Checked, DatasetResult, Fingerprint, idOf, isTested, Method, TrainResult } from '@churngrid/contract';
import { and, desc, eq, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { tell } from '@churngrid/notifications';
import { CannotDo, enqueue, type Handler, NotYet, type Work } from '@churngrid/queue';
import { type Copied, gathered, prepared, allWork as recipeWork, type WithEngine } from '@churngrid/recipes';
import { fitBands, version } from '@churngrid/settings';
import { askService, type Parts, type Workspace } from '@churngrid/sources';
import { emit } from '@churngrid/webhooks';
import { z } from 'zod';
import { hold, lastNumber, type State, stateOf } from './state.ts';

const { dataChecks, datasets, jobs, modelVersions } = schema;
const HOUR = 3600;
/** How often to ask again for a place at the engine before another job gets the worker's. Two seconds apart. */
const PATIENCE = 15;
const CHECK = 'check';
const TRAIN = 'train';
export const OPEN = ['waiting', 'running'] as const;
export const isOpen = (status: string) => OPEN.some((s) => s === status);

/** What was asked about. The answer can be another one tomorrow, because facts are as of today. */
const whatNow = ({ what, day }: State) => `${what.toString('hex')} ${day}`;
const CheckRefs = z.object({ goal: idOf('goal'), what: z.string() });

/** The newest job about this question. */
export async function lastJob(tx: Tx, kind: typeof CHECK | typeof TRAIN, goal: string) {
  const [last] = await tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.kind, kind), sql`${jobs.refs} ->> 'goal' = ${goal}`))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  return last;
}

/** What was said last about whether the data is good enough, also when something has changed since. */
export async function lastCheck(tx: Tx, state: State) {
  const [row] = await tx.select().from(dataChecks).where(eq(dataChecks.goalId, state.goal.id));
  const last = await lastJob(tx, CHECK, state.goal.id);
  const fresh = row !== undefined && row.day === state.day && state.what.equals(row.what);
  const asked = last !== undefined && CheckRefs.parse(last.refs).what === whatNow(state);
  return {
    checks: row ? Checked.parse(row.result).checks : null,
    fresh,
    working: !fresh && asked && isOpen(last.status),
    problem: !fresh && asked && last.status === 'failed' ? (last.problem ?? 'It stopped half way.') : null,
  };
}
export async function askCheck(tx: Tx, tenant: Workspace, state: State): Promise<void> {
  await enqueue(tx, tenant, { kind: CHECK, refs: { goal: state.goal.id, what: whatNow(state) } });
}

const check = (o: WithEngine): Handler => ({
  async run(work) {
    const { tenant } = work;
    const refs = CheckRefs.parse(work.refs);
    const state = await o.db.withTenant(tenant, (tx) => stateOf(tx, refs.goal));
    const { map, recipe, what, day } = state;
    // Something has changed since, and whoever looks at the page asks again
    if (!map || !recipe || state.behind || whatNow(state) !== refs.what) return {};
    const data = await prepared(o, tenant, form(refs.goal, map, recipe));
    const result = Checked.parse(await ask(o, work, 'prepare', { do: 'check', data }, () => {}));
    return {
      save: async (tx) => {
        const now = { what, day, result };
        await tx
          .insert(dataChecks)
          .values({ orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: refs.goal, ...now })
          .onConflictDoUpdate({ target: [dataChecks.orgId, dataChecks.workspaceId, dataChecks.goalId], set: now });
      },
    };
  },
});

/** Everything is decided before it starts, so that a second try makes the same thing and a cancelled one can be cleared. */
export const TrainRefs = z.object({
  goal: idOf('goal'),
  question: z.int(),
  map: z.int(),
  recipe: z.int(),
  methods: z.array(Method).min(1).max(3),
  seed: z.int(),
  /** Only until it ends. Afterwards the version has it, or nobody has. */
  note: z.string().default(''),
  /** ChurnGrid trains it by itself, for a person to look at (FR-98). */
  suggested: z.boolean().default(false),
  dataset: idOf('dataset'),
  version: idOf('modelVersion'),
});
export type TrainRefs = z.infer<typeof TrainRefs>;
export const startTraining = (tx: Tx, tenant: Workspace, refs: TrainRefs): Promise<string> =>
  enqueue(tx, tenant, { kind: TRAIN, refs });

/** Whatever a training has written so far. */
export async function clear(o: Pick<Parts, 'store'>, tenant: Workspace, refs: TrainRefs): Promise<void> {
  await o.store.remove(tenant, { kind: 'dataset', dataset: refs.dataset });
  for (const file of ['manifest', 'model'] as const)
    await o.store.remove(tenant, { kind: 'model', version: refs.version, file });
}
/** Somebody may have named a client in the note, and a job is kept for longer than what it worked on. */
export const forgetNote = (tx: Tx, refs: TrainRefs) =>
  tx
    .update(jobs)
    .set({ refs: sql`${jobs.refs} - 'note'` })
    .where(and(eq(jobs.kind, TRAIN), sql`${jobs.refs} ->> 'version' = ${refs.version}`));

const train = (o: WithEngine): Handler => ({
  async run(work) {
    const { tenant } = work;
    const refs = TrainRefs.parse(work.refs);
    const { question, map, recipe, contacts } = await o.db.withTenant(tenant, async (tx) => ({
      question: await version(tx, refs.goal, 'question', refs.question),
      map: await version(tx, refs.goal, 'map', refs.map),
      recipe: await version(tx, refs.goal, 'recipe', refs.recipe),
      contacts: (await contactsOf(tx, refs.goal)).map(({ record_id, at }) => ({ record_id, at })),
    }));
    if (!question || !map || !recipe) throw new Error('A version of the settings is gone');
    // A try before this one may have left files, and nothing is ever written over
    await clear(o, tenant, refs);
    work.progress(0, 'Making the rows to learn from');
    const { data, copies } = await gathered(o, tenant, form(refs.goal, map, recipe));
    if (data.horizon !== question.body.horizon)
      throw new CannotDo('The question was changed after the training began. Train again.');
    const into = await o.store.passToWrite(tenant, { kind: 'dataset', dataset: refs.dataset }, HOUR);
    const { dataset } = DatasetResult.parse(
      await ask(o, work, 'prepare', { do: 'dataset', data, into, contacts }, (percent) => work.progress(percent * 0.3)),
    );
    if (!dataset)
      throw new CannotDo('The data has changed, and it is not good enough any more. Look at the checks again.');
    const model = { kind: 'model', version: refs.version } as const;
    const learn = async () =>
      ask(
        o,
        work,
        'train',
        {
          do: 'train',
          dataset: {
            file: await o.store.pass(tenant, { kind: 'dataset', dataset: refs.dataset }, HOUR),
            fingerprint: dataset.fingerprint,
          },
          methods: refs.methods,
          seed: refs.seed,
          manifest: await o.store.passToWrite(tenant, { ...model, file: 'manifest' }, HOUR),
          model: await o.store.passToWrite(tenant, { ...model, file: 'model' }, HOUR),
        },
        (percent, doing) => work.progress(30 + percent * 0.7, doing),
      );
    // The rows that are made should not go to waste
    const result = TrainResult.parse(await patiently(work.signal, learn));
    return {
      save: async (tx) => {
        await hold(tx, refs.goal);
        // Cancelled in the last moment, before the worker saw it. From here on whoever cancels finds that it has ended
        const [own] = await tx.select().from(jobs).where(eq(jobs.id, work.id)).for('update');
        await forgetNote(tx, refs);
        if (own?.cancelAsked) return clear(o, tenant, refs);
        const number = (await lastNumber(tx, refs.goal)) + 1;
        const ours = { orgId: tenant.orgId, workspaceId: tenant.workspaceId, goalId: refs.goal };
        await tx.insert(datasets).values({
          id: refs.dataset,
          ...ours,
          questionNumber: refs.question,
          mapNumber: refs.map,
          recipeNumber: refs.recipe,
          copies,
          result: dataset,
        });
        await tx.insert(modelVersions).values({
          id: refs.version,
          ...ours,
          datasetId: refs.dataset,
          number,
          note: refs.note,
          result,
          person: tenant.actor.id,
        });
        const best = result.methods[0];
        if (number === 1 && best && best.rows > 0) await fitBands(tx, tenant, refs.goal, best.yes / best.rows);
        // Nobody asked for a suggestion, so everybody hears of it who can look at it
        await tell(tx, tenant, { kind: 'model.ready', ref: refs.version, goal: refs.goal, to: askedBy(tenant, refs) });
        await append(tx, tenant, {
          type: 'model.trained',
          text: `Version ${number} trained${refs.suggested ? ', as ChurnGrid suggests' : ''}`,
          goal: refs.goal,
          ref: `Version ${number}`,
          detail: {
            fingerprint: Fingerprint.parse(result.fingerprint),
            dataset: dataset.fingerprint,
            map: refs.map,
            recipe: refs.recipe,
          },
        });
        if (refs.suggested)
          await emit(tx, tenant, {
            type: 'model.suggested',
            goal: refs.goal,
            data: { model_version: number, model_tested: isTested(result) },
          });
      },
    };
  },
  async stopped(tx, tenant, how, _problem, given) {
    const refs = TrainRefs.parse(given);
    await clear(o, tenant as Workspace, refs);
    await forgetNote(tx, refs);
    // Whoever cancelled it is in the trail already
    if (how !== 'failed') return;
    await tell(tx, tenant, {
      kind: 'model.failed',
      ref: refs.version,
      goal: refs.goal,
      to: askedBy(tenant as Workspace, refs),
    });
    await append(tx, tenant, {
      type: 'model.failed',
      text: 'Training did not finish. Nothing was saved',
      goal: refs.goal,
    });
  },
});

const askedBy = (tenant: Workspace, refs: TrainRefs) => (refs.suggested ? undefined : tenant.actor.id);

type Saved<K extends 'map' | 'recipe'> = NonNullable<Awaited<ReturnType<typeof version<K>>>>;
const form = (goal: string, map: Saved<'map'>, recipe: Saved<'recipe'>) => ({
  goal,
  map: map.body.map,
  mapNumber: map.number,
  recipe: recipe.body,
});
const ask = (
  o: WithEngine,
  work: Work,
  kind: 'prepare' | 'train',
  input: object,
  progress: (percent: number, doing?: string) => void,
) => askService(o.engine, o.tokens, work, { for: 'engine', kind }, input, progress);

/** Somebody else may have taken the place in the engine between two parts of a job. */
export async function patiently<T>(signal: AbortSignal, work: () => Promise<T>, left = PATIENCE): Promise<T> {
  return work().catch(async (error) => {
    if (!(error instanceof NotYet) || left === 0) throw error;
    await pause(2000, undefined, { signal });
    return patiently(signal, work, left - 1);
  });
}

/** Everything the worker can do. */
export const allWork = (o: WithEngine, next?: Copied): Record<string, Handler> => ({
  ...recipeWork(o, next),
  [CHECK]: check(o),
  [TRAIN]: train(o),
});
