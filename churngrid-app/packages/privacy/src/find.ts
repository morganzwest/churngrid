import type { DataMap, Meant, Recipe, Value } from '@churngrid/contract';
import { and, desc, eq, inArray, isNotNull, schema, sql, type Tx } from '@churngrid/db';
import { meansOne, tableNames } from '@churngrid/maps';
import { CannotDo, type Work } from '@churngrid/queue';
import type { WithEngine } from '@churngrid/recipes';
import { goals, version } from '@churngrid/settings';
import type { Workspace } from '@churngrid/sources';
import { copiesOf, heldOf, partsOf, rowsIn, trace } from './files.ts';
import { type MapOf, meantIn, onlyIts, type Reach, reachOf } from './reach.ts';

const {
  actions,
  batches,
  datasets,
  modelVersions,
  nameGuesses,
  nameLinks,
  recordChanges,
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
  /** Which IDs mean it in each question, or something that is part of it. */
  ids: Map<string, string[]>;
  /** By table, the main one last. While that one is whole, a try that begins again finds the same. */
  tables: Map<string, Meant[]>;
  /** What no later copy may bring back. */
  gone: { table: string; column: string; own: boolean; exact: string[]; tidy: string[] }[];
  /** Its ID, names and approved spellings, for what people have written. */
  words: string[];
  name: string | null;
  /** Of its rows, for the answers that others gave about them. */
  companies: string[];
  notes: string[];
  rows: Map<string, { all: number; now: number; shown: Record<string, Value>[] }>;
  /** What another system sent since the last copy of a table. */
  later: { table: string; record: string; given: Record<string, Value> }[];
}

interface Settings {
  maps: (MapOf & { map: DataMap })[];
  recipes: Recipe[];
}
/** Every version, and what is still a draft. */
async function settingsIn(tx: Tx): Promise<Settings> {
  const saved = await tx
    .select({ goal: settingVersions.goalId, kind: settingVersions.kind, body: settingVersions.body })
    .from(settingVersions)
    .where(inArray(settingVersions.kind, ['map', 'recipe']));
  const drafts = await tx
    .select({ goal: settingDrafts.goalId, kind: settingDrafts.kind, body: settingDrafts.body })
    .from(settingDrafts);
  const all = [...saved, ...drafts];
  return {
    maps: all.filter((s) => s.kind === 'map').map((s) => ({ goal: s.goal, map: (s.body as { map: DataMap }).map })),
    recipes: all.filter((s) => s.kind === 'recipe').map((s) => s.body as Recipe),
  };
}

/** `show` is how many rows of each table are wanted as they are. */
export async function findRecord(
  o: WithEngine,
  work: Work,
  asked: { goal: string; record: string },
  show = 0,
): Promise<Traced> {
  const { tenant } = work;
  const { record } = asked;
  const { maps, recipes, map } = await o.db.withTenant(tenant, async (tx) => ({
    ...(await settingsIn(tx)),
    map: (await version(tx, asked.goal, 'map'))?.body.map,
  }));
  if (!map) throw new CannotDo('This question has no saved data map, so nothing is known about any record.');
  const { main, id } = map;
  const reach = reachOf(main, id, maps);
  const copies = await copiesOf(o.db, tenant);
  const parts = partsOf(await heldOf(o, tenant, copies, main));
  const nameColumns = [...new Set(maps.flatMap((m) => (m.map.main === main && m.map.name) || []))];
  const found = await trace(o, work, parts, {
    id,
    record,
    columns: [...new Set([...nameColumns, ...reach.joins.map((j) => j.main)])],
  });
  const its = onlyIts(found.own, found.shared);
  // Two records with one ID do not exist, however it is written
  const own: Meant = { column: id, exact: [record], tidy: [] };
  const approved = await o.db.withTenant(tenant, (tx) => approvedFor(tx, reach.goals, [record]));
  const tables = meantIn(reach, [...its.filter((m) => m.column !== id), ownId(its, id, record)], approved);
  tables.set(main, [...(tables.get(main) ?? []), own]);

  const looks = {
    companies: recipes.flatMap((r) => r.steps.flatMap((s) => (s.kind === 'companies' ? s.column : []))),
    notes: recipes.flatMap((r) => r.steps.flatMap((s) => (s.kind === 'jev' ? [[s.table, s.column] as const] : []))),
  };
  const out: Traced = {
    main,
    id,
    record,
    ids: new Map(reach.goals.map((g) => [g, [record]])),
    tables,
    gone: goneOf({ main, id, record }, reach, its, approved),
    words: [record, ...approved.map((a) => a.name)],
    name: null,
    companies: [],
    notes: [],
    rows: new Map(),
    later: [],
  };
  const look = async (table: string, meant: Meant[]) => {
    const others = reach.others.filter((q) => q.table === table);
    const notes = looks.notes.filter(([t]) => t === table).map(([, c]) => c);
    const wanted = table === main ? [...nameColumns, ...looks.companies] : [];
    const held = await heldOf(o, tenant, copies, table);
    const files = partsOf(held);
    const result = await rowsIn(o, work, files, {
      ...{ key: null, meant, show },
      tell: [...new Set([...wanted, ...notes, ...others.map((q) => q.id)])],
    });
    // The parts of the newest copy, which is what people know
    const last = copies.findLast((c) => c.tables[table])?.tables[table]?.at;
    const newest = new Set(partsOf(held.filter((h) => h.at === last)).map((f) => JSON.stringify(f.item)));
    const count = (some: typeof files) => some.reduce((n, f) => n + (result.files[files.indexOf(f)]?.erased ?? 0), 0);
    out.rows.set(table, {
      all: count(files),
      now: count(files.filter((f) => newest.has(JSON.stringify(f.item)))),
      shown: result.shown,
    });
    const told = (columns: string[]) => columns.flatMap((c) => result.told.get(c) ?? []);
    if (table === main) {
      out.words.push(...told(nameColumns));
      out.companies.push(...told(looks.companies));
      out.name = told(nameColumns)[0] ?? null;
    }
    out.notes.push(...told(notes));
    return others.map((q) => ({ ...q, ids: told([q.id]) }));
  };

  // Its rows can be records of another question, such as its contracts, and then those go too
  const others = [];
  for (const [table, meant] of tables) others.push(...(await look(table, meant)));
  const more = new Set<string>();
  for (const { goal, table, id: other, ids } of others.filter((p) => p.ids.length > 0)) {
    out.ids.set(goal, [...new Set([...(out.ids.get(goal) ?? []), ...ids])]);
    out.gone.push({ table, column: other, own: true, exact: ids, tidy: [] });
    for (const join of reachOf(table, other, maps).joins.filter((j) => j.main === other && j.table !== main)) {
      out.gone.push({ table, column: other, own: false, exact: ids, tidy: [] });
      tables.set(join.table, [...(tables.get(join.table) ?? []), { column: join.column, exact: ids, tidy: [] }]);
      more.add(join.table);
    }
  }
  for (const table of more) await look(table, tables.get(table) ?? []);
  // Whatever was found by way of a table has to go before that table does
  const first = [...tables].filter(([table]) => more.has(table) && table !== main);
  const rest = [...tables].filter(([table]) => !more.has(table) && table !== main);
  out.tables = new Map([...first, ...rest, [main, [own]]]);
  out.later = await o.db.withTenant(tenant, (tx) => sentAbout(tx, out.tables));
  const said = (table: string, columns: string[]) =>
    out.later
      .flatMap(({ table: of, given }) => (of === table ? columns.flatMap((c) => given[c] ?? []) : []))
      .map(String);
  out.words.push(...said(main, nameColumns));
  out.companies.push(...said(main, looks.companies));
  for (const [table, column] of looks.notes) out.notes.push(...said(table, [column]));
  return out;
}
async function sentAbout(tx: Tx, tables: Traced['tables']): Promise<Traced['later']> {
  const rows = await tx
    .select({ table: recordChanges.tableId, record: recordChanges.recordId, given: recordChanges.given })
    .from(recordChanges)
    .where(inArray(recordChanges.tableId, [...tables.keys()]));
  return rows.filter(({ table, given }) => meansOne(given, tables.get(table) ?? []));
}
const ownId = (its: Meant[], id: string, record: string): Meant => ({
  column: id,
  exact: [record],
  tidy: its.find((m) => m.column === id)?.tidy ?? [],
});

function goneOf(
  { main, id, record }: { main: string; id: string; record: string },
  reach: Reach,
  its: Meant[],
  approved: { table: string; name: string }[],
): Traced['gone'] {
  const by = new Set(reach.joins.map((j) => j.main));
  return [
    { table: main, column: id, own: true, exact: [record], tidy: [] },
    // Also when no table is joined by it yet
    { table: main, own: false, ...ownId(its, id, record) },
    ...its.filter((m) => m.column !== id && by.has(m.column)).map((m) => ({ table: main, own: false, ...m })),
    ...reach.names.map(({ table, column }) => ({
      ...{ table, column, own: true, tidy: [] },
      exact: approved.filter((a) => a.table === table).map((a) => a.name),
    })),
  ].filter((g) => g.exact.length + g.tidy.length > 0);
}

const approvedFor = (tx: Tx, goals: string[], ids: string[]) =>
  tx
    .selectDistinct({ table: nameLinks.tableId, name: nameLinks.name })
    .from(nameLinks)
    .where(and(inArray(nameLinks.goalId, goals), inArray(nameLinks.record, ids)));

/** What a person sees before anybody confirms: what will go, and what will stay unless they do something about it. */
export interface Found {
  name: string | null;
  tables: { table: string; name: string; rows: number; all: number }[];
  scores: number;
  single: number;
  /** What people do about it, or have done. */
  actions: number;
  /** What another system sent about it since the last copy. */
  later: number;
  /** Files and batches of the last week that it is in. They go whole. */
  batches: number;
  /** Rows under a name that is like its own, and that nobody has approved (FR-153). */
  similar: { table: string; name: string; rows: number }[];
  /** Versions that learned from it (FR-154). */
  versions: { goal: string; question: string; number: number; stage: string }[];
}
export async function foundFor(o: WithEngine, work: Work, record: Traced): Promise<Found> {
  const { tenant } = work;
  const learned = await learnedFrom(o, work, record);
  const { length: together } = await batchesWith(o, work, record);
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
                and l.table_id = ${schema.matchCounts.tableId} and l.until is null and not l.dropped)`,
        ),
      )
      .orderBy(desc(nameGuesses.rows))
      .limit(50);
    const questions = new Map((await goals(tx)).map((g) => [g.id, g.question.name]));
    return {
      name: record.name,
      tables: [...record.rows]
        .reverse()
        .flatMap(([table, { now, all }]) =>
          all > 0 ? [{ table, name: names.get(table) ?? 'A table', rows: now, all }] : [],
        ),
      scores: await count(scores),
      single: await count(singleScores),
      actions: await count(actions),
      later: record.later.length,
      batches: together,
      similar: waiting.map((w) => ({ ...w, table: names.get(w.table) ?? 'A table', rows: Number(w.rows) })),
      versions: learned.map((v) => ({
        ...{ goal: v.goalId, number: v.number, stage: v.stage },
        question: questions.get(v.goalId) ?? '',
      })),
    };
  });
}

/** Files and batches that were scored together with it in them. One that still waits leaves it out by itself. */
export async function batchesWith(o: WithEngine, work: Work, { ids }: Pick<Traced, 'ids'>): Promise<string[]> {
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
    const meant = [{ column: RECORD, exact: its, tidy: [] }];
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
