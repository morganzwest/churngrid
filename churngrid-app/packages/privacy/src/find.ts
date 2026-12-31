import type { DataMap, Meant, Recipe, Value } from '@churngrid/contract';
import { and, desc, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { noteKey } from '@churngrid/enrich';
import { aboutOf, like, sentAs, tableNames } from '@churngrid/maps';
import { CannotDo, type Work } from '@churngrid/queue';
import type { WithEngine } from '@churngrid/recipes';
import { namedInReports, namesInReports, reportsWith } from '@churngrid/reports';
import { goals, version } from '@churngrid/settings';
import { erasedIn, type Gone, meansOne, tidyId, type Workspace } from '@churngrid/sources';
import { rulesOf } from './clear.ts';
import { copiesOf, heldOf, partsOf, rowsIn, trace } from './files.ts';
import { monthsAgo } from './kept.ts';
import {
  type Approved,
  lastJoins,
  type MapOf,
  meantIn,
  meantTogether,
  onlyApproved,
  onlyIts,
  type Reach,
  reachOf,
} from './reach.ts';
import { type Ways, waysOf } from './ways.ts';
import { placeOf } from './words.ts';

const {
  actions,
  batches,
  datasets,
  hubspotCalls,
  modelVersions,
  nameGuesses,
  nameLinks,
  recordChanges,
  runs,
  scores,
  settingDrafts,
  settingVersions,
  singleScores,
} = schema;

/** Everything that is needed to take a record out, worked out from the copies themselves. It is never written down. */
export interface Traced {
  main: string;
  id: string;
  record: string;
  ways: Ways;
  /** By question, its ID once it is tidied, if every way to write it means it there. */
  loose: Map<string, string[]>;
  /** Which IDs mean it in each question, or something that is part of it. */
  ids: Map<string, string[]>;
  /** The same for each table that has such records. */
  owners: Map<string, Map<string, string[]>>;
  /**
   * By table, each after those that were found by way of it, and so the main one last. While that one is whole, a try
   * that begins again finds the same.
   */
  tables: Map<string, Meant[]>;
  /** What no later copy may bring back. */
  gone: Gone[];
  /** Its ID, names and approved spellings, for what people have written. */
  words: string[];
  /** The columns that say who it is, as `placeOf` writes them. Only a spelling in one of them is about it. */
  identifying: Set<string>;
  name: string | null;
  /** Of its rows, for the answers that others gave about them. */
  companies: string[];
  /** Fingerprints, as answers about notes are kept under. */
  notes: string[];
  /** `cut` when there are more different ones than are shown. */
  rows: Map<string, { all: number; now: number; shown: Record<string, Value>[]; cut: boolean }>;
  /** What another system sent and no copy has replaced yet. */
  later: { table: string; record: string; given: Record<string, Value> }[];
}

interface Settings {
  maps: (MapOf & { map: DataMap })[];
  recipes: Recipe[];
}
/**
 * Every version, the newest first. A draft of a data map is nobody's decision yet, but a draft of a recipe can have asked
 * about notes. What a data map says that was saved after `until` was on nobody's screen when they confirmed.
 */
async function settingsIn(tx: Tx, until: Date | undefined): Promise<Settings> {
  const saved = await tx
    .select()
    .from(settingVersions)
    .where(inArray(settingVersions.kind, ['map', 'recipe']))
    .orderBy(desc(settingVersions.number));
  const seen = saved.filter((s) => s.kind === 'map' && (!until || s.createdAt <= until));
  const drafts = await tx.select({ kind: settingDrafts.kind, body: settingDrafts.body }).from(settingDrafts);
  const all = [...saved, ...drafts];
  return {
    maps: lastJoins(seen.map((s) => ({ goal: s.goalId, map: (s.body as { map: DataMap }).map }))),
    recipes: all.filter((s) => s.kind === 'recipe').map((s) => s.body as Recipe),
  };
}

/** Records of one table that go together: the one that was asked for, or its contracts in a question about contracts. */
interface Known {
  main: string;
  id: string;
  records: Set<string>;
  /** How many of them were followed. More can turn up by way of another table. */
  followed: number;
}
/**
 * `show` is how many rows of each table are wanted as they are. `far` hears how far it is, from 0 to 1. `until` is when
 * somebody confirmed what was found.
 */
export async function findRecord(
  o: WithEngine,
  work: Work,
  asked: { goal: string; record: string },
  {
    show = 0,
    far = () => {},
    until,
    confirmed,
  }: { show?: number; far?: (share: number) => void; until?: Date; confirmed?: Ways } = {},
): Promise<Traced> {
  const { tenant } = work;
  const { record } = asked;
  const { maps, recipes } = await o.db.withTenant(tenant, (tx) => settingsIn(tx, until));
  const map = maps.find((m) => m.goal === asked.goal)?.map;
  if (!map) throw new CannotDo('This question has no saved data map, so nothing is known about any record.');
  const { main, id } = map;
  const copies = await copiesOf(o.db, tenant);
  // The newest first, which is what people know
  const held = async (table: string) => (await heldOf(o, tenant, copies, table)).reverse();
  const namesOf = (table: string) => [...new Set(maps.flatMap((m) => (m.map.main === table && m.map.name) || []))];
  const looks = {
    companies: recipes.flatMap((r) => r.steps.flatMap((s) => (s.kind === 'companies' ? s.column : []))),
    notes: recipes.flatMap((r) => r.steps.flatMap((s) => (s.kind === 'jev' ? [[s.table, s.column] as const] : []))),
  };
  const notesOf = (table: string) => [...new Set(looks.notes.filter(([t]) => t === table).map(([, c]) => c))];

  const known = new Map<string, Known>();
  const meet = (table: string, column: string, records: string[]) => {
    const key = JSON.stringify([table, column]);
    const one = known.get(key) ?? { main: table, id: column, records: new Set(), followed: 0 };
    known.set(key, one);
    for (const r of records) one.records.add(r);
  };
  const { goals: its } = reachOf(main, id, maps);
  const ways = await waysIn(o, work, partsOf(await held(main)), { main, id, record, goals: its, confirmed });
  const tidy = ways.every ? [tidyId(record)] : [];
  meet(main, id, ways.ids);
  const tables = new Map<string, Meant[]>([[main, [{ column: id, exact: ways.ids, tidy }]]]);
  /** Which tables were found by way of each. */
  const after = new Map<string, Set<string>>();
  const found = new Map<string, Awaited<ReturnType<typeof rowsIn>> & { all: number; now: number }>();
  const looked = new Map<string, string>();
  const gone: Traced['gone'] = [];
  const owners = new Map<string, Map<string, string[]>>();
  const words = new Set(ways.ids);

  /** Finds the rows about it in one table, and whose records they are in other questions. */
  const look = async (table: string) => {
    const meant = tables.get(table) ?? [];
    const what = JSON.stringify(meant);
    if (looked.get(table) === what) return;
    looked.set(table, what);
    const reached = [...tables.keys()];
    const others = maps
      .filter((m) => m.map.main === table && !(table === main && m.map.id === id))
      .map((m) => m.map.id);
    const lists = await held(table);
    const files = partsOf(lists);
    const result = await rowsIn(o, work, files, {
      ...{ key: null, meant, show, notes: notesOf(table) },
      tell: table === main ? [...new Set([...namesOf(main), ...looks.companies])] : [],
    });
    // The parts of the newest copy, which is what people know
    const last = copies.findLast((c) => c.tables[table])?.tables[table]?.at;
    const newest = new Set(partsOf(lists.filter((h) => h.at === last)).map((f) => JSON.stringify(f.item)));
    const count = (some: (at: number) => boolean) =>
      files.reduce((n, _, i) => n + (some(i) ? (result.files[i]?.erased ?? 0) : 0), 0);
    found.set(table, {
      ...result,
      all: count(() => true),
      now: count((i) => newest.has(JSON.stringify(files[i]?.item))),
    });
    if (others.length > 0) {
      const traced = await trace(o, work, files, { meant, columns: [...new Set(others)] });
      // One that rows of others have too is not only about this record
      for (const { column, exact } of onlyIts(traced.own, traced.shared)) meet(table, column, exact);
    }
    far(Math.min(0.9, looked.size / (reached.length + 1)));
  };
  /** Finds the tables that have rows about some records of one table. */
  const follow = async (one: Known) => {
    const records = [...one.records];
    one.followed = records.length;
    const reach = reachOf(one.main, one.id, maps);
    const those = owners.get(one.main) ?? new Map<string, string[]>();
    owners.set(one.main, those);
    for (const goal of reach.goals) those.set(goal, [...new Set([...(those.get(goal) ?? []), ...records])]);
    if (ways.stray && one.main === main && one.id === id) {
      gone.push({ table: main, column: id, own: true, exact: records, tidy: [] });
      return;
    }
    const traced = await trace(o, work, partsOf(await held(one.main)), {
      meant: [{ column: one.id, exact: records, tidy: [] }],
      columns: [...new Set([one.id, ...namesOf(one.main), ...reach.joins.map((j) => j.main)])],
    });
    const others = onlyIts(traced.own, traced.shared);
    const own = ownIds(others, one.id, records);
    if (one.main === main && one.id === id) own.tidy = [...own.tidy, ...tidy];
    const its = [...others.filter((m) => m.column !== one.id), own];
    const approved = await o.db.withTenant(tenant, (tx) => approvedFor(tx, one, reach, records));
    for (const { name } of approved) words.add(name);
    gone.push(...goneOf(one, records, reach, its));
    for (const [table, meant] of meantIn(reach, its, approved)) {
      // Rows of the main table are only ever this one's, whatever else they have in common
      if (table === main) continue;
      tables.set(table, meantTogether(tables.get(table) ?? [], meant));
      after.set(one.main, (after.get(one.main) ?? new Set()).add(table));
    }
  };
  await look(main);
  for (;;) {
    const next = [...known.values()].find((k) => k.followed < k.records.size);
    if (!next) break;
    await follow(next);
    for (const table of tables.keys()) await look(table);
  }

  const order: [string, Meant[]][] = [];
  const walked = new Set<string>();
  const walk = (table: string) => {
    if (walked.has(table)) return;
    walked.add(table);
    for (const next of after.get(table) ?? []) walk(next);
    order.push([table, tables.get(table) ?? []]);
  };
  walk(main);
  gone.push({ table: main, column: id, own: true, exact: [], tidy });
  // Also the columns that they are joined by now, whatever becomes of the data map
  for (const [table, meant] of order) for (const m of meant) if (table !== main) gone.push({ table, own: true, ...m });
  const told = (columns: string[]) => columns.flatMap((c) => found.get(main)?.told.get(c) ?? []);
  const later = await o.db.withTenant(tenant, (tx) => sentAbout(tx, tables));
  const said = (table: string, columns: string[]) =>
    later.flatMap(({ table: of, given }) => (of === table ? columns.flatMap((c) => given[c] ?? []) : [])).map(String);
  for (const name of [...told(namesOf(main)), ...said(main, namesOf(main))]) words.add(name);
  const ids = idsOf(owners);
  // Reports still have its name when no copy does
  for (const name of await namesInReports(o, tenant, ids)) words.add(name);
  return {
    ...{ main, id, record, ways, loose: new Map(ways.every ? its.map((goal) => [goal, tidy]) : []) },
    ...{ tables: new Map(order), gone: once(gone), later },
    owners,
    ids,
    words: [...words],
    identifying: new Set([
      ...[...tables].flatMap(([table, meant]) => meant.map((m) => placeOf(table, m.column))),
      ...[...known.values()].flatMap((k) => [k.id, ...namesOf(k.main)].map((c) => placeOf(k.main, c))),
    ]),
    name: told(namesOf(main))[0] ?? said(main, namesOf(main))[0] ?? null,
    companies: [...told(looks.companies), ...said(main, looks.companies)],
    notes: [
      ...[...found.values()].flatMap((f) => f.notes),
      ...looks.notes.flatMap(([table, column]) => said(table, [column]).map(noteKey)),
    ],
    rows: new Map(
      order.flatMap(([table]) => {
        const f = found.get(table);
        return f ? [[table, { all: f.all, now: f.now, shown: f.shown, cut: f.cut }] as const] : [];
      }),
    ),
  };
}
/** Which ways to write the ID mean this record (`waysOf`), from everything that is kept here. */
async function waysIn(
  o: WithEngine,
  work: Work,
  files: Parameters<typeof rowsIn>[2],
  asked: { main: string; id: string; record: string; goals: string[]; confirmed: Ways | undefined },
): Promise<Ways> {
  const { main, id, record, goals, confirmed } = asked;
  const { sent, erased } = await o.db.withTenant(work.tenant, async (tx) => {
    // Every copy and every run since then is still here
    const { copyMonths, runMonths } = await rulesOf(tx);
    const since = monthsAgo(new Date(), Math.min(copyMonths, runMonths));
    return {
      sent: await sentAs(tx, { table: main, id: record, since }),
      erased: await erasedIn(tx, o.vault, work.tenant, { table: main, column: id }),
    };
  });
  const meant = [{ column: id, exact: [], tidy: [tidyId(record)] }];
  const { told } = await rowsIn(o, work, files, { key: null, meant, tell: [id] });
  const copies = told.get(id) ?? [];
  // Most have one ID, and some are two records already. The runs have nothing to say about either
  const others = [...copies, ...sent.map((s) => s.id)].some((one) => one !== record);
  const unsure = copies.length === 0 ? sent.length > 0 : copies.length === 1 && others;
  const its = unsure ? await inRuns(o, work.tenant, goals, record) : [];
  const kept =
    copies.length === 0 || confirmed?.every
      ? await o.db.withTenant(work.tenant, (tx) => keptAs(tx, goals, record))
      : [];
  return waysOf(
    record,
    { copies, runs: its, sent, kept },
    { ...(erased && { erased }), ...(confirmed && { confirmed }) },
  );
}
/** Every way in which the last run of each day has an ID. A few runs at a time, because each has everybody in it. */
async function inRuns(o: WithEngine, tenant: Workspace, goals: string[], id: string): Promise<string[]> {
  const all = await o.db.withTenant(tenant, (tx) =>
    tx
      .selectDistinctOn([runs.goalId, runs.day], { id: runs.id })
      .from(runs)
      .where(inArray(runs.goalId, goals))
      .orderBy(runs.goalId, runs.day, desc(runs.at)),
  );
  const found = new Set<string>();
  for (let from = 0; from < all.length; from += 10) {
    const some = all.slice(from, from + 10).map((r) => r.id);
    const rows = await o.db.withTenant(tenant, (tx) =>
      tx
        .selectDistinct({ id: scores.recordId })
        .from(scores)
        .where(and(inArray(scores.goalId, goals), inArray(scores.runId, some), like(scores.recordId, id))),
    );
    for (const row of rows) found.add(row.id);
  }
  return [...found].filter((one) => tidyId(one) === tidyId(id));
}
/** Every way in which an ID is written in one table of these questions. Each different one is tidied once, not each row. */
async function writtenIn(
  tx: Tx,
  table: typeof singleScores | typeof actions | typeof hubspotCalls,
  goals: string[],
  id: string,
): Promise<string[]> {
  const found = await tx.execute<{ id: string }>(sql`
    with written as materialized (
      select distinct ${table.recordId} as id from ${table} where ${inArray(table.goalId, goals)}
    ) select id from written where ${like(sql`id`, id)}`);
  return found.map((r) => r.id).filter((one) => tidyId(one) === tidyId(id));
}
async function keptAs(tx: Tx, goals: string[], id: string): Promise<string[]> {
  const all = [];
  for (const table of [singleScores, actions, hubspotCalls]) all.push(...(await writtenIn(tx, table, goals, id)));
  return all;
}
/** With what was scored since it was looked for. Once it is blocked, nothing more is kept. */
export async function withLate(o: WithEngine, tenant: Workspace, record: Traced): Promise<Traced> {
  const goals = [...record.loose.keys()];
  if (goals.length === 0) return record;
  const late = await o.db.withTenant(tenant, (tx) => keptAs(tx, goals, record.record));
  const ids = new Map(record.ids);
  for (const goal of goals) ids.set(goal, [...new Set([...(ids.get(goal) ?? []), ...late])]);
  return { ...record, ids };
}
const idsOf = (owners: Traced['owners']) => {
  const ids = new Map<string, string[]>();
  for (const [goal, its] of [...owners.values()].flatMap((o) => [...o]))
    ids.set(goal, [...new Set([...(ids.get(goal) ?? []), ...its])]);
  return ids;
};
const once = <T>(all: T[]): T[] => [...new Map(all.map((one) => [JSON.stringify(one), one])).values()];

/** Records with exactly this name in the main table, in a report or sent by another system. People ask by name, and the page takes an ID (FR-152). */
export async function idsNamed(o: WithEngine, work: Work, asked: { goal: string; name: string }): Promise<string[]> {
  const map = await o.db.withTenant(work.tenant, async (tx) => (await version(tx, asked.goal, 'map'))?.body.map);
  const reported = await namedInReports(o, work.tenant, asked);
  if (!map?.name) return reported;
  const meant = [{ column: map.name, exact: [asked.name], tidy: [] }];
  const sent = await o.db.withTenant(work.tenant, (tx) => sentAbout(tx, new Map([[map.main, meant]])));
  const copies = await copiesOf(o.db, work.tenant);
  const { told } = await rowsIn(o, work, partsOf(await heldOf(o, work.tenant, copies, map.main)), {
    ...{ key: null, meant },
    tell: [map.id],
  });
  const given = sent.flatMap((s) => s.given[map.id] ?? []).map(String);
  return [...new Set([...(told.get(map.id) ?? []), ...given, ...reported])];
}

/** What another system sent about it, and no copy has replaced yet. */
export async function sentAbout(tx: Tx, tables: Traced['tables']): Promise<Traced['later']> {
  const rows = await tx
    .select({ table: recordChanges.tableId, record: recordChanges.recordId, given: recordChanges.given })
    .from(recordChanges)
    .where(inArray(recordChanges.tableId, [...tables.keys()]));
  return rows.filter(({ table, given }) => meansOne(given, tables.get(table) ?? []));
}
const ownIds = (its: Meant[], id: string, records: string[]): Meant => ({
  column: id,
  exact: records,
  tidy: its.find((m) => m.column === id)?.tidy ?? [],
});

/** What no later copy may bring back: its own rows, and those that a data map joins to it. */
function goneOf({ main, id }: Known, records: string[], reach: Reach, its: Meant[]): Traced['gone'] {
  const by = new Set(reach.joins.map((j) => j.main));
  return [
    { table: main, column: id, own: true, exact: records, tidy: [], near: records.map(tidyId) },
    // By its ID also when no table is joined by it yet
    ...its.filter((m) => m.column === id || by.has(m.column)).map((m) => ({ table: main, own: false, ...m })),
  ].filter((g) => g.exact.length + g.tidy.length > 0);
}

/**
 * Spellings that a person approved for one of these records, in the columns where they did. The last word that was saved
 * counts: a spelling that was given to somebody else since then has rows of somebody else. One that was taken back means
 * nobody, unless it only ended because its table is no longer in the data map.
 */
async function approvedFor(tx: Tx, { main, id }: Known, reach: Reach, ids: string[]): Promise<Approved[]> {
  const list = (values: string[]) => sql`${sql.param(values)}::text[]`;
  const last = [];
  for (const { goal, table, column, now } of reach.names) {
    const rows = await tx.execute<{ name: string; its: boolean; ended: boolean }>(sql`
      select distinct on (l.name) l.name, l.until is not null as ended,
             coalesce(l.record = any(${list(ids)}), false) as its
        from ${nameLinks} l
       where l.goal_id = ${goal} and l.about = ${aboutOf({ main, id }, { table, column })} and l.since is not null
         and exists (
               select 1 from ${nameLinks} m where m.goal_id = any(${list(reach.goals)}) and m.table_id = l.table_id
                  and m.name = l.name and m.since is not null and m.record = any(${list(ids)}))
       order by l.name, l.since desc`);
    for (const { name, its, ended } of rows) if (!(ended && now)) last.push({ table, column, name, its });
  }
  return onlyApproved(last);
}

/** What a person sees before anybody confirms: what will go, and what will stay unless they do something about it. */
export interface Found {
  name: string | null;
  /** The IDs that mean it. The erasure takes no other, unless it is `every` one. */
  ways: Ways;
  /** `by` are the columns that say so. */
  tables: { table: string; name: string; rows: number; all: number; by: string[] }[];
  scores: number;
  single: number;
  /** What people do about it, or have done. */
  actions: number;
  /** Records of it that another system sent and no copy has replaced yet. */
  later: number;
  /** Files and batches of the last week that it is in. They go whole. */
  batches: number;
  /** What the finished reports are called that name it. */
  reports: string[];
  /** Rows under a name that is like its own, and that nobody has approved (FR-153). */
  similar: { table: string; name: string; rows: number }[];
  /** Versions that learned from it (FR-154). */
  versions: { goal: string; question: string; number: number; stage: string }[];
}
export async function foundFor(o: WithEngine, work: Work, record: Traced): Promise<Found> {
  const { tenant } = work;
  const learned = await learnedFrom(o, work, record);
  const { length: together } = await batchesWith(o, work, record);
  const inReports = await reportsWith(o, tenant, record.ids);
  return o.db.withTenant(tenant, async (tx) => {
    const names = await tableNames(tx);
    const count = async (of: typeof scores | typeof singleScores | typeof actions) => {
      let n = 0;
      for (const [goal, ids] of record.ids)
        n += await tx.$count(of, and(eq(of.goalId, goal), inArray(of.recordId, ids)));
      return n;
    };
    const waiting = await tx
      .select({ table: schema.matchCounts.tableId, name: nameGuesses.name, rows: nameGuesses.rows })
      .from(nameGuesses)
      .innerJoin(schema.matchCounts, eq(schema.matchCounts.what, nameGuesses.what))
      .where(
        and(
          eq(schema.matchCounts.mainId, record.main),
          sql`${nameGuesses.records} @> ${JSON.stringify([{ id: record.record }])}::jsonb`,
          sql`not exists (select 1 from ${nameLinks} l where l.name = ${nameGuesses.name}
                and l.table_id = ${schema.matchCounts.tableId} and l.since is not null and l.until is null)`,
        ),
      )
      .orderBy(desc(nameGuesses.rows))
      .limit(50);
    const questions = new Map((await goals(tx)).map((g) => [g.id, g.question.name]));
    return {
      ...{ name: record.name, ways: record.ways },
      tables: [...record.rows].reverse().flatMap(([table, { now, all }]) =>
        all > 0
          ? [
              {
                ...{ table, name: names.get(table) ?? 'A table', rows: now, all },
                by: (record.tables.get(table) ?? []).map((m) => m.column),
              },
            ]
          : [],
      ),
      scores: await count(scores),
      single: await count(singleScores),
      actions: await count(actions),
      later: record.later.length,
      batches: together,
      reports: inReports,
      similar: waiting.map((w) => ({ ...w, table: names.get(w.table) ?? 'A table', rows: Number(w.rows) })),
      versions: learned.map((v) => ({
        ...{ goal: v.goalId, number: v.number, stage: v.stage },
        question: questions.get(v.goalId) ?? '',
      })),
    };
  });
}

/** Files and batches that were scored together with it in them. One that still waits leaves it out by itself. */
export async function batchesWith(
  o: WithEngine,
  work: Work,
  { ids, loose }: Pick<Traced, 'ids' | 'loose'>,
): Promise<string[]> {
  const found: string[] = [];
  for (const [goal, its] of ids) {
    const all = await o.db.withTenant(work.tenant, (tx) =>
      tx
        .select({ id: batches.id })
        .from(batches)
        .where(and(eq(batches.goalId, goal), isNotNull(batches.result))),
    );
    const files = all.map(({ id }) => ({
      item: { kind: 'batch', batch: id, file: 'scores.parquet' } as const,
      rows: null,
    }));
    const meant = [{ column: RECORD, exact: its, tidy: loose.get(goal) ?? [] }];
    const { files: looked } = await rowsIn(o, work, files, { key: null, meant });
    found.push(...all.flatMap(({ id }, i) => ((looked[i]?.erased ?? 0) > 0 ? [id] : [])));
  }
  return found;
}

/** The versions whose dataset has rows about it. */
export async function learnedFrom(o: WithEngine, work: Work, { ids }: Pick<Traced, 'ids'>) {
  const { tenant } = work;
  const found = [];
  for (const [goal, its] of ids) {
    const all = await versionsOf(o, tenant, goal);
    const files = all.map((v) => ({ item: { kind: 'dataset', dataset: v.dataset } as const, rows: null }));
    const { files: looked } = await rowsIn(o, work, files, {
      ...{ key: null, meant: [{ column: RECORD, exact: its, tidy: [] }] },
    });
    found.push(...all.filter((_, i) => (looked[i]?.erased ?? 0) > 0));
  }
  return found;
}
/** As the engine calls it, in its datasets and in its answers. */
export const RECORD = 'record_id';
export const versionsOf = (o: Pick<WithEngine, 'db'>, tenant: Workspace, goal: string) =>
  o.db.withTenant(tenant, (tx) =>
    tx
      .select({
        ...{ id: modelVersions.id, goalId: modelVersions.goalId, number: modelVersions.number },
        ...{ stage: modelVersions.stage, dataset: modelVersions.datasetId, result: datasets.result },
      })
      .from(modelVersions)
      .innerJoin(datasets, eq(datasets.id, modelVersions.datasetId))
      .where(and(eq(modelVersions.goalId, goal), isNotNull(modelVersions.datasetId)))
      .orderBy(modelVersions.number),
  );
