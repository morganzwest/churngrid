import { type Bands, Fault, type Recipe, type Step, type TrainResult } from '@churngrid/contract';
import { and, type Db, desc, eq, schema, sql, type Tx } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { type MapNow, mapsNow } from '@churngrid/maps';
import { type Band, bandOf, cell, liveVersion } from '@churngrid/scores';
import { type Goal, goal, live, version } from '@churngrid/settings';
import type { Copies, Parts, Workspace } from '@churngrid/sources';
import { joinedOf } from './joined.ts';
import { evenly, fromStep, type Lean, leaning, stepsOf } from './leaning.ts';
import { Looking, type Looks } from './looking.ts';
import {
  type HealthSource,
  type Idea,
  ideasFor,
  inOrder,
  isLate,
  type Lost,
  lookedAt,
  type Problem,
  problemsOf,
} from './problems.ts';

const { runs, scores, sources } = schema;
const PAGE = 12;
/** Rows in one file for a spreadsheet, as of a scoring run. */
const COPIED = 50_000;

export interface HealthPage {
  goal: Goal;
  /** The number of the version that is live, which the order goes by, and of the data map it was trained with. */
  live: { number: number; map: number } | null;
  /** Null as long as no data map is saved to check anything against. */
  found: {
    /** The number of the newest data map. */
    map: number;
    problems: Omit<Problem, 'score'>[];
    sources: (Omit<HealthSource, 'problem' | 'kind'> & { late: boolean })[];
    /** Cells that facts are made from, and rows of joined tables. Null when there are none, or none were counted. */
    cells: { all: number; filled: number } | null;
    rows: { all: number; matched: number } | null;
    /** Joined tables whose rows could not be counted. */
    uncounted: string[];
    /** Those that only the live version matches in this way. Nobody counts for it any more. */
    unchecked: string[];
    /** The main table, if it is too large to look at each of its rows. */
    large: string | null;
    /** Kinds of data that nothing here looks like. */
    ideas: Idea[];
  } | null;
  /** Rows are being counted, so some of it may still be missing. */
  working: boolean;
}
interface Concerned {
  id: string;
  name: string;
  owner: string | null;
  /** From the newest scoring run, if it scored them. */
  risk: { chance: number; band: Band } | null;
}
export interface ConcernedPage {
  rows: Concerned[];
  bands: Bands | null;
  found: number;
  size: number;
}
/** Without a column it is about whoever is there more than once. Without a map it is the newest. */
interface Which {
  goal?: string | undefined;
  map?: number | undefined;
  column?: string | undefined;
}
interface Checked extends Omit<MapNow, 'lost'> {
  lost: Lost[];
  leans: Lean[];
  /** With its own recipe, or only with the newest one. */
  dedupes: boolean | 'newest';
  tidies: boolean | 'newest';
  /** What was seen in the main table. Null when it is too large, or gone. */
  looks: Looks | null;
}

/** What is wrong with the data a question uses, and which fix would help most (FR-148). */
export class Health {
  readonly #o: { db: Db } & Pick<Parts, 'store'>;
  readonly #looking: Looking;
  constructor(o: { db: Db } & Pick<Parts, 'store'>, copies: Copies) {
    this.#o = o;
    this.#looking = new Looking(copies);
  }

  async page(tenant: Workspace, goalId?: string): Promise<HealthPage> {
    const now = new Date();
    const { question, running, maps, known, counting } = await this.#checked(tenant, goalId);
    const newest = maps.at(-1);
    const page = {
      goal: question,
      live: running && { number: running.version.number, map: running.dataset.mapNumber },
      working: counting,
    };
    if (!newest) return { ...page, found: null };
    const usedBy = (of: Checked[]) => {
      const ids = new Set(of.flatMap((m) => m.tables.map((t) => t.source.id)));
      return known.filter((s) => ids.has(s.id));
    };
    const missing = (m: Checked) =>
      counting || !m.map ? [] : m.tables.slice(1).flatMap((t) => (m.joined.has(t.id) ? [] : [t.label]));
    const uncounted = missing(newest);
    const found = maps.flatMap((m) =>
      problemsOf({
        ...{ now, question: question.question, map: m.map, number: m.number, guessed: m.guessed },
        ...{ dedupes: m.dedupes, seen: m.looks, leans: m.leans, lost: m.lost },
        sources: usedBy([m]),
        tables: m.tables.map((t) => ({ ...t, source: t.source.id })),
        joined: joinedOf(m, newest),
      }),
    );
    const { map, guessed, tables, looks } = newest;
    const [main] = tables;
    const columns = map && !guessed ? lookedAt(map, newest.leans) : [];
    const each = looks?.active ?? main?.rows ?? 0;
    const blank = columns.reduce((sum, name) => {
      const counted = main?.columns.find((c) => c.name === name)?.blank ?? 0;
      return sum + (looks ? (looks.blank.get(name)?.length ?? 0) : counted);
    }, 0);
    const joined = [...joinedOf(newest, newest).values()];
    const rows = joined.reduce((n, r) => n + r.rows, 0);
    return {
      ...page,
      found: {
        map: newest.number,
        problems: inOrder(found).map(({ score: _, ...problem }) => problem),
        sources: usedBy(maps).map((s) => {
          const { id, name, status, syncedAt, every } = s;
          return { id, name, status, syncedAt, every, late: isLate(s, now) };
        }),
        cells:
          columns.length > 0 && each > 0 ? { all: columns.length * each, filled: columns.length * each - blank } : null,
        rows: rows > 0 ? { all: rows, matched: joined.reduce((n, r) => n + r.found, 0) } : null,
        uncounted,
        unchecked: maps.slice(0, -1).flatMap((m) => missing(m).filter((label) => !uncounted.includes(label))),
        large: map && !guessed && main && !looks ? main.label : null,
        ideas: ideasFor(maps.flatMap((m) => m.tables)),
      },
    };
  }

  /** Who has nothing in a column, or is there more than once. The riskiest first. */
  async concerned(tenant: Workspace, form: Which & { page: number }): Promise<ConcernedPage> {
    const { rows, bands } = await this.#concerned(tenant, form);
    const from = form.page * PAGE;
    return { rows: rows.slice(from, from + PAGE), bands, found: rows.length, size: PAGE };
  }
  /** As text for a spreadsheet, for whoever fills in the gaps. It is written down, because the names leave ChurnGrid. */
  async copy(tenant: Workspace, form: Which): Promise<{ csv: string; rows: number; all: number }> {
    const { rows: all, question } = await this.#concerned(tenant, form);
    const rows = all.slice(0, COPIED);
    const many = { rows: rows.length, all: all.length };
    const { nouns } = question.question;
    await this.#o.db.withTenant(tenant, (tx) =>
      append(tx, tenant, {
        type: 'data.copied',
        text: `A list copied as CSV: ${nouns} ${form.column ? 'with a gap in one column' : 'that appear more than once'}`,
        goal: question.id,
        detail: many,
      }),
    );
    const lines = rows.map((r) => [r.id, r.name, r.owner ?? ''].map(cell).join(','));
    return { csv: ['record_id,name,account_manager', ...lines].join('\r\n'), ...many };
  }

  async #concerned(tenant: Workspace, { goal: goalId, column, map }: Which) {
    const { question, maps } = await this.#checked(tenant, goalId);
    const looks = (map === undefined ? maps.at(-1) : maps.find((m) => m.number === map))?.looks;
    const ids = column === undefined ? looks?.repeated : looks?.blank.get(column);
    if (!looks || !ids?.length) throw new Fault('not-found', 'Nobody is on this list any more. Load the page again.');
    const { bands, chances } = await this.#o.db.withTenant(tenant, (tx) => chancesOf(tx, question.id, ids));
    const rows: Concerned[] = ids.map((id) => {
      const { name, owner } = looks.who.get(id) ?? { name: id, owner: null };
      const chance = chances.get(id);
      return { id, name, owner, risk: bands && chance !== undefined ? { chance, band: bandOf(chance, bands) } : null };
    });
    rows.sort((a, b) => (b.risk?.chance ?? -1) - (a.risk?.chance ?? -1) || (a.id < b.id ? -1 : 1));
    return { question, bands, rows };
  }

  /** The data map that the live version was trained with, if there is one, and then the newest. */
  async #checked(tenant: Workspace, goalId?: string) {
    const now = await mapsNow(this.#o, tenant, async (tx) => {
      const question = await goal(tx, goalId);
      const running = (await liveVersion(tx, question.id)) ?? null;
      return {
        ...{ question, running, goalId: question.id, number: running?.dataset.mapNumber ?? null },
        recipe: (await live(tx, question.id, 'recipe'))?.body ?? null,
        leans: running && (await leansOf(tx, question.id, running)),
        known: await tx.select().from(sources),
      };
    });
    const maps: Checked[] = [];
    const newest = now.maps.at(-1);
    const isOn = (recipe: Recipe | null, kind: Step['kind']) =>
      !recipe || recipe.steps.some((s) => s.kind === kind && s.on);
    // Without a company number there are no facts out of it, and the rest goes on
    const inSteps = newest ? lostTo(now.recipe, newest).filter((l) => l.kind !== 'companies') : [];
    const among = (list: { table: string; column: string | null }[], l: { table: string; column: string | null }) =>
      list.some((other) => other.table === l.table && other.column === l.column);
    for (const m of now.maps) {
      const [main] = m.tables;
      const runs = m.number === now.number;
      const own = runs ? (now.leans?.recipe ?? null) : now.recipe;
      const leans = now.leans?.leans ?? (m.map && main ? evenly(m.map, own, main.columns) : []);
      const dedupes = isOn(own, 'dedupe') || (runs && isOn(now.recipe, 'dedupe') && 'newest');
      const tidies = isOn(own, 'tidy_ids') || (runs && isOn(now.recipe, 'tidy_ids') && 'newest');
      // What the newest settings have lost as well is put right there first
      const page = (l: { table: string; column: string | null }) =>
        among(newest?.lost ?? [], l) ? 'map' : among(inSteps, l) ? 'recipe' : 'train';
      const all = [...m.lost, ...lostTo(own, m), ...(m === newest ? inSteps : [])];
      const lost = all
        .filter((l, n) => all.findIndex((other) => among([other], l)) === n)
        .map((l) => ({ ...l, page: page(l), stops: runs && (among(m.lost, l) || among(lostTo(own, m), l)) }) as const);
      const looks =
        m.map && main && !m.guessed
          ? await this.#looking.at(
              tenant,
              { ...main, source: main.source.id },
              m.map,
              lookedAt(m.map, leans),
              dedupes === true,
            )
          : null;
      maps.push({ ...m, lost, leans, dedupes, tidies, looks });
    }
    return { ...now, maps };
  }
}

/** Columns that a step of the recipe needs and its table no longer has. The data map knows nothing of them. */
function lostTo(
  recipe: Recipe | null,
  { map, tables }: MapNow,
): { table: string; label: string; column: string; kind: Step['kind'] }[] {
  if (!map) return [];
  const needs = stepsOf(recipe, map).flatMap((s) => fromStep(s, map).map((from) => ({ ...from, kind: s.kind })));
  return needs.flatMap(({ table: id, column, kind }) => {
    const table = tables.find((t) => t.id === id);
    if (!table || column === null || table.columns.some((c) => c.name === column)) return [];
    return [{ table: id, label: table.label, column, kind }];
  });
}

/** What the live version leans on, by its own data map and recipe. */
async function leansOf(
  tx: Tx,
  goalId: string,
  running: NonNullable<Awaited<ReturnType<typeof liveVersion>>>,
): Promise<{ leans: Lean[]; recipe: Recipe }> {
  const { facts, drives } = running.version.result as TrainResult;
  const map = await version(tx, goalId, 'map', running.dataset.mapNumber);
  const recipe = await version(tx, goalId, 'recipe', running.dataset.recipeNumber);
  if (!map || !recipe) throw new Error('A version of the settings is gone');
  const all = facts.map((f) => f.fact);
  return { leans: leaning(all, drives, recipe.body, map.body.map), recipe: recipe.body };
}

async function chancesOf(tx: Tx, goalId: string, ids: string[]) {
  const [run] = await tx
    .select({ id: runs.id, at: runs.at, bands: { high: runs.high, medium: runs.medium } })
    .from(runs)
    .where(eq(runs.goalId, goalId))
    .orderBy(desc(runs.at))
    .limit(1);
  if (!run) return { bands: null, chances: new Map<string, number>() };
  const rows = await tx
    .select({ id: scores.recordId, chance: scores.chance })
    .from(scores)
    .where(
      and(eq(scores.at, run.at), eq(scores.runId, run.id), sql`${scores.recordId} = any(${sql.param(ids)}::text[])`),
    );
  return { bands: run.bands, chances: new Map(rows.map((r) => [r.id, r.chance])) };
}
