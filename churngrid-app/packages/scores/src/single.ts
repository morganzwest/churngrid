import {
  type Bands,
  type ColumnType,
  type DataMap,
  type Fact,
  Fault,
  isTested,
  newId,
  type OneRecord,
  type Recipe,
  type Related,
  type Row,
  ScoreAnswer,
  type ScoreRequest,
  type ScoreResult,
  type Step,
  type TableShape,
  type TrainResult,
  type Value,
  type Warning,
} from '@churngrid/contract';
import { and, desc, eq, isNotNull, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { Busy, Refused } from '@churngrid/egress';
import { companyFacts, companyNumber, noteFacts, tidy } from '@churngrid/enrich';
import { append } from '@churngrid/ledger';
import { apart, newest, scoredLike } from '@churngrid/maps';
import { asksAbout, asksJev, dayOf, type WithEngine } from '@churngrid/recipes';
import { type Goal, goal, goalCalled, live, version } from '@churngrid/settings';
import {
  type Copies,
  erasedIn,
  type LeftOut,
  MOST_WAYS,
  sentLater,
  tooManyWays,
  type Workspace,
} from '@churngrid/sources';
import { NoSuchFile } from '@churngrid/storage';
import { emit } from '@churngrid/webhooks';
import { Hourly } from './hourly.ts';
import { Meanwhile, madeBefore, type Retry, remember } from './retries.ts';
import { settingsOf } from './with.ts';
import { type Band, bandOf, cut, type Reason, reason, reasonsIn, valueAtRisk } from './words.ts';
import { lastJob, liveVersion } from './work.ts';

const { datasets, modelVersions, runs, scores, singleScores } = schema;
/** What the engine takes for one record. Whoever has more rows is still scored with everybody. */
const MOST_ROWS = 10_000;
/** As much as a list of facts has room for. */
const LONG = 400;
/** The engine says at once that it is full, and a place is free again after a fraction of a second. */
const WAITS = [25, 50, 100, 200, 400, 800];

/** The rows in `related` go by the name of their table, or its ID. */
export interface Sent {
  record: Row;
  related: Related;
}
export interface Asked {
  goal?: string | undefined;
  /** One that everybody was scored with last. */
  id?: string | undefined;
  /** Or one that is sent. */
  sent?: Sent | undefined;
  /** Facts to put in place of its own. The answer is then not kept (FR-84). */
  move?: { fact: string; value: Value }[] | undefined;
  /** To get the same answer when the same is asked again (FR-121). */
  retry?: Retry | undefined;
}
/** One answer, the same for whoever asks (FR-82). */
export interface OneScore {
  /** Null for a "what if", which is not kept, and for one of a run. */
  id: string | null;
  /** The scoring run that it is from, if it is from one. */
  run: string | null;
  /** Null for a "what if". */
  at: Date | null;
  record: string | null;
  name: string | null;
  version: number;
  /** False when nobody could test that version (FR-183). */
  tested: boolean;
  recipe: number;
  /** The day that the data goes up to. */
  day: string;
  horizon: number;
  chance: number;
  band: Band;
  starting_point: number;
  chances: { days: number; chance: number }[];
  value: number | null;
  /** Every fact, the strongest push first. */
  reasons: Reason[];
  warnings: Warning[];
  /** Null for one of a run. */
  took_ms: number | null;
}

/** What a new record can be sent with, for a form. */
export interface SentColumn {
  name: string;
  type: ColumnType;
  /** What the version has seen, if the column is a fact by itself. */
  low: number | null;
  high: number | null;
  values: string[];
}
export interface ScoreOnePage {
  goal: Goal;
  live: number | null;
  /** False when nobody could test the version that is live (FR-183). */
  tested: boolean;
  bands: Bands;
  horizon: number;
  id: string;
  columns: SentColumn[];
  /** The tables that the facts look at. */
  tables: { name: string; dated: boolean; byName: boolean; columns: SentColumn[] }[];
  /** What a "what if" can move, and how far. */
  moves: (Pick<Fact, 'label' | 'kind' | 'unit'> & {
    fact: string;
    low: number | null;
    high: number | null;
    values: string[];
  })[];
  recent: {
    id: string;
    at: Date;
    record: string | null;
    name: string | null;
    chance: number;
    band: Band;
    version: number;
    person: string;
    route: string;
  }[];
}

/** One record at any time (9.1). The console, the public API and other systems all get their answer here (FR-80). */
export class SingleScores {
  readonly #o: Pick<WithEngine, 'db' | 'store' | 'engine' | 'tokens' | 'vault'>;
  readonly #copies: Copies;
  readonly #looked = new Hourly();
  constructor(o: Pick<WithEngine, 'db' | 'store' | 'engine' | 'tokens' | 'vault'>, copies: Copies) {
    this.#o = o;
    this.#copies = copies;
  }

  /** What the page needs to ask with. Before a version is live there is nothing to ask. */
  async page(tenant: Workspace, goalId?: string): Promise<ScoreOnePage> {
    return this.#o.db.withTenant(tenant, async (tx) => {
      const question = await goal(tx, goalId);
      const bands = await bandsOf(tx, question.id);
      const nothing = {
        ...{ goal: question, bands, live: null, tested: true },
        ...{ horizon: question.question.horizon, id: '' },
      };
      const recent = await recentOf(tx, question.id, bands);
      const found = await liveVersion(tx, question.id);
      if (!found) return { ...nothing, columns: [], tables: [], moves: [], recent };
      const { map: saved, recipe, horizon } = await settingsOf(tx, question.id, found.dataset);
      const { map } = saved.body;
      const result = found.version.result as TrainResult;
      const { facts } = result;
      const { tables: shapes } = await sentWith(tx, map);
      const asForm = (table: string, wanted: Set<string | null>): SentColumn[] =>
        (shapes.find((s) => s.table === table)?.columns ?? [])
          .filter((c) => wanted.has(c.name))
          .map(({ name, type }) => {
            const seen = facts.find(({ fact }) => fact.table === table && fact.column === name && !fact.step);
            return { name, type, low: seen?.low ?? null, high: seen?.high ?? null, values: seen?.values ?? [] };
          });
      return {
        ...nothing,
        live: found.version.number,
        tested: isTested(result),
        horizon,
        id: map.id,
        columns: asForm(map.main, new Set([map.id, map.name, ...lookedAt(map, recipe)])),
        tables: map.joins
          .filter((j) => recipe.steps.some((s) => s.on && s.kind === 'join' && s.table === j.table))
          .map((j) => ({
            name: shapes.find((s) => s.table === j.table)?.name ?? '',
            dated: j.date !== null,
            byName: j.by === 'name',
            columns: asForm(j.table, new Set([j.date, ...recipe.steps.flatMap((s) => columnsOf(s, j.table))])),
          })),
        moves: facts.map(({ fact, low, high, values }) => {
          const { key, label, kind, unit } = fact;
          return { fact: key, label, kind, unit, low, high, values };
        }),
        recent,
      };
    });
  }

  /** Who may be meant by a name or an ID that somebody types. One that is written just like it comes first. */
  async find(tenant: Workspace, wanted: { goal?: string | undefined; search: string }) {
    const search = wanted.search.trim().toLowerCase();
    return this.#o.db.withTenant(tenant, async (tx) => {
      const question = await goal(tx, wanted.goal);
      const [last] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(eq(runs.goalId, question.id))
        .orderBy(desc(runs.at))
        .limit(1);
      if (!last) {
        const found = await liveVersion(tx, question.id);
        throw found ? await notYet(tx, question.id, found.version.number) : noVersion();
      }
      const [id, name] = [sql`lower(${scores.recordId})`, sql`lower(${scores.name})`];
      const found = await tx
        .select({ id: scores.recordId, name: scores.name })
        .from(scores)
        .where(
          and(eq(scores.runId, last.id), sql`(position(${search} in ${id}) > 0 or position(${search} in ${name}) > 0)`),
        )
        .orderBy(sql`${id} = ${search} desc, ${name} = ${search} desc nulls last`, scores.rank)
        .limit(20);
      return { found: found.map((f) => ({ id: f.id, name: f.name ?? f.id })) };
    });
  }

  async score(tenant: Workspace, asked: Asked): Promise<OneScore> {
    try {
      return await this.#score(tenant, asked);
    } catch (error) {
      // The same request got there first, so there is an answer to it now
      if (error instanceof Meanwhile) return this.#score(tenant, asked);
      throw error;
    }
  }
  async #score(tenant: Workspace, asked: Asked): Promise<OneScore> {
    const started = performance.now();
    const { retry } = asked;
    const before = await this.#o.db.withTenant(tenant, async (tx) => {
      const made = retry && (await madeBefore(tx, tenant, retry));
      return made ? { answer: await keptAs(tx, made) } : { now: await stateOf(tx, asked) };
    });
    if (before.answer) return before.answer;
    const { now } = before;
    const { map, model } = now;
    const { one, day, tables } = asked.sent
      ? sentOne(now, asked.sent)
      : await this.#stored(tenant, now, asked.id ?? '');
    if (asked.sent)
      await this.#o.db.withTenant(tenant, async (tx) => {
        await this.#notErased(tx, tenant, now, one.record_id);
        await fewWays(tx, now, one.record_id);
      });
    const pass = (file: 'manifest' | 'model') =>
      this.#o.store.pass(tenant, { kind: 'model', version: model.id, file }, 60);
    // As in a scoring run: what has been answered so far. Nobody waits for Companies House here
    const column = asksAbout(now.recipe);
    const company = column === undefined ? '' : String(one.record[column] ?? '').trim();
    const companies = company && (await this.#o.db.withTenant(tenant, (tx) => companyFacts(tx, [company])));
    const asks = asksJev(now.recipe, map);
    const written = asks.flatMap(({ table, column }) =>
      one.related.flatMap((r) => (r.table === table ? r.rows.flatMap((row) => row[column] ?? []) : [])),
    );
    const jev =
      written.length > 0 && (await this.#o.db.withTenant(tenant, (tx) => noteFacts(tx, asks, written.map(String))));
    const answer = await this.#ask(tenant, {
      bundle: { manifest: await pass('manifest'), model: await pass('model'), fingerprint: model.result.fingerprint },
      map,
      recipe: now.recipe,
      tables,
      as_of: dayOf(new Date()),
      one: { ...one, ...(companies ? { companies } : {}), ...(jev ? { jev } : {}) },
      move: asked.move ?? [],
    });
    const text = (column: string | null) => {
      const own = String((column === null ? null : one.record[column]) ?? '');
      return own.trim() === '' ? null : cut(own, LONG);
    };
    const what = asked.move !== undefined;
    const number = (column: string | null) => {
      // The amount may be what is moved
      const same = model.result.facts.find(
        ({ fact }) => fact.table === map.main && fact.column === column && !fact.step,
      );
      const moved = same && asked.move?.find((m) => m.fact === same.fact.key);
      const figure = Number((moved ? moved.value : text(column)) ?? Number.NaN);
      return Number.isFinite(figure) ? figure : null;
    };
    const rest = said(answer, now);
    if (column && company && companyNumber(company) && !companies?.length)
      rest.warnings = [...rest.warnings, noCompany(column)];
    const look = `${tenant.actor.id} ${now.goal.id} ${asked.id}`;
    const result: OneScore = {
      id: what ? null : newId('score'),
      run: null,
      at: null,
      record: asked.sent ? text(map.id) : one.record_id,
      name: text(map.name),
      version: model.number,
      tested: isTested(model.result),
      recipe: now.recipeNumber,
      day,
      horizon: now.horizon,
      ...rest,
      value: valueAtRisk(rest.chance, number(map.money), number(map.term), now.goal.question.value_months),
      took_ms: null,
    };
    await this.#o.db.withTenant(tenant, async (tx) => {
      result.took_ms = Math.max(1, Math.round(performance.now() - started));
      if (!what) {
        // Again, because it may have been erased while the engine was at work
        await this.#notErased(tx, tenant, now, result.record);
        result.at = await keep(tx, tenant, now, result, asked.sent !== undefined);
        if (retry && result.id) await remember(tx, tenant, retry, result.id);
        return;
      }
      await stillLive(tx, now);
      // It shows everything about a record, so it is written down as opening one is (FR-111). One look asks many times
      if (this.#looked.due(look))
        await append(tx, tenant, {
          type: 'record.viewed',
          text: 'One record opened for a what-if',
          goal: now.goal.id,
          ...(result.record ? { ref: result.record } : {}),
        });
    });
    if (what && this.#looked.due(look)) this.#looked.done(look);
    return result;
  }

  /** The newest answer about a record, by itself or of a run. Reading it is written down, as opening one is (FR-111). */
  async latest(tenant: Workspace, form: { goal: string; id: string }): Promise<OneScore> {
    let written = '';
    const found = await this.#o.db.withTenant(tenant, async (tx) => {
      const { id: goalId, question } = await goalCalled(tx, form.goal);
      const known = await lastOf(tx, goalId, form.id, false);
      const { single, last } = known.single || known.last ? known : await lastOf(tx, goalId, form.id, true);
      if (!single && !last) throw new Fault('not-found', `No ${question.noun} with this ID was scored here.`);
      const look = `${tenant.actor.id} ${goalId} ${form.id}`;
      if (this.#looked.due(look)) {
        await append(tx, tenant, {
          type: 'record.viewed',
          text: 'The latest score of one record read by another system',
          goal: goalId,
          ref: form.id,
        });
        written = look;
      }
      if (single || !last) return { single };
      const [run] = await tx
        .select({
          ...{ run: runs, version: modelVersions.number, tested: versionTested },
          recipe: datasets.recipeNumber,
        })
        .from(runs)
        .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
        .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
        .where(eq(runs.id, last.run));
      const [score] = await tx
        .select()
        .from(scores)
        .where(and(eq(scores.at, last.at), eq(scores.runId, last.run), eq(scores.recordId, form.id)));
      if (!run || !score) throw new Error('A score without its run');
      return { ...run, score, months: question.value_months };
    });
    if (written) this.#looked.done(written);
    if ('single' in found) {
      if (!found.single) throw new Error('It is one of the two');
      return answered(found.single);
    }
    const { run, score, version, tested, recipe, months } = found;
    const [row] = await this.#copies.ofRun(tenant, { run: run.id }, form.id);
    if (!row) throw new Error('A score without its reasons');
    return {
      id: null,
      run: run.id,
      at: run.at,
      record: form.id,
      name: score.name,
      version,
      tested,
      recipe,
      day: run.copied,
      horizon: run.horizon,
      chance: score.chance,
      band: bandOf(score.chance, run),
      starting_point: run.startingPoint,
      // One window is only the chance itself
      chances:
        run.windows.length < 2 ? [] : run.windows.map((days) => ({ days, chance: Number(row[`within_${days}`]) })),
      value: valueAtRisk(score.chance, score.money, score.term, months),
      reasons: reasonsIn(run.facts, row).map((r) => reason(run.facts, r)),
      warnings: [],
      took_ms: null,
    };
  }

  /** What the last run read about a record, which is everything that is known about it. */
  async #stored(tenant: Workspace, { run, map, recipe, goal: { question } }: State, id: string) {
    const [main, ...others] = run?.rows ?? [];
    if (!run || !main) throw new Error('A run without its rows');
    const nobody = () => new Fault('not-found', `No active ${question.noun} with this ID is in the data.`);
    const read = (table: string, most?: number) => this.#copies.ofRun(tenant, { run: run.id, table }, id, most);
    const [later, [own], ...related] = await Promise.all([
      this.#o.db.withTenant(tenant, (tx) => sentLater(tx, map.main, map.id, id)),
      read(main.table),
      ...others.map(({ table }) => read(table, MOST_ROWS + 1)),
    ]).catch((error) => {
      // A newer run has just taken its place
      if (error instanceof NoSuchFile)
        throw new Fault('too-many-requests', 'Everyone is being scored. Ask again in a moment.', { wait: 2 });
      throw error;
    });
    if (!own && later)
      throw new Fault(
        'not-found',
        `This ${question.noun} was not in the last scoring run. If it is new, ask again after the next one, or send it as record. Those that ${question.past} are not scored.`,
      );
    if (!own) throw nobody();
    const known = run.tables.find((t) => t.table === map.main)?.columns.map((c) => c.name);
    // A column can have come or gone since
    const sent = Object.fromEntries(Object.entries(later?.rows[0]?.values ?? {}).filter(([c]) => known?.includes(c)));
    const before = (column: string) => own[`c${main.columns.indexOf(column)}`] ?? null;
    // Rows that were found by another ID than the one of now are not theirs, and which ones are is not known yet
    const moved = map.joins.flatMap((j) =>
      j.by === 'id' && j.main in sent && j.main !== map.id && sent[j.main] !== before(j.main) ? [j.table] : [],
    );
    if (related.reduce((sum, rows) => sum + rows.length, 0) > MOST_ROWS)
      throw new Fault(
        'the-record-has-problems',
        `This ${question.noun} has more than ${MOST_ROWS.toLocaleString('en-GB')} rows in other tables, which is too many to score at once. The last scoring run has a score.`,
      );
    const named = (columns: string[], row: Row, read?: Set<string | null>) =>
      Object.fromEntries(
        columns.flatMap((c, i) => {
          const value = row[`c${i}`] ?? null;
          return value === null || read?.has(c) === false ? [] : [[c, value]];
        }),
      );
    return {
      day: run.copied,
      tables: run.tables,
      one: {
        record_id: id,
        record: { ...named(main.columns, own), ...sent, [map.id]: id },
        related: others.map(({ table, columns, first, until }, i) => {
          if (moved.includes(table)) return { table, rows: [] };
          // A long text that no fact looks at would only take up room. Without a date the engine wants the whole row, for
          // it takes the one with the fewest gaps
          const join = map.joins.find((j) => j.table === table);
          const read = join?.date
            ? new Set([join.column, join.date, ...recipe.steps.flatMap((s) => columnsOf(s, table))])
            : undefined;
          return {
            table,
            rows: (related[i] ?? []).map((row) => named(columns, row, read)),
            ...(first && until ? { first, until } : {}),
          };
        }),
        unmatched: others.flatMap(({ table }, i) =>
          own[`told_${i}`] === false || moved.includes(table) ? [table] : [],
        ),
        stored: true,
      } satisfies OneRecord,
    };
  }

  /** Nothing about a record that was erased is kept again, whoever sends it (FR-153). */
  async #notErased(tx: Tx, tenant: Workspace, { map, goal: { question } }: State, record: string | null) {
    if (record === null) return;
    const erased = await erasedIn(tx, this.#o.vault, tenant, { table: map.main, column: map.id });
    const how = erased?.(record);
    if (how)
      throw new Fault('the-record-has-problems', PUT_RIGHT, {
        errors: [wasErased(map.id, question.noun, how)],
      });
  }

  async #ask(tenant: Workspace, asked: ScoreRequest): Promise<ScoreResult> {
    const token = this.#o.tokens.job(
      { for: 'engine', kind: 'score', job: newId('job'), org: tenant.orgId, workspace: tenant.workspaceId },
      60,
    );
    for (const wait of [...WAITS, null])
      try {
        const { score, refused } = ScoreAnswer.parse(await this.#o.engine.now(token, asked));
        if (score) return score;
        throw new Fault('the-record-has-problems', PUT_RIGHT, {
          errors: (refused ?? []).map(({ field, message }) => ({ field: field ?? '', message })),
        });
      } catch (error) {
        // A file that is not the one that was made is nothing that whoever asked can put right (FR-79)
        if (error instanceof Refused && !error.altered) throw new Fault('the-record-has-problems', error.message);
        if (!(error instanceof Busy)) throw error;
        if (wait !== null) await new Promise((done) => setTimeout(done, wait));
      }
    throw new Fault('too-many-requests', 'Many records are being scored just now. Ask again in a second.', { wait: 1 });
  }
}

/** The engine remembers a version for a while, and this one may have been replaced meanwhile (FR-105). */
async function stillLive(tx: Tx, { goal, model }: State): Promise<void> {
  if ((await liveId(tx, goal.id)) !== model.id)
    throw new Fault('no-live-version', 'Another version has just gone live. Ask again.');
}
export const noCompany = (field: string): Warning => ({
  field,
  message: 'Companies House has not answered about this company, so facts from there are unknown.',
});
/** Nobody could say any more whose an ID is that was written in thousands of ways, and then nobody could be erased. */
async function fewWays(tx: Tx, { map, goal }: State, record: string | null): Promise<void> {
  if (record === null) return;
  const kept = await tx
    .selectDistinct({ id: singleScores.recordId })
    .from(singleScores)
    .where(and(eq(singleScores.goalId, goal.id), scoredLike(singleScores, record)))
    .limit(MOST_LIKE);
  const isTooMany = tooManyWays();
  for (const { id } of kept) if (id !== null) isTooMany(id);
  if (!isTooMany(record) && (kept.length < MOST_LIKE || kept.some(({ id }) => id === record))) return;
  // Somebody real is never shut out by what others sent
  const known = and(eq(scores.goalId, goal.id), scoredLike(scores, record), eq(scores.recordId, record));
  if ((await tx.select({ id: scores.recordId }).from(scores).where(known).limit(1)).length === 0)
    throw new Fault('the-record-has-problems', PUT_RIGHT, { errors: [writtenTooOften(map.id)] });
}
/** Of IDs that are only roughly like one there are never this many, unless somebody makes them. */
const MOST_LIKE = 1000;
export const writtenTooOften = (field: string) => ({
  field,
  message: `This ID was sent in ${MOST_WAYS} other ways already. Write it as it is in your data.`,
});
/** The same for whoever has only the ID, such as a workflow in HubSpot. */
export async function isErased(
  tx: Tx,
  vault: WithEngine['vault'],
  tenant: Workspace,
  { goal, record }: { goal: string; record: string },
): Promise<boolean> {
  const map = (await version(tx, goal, 'map'))?.body.map;
  const erased = map && (await erasedIn(tx, vault, tenant, { table: map.main, column: map.id }));
  return erased?.(record) !== undefined;
}
export const wasErased = (field: string, noun: string, how: NonNullable<LeftOut>) => ({
  field,
  message:
    how === 'erased'
      ? `The ${noun} with this ID was erased here, so it cannot be scored.`
      : `One with nearly the same ID was erased here, so this cannot be scored. If it is another ${noun}, an Owner or Admin can let its ID in under Privacy.`,
});
export const noVersion = () => new Fault('no-live-version', 'Put a version live before asking for scores.');
export async function liveId(tx: Tx, goalId: string): Promise<string | undefined> {
  const [found] = await tx
    .select({ id: modelVersions.id })
    .from(modelVersions)
    .where(and(eq(modelVersions.goalId, goalId), eq(modelVersions.stage, 'live')));
  return found?.id;
}

export type State = Awaited<ReturnType<typeof stateOf>>;
/** What the live version is asked with. Unless something is `sent`, everyone must have been scored once. */
export async function stateOf(tx: Tx, asked: { goal?: string | undefined; sent?: unknown }) {
  // Other systems may say it by its name
  const question: Goal = asked.goal === undefined ? await goal(tx) : await goalCalled(tx, asked.goal);
  const found = await liveVersion(tx, question.id);
  if (!found) throw noVersion();
  const { map, recipe, horizon } = await settingsOf(tx, question.id, found.dataset);
  const bands = await bandsOf(tx, question.id);
  const { id, number, result } = found.version;
  return {
    goal: question,
    model: { id, number, result: result as TrainResult },
    map: map.body.map,
    recipe,
    recipeNumber: found.dataset.recipeNumber,
    horizon,
    bands,
    run: asked.sent ? null : await rowsFor(tx, question.id, found.dataset, number),
    ...(asked.sent ? await sentWith(tx, map.body.map) : { tables: [], called: new Map<string, string>() }),
  };
}
/**
 * The run whose rows hold what this version needs. That is any that was made with the same data map and recipe, so an ID
 * can be asked for all the time that everyone is being scored with a new version.
 */
async function rowsFor(tx: Tx, goalId: string, dataset: typeof datasets.$inferSelect, version: number) {
  const [run] = await tx
    .select({ id: runs.id, copied: runs.copied, rows: runs.rows, tables: runs.tables })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
    .where(
      and(
        eq(runs.goalId, goalId),
        isNotNull(runs.rows),
        eq(datasets.mapNumber, dataset.mapNumber),
        eq(datasets.recipeNumber, dataset.recipeNumber),
      ),
    )
    .orderBy(desc(runs.at))
    .limit(1);
  if (run) return run;
  throw await notYet(tx, goalId, version);
}
/** How the main table and its IDs are called, for whoever makes a file. */
export async function mainOf(tx: Tx, goalId: string): Promise<{ table: string; id: string } | null> {
  const found = await liveVersion(tx, goalId);
  if (!found) return null;
  const { map } = (await settingsOf(tx, goalId, found.dataset)).map.body;
  const { tables } = await sentWith(tx, map);
  return { table: tables.find((t) => t.table === map.main)?.name ?? '', id: map.id };
}
/** A version is live, and nobody has been scored with it so far. */
async function notYet(tx: Tx, goalId: string, version: number): Promise<Fault> {
  const job = await lastJob(tx, goalId);
  return new Fault(
    'no-live-version',
    job?.status === 'running' || job?.status === 'waiting'
      ? `Version ${version} has just gone live, and everyone is being scored with it. Ask again in a few minutes.`
      : `Everyone has to be scored once with version ${version} first, and that did not finish. Somebody can start it again under Scoring runs.`,
  );
}
async function bandsOf(tx: Tx, goalId: string): Promise<Bands> {
  const bands = await live(tx, goalId, 'bands');
  if (!bands) throw new Error('A question without bands');
  return bands.body;
}
async function recentOf(tx: Tx, goalId: string, bands: Bands): Promise<ScoreOnePage['recent']> {
  const rows = await tx
    .select({
      ...{ id: singleScores.id, at: singleScores.at, record: singleScores.recordId, chance: singleScores.chance },
      ...{ person: singleScores.person, route: singleScores.route },
      name: sql<string | null>`${singleScores.answer} ->> 'name'`,
      version: sql<number>`(${singleScores.answer} -> 'version')::integer`,
    })
    .from(singleScores)
    .where(eq(singleScores.goalId, goalId))
    .orderBy(desc(singleScores.at), desc(singleScores.id))
    .limit(6);
  return rows.map((row) => ({ ...row, band: bandOf(row.chance, bands) }));
}
/** The columns of the main table that an answer depends on, whatever the data map uses them for beside that. */
export function lookedAt(map: DataMap, recipe: Recipe): Set<string> {
  const used = map.columns.filter((c) => c.use === 'use' || c.use === 'role').map((c) => c.name);
  const named = [map.start, map.term, map.money, asksAbout(recipe)].flatMap((c) => c ?? []);
  const all = new Set([...used, ...named]);
  for (const c of [map.outcome.column, map.outcome.at]) if (c) all.delete(c);
  return all;
}
/** What a step reads of a joined table, beside its date. */
function columnsOf(step: Step, table: string): string[] {
  if (!step.on || !('table' in step) || step.table !== table) return [];
  if (step.kind === 'late') return [step.due, step.paid, step.status ?? []].flat();
  return 'column' in step ? [step.column] : [];
}
/** The columns that a record can be sent with. `called` has the ID of each table by any name it goes by. */
async function sentWith(tx: Tx, map: { main: string; joins: { table: string }[] }) {
  const wanted = [map.main, ...map.joins.map((j) => j.table)];
  const found = (await newest(tx)).filter((t) => wanted.includes(t.table.id));
  // Only among these, or a file that somebody adds later would change what other systems have to send
  const names = apart(found.map(({ table: { id, label }, source }) => ({ id, label, source: source.name })));
  const tables = found.map(
    ({ table, columns }): TableShape => ({
      table: table.id,
      name: names.get(table.id) ?? table.label,
      columns: columns.map(({ name, type }) => ({ name, type })),
    }),
  );
  const joined = tables.filter((t) => t.table !== map.main);
  const called = new Map([
    // The data map says it like this once any other table has the same name
    ...found
      .filter(({ table }) => table.id !== map.main)
      .map(({ table, source }) => [`${table.label}, from ${source.name}`.toLowerCase(), table.id] as const),
    // Unless two differ in their capitals only
    ...joined
      .filter((t) => !joined.some((o) => o !== t && o.name.toLowerCase() === t.name.toLowerCase()))
      .map((t) => [t.name.toLowerCase(), t.table] as const),
    ...joined.flatMap((t) => [[t.name, t.table] as const, [t.table, t.table] as const]),
  ]);
  return { tables, called };
}

/** Every table is said by its name, as the Guide shows it, or by its ID. */
export function sentOne(
  { tables, called: names, map }: Pick<State, 'tables' | 'called' | 'map'>,
  { record, related }: Sent,
) {
  const given = record[map.id] ?? '';
  // Without the spaces around it, as everywhere else
  const own = tidy(String(given));
  const errors: { field: string; message: string }[] = [];
  if (typeof given === 'boolean') errors.push({ field: map.id, message: 'Enter text.' });
  // It is another number by now
  if (typeof given === 'number' && !Number.isSafeInteger(Math.trunc(given)))
    errors.push({ field: map.id, message: 'Send this as text. A number this long loses its last digits.' });
  const rows = Object.entries(related).flatMap(([called, rows]) => {
    const table = names.get(called) ?? names.get(called.trim().toLowerCase());
    if (!table) errors.push({ field: called.slice(0, 300), message: 'This table is not in the data map.' });
    return table ? [{ table, rows }] : [];
  });
  const told = rows.flatMap(({ table, rows }) => (rows ? [{ table, rows }] : []));
  if (own.length > 200) errors.push({ field: map.id, message: 'An ID has at most 200 characters.' });
  if (cut(own, 200) !== own.slice(0, 200))
    errors.push({ field: map.id, message: 'This ID holds a character that cannot be kept. Leave it out.' });
  if (errors.length > 0) throw new Fault('the-record-has-problems', PUT_RIGHT, { errors: errors.slice(0, 50) });
  return {
    day: dayOf(new Date()),
    tables,
    // One without an ID is new to everybody
    one: {
      record_id: own || 'new',
      record: own ? { ...record, [map.id]: own } : record,
      related: told,
      unmatched: rows.flatMap(({ table, rows }) => (rows ? [] : [table])),
    } satisfies OneRecord,
  };
}
const PUT_RIGHT = 'Fix the fields listed and send it again.';

function said(answer: ScoreResult, { model, bands }: { model: { result: TrainResult }; bands: Bands }) {
  const facts = new Map<string, Fact>(model.result.facts.map(({ fact }) => [fact.key, fact]));
  return {
    chance: answer.probability,
    band: bandOf(answer.probability, bands),
    starting_point: answer.starting_point,
    chances: Object.entries(answer.chances ?? {}).flatMap(([days, chance]) =>
      chance === undefined ? [] : [{ days: Number(days), chance }],
    ),
    reasons: answer.reasons.map(({ fact, label, value, points }): Reason => {
      const { kind, unit } = facts.get(fact) ?? { kind: 'number', unit: 'none' };
      return { fact, label, kind, unit, value: typeof value === 'string' ? cut(value, LONG) : value, points };
    }),
    warnings: answer.warnings.map((w) => ({ ...w, message: cut(w.message, 500) })),
  };
}

/** Whether its version was tested comes from there, because answers of long ago do not say it. */
const KEPT = { at: singleScores.at, answer: singleScores.answer, tested: versionTested };
const answered = ({ at, answer, tested }: { at: Date; answer: unknown; tested: boolean }): OneScore => ({
  ...(answer as OneScore),
  ...{ at, tested },
});
/**
 * The last answer about a record: one of its own, or the one of a run if that is newer. `sent` takes those too that are
 * about values that somebody sent. Whoever may only ask for scores could make them say anything about a real client.
 */
async function lastOf(tx: Tx, goalId: string, record: string, sent: boolean) {
  const [single] = await tx
    .select({ ...KEPT, chance: singleScores.chance })
    .from(singleScores)
    .innerJoin(modelVersions, eq(modelVersions.id, singleScores.versionId))
    .where(
      and(
        eq(singleScores.goalId, goalId),
        eq(singleScores.recordId, record),
        sent ? undefined : eq(singleScores.sent, false),
      ),
    )
    .orderBy(desc(singleScores.at))
    .limit(1);
  const [last] = await tx
    .select({ at: scores.at, chance: scores.chance, run: scores.runId })
    .from(scores)
    .where(and(eq(scores.goalId, goalId), eq(scores.recordId, record)))
    .orderBy(desc(scores.at))
    .limit(1);
  return single && (!last || single.at > last.at) ? { single } : { last };
}

/** One that was kept, as it was answered. */
async function keptAs(tx: Tx, id: string): Promise<OneScore> {
  const [found] = await tx
    .select(KEPT)
    .from(singleScores)
    .innerJoin(modelVersions, eq(modelVersions.id, singleScores.versionId))
    .where(and(eq(singleScores.id, id), sql`${singleScores.at} > now() - interval '25 hours'`));
  if (!found) throw new Error('An answer that was not kept');
  return answered(found);
}

/** Gives when it was kept. */
async function keep(tx: Tx, tenant: Workspace, state: State, answer: OneScore, sent: boolean): Promise<Date> {
  const { goal: asked, model, bands } = state;
  const { id, record, chance, reasons } = answer;
  if (!id) throw new Error('An answer without an ID');
  // First, because whoever writes in the audit trail waits for whoever is writing. Two at once then tell of a high risk once
  await append(tx, tenant, {
    type: 'score.single',
    text: `One record scored with version ${model.number}`,
    goal: asked.id,
    ref: id,
    detail: { version: model.number, sent, ...(record ? { record } : {}) },
  });
  // After that, because whoever puts a version live writes there too
  await stillLive(tx, state);
  const known = record ? await lastOf(tx, asked.id, record, false) : undefined;
  let before = known?.single ?? known?.last;
  // What somebody sends about a client who is known says nothing about them, so nobody is told
  const tells = !sent || !before;
  if (record && sent && !before) before = (await lastOf(tx, asked.id, record, true)).single;
  const [kept] = await tx
    .insert(singleScores)
    .values({
      id,
      orgId: tenant.orgId,
      workspaceId: tenant.workspaceId,
      goalId: asked.id,
      versionId: model.id,
      at: sql`date_trunc('milliseconds', clock_timestamp())`,
      recordId: record,
      person: tenant.actor.id,
      route: tenant.actor.route,
      sent,
      chance,
      answer,
    })
    .returning({ at: singleScores.at });
  if (!kept) throw new Error('Nothing was kept');
  if (tells && chance >= bands.high && (!before || before.chance < bands.high))
    await emit(tx, tenant, {
      type: 'score.high',
      goal: asked.id,
      data: {
        score_id: id,
        record_id: record,
        probability: Math.round(chance * 10_000) / 10_000,
        band: 'high',
        main_reason: reasons.find((r) => r.points > 0)?.label ?? '',
        model_version: model.number,
        model_tested: answer.tested,
      },
    });
  return kept.at;
}
