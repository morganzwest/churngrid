import {
  type Bands,
  type DataMap,
  type Fact,
  Fault,
  type RowsKept,
  type Tested,
  type Value,
} from '@churngrid/contract';
import { and, asc, type Db, desc, eq, gte, isNull, lt, schema, sql, type Tx, versionTested } from '@churngrid/db';
import { append } from '@churngrid/ledger';
import { newest } from '@churngrid/maps';
import { dayOf } from '@churngrid/recipes';
import { type Goal, goal, live, version } from '@churngrid/settings';
import { type Copies, type Parts, readManifest, type Workspace } from '@churngrid/sources';
import { NoSuchFile } from '@churngrid/storage';
import { renewal } from './renewals.ts';
import { type Timeline, timelineOf } from './timeline.ts';
import { type Band, bandOf, cell, inWords, type Reason, reason, reasonsIn, WHY } from './words.ts';
import { lastJob, liveVersion, scoreAll, stopAll } from './work.ts';

const { actions, modelVersions, runs, scores } = schema;
type Run = typeof runs.$inferSelect;
type Score = typeof scores.$inferSelect;
const PAGE = 15;
const RUNS = 12;
/** As many squares as somebody can still point at. */
const SQUARES = 2_000;
/** A run can be copied as text up to here. More than that belongs in a file, over the public API. */
const COPIED = 50_000;
/** A list without scores is read out of the copy itself, as long as that takes a moment only. */
const PLAIN = 200_000;
const RELATED = 50;
/** On the timeline of one record: of each table, and of all of them together. */
const EVENTS = 1_000;
const ALL_EVENTS = 5_000;

/** One record of a run, for every list. */
export interface ScoreRow {
  id: string;
  name: string;
  owner: string | null;
  rank: number;
  chance: number;
  band: Band;
  soon: number | null;
  /** Since the run before that the same version made. Null when there is none, or this record is new. */
  change: number | null;
  money: number | null;
  value: number | null;
  reasons: Reason[];
}
export interface RunRow {
  id: string;
  at: Date;
  /** What the facts were worked out as of. */
  day: string;
  /** When the main table was copied last. */
  copied: string;
  horizon: number;
  version: number;
  /** False when nobody could test that version (FR-183). */
  tested: boolean;
  why: string;
  person: string;
  records: number;
  high: number;
  medium: number;
  /** Where the bands began on that day. */
  bands: Bands;
  value: number | null;
  /** How many of them have no amount, and are not in the value. */
  unvalued: number;
}
/** Scoring everyone, while it goes on or when the last time did not end well. */
export interface Scoring {
  working: boolean;
  /** Somebody asked it to stop. */
  stopping: boolean;
  progress: number;
  doing: string | null;
  problem: string | null;
}
interface Common {
  goal: Goal;
  /** The number of the version that is live. */
  live: number | null;
  bands: Bands;
  /** The newest run. Null as long as nobody was scored. */
  run: RunRow | null;
  scoring: Scoring;
  /** For the page, which asks again as long as this is so. */
  working: boolean;
}
export interface OverviewPage extends Common {
  /** The newest run of an earlier day that the same version made. */
  before: { day: string; high: number } | null;
  /** How well the version of the newest run did in its test. */
  test: { tenth: Tested['tenth']; low_confidence: boolean } | null;
  /** By rank. At most the first two thousand. */
  squares: (Pick<ScoreRow, 'id' | 'name' | 'owner' | 'chance' | 'band' | 'value'> & {
    /** The fact that raised it most. */
    most: string | null;
  })[];
  first: ScoreRow[];
  /** The last run of each day, oldest first. */
  trend: Pick<RunRow, 'day' | 'version' | 'records' | 'high'>[];
  /** A version that is newer than the live one, for somebody to look at. */
  newer: number | null;
  /** While there is no version: who renews next. It is not a prediction (8.1). */
  renewals: { id: string; name: string; day: string; money: number | null }[] | null;
  /** While there is no version, and the data map does not say when anybody renews. */
  undated: boolean;
}
export const SORTS = ['rank', 'name', 'chance', 'change', 'money', 'value'] as const;
export interface Wanted {
  goal?: string | undefined;
  search: string;
  band?: Band | undefined;
  owner?: string | undefined;
  /** Only those whom nobody looks after. */
  unowned?: boolean | undefined;
  sort: (typeof SORTS)[number];
  down: boolean;
  page: number;
}
export interface ClientsPage extends Common {
  rows: ScoreRow[];
  found: number;
  owners: string[];
  /** Some have nobody who looks after them. */
  unowned: boolean;
  /** The newest run of an earlier day that the same version made. */
  before: string | null;
  size: number;
}
export interface ClientPage extends Common {
  client: Omit<ScoreRow, 'reasons'> & {
    term: number | null;
    /** Every fact, the strongest push first. */
    reasons: Reason[];
    starting_point: number;
    /** For each number of days that the version can tell. */
    chances: { days: number; chance: number }[];
  };
  /** Another version may have gone live since, or nobody new is in the newest run. */
  by: RunRow;
  /** What moved since the run before, if one version made both (FR-92). */
  changed: {
    day: string;
    chance: number;
    facts: { label: string; kind: Fact['kind']; unit: Fact['unit']; from: Value; to: Value; points: number }[];
  } | null;
  /** Why there is no comparison, when there was an earlier run. */
  other: { version: number; chance: number } | null;
  past: { day: string; chance: number; version: number }[];
}
export interface ClientRows {
  /** The day of the run that the rows belong to. Null when they are not kept any more. */
  day: string | null;
  main: { column: string; value: Value; use: string }[];
  tables: {
    name: string;
    columns: string[];
    rows: Value[][];
    more: boolean;
    /** There is a date to sort them by. */
    dated: boolean;
    /** Some of its columns are not kept with a run. */
    fewer: boolean;
    /** Whether none means that there are none (FR-118). */
    known: boolean;
    byName: boolean;
  }[];
}

/** Everything the console asks about scores and scoring runs (FR-85 to FR-92). */
export class Scores {
  readonly #db: Db;
  readonly #store: Parts['store'];
  readonly #copies: Copies;
  constructor(o: { db: Db } & Pick<Parts, 'store'>, copies: Copies) {
    this.#db = o.db;
    this.#store = o.store;
    this.#copies = copies;
  }

  async overview(tenant: Workspace, goalId?: string): Promise<OverviewPage> {
    const { page, plain } = await this.#db.withTenant(tenant, async (tx) => {
      const common = await commonOf(tx, goalId);
      const { row, ...shown } = common;
      const [test] = row
        ? await tx
            .select({
              tenth: sql<Tested['tenth']>`${modelVersions.result} #> '{methods,0,tenth}'`,
              low_confidence: sql<boolean>`(${modelVersions.result} ->> 'low_confidence')::boolean`,
            })
            .from(modelVersions)
            .where(eq(modelVersions.id, row.versionId))
        : [];
      const [newer] = await tx
        .select({ number: modelVersions.number })
        .from(modelVersions)
        .where(
          and(
            eq(modelVersions.goalId, shown.goal.id),
            eq(modelVersions.stage, 'candidate'),
            sql`${modelVersions.number} > ${shown.live ?? 0}`,
          ),
        )
        .orderBy(desc(modelVersions.number))
        .limit(1);
      const top = row ? await tx.select().from(scores).where(of(row)).orderBy(asc(scores.rank)).limit(SQUARES) : [];
      const before = await earlierOf(tx, row);
      const facts = await factsOf(tx, row);
      const page: OverviewPage = {
        ...shown,
        before: before ? { day: before.day, high: await above(tx, before, shown.bands.high) } : null,
        test: test ?? null,
        squares: top.map((s) => {
          const { id, name, owner, chance, band, value, reasons } = rowOf(s, facts, shown.bands);
          return { id, name, owner, chance, band, value, most: reasons.find((r) => r.points > 0)?.label ?? null };
        }),
        first: top.slice(0, 7).map((s) => rowOf(s, facts, shown.bands)),
        trend: await trendOf(tx, shown.goal.id),
        newer: newer?.number ?? null,
        renewals: null,
        undated: false,
      };
      if (shown.live !== null || row) return { page, plain: null };
      const plain = await plainOf(tx, shown.goal.id);
      return { page: { ...page, undated: plain === 'undated' }, plain: plain === 'undated' ? null : plain };
    });
    return plain ? { ...page, renewals: await this.#renewals(tenant, plain) } : page;
  }

  async clients(tenant: Workspace, wanted: Wanted): Promise<ClientsPage> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { row, ...common } = await commonOf(tx, wanted.goal);
      if (!row) return { ...common, rows: [], found: 0, owners: [], unowned: false, before: null, size: PAGE };
      const { high, medium } = common.bands;
      const search = wanted.search.trim().toLowerCase();
      const change = sql`(${scores.chance} - ${scores.was})`;
      const by: Record<Wanted['sort'], ReturnType<typeof sql>> = {
        rank: sql`${scores.rank}`,
        name: sql`lower(coalesce(${scores.name}, ${scores.recordId}))`,
        chance: sql`${scores.chance}`,
        change,
        money: sql`${scores.money}`,
        value: sql`${scores.value}`,
      };
      const where = and(
        of(row),
        search
          ? sql`position(${search} in lower(concat_ws(' ', ${scores.name}, ${scores.recordId}, ${scores.owner}))) > 0`
          : undefined,
        wanted.band === 'high' ? gte(scores.chance, high) : undefined,
        wanted.band === 'medium' ? and(gte(scores.chance, medium), lt(scores.chance, high)) : undefined,
        wanted.band === 'low' ? lt(scores.chance, medium) : undefined,
        wanted.owner === undefined ? undefined : eq(scores.owner, wanted.owner),
        wanted.unowned ? isNull(scores.owner) : undefined,
      );
      const rows = await tx
        .select()
        .from(scores)
        .where(where)
        .orderBy(
          wanted.down ? sql`${by[wanted.sort]} desc nulls last` : sql`${by[wanted.sort]} nulls last`,
          scores.rank,
        )
        .limit(PAGE)
        .offset(wanted.page * PAGE);
      const facts = await factsOf(tx, row);
      const owners = await tx
        .selectDistinct({ owner: scores.owner })
        .from(scores)
        .where(and(of(row), sql`${scores.owner} is not null`))
        .orderBy(scores.owner)
        .limit(1000);
      return {
        ...common,
        rows: rows.map((s) => rowOf(s, facts, common.bands)),
        found: await tx.$count(scores, where),
        owners: owners.map((o) => o.owner ?? ''),
        unowned:
          owners.length > 0 &&
          (
            await tx
              .select({ id: scores.recordId })
              .from(scores)
              .where(and(of(row), isNull(scores.owner)))
              .limit(1)
          ).length > 0,
        before: (await earlierOf(tx, row))?.day ?? null,
        size: PAGE,
      };
    });
  }

  /** Opening one is written down, because it shows everything about them (FR-111). */
  async client(tenant: Workspace, form: { goal?: string | undefined; record: string }): Promise<ClientPage> {
    const found = await this.#db.withTenant(tenant, async (tx) => {
      const { row: _, ...common } = await commonOf(tx, form.goal);
      const theirs = and(eq(scores.goalId, common.goal.id), eq(scores.recordId, form.record));
      const past = await daysOf(tx, common.goal.id, form.record).limit(200);
      const [newest, earlier] = past;
      if (!newest) throw new Fault('not-found', `No ${common.goal.question.noun} with this ID was scored here.`);
      await append(tx, tenant, {
        type: 'record.viewed',
        text: 'One record opened',
        goal: common.goal.id,
        ref: form.record,
      });
      const last = await runOf(tx, newest.run);
      const [score] = await tx
        .select()
        .from(scores)
        .where(and(of(last.run), theirs));
      if (!score) throw new Error('A run without its score');
      const same = earlier && earlier.version === last.version ? (await runOf(tx, earlier.run)).run : undefined;
      return { common, past, last, score, earlier, same };
    });
    const { common, past, last, score, earlier, same } = found;
    const { run } = last;
    const [now] = await this.#copies.ofRun(tenant, { run: run.id }, form.record);
    if (!now) throw new Error('A score without its reasons');
    const reasons = reasonsIn(run.facts, now);
    const { reasons: _, ...client } = rowOf(score, run.facts, common.bands);
    return {
      ...common,
      // Each look at a client is written down, so this page is not read again and again while a run goes on
      working: false,
      client: {
        ...client,
        term: score.term,
        reasons: reasons.map((r) => reason(run.facts, r)),
        starting_point: run.startingPoint,
        chances: run.windows.map((days) => ({ days, chance: Number(now[`within_${days}`]) })),
      },
      by: headOf({ ...run, version: last.version, tested: last.tested }),
      changed:
        earlier && same
          ? {
              day: earlier.day,
              chance: earlier.chance,
              facts: await this.#moved(tenant, run, same, reasons, form.record),
            }
          : null,
      other: earlier && !same ? { version: earlier.version, chance: earlier.chance } : null,
      past: past.map(({ day, chance, version }) => ({ day, chance, version })).reverse(),
    };
  }

  async #moved(tenant: Workspace, run: Run, earlier: Run, now: [number, Value, number][], record: string) {
    const [then] = await this.#copies.ofRun(tenant, { run: earlier.id }, record);
    if (!then) return [];
    const was = new Map(reasonsIn(earlier.facts, then).map(([at, value, points]) => [at, { value, points }]));
    return now
      .map(([at, to, points]) => {
        const { label, kind, unit } = reason(run.facts, [at, to, points]);
        const old = was.get(at);
        return { label, kind, unit, from: old?.value ?? null, to, points: points - (old?.points ?? 0) };
      })
      .filter((f) => Math.abs(f.points) >= 0.1)
      .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
      .slice(0, 5);
  }

  /**
   * What the sources said about one record when it was scored last, and its rows in other tables. Written down as well,
   * because it can be asked for by itself.
   */
  async rows(tenant: Workspace, form: { goal?: string | undefined; record: string }): Promise<ClientRows> {
    const none = { day: null, main: [], tables: [] };
    try {
      return (await this.#rows(tenant, form)) ?? none;
    } catch (error) {
      // A newer run has just taken its place
      if (error instanceof NoSuchFile) return none;
      throw error;
    }
  }
  async #rows(tenant: Workspace, form: { goal?: string | undefined; record: string }): Promise<ClientRows | undefined> {
    const kept = await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      const kept = await keptOf(tx, id, form.record);
      if (kept)
        await append(tx, tenant, {
          type: 'record.viewed',
          text: 'The rows of one record opened',
          goal: id,
          ref: form.record,
        });
      return kept;
    });
    if (!kept) return;
    const { run, map } = kept;
    const names = new Map(run.tables.map((t) => [t.table, t.name]));
    const [main, ...others] = kept.rows;
    const read = ({ table }: RowsKept, most?: number) =>
      this.#copies.ofRun(tenant, { run: run.id, table }, form.record, most);
    const [own] = main ? await read(main) : [];
    if (!main || !own) return;
    const uses = new Map<string, string>(map.columns.map((c) => [c.name, c.use]));
    for (const known of [map.outcome.column, map.outcome.at]) if (known) uses.set(known, 'outcome');
    return {
      day: run.day,
      main: main.columns.map((column, i) => ({ column, value: own[`c${i}`] ?? null, use: uses.get(column) ?? 'show' })),
      tables: await Promise.all(
        others.map(async (kept, place) => {
          const join = map.joins.find((j) => j.table === kept.table);
          // They come with the newest first
          const found = await read(kept, RELATED + 1);
          return {
            name: names.get(kept.table) ?? 'A table that has gone',
            columns: kept.columns,
            rows: found.slice(0, RELATED).map((row) => kept.columns.map((_, i) => row[`c${i}`] ?? null)),
            more: found.length > RELATED,
            dated: Boolean(join?.date),
            fewer: kept.columns.length < (run.tables.find((t) => t.table === kept.table)?.columns.length ?? 0),
            known: join?.by === 'id' && own[`told_${place}`] === true,
            byName: join?.by === 'name',
          };
        }),
      ),
    };
  }

  /** Everything with a day of its own about one record, in one list (FR-147). Opening it is written down as well. */
  async timeline(tenant: Workspace, form: { goal?: string | undefined; record: string }): Promise<Timeline> {
    const today = dayOf(new Date());
    const found = await this.#db.withTenant(tenant, async (tx) => {
      const { id, question } = await goal(tx, form.goal);
      const all = await daysOf(tx, id, form.record).limit(4 * EVENTS);
      if (all.length === 0) throw new Fault('not-found', `No ${question.noun} with this ID was scored here.`);
      await append(tx, tenant, {
        type: 'record.viewed',
        text: 'The timeline of one record opened',
        goal: id,
        ref: form.record,
      });
      const done = await tx
        .select()
        .from(actions)
        .where(and(eq(actions.goalId, id), eq(actions.recordId, form.record)))
        .orderBy(desc(actions.createdAt))
        .limit(EVENTS);
      const bands = await live(tx, id, 'bands');
      if (!bands) throw new Error('A question without bands');
      return { all, done, bands: bands.body, kept: await keptOf(tx, id, form.record) };
    });
    const { all, done, bands, kept } = found;
    return timelineOf({
      today,
      bands,
      scores: all.map(({ day, chance, version }) => ({ day, chance, version })).reverse(),
      actions: done,
      kept: kept ? await this.#dated(tenant, kept, form.record) : null,
    });
  }
  async #dated(tenant: Workspace, { run, rows, map }: Kept, record: string) {
    const names = new Map(run.tables.map((t) => [t.table, t.name]));
    const read = async (kept: RowsKept, most: number) => {
      const found = await this.#copies.ofRun(tenant, { run: run.id, table: kept.table }, record, most + 1);
      return {
        cut: found.length > most,
        rows: found.slice(0, most).map((r) => kept.columns.map((_, i) => r[`c${i}`] ?? null)),
      };
    };
    const [main, ...others] = rows;
    if (!main) return null;
    try {
      const [own] = (await read(main, 1)).rows;
      if (!own) return null;
      return {
        map,
        main: Object.fromEntries(main.columns.map((column, i) => [column, own[i] ?? null])),
        tables: await Promise.all(
          others.map(async (kept) => ({
            table: kept.table,
            name: names.get(kept.table) ?? 'A table that has gone',
            columns: kept.columns,
            ...(await read(kept, Math.min(EVENTS, Math.ceil(ALL_EVENTS / others.length)))),
          })),
        ),
      };
    } catch (error) {
      // A newer run has just taken its place
      if (error instanceof NoSuchFile) return null;
      throw error;
    }
  }

  async runs(
    tenant: Workspace,
    form: { goal?: string | undefined; page: number },
  ): Promise<Common & { runs: RunRow[]; found: number; size: number }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { row: _, ...common } = await commonOf(tx, form.goal);
      const mine = eq(runs.goalId, common.goal.id);
      const rows = await tx
        .select(HEAD)
        .from(runs)
        .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
        .where(mine)
        .orderBy(desc(runs.at), desc(runs.id))
        .limit(RUNS)
        .offset(form.page * RUNS);
      return {
        ...common,
        runs: rows.map(headOf),
        found: await tx.$count(runs, mine),
        size: RUNS,
      };
    });
  }
  async run(tenant: Workspace, form: { run: string }): Promise<{ run: RunRow; first: ScoreRow[] }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { run, ...by } = await runOf(tx, form.run);
      const first = await tx.select().from(scores).where(of(run)).orderBy(asc(scores.rank)).limit(8);
      return { run: headOf({ ...run, ...by }), first: first.map((s) => rowOf(s, run.facts, run)) };
    });
  }
  /** As text for a spreadsheet. It is written down, because the names leave ChurnGrid with it. */
  async copy(tenant: Workspace, form: { run: string }): Promise<{ csv: string; rows: number; all: number }> {
    return this.#db.withTenant(tenant, async (tx) => {
      const { run, version, tested } = await runOf(tx, form.run);
      const rows = await tx.select().from(scores).where(of(run)).orderBy(asc(scores.rank)).limit(COPIED);
      await append(tx, tenant, {
        type: 'scores.copied',
        text: 'A scoring run copied as CSV',
        goal: run.goalId,
        ref: run.id,
        detail: { rows: rows.length, all: run.records },
      });
      const lines = rows.map((s) =>
        [
          cell(s.recordId),
          cell(s.name ?? ''),
          s.chance.toFixed(4),
          bandOf(s.chance, run),
          s.value?.toFixed(2) ?? '',
          cell(inWords(s.reasons.map((r) => reason(run.facts, r)))),
          version,
          tested ? 'yes' : 'no',
          run.day,
          run.copied,
        ].join(','),
      );
      const head =
        'record_id,name,probability,band,value_at_risk,main_reasons_in_points,model_version,model_tested,worked_out_as_of,copied_on';
      return { csv: [head, ...lines].join('\r\n'), rows: rows.length, all: run.records };
    });
  }

  async scoreEveryone(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      const { id } = await goal(tx, form.goal);
      if (!(await liveVersion(tx, id))) throw new Fault('not-allowed', 'Put a version live first.');
      const last = await lastJob(tx, id);
      if (last && isOpen(last.status)) throw new Fault('not-allowed', 'Everyone is being scored already.');
      await append(tx, tenant, { type: 'scores.run', text: 'Scoring everyone was started', goal: id });
      await scoreAll(tx, tenant, id, 'hand');
    });
  }
  /** Every long task can be stopped (FR-2). The scores before it stay. */
  async stop(tenant: Workspace, form: { goal: string }): Promise<void> {
    await this.#db.withTenant(tenant, async (tx) => {
      await stopAll(tx, tenant, this.#store, await goal(tx, form.goal));
    });
  }

  async #renewals(tenant: Workspace, { table, at, map, columns }: Plain): Promise<OverviewPage['renewals']> {
    const { rows, key, parts } = await readManifest(this.#store, tenant, table, at);
    if (rows > PLAIN) return null;
    const today = dayOf(new Date());
    const all = [];
    for await (const row of this.#copies.each(tenant, { table, key, parts }, columns)) {
      const [id, start, term] = [row[map.id], row[map.start], Number(row[map.term])];
      const { outcome } = map;
      const over =
        outcome.kind === 'date'
          ? row[outcome.column] && String(row[outcome.column]) <= today
          : row[outcome.column] === true;
      if (id === null || id === undefined || typeof start !== 'string' || !(term >= 1) || over) continue;
      const day = renewal(start, Math.round(term), today);
      const money = map.money === null ? null : Number(row[map.money] ?? Number.NaN);
      if (day)
        all.push({
          id: String(id),
          name: String((map.name && row[map.name]) || id),
          day,
          money: money === null || Number.isNaN(money) ? null : money,
        });
    }
    return all.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(0, 8);
  }
}

const isOpen = (status: string) => status === 'waiting' || status === 'running';
const of = (run: Pick<Run, 'id' | 'at'>) => and(eq(scores.at, run.at), eq(scores.runId, run.id));
const above = (tx: Tx, run: Pick<Run, 'id' | 'at'>, high: number) =>
  tx.$count(scores, and(of(run), gte(scores.chance, high)));

type Newest = Pick<Run, 'id' | 'at' | 'versionId' | 'before'>;
/** What the reasons in a list are written with. */
async function factsOf(tx: Tx, run: Newest | null): Promise<Fact[]> {
  if (!run) return [];
  const [found] = await tx.select({ facts: runs.facts }).from(runs).where(eq(runs.id, run.id));
  return found?.facts ?? [];
}
/** The newest run of an earlier day, if the same version made it. */
async function earlierOf(tx: Tx, run: Newest | null) {
  if (!run?.before) return;
  const [found] = await tx
    .select({ id: runs.id, at: runs.at, day: runs.day })
    .from(runs)
    .where(eq(runs.id, run.before));
  return found;
}

async function commonOf(tx: Tx, goalId?: string): Promise<Common & { row: Newest | null }> {
  const question = await goal(tx, goalId);
  const [now] = await tx
    .select({ number: modelVersions.number })
    .from(modelVersions)
    .where(and(eq(modelVersions.goalId, question.id), eq(modelVersions.stage, 'live')));
  const bands = await live(tx, question.id, 'bands');
  if (!bands) throw new Error('A question without bands');
  const [last] = await tx
    .select({ ...HEAD, versionId: runs.versionId, before: runs.before })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(eq(runs.goalId, question.id))
    .orderBy(desc(runs.at), desc(runs.id))
    .limit(1);
  const job = await lastJob(tx, question.id);
  const working = job !== undefined && isOpen(job.status);
  const run = last ? headOf(last) : null;
  // The bands may have been moved since. What everybody sees now goes by the ones of now
  if (run && last && (last.high !== bands.body.high || last.medium !== bands.body.medium)) {
    run.high = await above(tx, last, bands.body.high);
    run.medium = (await above(tx, last, bands.body.medium)) - run.high;
  }
  return {
    goal: question,
    live: now?.number ?? null,
    bands: bands.body,
    run,
    scoring: {
      working,
      stopping: working && job.cancelAsked,
      progress: working ? job.progress : 0,
      doing: working ? job.doing : null,
      problem: job?.status === 'failed' ? (job.problem ?? 'It stopped half way.') : null,
    },
    working,
    row: last ?? null,
  };
}

/** What a list of runs needs. Beside it, a run has every fact and column. */
const HEAD = {
  id: runs.id,
  at: runs.at,
  day: runs.day,
  copied: runs.copied,
  horizon: runs.horizon,
  why: runs.why,
  person: runs.person,
  records: runs.records,
  highRecords: runs.highRecords,
  mediumRecords: runs.mediumRecords,
  high: runs.high,
  medium: runs.medium,
  value: runs.value,
  unvalued: runs.unvalued,
  version: modelVersions.number,
  tested: versionTested,
};
type By = Pick<RunRow, 'version' | 'tested'>;
const headOf = (run: Pick<Run, Exclude<keyof typeof HEAD, keyof By>> & By): RunRow => ({
  id: run.id,
  at: run.at,
  day: run.day,
  copied: run.copied,
  horizon: run.horizon,
  version: run.version,
  tested: run.tested,
  why: WHY[run.why],
  person: run.person,
  records: run.records,
  high: run.highRecords,
  medium: run.mediumRecords,
  bands: { high: run.high, medium: run.medium },
  value: run.value,
  unvalued: run.unvalued,
});
const rowOf = (s: Score, facts: Fact[], bands: Bands): ScoreRow => ({
  id: s.recordId,
  name: s.name ?? s.recordId,
  owner: s.owner,
  rank: s.rank,
  chance: s.chance,
  band: bandOf(s.chance, bands),
  soon: s.soon,
  change: s.was === null ? null : s.chance - s.was,
  money: s.money,
  value: s.value,
  reasons: s.reasons.map((r) => reason(facts, r)),
});

async function runOf(tx: Tx, id: string): Promise<{ run: Run } & By> {
  const [found] = await tx
    .select({ run: runs, version: modelVersions.number, tested: versionTested })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(eq(runs.id, id));
  if (!found) throw new Fault('not-found', 'There is no such run here.');
  return found;
}
/** One point for each day, the last run of it, the newest first. */
const daysOf = (tx: Tx, goalId: string, record: string) =>
  tx
    .selectDistinctOn([runs.day], {
      run: runs.id,
      day: runs.day,
      chance: scores.chance,
      version: modelVersions.number,
    })
    .from(scores)
    .innerJoin(runs, eq(runs.id, scores.runId))
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(and(eq(scores.goalId, goalId), eq(scores.recordId, record)))
    .orderBy(desc(runs.day), desc(scores.at));

interface Kept {
  run: Run;
  rows: RowsKept[];
  map: DataMap;
}
/** The rows of the newest run, if this record was in it, and the data map that they were read with. */
async function keptOf(tx: Tx, goalId: string, record: string): Promise<Kept | undefined> {
  const [run] = await tx.select().from(runs).where(eq(runs.goalId, goalId)).orderBy(desc(runs.at)).limit(1);
  if (!run?.rows) return;
  const [scored] = await tx
    .select({ id: scores.recordId })
    .from(scores)
    .where(and(of(run), eq(scores.recordId, record)));
  if (!scored) return;
  const [made] = await tx
    .select({ mapNumber: schema.datasets.mapNumber })
    .from(modelVersions)
    .innerJoin(schema.datasets, eq(schema.datasets.id, modelVersions.datasetId))
    .where(eq(modelVersions.id, run.versionId));
  const map = made && (await version(tx, goalId, 'map', made.mapNumber))?.body.map;
  return map && { run, rows: run.rows, map };
}
async function trendOf(tx: Tx, goalId: string): Promise<OverviewPage['trend']> {
  const rows = await tx
    .selectDistinctOn([runs.day], {
      day: runs.day,
      version: modelVersions.number,
      records: runs.records,
      high: runs.highRecords,
    })
    .from(runs)
    .innerJoin(modelVersions, eq(modelVersions.id, runs.versionId))
    .where(eq(runs.goalId, goalId))
    .orderBy(desc(runs.day), desc(runs.at))
    .limit(90);
  return rows.reverse();
}

interface Plain {
  table: string;
  /** The copy that its list of parts is with. */
  at: string;
  map: { id: string; name: string | null; money: string | null; start: string; term: string; outcome: Outcome };
  columns: string[];
}
type Outcome = NonNullable<Awaited<ReturnType<typeof live<'map'>>>>['body']['map']['outcome'];
/** What the list by renewal date is read out of. It is undated when the data map does not say when anybody renews. */
async function plainOf(tx: Tx, goalId: string): Promise<Plain | 'undated' | null> {
  const map = (await live(tx, goalId, 'map'))?.body.map;
  if (!map) return null;
  if (!map.start || !map.term) return 'undated';
  const { id, name, money, start, term, outcome } = map;
  const table = (await newest(tx)).find((t) => t.table.id === map.main);
  const columns = [...new Set([id, name, money, start, term, outcome.column].filter((c) => c !== null))];
  if (!table || columns.some((c) => !table.columns.some((t) => t.name === c))) return null;
  return { table: map.main, at: table.kept.at, map: { id, name, money, start, term, outcome }, columns };
}
