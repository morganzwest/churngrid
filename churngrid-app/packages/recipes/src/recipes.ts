import { type FactsPreview, Fault, type Recipe, type Shown, type Step } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { type Lookups, lookupState, Off } from '@churngrid/enrich';
import { append } from '@churngrid/ledger';
import { differences, tableNames } from '@churngrid/maps';
import {
  type Difference,
  dropDraft,
  type Goal,
  goal,
  type Head,
  heads,
  holdDraft,
  keepDraft,
  type Line,
  type Seen,
  save,
  seenDraft,
  version,
} from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { apply, type Change, MOST, merge, undecided } from './merge.ts';
import { type NewQuestion, notForJev, type Tried, textColumns, tryOut } from './notes.ts';
import { asksAbout, asksJev, type WithOutside } from './prepared.ts';
import { type State, stateOf } from './state.ts';
import { absent, inWords, titleOf } from './words.ts';
import { FACTS, lastDescribed, lookAt, queueUpdate, updating } from './work.ts';

export type Group = 'clean' | 'join' | 'derive' | 'outside' | 'jev';
const GROUPS: Partial<Record<Step['kind'], Group>> = {
  dedupe: 'clean',
  tidy_ids: 'clean',
  dates: 'clean',
  spellings: 'clean',
  blanks: 'clean',
  join: 'join',
  companies: 'outside',
  jev: 'jev',
};
export interface RecipePage {
  goal: Goal;
  /** The number of the data map in use. Null when there is none yet. */
  map: number | null;
  version: (Pick<Head, 'number' | 'note' | 'person' | 'at'> & { map: number | null }) | null;
  draft: { person: string; at: Date } | null;
  changed: Difference[];
  steps: {
    id: string;
    kind: Step['kind'];
    group: Group;
    on: boolean;
    title: string;
    why: string;
    /** The step that joins its table, when that is off. Nothing comes of this one then. */
    without: string | null;
    /** The column whose values are sent to Companies House. */
    column: string | null;
  }[];
  /** The names of the tables, by their ID. */
  tables: Record<string, string>;
  /** The steps are still for an older data map. */
  behind: boolean;
  /** What is said about the steps was said before the last change. */
  fresh: boolean;
  working: boolean;
  /** What went wrong the last time, while something is still missing. */
  problem: string | null;
  /** Whether Companies House is there to be asked, and how far it is. */
  companies: Lookups;
  /** The same for Jev. */
  jev: Lookups;
  /** The columns with text that Jev can read. */
  texts: { table: string; column: string; name: string }[];
}
export type Looked<T> = { found: T | null; working: boolean; problem: string | null };

/** Everything the console asks about recipes (FR-54 to FR-56, FR-102). */
export class Recipes {
  readonly #o: WithOutside;
  readonly #db: WithOutside['db'];
  constructor(o: WithOutside) {
    this.#o = o;
    this.#db = o.db;
  }

  async page(tenant: Workspace, goalId?: string): Promise<RecipePage> {
    const read = async (tx: Tx): Promise<RecipePage> => {
      const question = await goal(tx, goalId);
      const job = await updating(tx, question.id);
      const state = await stateOf(tx, question.id);
      const { map, version, draft, recipe, behind } = state;
      const names = await tableNames(tx);
      const { steps: described, fresh } = await lastDescribed(tx, state);
      const off = (recipe?.steps ?? []).filter((s) => s.kind === 'join' && !s.on);
      return {
        goal: question,
        map: map?.number ?? null,
        version: version && {
          number: version.number,
          note: version.note,
          person: version.person,
          at: version.at,
          map: version.mapNumber,
        },
        draft: draft && { person: draft.person, at: draft.changedAt },
        changed: changedIn(state, names),
        steps: (recipe?.steps ?? []).map((step) => {
          const said = described.find((d) => d.step.id === step.id && d.step.kind === step.kind);
          const without =
            step.kind !== 'join' &&
            'table' in step &&
            off.find((join) => join.kind === 'join' && join.table === step.table);
          return {
            id: step.id,
            kind: step.kind,
            group: GROUPS[step.kind] ?? 'derive',
            on: step.on,
            title: said?.title ?? titleOf(step, names),
            why: said?.why ?? '',
            without: without ? titleOf(without, names) : null,
            column: step.kind === 'companies' ? step.column : null,
          };
        }),
        tables: Object.fromEntries(names),
        behind,
        fresh,
        working: job.working,
        problem:
          !job.working && (behind || !fresh) && map
            ? (job.problem ?? 'ChurnGrid has not worked them out for this data map yet.')
            : null,
        companies: (await lookupState(tx, 'companies')) ?? 'off',
        jev: (await lookupState(tx, 'jev')) ?? 'off',
        texts: map ? await textColumns(tx, map.map) : [],
      };
    };
    // If the work ended half way through, the page would say that nothing is there and nothing is coming
    return this.#db.withTenant(tenant, read, { oneMoment: true });
  }

  /** What one step does to real rows (FR-55), or every fact for a few records. */
  look(tenant: Workspace, form: { goal: string; step: string; again: boolean }): Promise<Looked<Shown>>;
  look(tenant: Workspace, form: { goal: string; step: null; again: boolean }): Promise<Looked<FactsPreview>>;
  look(tenant: Workspace, form: { goal: string; step: string | null; again: boolean }): Promise<Looked<unknown>>;
  async look(tenant: Workspace, { goal, step, again }: { goal: string; step: string | null; again: boolean }) {
    return this.#db.withTenant(tenant, async (tx) => {
      const state = await stateOf(tx, goal);
      if (!state.recipe || (step !== null && !state.recipe.steps.some((s) => s.id === step))) throw nothing();
      if (state.behind) throw behind();
      return lookAt(tx, tenant, state, step ?? FACTS, again);
    });
  }

  /** Whatever went wrong the last time, once more. */
  async update(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => queueUpdate(tx, tenant, (await goal(tx, form.goal)).id));
  }

  async change(tenant: Workspace, form: { goal: string; change: Change }): Promise<void> {
    await this.#edit(tenant, form, async (tx, state) => {
      const { change } = form;
      if ('add' in change) await askable(tx, state, change.add);
      else if ('on' in change && change.on) {
        const { kind } = state.recipe.steps.find((s) => s.id === change.step) ?? {};
        if (kind === 'companies' || kind === 'jev') await connected(tx, kind);
      }
      const recipe = apply(state.recipe, change);
      if (!recipe) throw nothing();
      if (recipe.steps.some((s) => s.kind === 'spellings' && s.fix.length > MOST))
        throw new Fault(
          'not-allowed',
          'This column has as many merged spellings as a recipe can hold. Tidy it at its source.',
        );
      if (changedIn({ ...state, recipe }, await tableNames(tx)).length > 0)
        await keepDraft(tx, tenant, state.goal, 'recipe', recipe);
      // A draft that says the same as the version in use is no draft
      else await dropDraft(tx, state.goal, 'recipe');
      await sending(tx, tenant, state, recipe);
      await queueUpdate(tx, tenant, state.goal);
    });
  }

  /** What Jev says to a new question about a few notes, before it is added (FR-58). They are sent for that. */
  async try(tenant: Workspace, form: { goal: string; question: NewQuestion }): Promise<Tried> {
    const { question } = form;
    const found = await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const state = editable(await stateOf(tx, id));
      await askable(tx, state, question);
      await append(tx, tenant, {
        type: 'jev.question',
        text: 'Question for Jev tried on a few notes',
        goal: id,
        ref: 'jev',
      });
      return { map: state.map.map, others: state.recipe.steps.filter((s) => s.kind === 'jev').length };
    });
    try {
      return await tryOut(this.#o, tenant, { ...found, question });
    } catch (error) {
      // Switched off a moment ago
      if (error instanceof Off) throw new Fault('not-allowed', FIRST.jev);
      throw error;
    }
  }

  async discard(tenant: Workspace, form: { goal: string } & Seen): Promise<void> {
    await this.#edit(tenant, form, async (tx, state) => {
      await dropDraft(tx, state.goal, 'recipe');
      await sending(tx, tenant, state, state.version.body);
      await queueUpdate(tx, tenant, state.goal);
    });
  }

  /** The draft becomes the next version (FR-56). */
  async save(tenant: Workspace, form: { goal: string; note: string } & Seen): Promise<{ number: number }> {
    return this.#edit(tenant, form, async (tx, state) => {
      if (!state.draft) throw new Fault('not-allowed', 'Nothing has changed since the last version.');
      return this.#keep(tx, tenant, state, state.recipe, form.note);
    });
  }
  async #keep(tx: Tx, tenant: Workspace, state: Editable, body: Recipe, note: string, from?: number) {
    const number = await save(tx, tenant, state.goal, 'recipe', {
      body,
      note,
      mapNumber: state.map.number,
      ...(from ? { detail: { from } } : {}),
    });
    await dropDraft(tx, state.goal, 'recipe');
    return { number };
  }

  async versions(tenant: Workspace, goalId?: string): Promise<{ versions: Omit<Head, 'fingerprint'>[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const all = await heads(tx, (await goal(tx, goalId)).id, 'recipe');
      return { versions: all.map(({ fingerprint: _, ...head }) => head) };
    });
  }
  /** One version in plain words, and what is different from another (FR-102). */
  async version(
    tenant: Workspace,
    form: { goal?: string | undefined; number: number; against?: number | undefined },
  ): Promise<Head & { lines: Line[]; differences: Difference[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const names = await tableNames(tx);
      const read = async (number: number) => {
        const found = await version(tx, id, 'recipe', number);
        if (!found) throw nothing();
        const { body, mapNumber, ...head } = found;
        return { head, lines: inWords(body, mapNumber, names) };
      };
      const { head, lines } = await read(form.number);
      const other = form.against === undefined ? null : await read(form.against);
      return { ...head, lines, differences: other ? compared(other.lines, lines) : [] };
    });
  }
  /** What an old version had decided, once more as a new one. A version for another data map gets the steps of today. */
  async restore(tenant: Workspace, form: { goal: string; number: number } & Seen): Promise<{ number: number }> {
    return this.#edit(tenant, form, async (tx, state) => {
      const old = await version(tx, state.goal, 'recipe', form.number);
      if (!old) throw nothing();
      if (old.number === state.version.number) throw new Fault('not-allowed', 'This version is the one in use.');
      const body =
        old.mapNumber === state.map.number ? old.body : merge(old.body, undecided(state.version.body), state.map.map);
      const saved = await this.#keep(tx, tenant, state, body, `Restored from v${old.number}`, old.number);
      await queueUpdate(tx, tenant, state.goal);
      return saved;
    });
  }

  /** Whoever changes the draft takes turns, and nobody does while the steps are for an older data map. */
  async #edit<T>(
    tenant: Workspace,
    form: { goal: string } & Seen,
    work: (tx: Tx, state: Editable) => Promise<T>,
  ): Promise<T> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      await holdDraft(tx, id, 'recipe');
      await seenDraft(tx, id, 'recipe', form);
      return work(tx, editable(await stateOf(tx, id)));
    });
  }
}
type Editable = State & {
  map: NonNullable<State['map']>;
  version: NonNullable<State['version']>;
  recipe: Recipe;
};
function editable(state: State): Editable {
  const { map, version, recipe } = state;
  if (!map || !version || !recipe) throw nothing();
  if (state.behind) throw behind();
  return { ...state, map, version, recipe };
}

const FIRST = {
  companies: 'Connect Companies House first, under Connections.',
  jev: 'Allow Jev first, under Connections.',
};
async function connected(tx: Tx, kind: keyof typeof FIRST): Promise<void> {
  if (!(await lookupState(tx, kind))) throw new Fault('not-allowed', FIRST[kind]);
}
/** Whether a question can go into the recipe, and so be tried. */
async function askable(tx: Tx, { map, recipe }: Editable, q: NewQuestion): Promise<void> {
  await connected(tx, 'jev');
  const others = recipe.steps.filter((s) => s.kind === 'jev');
  const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
  const wrong = (await textColumns(tx, map.map)).some((t) => t.table === q.table && t.column === q.column)
    ? others.some((o) => o.table === q.table && o.column === q.column && same(o.question, q.question))
      ? { field: 'question', message: 'This question is in the recipe already.' }
      : others.some((o) => same(o.name, q.name))
        ? {
            field: 'name',
            message: `“${q.name}” is in the recipe already. To ask it about other text, write your own question and give it another name.`,
          }
        : notForJev(q)
    : { field: 'column', message: 'This column has no text that Jev can read.' };
  if (wrong) throw new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [wrong] });
  if (others.length >= MOST_QUESTIONS)
    throw new Fault('not-allowed', `A recipe can ask ${MOST_QUESTIONS} questions. Remove one first.`);
}
const MOST_QUESTIONS = 20;

/** Numbers and notes begin to leave with a draft already, so its trail cannot wait for a version. */
async function sending(tx: Tx, tenant: Workspace, { goal, recipe, map }: Editable, next: Recipe): Promise<void> {
  const [before, after] = [recipe, next].map((r) => asksAbout(r) !== undefined);
  if (before !== after) {
    const text = `Company facts switched ${after ? 'on' : 'off'} in the draft recipe`;
    await append(tx, tenant, { type: 'connection.changed', text, goal, ref: 'companies' });
  }
  const [were, are] = [recipe, next].map((r) => asksJev(r, map.map).map((s) => s.id));
  const say = (step: string, text: string) =>
    append(tx, tenant, {
      type: 'jev.question',
      text: `Question for Jev ${text}, in the draft recipe`,
      goal,
      ref: step,
    });
  const has = (r: Recipe, id: string) => r.steps.some((s) => s.id === id);
  for (const id of are ?? []) if (!were?.includes(id)) await say(id, has(recipe, id) ? 'switched on' : 'added');
  for (const id of were ?? []) if (!are?.includes(id)) await say(id, has(next, id) ? 'switched off' : 'removed');
}
/** A step can be there in one of the two only. */
const compared = (before: Line[], after: Line[]): Difference[] =>
  differences(before, after).map(({ setting, before, after }) => ({
    setting,
    before: before ?? absent(setting),
    after: after ?? absent(setting),
  }));
function changedIn({ version, recipe }: State, names: Map<string, string>): Difference[] {
  if (!version || !recipe) return [];
  const { mapNumber } = version;
  return compared(inWords(version.body, mapNumber, names), inWords(recipe, mapNumber, names));
}
const nothing = () => new Fault('not-found', 'This is no longer here. Load the page again.');
const behind = () => new Fault('not-allowed', 'The steps are being fitted to the new data map. Try again in a moment.');
