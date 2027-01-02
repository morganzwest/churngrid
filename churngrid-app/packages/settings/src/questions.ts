import {
  type Bands,
  bandsFor,
  Fault,
  MOST_QUESTIONS,
  PURPOSES,
  type Purpose,
  percent,
  Question,
  SETUP,
  type Setting,
  type SetupStep,
  slugOf,
} from '@churngrid/contract';
import { and, asc, type Db, desc, eq, schema, sql, type Tenant, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { addQuestion, type Goal, goal, goals } from './goals.ts';
import { type Difference, differ, LINES, type Line, noteOn, type Whole } from './plain.ts';
import { type Head, heads, live, save, version } from './versions.ts';

const { goals: table, datasets, modelVersions, runs, scores, settingVersions } = schema;
type Workspace = Required<Tenant>;

/** One question of a workspace, for whoever chooses between them. */
export interface Asked extends Goal {
  /** What other systems may call it. */
  slug: string;
  /** The step of the setup guide that comes next. Null once it is finished. */
  setup: SetupStep | null;
  versions: number;
  /** The version that answers now, and how many days ahead that one looks. */
  live: { number: number; horizon: number } | null;
}
/** The words and the bands of one question, for whoever may change them. */
export interface QuestionPage extends Goal {
  number: number;
  bands: Bands;
  bandsNumber: number;
  /** How many records have a chance of 0 to 1 in 100, of 1 to 2 in 100 and so on, by the newest scores. */
  spread: number[] | null;
}

/** The questions of a workspace, their words, their bands and how far their setup is (FR-29 to FR-31). */
export class Questions {
  readonly #db: Db;
  constructor(o: { db: Db }) {
    this.#db = o.db;
  }

  async list(tenant: Workspace): Promise<{ questions: Asked[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const rows = await tx
        .select({ id: table.id, setup: table.setup, versions: sql<number>`count(${modelVersions.id})::integer` })
        .from(table)
        .leftJoin(modelVersions, eq(modelVersions.goalId, table.id))
        .groupBy(table.id)
        .orderBy(asc(table.createdAt), asc(table.id));
      const now = await liveIn(tx);
      const words = await goals(tx);
      return {
        questions: rows.flatMap(({ id, setup, versions }) => {
          const found = words.find((w) => w.id === id);
          const step = setup === null ? null : (SETUP[setup] ?? null);
          return found
            ? [{ ...found, slug: slugOf(found.question.name), setup: step, versions, live: now.get(id) ?? null }]
            : [];
        }),
      };
    });
  }

  /** Another question, in the words of one of the purposes. They are changed in the first step of the guide. */
  async add(tenant: Workspace, form: { purpose: Purpose }): Promise<{ id: string }> {
    return this.#db.withTenant(tenant, async (tx) => {
      await takeTurns(tx, tenant);
      const all = await goals(tx);
      if (all.length >= MOST_QUESTIONS)
        throw new Fault('not-allowed', `A workspace can hold ${MOST_QUESTIONS} questions.`);
      const { question } = PURPOSES[form.purpose];
      const name = freeName(
        question.name,
        all.map((g) => g.question.name),
      );
      return { id: await addQuestion(tx, tenant, { ...question, name }) };
    });
  }

  async page(tenant: Workspace, goalId: string): Promise<QuestionPage> {
    return this.#db.withTenant(tenant, async (tx) => {
      const found = await goal(tx, goalId);
      const [words, bands] = [await live(tx, found.id, 'question'), await live(tx, found.id, 'bands')];
      if (!words || !bands) throw new Error('A question without words or bands');
      return {
        ...found,
        number: words.number,
        bands: bands.body,
        bandsNumber: bands.number,
        spread: await spreadOf(tx, found.id),
      };
    });
  }

  /** New words, or another window (FR-29). `seen` is the version that the person changed. */
  async change(
    tenant: Workspace,
    form: { goal: string; seen: number; question: Record<keyof Setting<'question'>, unknown> },
  ): Promise<{ number: number }> {
    const question = worded(form.question);
    return this.#db.withTenant(tenant, async (tx) => {
      await takeTurns(tx, tenant);
      const now = await inUse(tx, form.goal, 'question', form.seen);
      const others = (await goals(tx)).filter((g) => g.id !== form.goal);
      if (others.some((o) => slugOf(o.question.name) === slugOf(question.name)))
        throw wrong('name', 'Another question here has this name.');
      const note = noteOn(now.body, question);
      if (note === null) return { number: now.number };
      return { number: await save(tx, tenant, form.goal, 'question', { body: question, note: note.slice(0, 400) }) };
    });
  }

  /** Every screen goes by the new ones at once. What a run counted on its day stays as it was (FR-30). */
  async setBands(tenant: Workspace, form: { goal: string; seen: number } & Bands): Promise<{ number: number }> {
    const { high, medium } = form;
    if (medium >= high) throw wrong('medium', 'Medium risk has to begin below high risk.');
    return this.#db.withTenant(tenant, async (tx) => {
      await takeTurns(tx, tenant);
      const now = await inUse(tx, form.goal, 'bands', form.seen);
      if (now.body.high === high && now.body.medium === medium) return { number: now.number };
      const [from, to] = [LINES.bands(now.body), LINES.bands({ high, medium })];
      const note = differ(from, to)
        .map((d) => `${d.setting} ${d.after} instead of ${d.before}`)
        .join('. ');
      return { number: await save(tx, tenant, form.goal, 'bands', { body: { high, medium }, note }) };
    });
  }

  async versions(tenant: Workspace, form: { goal: string; kind: Whole }): Promise<{ versions: Head[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      return { versions: await heads(tx, id, form.kind) };
    });
  }
  /** One version in plain words, and what is different from another (FR-102). */
  async version(
    tenant: Workspace,
    form: { goal: string; kind: Whole; number: number; against?: number | undefined },
  ): Promise<Head & { lines: Line[]; differences: Difference[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const read = async (number: number) => {
        const found = await version(tx, id, form.kind, number);
        if (!found) throw nothing();
        const { body, mapNumber: _, ...head } = found;
        return { head, lines: linesOf(form.kind, body) };
      };
      const { head, lines } = await read(form.number);
      const other = form.against === undefined ? null : await read(form.against);
      return { ...head, lines, differences: other ? differ(other.lines, lines) : [] };
    });
  }
  /** What an old version said, once more as a new one. */
  async restore(
    tenant: Workspace,
    form: { goal: string; kind: Whole; seen: number; number: number },
  ): Promise<{ number: number }> {
    const { goal: id, kind } = form;
    return this.#db.withTenant(tenant, async (tx) => {
      await takeTurns(tx, tenant);
      const now = await inUse(tx, id, kind, form.seen);
      const old = await version(tx, id, kind, form.number);
      if (!old) throw nothing();
      if (old.number === now.number) throw new Fault('not-allowed', 'This version is the one in use.');
      if (kind === 'question') {
        const name = slugOf(Question.parse(old.body).name);
        if ((await goals(tx)).some((g) => g.id !== id && slugOf(g.question.name) === name))
          throw new Fault('not-allowed', 'Another question here has the name of this version now. Rename that first.');
      }
      const note = `Restored from v${old.number}`;
      const detail = { restored: old.number };
      return { number: await save(tx, tenant, id, kind, { body: old.body, note, detail }) };
    });
  }

  /**
   * Where somebody is in the setup guide, so that they find their place again. It only ever goes forward. Like a draft it
   * changes nothing for anybody, so the audit trail leaves it out.
   */
  async step(tenant: Workspace, form: { goal: string; step: SetupStep }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const setup = SETUP.indexOf(form.step);
      await tx
        .update(table)
        .set({ setup })
        .where(and(eq(table.id, id), sql`${table.setup} < ${setup}`));
    });
  }
  async finish(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const [done] = await tx
        .update(table)
        .set({ setup: null })
        .where(and(eq(table.id, id), sql`${table.setup} is not null`))
        .returning({ id: table.id });
      if (done) await append(tx, tenant, { type: 'goal.changed', text: 'Setup finished', goal: id, ref: id });
    });
  }
}

/**
 * After the first training in the setup guide, for an outcome so common that the first bands would mark nearly everybody
 * (FR-30). Bands that a person has set stay as they are.
 */
export async function fitBands(tx: Tx, tenant: Workspace, goalId: string, rate: number): Promise<void> {
  const fitted = bandsFor(rate);
  if (!fitted) return;
  await takeTurns(tx, tenant);
  const [row] = await tx.select({ setup: table.setup }).from(table).where(eq(table.id, goalId));
  const now = await live(tx, goalId, 'bands');
  if (row?.setup == null || now?.number !== 1) return;
  const { nouns, past } = (await goal(tx, goalId)).question;
  const note = `Raised, because ${percent(rate)} of the rows in the test are ${nouns} that ${past}`;
  await save(tx, tenant, goalId, 'bands', { body: fitted, note });
}

/** Two people who change the questions of a workspace at the same moment take turns. */
export async function takeTurns(tx: Tx, { workspaceId }: Workspace): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${workspaceId} questions`}, 0))`);
}
/** What is in use, if that is still the version that the person changed. After `takeTurns`. */
export async function inUse<K extends Whole>(tx: Tx, goalId: string, kind: K, seen: number) {
  const now = await live(tx, (await goal(tx, goalId)).id, kind);
  if (!now) throw nothing();
  if (now.number !== seen) throw savedMeanwhile();
  return now;
}
/** For whoever changed something that is no longer what they saw. */
export const savedMeanwhile = () =>
  new Fault(
    'not-allowed',
    'Somebody else saved this while you were changing it. Yours is not saved. Load the page again to see theirs.',
  );
const linesOf = (kind: Whole, body: unknown) => (LINES[kind] as (body: unknown) => Line[])(body);

/** What somebody typed, as it is kept: every part of it is there, and the words fit in the middle of a sentence. */
export function worded(form: Record<keyof Setting<'question'>, unknown>): Setting<'question'> {
  const read = Question.safeParse(form);
  if (!read.success) {
    const errors = read.error.issues.map(({ code, path }) => {
      const field = String(path[0]);
      if (field === 'horizon') return { field, message: 'Choose how many days ahead it looks.' };
      if (field === 'value_months') return { field, message: 'Write a whole number from 1 to 120.' };
      return {
        field,
        message:
          code === 'too_big'
            ? `Use at most ${field === 'name' ? 80 : 40} characters.`
            : code === 'invalid_format'
              ? 'This holds a character that cannot be seen. Type it again.'
              : 'Write this in a few words.',
      };
    });
    throw new Fault('the-form-has-problems', 'Some of this needs changing.', { errors });
  }
  if (!slugOf(read.data.name)) throw wrong('name', 'Use at least one letter or number.');
  // Somebody who types "Client" means the word, and somebody who types "VAT return" means that
  const inside = (word: string) => (/^\p{Lu}(\p{Ll}|$)/u.test(word) ? word[0]?.toLowerCase() + word.slice(1) : word);
  const { noun, nouns, will, past, stay } = read.data;
  return {
    ...read.data,
    noun: inside(noun),
    nouns: inside(nouns),
    will: inside(will),
    past: inside(past),
    stay: inside(stay),
  };
}
/** The name itself, or with the first number that makes it another one. */
export function freeName(name: string, taken: string[]): string {
  const slugs = new Set(taken.map(slugOf));
  for (let n = 1; ; n++) {
    const next = n === 1 ? name : `${name} ${n}`;
    if (!slugs.has(slugOf(next))) return next;
  }
}

async function liveIn(tx: Tx): Promise<Map<string, { number: number; horizon: number }>> {
  const rows = await tx
    .select({
      goal: modelVersions.goalId,
      number: modelVersions.number,
      horizon: sql<number>`(${settingVersions.body} ->> 'horizon')::integer`,
    })
    .from(modelVersions)
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .innerJoin(
      settingVersions,
      and(
        eq(settingVersions.goalId, modelVersions.goalId),
        eq(settingVersions.kind, 'question'),
        eq(settingVersions.number, datasets.questionNumber),
      ),
    )
    .where(eq(modelVersions.stage, 'live'));
  return new Map(rows.map(({ goal, ...is }) => [goal, is]));
}
/** The lines between a hundred equal steps, as exact as a chance and a band are. */
const PERCENTS = Array.from({ length: 99 }, (_, i) => (i + 1) / 100);
async function spreadOf(tx: Tx, goalId: string): Promise<number[] | null> {
  const [run] = await tx
    .select({ id: runs.id, at: runs.at })
    .from(runs)
    .where(eq(runs.goalId, goalId))
    .orderBy(desc(runs.at), desc(runs.id))
    .limit(1);
  if (!run) return null;
  const rows = await tx
    .select({
      step: sql<number>`width_bucket(${scores.chance}, ${`{${PERCENTS.join(',')}}`}::double precision[])`.as('step'),
      records: sql<number>`count(*)::integer`,
    })
    .from(scores)
    .where(and(eq(scores.at, run.at), eq(scores.runId, run.id)))
    .groupBy(sql`step`);
  const spread = Array.from({ length: 100 }, () => 0);
  for (const { step, records } of rows) spread[step] = records;
  return spread;
}

const nothing = () => new Fault('not-found', 'This is no longer here. Load the page again.');
const wrong = (field: string, message: string) =>
  new Fault('the-form-has-problems', 'Some of this needs changing.', { errors: [{ field, message }] });
