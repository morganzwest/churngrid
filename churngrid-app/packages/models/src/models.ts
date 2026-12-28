import {
  Dataset,
  type Fact,
  Fault,
  type LeaveOut,
  type Method,
  newId,
  type Quality,
  RESTS,
  type Tested,
  TrainResult,
} from '@churngrid/contract';
import { and, type Db, desc, eq, gt, schema, sql, type Tx } from '@churngrid/db';
import type { Lookups } from '@churngrid/enrich';
import { append } from '@churngrid/ledger';
import { linksIn, tableNames } from '@churngrid/maps';
import { cancel } from '@churngrid/queue';
import { queueUpdate, titleOf, updating } from '@churngrid/recipes';
import {
  type Goal,
  goal,
  goals,
  holdDraft,
  keepDraft,
  live,
  readDraft,
  type Saved,
  save,
  version,
} from '@churngrid/settings';
import type { Parts, Workspace } from '@churngrid/sources';
import { type Change, changesOf, secondApproval } from './live.ts';
import { asking, hold, lastNumber, type State, stateOf } from './state.ts';
import { type CheckLine, inWords, METHODS } from './words.ts';
import { askCheck, clear, forgetNote, isOpen, lastCheck, lastJob, startTraining, TrainRefs } from './work.ts';

const { datasets, jobs, ledgerEntries, modelVersions } = schema;
/** Every version keeps its rows and its model, and training takes a place that others wait for. */
const TRAININGS_A_DAY = 50;
type Stage = (typeof modelVersions.$inferSelect)['stage'];

export interface VersionRow {
  number: number;
  stage: Stage;
  note: string;
  person: string;
  at: Date;
  method: Method;
  quality: Quality;
  low_confidence: boolean;
  tenth: Tested['tenth'];
}
/** One training, at work or ended. */
export interface Training {
  id: string;
  goal: string;
  person: string;
  status: 'working' | 'stopping' | 'done' | 'cancelled' | 'failed';
  progress: number;
  doing: string | null;
  problem: string | null;
  /** The number of the version it made. */
  version: number | null;
}
export interface TrainPage {
  goal: Goal;
  /** The numbers of the versions in use. Null when there is none yet. */
  map: number | null;
  recipe: number | null;
  /** The steps are being fitted to a new data map, or could not be. */
  fitting: { working: boolean; problem: string | null } | null;
  /** Somebody has changes of the data map or the recipe that are not saved. */
  drafts: boolean;
  checks: CheckLine[] | null;
  /** The checks are about the data and the settings of today. */
  fresh: boolean;
  checking: boolean;
  problem: string | null;
  /** Whether what the recipe wants from Companies House is there. Null when it does not ask. */
  companies: Lookups | null;
  /** The same for Jev. */
  jev: Lookups | null;
  training: Training | null;
  /** Something on this page is still going on. */
  working: boolean;
  versions: VersionRow[];
}
export interface VersionPage extends VersionRow {
  goal: Goal;
  /** In days, as the version learned it. */
  horizon: number;
  result: Omit<TrainResult, 'facts'>;
  dataset: Omit<Dataset, 'facts'>;
  facts: { label: string; from: string; kind: Fact['kind']; since: string | null }[];
  settings: { question: number; map: number; recipe: number; steps: number };
  copies: { table: string; copies: number; first: string; last: string }[];
  /** The question, the data map or the recipe is another by now. */
  behind: boolean;
  /** Where high risk begins, in today's bands. */
  high: number;
  /** The version that is live now, for whoever is about to replace it. */
  live: (Pick<VersionRow, 'number' | 'tenth'> & { split: TrainResult['split'] }) | null;
  /** Every time that somebody put it live or asked for it, newest first. */
  changes: Change[];
  /** A second person has to approve a version. */
  approval: boolean;
}

type Ready = State & { map: NonNullable<State['map']>; recipe: NonNullable<State['recipe']> };
async function begin(
  tx: Tx,
  tenant: Workspace,
  { goal: { id }, question, map, recipe }: Ready,
  form: Pick<TrainRefs, 'methods' | 'note' | 'suggested'>,
): Promise<void> {
  await startTraining(tx, tenant, {
    goal: id,
    question,
    map: map.number,
    recipe: recipe.number,
    ...form,
    // The same settings can still turn out a little differently, so each version starts from a number of its own
    seed: 7 + (await lastNumber(tx, id)),
    dataset: newId('dataset'),
    version: newId('modelVersion'),
  });
  await append(tx, tenant, {
    type: 'model.started',
    text: `Training${form.suggested ? ' of a suggested version' : ''} started with ${inList(form.methods.map((m) => METHODS[m].toLowerCase()))}`,
    goal: id,
    detail: { map: map.number, recipe: recipe.number },
  });
}

const DAY = 86_400_000;
const AFTER_FAILURE = 7;
/**
 * Trains a version that the retraining rules suggest, for a person to look at. It never goes live by itself (FR-98). The
 * engine checks the data before it makes any rows. False when now is not the time.
 */
export async function suggest(
  tx: Tx,
  tenant: Workspace,
  form: { goal: string; methods: Method[]; note: string },
): Promise<boolean> {
  await hold(tx, form.goal);
  const state = await stateOf(tx, form.goal);
  const { map, recipe } = state;
  if (!map || !recipe || state.behind || asking(state)) return false;
  const within = (at: Date, days: number) => Date.now() - at.getTime() < days * DAY;
  const last = await lastJob(tx, 'train', form.goal);
  if (last && isOpen(last.status)) return false;
  if (last?.status === 'failed' && within(last.createdAt, AFTER_FAILURE)) return false;
  // Whoever stopped it does not want it again tomorrow
  const [stopped] = await tx
    .select({ at: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.kind, 'train'), sql`${jobs.refs} ->> 'goal' = ${form.goal}`, eq(jobs.cancelAsked, true)))
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  if (stopped && within(stopped.at, RESTS)) return false;
  const [newest] = await rowsOf(tx, form.goal, 1);
  if (newest && within(newest.at, RESTS)) return false;
  await begin(tx, tenant, { ...state, map, recipe }, { methods: form.methods, note: form.note, suggested: true });
  return true;
}

/** Everything the console asks about training and versions (FR-64 to FR-76, FR-103 to FR-107). */
export class Models {
  readonly #o: { db: Db } & Pick<Parts, 'store'>;
  constructor(o: { db: Db } & Pick<Parts, 'store'>) {
    this.#o = o;
  }

  async page(tenant: Workspace, goalId?: string): Promise<TrainPage> {
    return this.#look(tenant, async (tx) => {
      const state = await stateOf(tx, goalId);
      const { id, question } = state.goal;
      const { checks, ...check } = await lastCheck(tx, state);
      const last = await lastJob(tx, 'train', id);
      const fitting = state.behind ? await updating(tx, id) : null;
      return {
        goal: state.goal,
        map: state.map?.number ?? null,
        recipe: state.recipe?.number ?? null,
        fitting,
        drafts: Boolean((await readDraft(tx, id, 'map')) ?? (await readDraft(tx, id, 'recipe'))),
        checks: checks?.map((c) => inWords(c, question)) ?? null,
        fresh: check.fresh,
        checking: check.working,
        problem: check.problem,
        companies: state.companies,
        jev: state.jev,
        training: last ? await trainingOf(tx, last) : null,
        working: Boolean(fitting?.working) || check.working || (last !== undefined && isOpen(last.status)),
        versions: await rowsOf(tx, id, 4),
      };
    });
  }
  /** Looks whether the data is good enough, unless somebody has already asked. It changes nothing (FR-64 to FR-68). */
  async check(tenant: Workspace, form: { goal: string; again: boolean }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const state = await stateOf(tx, form.goal);
      await hold(tx, state.goal.id);
      const { fresh, working, problem } = await lastCheck(tx, state);
      if (!state.map || !state.recipe || state.behind || asking(state) || fresh || working || (problem && !form.again))
        return;
      await askCheck(tx, tenant, state);
    });
  }

  /**
   * Switches off what gives the answer away, or what has stopped: a new version of the data map or the recipe (FR-67).
   * A draft that somebody has open is changed too, so that saving it does not bring it back.
   */
  async leaveOut(
    tenant: Workspace,
    form: { goal: string; what: LeaveOut },
  ): Promise<{ setting: string; number: number }> {
    return this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const kind = form.what.kind === 'step' ? 'recipe' : 'map';
      await holdDraft(tx, id, kind);
      const state = await stateOf(tx, id);
      const { checks, fresh } = await lastCheck(tx, state);
      if (!fresh)
        throw new Fault(
          'not-allowed',
          'The data or its settings have changed. Wait for the new checks, then try again.',
        );
      const found = checks?.find((c) => 'leave_out' in c && same(c.leave_out, form.what));
      if (!found || !('label' in found) || !state.map || !state.recipe) throw nothing();
      const names = await tableNames(tx);
      const label = form.what.kind === 'table' ? (names.get(form.what.id) ?? found.label) : found.label;
      const note = `“${label}” left out`;
      // It stays the draft of whoever began it
      const owner = (person: string) => ({ ...tenant, actor: { ...tenant.actor, id: person } });
      let number: number;
      if (kind === 'recipe') {
        const without = switchOff(form.what.id);
        const body = without(state.recipe.body);
        number = await save(tx, tenant, id, 'recipe', { body, note, mapNumber: state.map.number });
        const draft = await readDraft(tx, id, 'recipe');
        if (draft) await keepDraft(tx, owner(draft.person), id, 'recipe', without(draft.body));
      } else {
        const without = (map: typeof state.map.body.map) => leaveOutOfMap(map, form.what);
        const { map, names } = state.map.body;
        number = await save(tx, tenant, id, 'map', { body: { map: without(map), names }, note });
        const draft = await readDraft(tx, id, 'map');
        if (draft) await keepDraft(tx, owner(draft.person), id, 'map', { ...draft.body, map: without(draft.body.map) });
      }
      await queueUpdate(tx, tenant, id);
      // The version has the name. A table is called after its file, which may be called after a client (FR-112)
      const what = { table: 'A table', column: 'A column', step: 'A step of the recipe' }[form.what.kind];
      await append(tx, tenant, {
        type: 'leak.removed',
        text: `${what} left out after the check of the data`,
        goal: id,
        ref: `${kind} v${number}`,
      });
      return { setting: kind, number };
    });
  }

  async train(tenant: Workspace, form: { goal: string; methods: Method[]; note: string }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      await hold(tx, id);
      const state = await stateOf(tx, id);
      const { map, recipe } = state;
      const methods = [...new Set(form.methods)];
      const note = form.note.trim();
      if (methods.length === 0) throw wrong('methods', 'Choose at least one method.');
      if (note.length > 400) throw wrong('note', 'Use at most 400 characters.');
      if (!map || !recipe || state.behind) throw new Fault('not-allowed', 'Save the data map first.');
      if (asking(state))
        throw new Fault('not-allowed', `ChurnGrid is still asking ${asking(state)}. Wait until it is done.`);
      const { checks, fresh } = await lastCheck(tx, state);
      if (!checks || !fresh)
        throw new Fault(
          'not-allowed',
          'The data or its settings have changed. Wait for the new checks, then try again.',
        );
      if (checks.some((c) => c.level === 'stop'))
        throw new Fault('not-allowed', 'The data is not good enough yet. Settle what stops training first.');
      const last = await lastJob(tx, 'train', id);
      if (last && isOpen(last.status)) throw new Fault('not-allowed', 'A version is being trained already.');
      const today = and(
        eq(ledgerEntries.type, 'model.started'),
        gt(ledgerEntries.at, sql`now() - interval '24 hours'`),
      );
      if ((await tx.$count(ledgerEntries, today)) >= TRAININGS_A_DAY)
        throw new Fault('not-allowed', `At most ${TRAININGS_A_DAY} trainings can be started in a day.`);
      await begin(tx, tenant, { ...state, map, recipe }, { methods, note, suggested: false });
    });
  }
  /** Leaves nothing behind but the entry in the trail (FR-76). */
  async cancel(tenant: Workspace, form: { training: string }): Promise<void> {
    await this.#in(tenant, async (tx) => {
      const [found] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, form.training), eq(jobs.kind, 'train')))
        .for('update');
      if (!found) throw nothing();
      if (!isOpen(found.status)) throw new Fault('not-allowed', 'This training has ended already.');
      if (found.cancelAsked) return;
      await cancel(tx, found.id);
      const refs = TrainRefs.parse(found.refs);
      // Nobody is at work on one that waits, so nobody else would clear what an earlier try has left
      if (found.status === 'waiting') {
        await clear(this.#o, tenant, refs);
        await forgetNote(tx, refs);
      }
      await append(tx, tenant, { type: 'model.cancelled', text: 'Training cancelled', goal: refs.goal });
    });
  }
  /** The newest one of each question, so that whoever started it can be told on any page. */
  async trainings(tenant: Workspace): Promise<Training[]> {
    return this.#in(tenant, async (tx) => {
      const all = [];
      for (const { id } of await goals(tx)) {
        const last = await lastJob(tx, 'train', id);
        if (last) all.push(await trainingOf(tx, last));
      }
      return all;
    });
  }

  async versions(
    tenant: Workspace,
    goalId?: string,
  ): Promise<{ goal: Goal; working: boolean; versions: VersionRow[]; changes: Change[]; approval: boolean }> {
    return this.#look(tenant, async (tx) => {
      const question = await goal(tx, goalId);
      const last = await lastJob(tx, 'train', question.id);
      return {
        // Another one is on its way
        working: last !== undefined && isOpen(last.status),
        goal: question,
        versions: await rowsOf(tx, question.id),
        changes: await changesOf(tx, question.id),
        approval: await secondApproval(tx, tenant),
      };
    });
  }
  async version(tenant: Workspace, form: { goal?: string | undefined; number: number }): Promise<VersionPage> {
    return this.#in(tenant, async (tx) => {
      const question = await goal(tx, form.goal);
      const [row] = await tx
        .select({ version: modelVersions, dataset: datasets })
        .from(modelVersions)
        .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
        .where(and(eq(modelVersions.goalId, question.id), eq(modelVersions.number, form.number)));
      if (!row) throw new Fault('not-found', 'There is no such version here. It may belong to another workspace.');
      const { facts: _, ...result } = TrainResult.parse(row.version.result);
      const { facts, ...dataset } = Dataset.parse(row.dataset.result);
      const { questionNumber, mapNumber, recipeNumber } = row.dataset;
      const asked = await version(tx, question.id, 'question', questionNumber);
      const recipe = await version(tx, question.id, 'recipe', recipeNumber);
      const bands = await live(tx, question.id, 'bands');
      if (!asked || !recipe || !bands) throw new Error('A version of the settings is gone');
      const learned = await version(tx, question.id, 'map', mapNumber);
      const now = { map: await live(tx, question.id, 'map'), recipe: await live(tx, question.id, 'recipe') };
      const names = await tableNames(tx);
      const [best] = result.methods;
      if (!best) throw new Error('A version without a result');
      return {
        ...headOf(row.version),
        method: result.method,
        quality: best.quality,
        low_confidence: result.low_confidence,
        tenth: best.tenth,
        goal: question,
        horizon: asked.body.horizon,
        result,
        dataset,
        facts: facts.map((f) => ({
          label: f.label,
          from: comesFrom(f, recipe.body.steps, names),
          kind: f.kind,
          since: f.known_from,
        })),
        settings: {
          question: questionNumber,
          map: mapNumber,
          recipe: recipeNumber,
          steps: recipe.body.steps.filter((s) => s.on).length,
        },
        copies: row.dataset.copies.map(({ table, copies }) => ({
          table: names.get(table) ?? 'A table that is gone',
          copies: copies.length,
          first: copies[0]?.taken ?? '',
          last: copies.at(-1)?.taken ?? '',
        })),
        behind:
          asked.body.horizon !== question.question.horizon ||
          now.recipe?.fingerprint !== recipe.fingerprint ||
          !(await sameMap(tx, question.id, learned, now.map)),
        high: bands.body.high,
        live: await liveOf(tx, question.id),
        changes: await changesOf(tx, question.id, form.number),
        approval: await secondApproval(tx, tenant),
      };
    });
  }

  #in<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work);
  }
  /** For a page that says whether something is under way. It would never look again if that ended half way through. */
  #look<T>(tenant: Workspace, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#o.db.withTenant(tenant, work, { oneMoment: true });
  }
}

/** One that was restored is the same as before, once the names that are matched with it are too. */
async function sameMap(tx: Tx, goalId: string, a: Saved<'map'> | null, b: Saved<'map'> | null): Promise<boolean> {
  if (a?.number === b?.number) return true;
  if (!a || !b || a.fingerprint !== b.fingerprint) return false;
  const [some, others] = await Promise.all([a, b].map((m) => linksIn(tx, goalId, m.body.map, m.number)));
  return JSON.stringify(some) === JSON.stringify(others);
}

const headOf = (
  row: Pick<typeof modelVersions.$inferSelect, 'number' | 'stage' | 'note' | 'person' | 'createdAt'>,
) => ({
  number: row.number,
  stage: row.stage,
  note: row.note,
  person: row.person,
  at: row.createdAt,
});
/** For the lists, without the whole result, which can be large. */
async function rowsOf(tx: Tx, goalId: string, most = 1000): Promise<VersionRow[]> {
  const { result } = modelVersions;
  const rows = await tx
    .select({
      number: modelVersions.number,
      stage: modelVersions.stage,
      note: modelVersions.note,
      person: modelVersions.person,
      createdAt: modelVersions.createdAt,
      best: sql<Tested>`${result} #> '{methods,0}'`,
      low: sql<boolean>`(${result} ->> 'low_confidence')::boolean`,
    })
    .from(modelVersions)
    .where(eq(modelVersions.goalId, goalId))
    .orderBy(desc(modelVersions.number))
    .limit(most);
  return rows.map(({ best, low, ...row }) => ({
    ...headOf(row),
    method: best.method,
    quality: best.quality,
    low_confidence: low,
    tenth: best.tenth,
  }));
}
async function liveOf(tx: Tx, goalId: string): Promise<VersionPage['live']> {
  const { result } = modelVersions;
  const [row] = await tx
    .select({
      number: modelVersions.number,
      tenth: sql<Tested['tenth']>`${result} #> '{methods,0,tenth}'`,
      split: sql<TrainResult['split']>`${result} -> 'split'`,
    })
    .from(modelVersions)
    .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.stage, 'live')));
  return row ?? null;
}
async function trainingOf(tx: Tx, last: typeof jobs.$inferSelect): Promise<Training> {
  const refs = TrainRefs.parse(last.refs);
  const [made] = await tx
    .select({ number: modelVersions.number })
    .from(modelVersions)
    .where(eq(modelVersions.id, refs.version));
  const open = isOpen(last.status);
  // One that was cancelled in its last moment has ended by itself, and made nothing
  const ended = last.status === 'failed' ? 'failed' : made ? 'done' : 'cancelled';
  return {
    id: last.id,
    goal: refs.goal,
    person: (last.actor as { id: string }).id,
    status: open ? (last.cancelAsked ? 'stopping' : 'working') : ended,
    progress: last.progress,
    doing: open ? last.doing : null,
    problem: last.problem,
    version: made?.number ?? null,
  };
}

const same = (a: LeaveOut, b: LeaveOut) => a.kind === b.kind && a.id === b.id;
const switchOff =
  (id: string) =>
  <T extends { steps: { id: string; on: boolean }[] }>(recipe: T): T => ({
    ...recipe,
    steps: recipe.steps.map((s) => (s.id === id ? { ...s, on: false } : s)),
  });
type DataMap = NonNullable<State['map']>['body']['map'];
const leaveOutOfMap = (map: DataMap, { kind, id }: LeaveOut): DataMap =>
  kind === 'table'
    ? { ...map, joins: map.joins.map((j) => (j.table === id ? { ...j, on: false } : j)) }
    : { ...map, columns: map.columns.map((c) => (c.name === id && c.use === 'use' ? { ...c, use: 'after' } : c)) };

function comesFrom(fact: Fact, steps: Parameters<typeof titleOf>[0][], tables: Map<string, string>): string {
  const step = steps.find((s) => s.id === fact.step);
  if (step) return titleOf(step, tables);
  const table = fact.table && tables.get(fact.table);
  return `Column “${fact.column ?? fact.label}”${table ? ` in ${table}` : ''}`;
}
const inList = (all: string[]) =>
  all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
const nothing = () => new Fault('not-found', 'This is no longer here. Load the page again.');
const wrong = (field: string, message: string) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
