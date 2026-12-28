import type { DataMap, FilePass, NameLinks, Prepared, Recipe, Step } from '@churngrid/contract';
import { asc, inArray, schema, type Tx } from '@churngrid/db';
import type { Inside, Outside } from '@churngrid/egress';
import { companyFacts, companyNumber, noteFacts } from '@churngrid/enrich';
import { linksIn, newest, tableNames } from '@churngrid/maps';
import { CannotDo } from '@churngrid/queue';
import { goal, usedOf } from '@churngrid/settings';
import { Copies, type Parts, placeOf, readManifest, sentLater, type Workspace } from '@churngrid/sources';

export type WithOutside = Pick<Parts, 'db' | 'store' | 'vault'> & { outside: Outside };
export type WithEngine = Parts & WithOutside & { engine: Inside };

const { snapshots } = schema;
const HOUR = 3600;
/** As in the contract. */
const MOST_COPIES = 36;
const MOST_COMPANIES = 100_000;

/** Times are UK time until a workspace has a setting for it (FR-45). */
export const dayOf = (at: Date) => at.toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });

export interface Copy {
  taken: string;
  /** The copy that its list of parts is with. */
  at: string;
}
/**
 * The first copy, which stands in for everything before it, the last before each reference date and the one in use.
 * No other can be asked for, unless each record has a day of its own (FR-61, FR-62).
 */
export function spread(copies: Copy[]): Copy[] {
  const [first, ...rest] = copies;
  if (!first) return [];
  const last = [...new Map(rest.map((c) => [nextDate(c.taken), c])).values()].filter((c) => c.taken !== first.taken);
  // Two on one day: the later one
  const start = rest.findLast((c) => c.taken === first.taken) ?? first;
  return [start, ...last.slice(1 - MOST_COPIES)];
}

/**
 * The last copy up to a day, the one in use, and others between them at even distances. For whatever needs to know what
 * was in the data all through that time.
 */
export function evenly(copies: Copy[], since: string): Copy[] {
  // Two on one day: the later one
  const each = [...new Map(copies.map((c) => [c.taken, c])).values()];
  const from = each.findLastIndex((c) => c.taken <= since);
  const [first, ...rest] = each.slice(Math.max(0, from));
  const last = rest.at(-1);
  if (!first || !last) return first ? [first] : [];
  const day = (c: Copy) => Date.parse(c.taken);
  return [
    first,
    ...new Map(
      rest.map((c) => [Math.ceil(((day(c) - day(first)) * (MOST_COPIES - 1)) / (day(last) - day(first))), c]),
    ).values(),
  ];
}

/** The month of the first reference date after a day. As in the engine: one in each month, on a day that only the month decides. */
function nextDate(day: string): number {
  const [year = 0, month = 0, inside = 0] = day.split('-').map(Number);
  const months = (year - 1970) * 12 + month - 1;
  return inside < ((months * 22) % 27) + 1 ? months : months + 1;
}

/** Tables that a map takes rows from, the main one first. */
export const tablesOf = (map: DataMap) => [map.main, ...map.joins.filter((j) => j.on).map((j) => j.table)];

/** The column with the company numbers, while a recipe asks Companies House about them (FR-57). */
export const asksAbout = (recipe: Recipe | null | undefined): string | undefined =>
  recipe?.steps.flatMap((s) => (s.kind === 'companies' && s.on ? [s.column] : []))[0];

export type Jev = Extract<Step, { kind: 'jev' }>;
/**
 * The joined tables whose rows can be told before and after a day. As in the engine, which uses none of them when nobody
 * can say on which day the outcome came.
 */
export const datedIn = ({ outcome, joins }: DataMap) =>
  outcome.kind === 'date' || outcome.at !== null ? joins.filter((j) => j.on && j.date) : [];
/** The questions of a recipe that are asked. Where nothing can come of a table, its notes stay here. */
export function asksJev(recipe: Recipe | null | undefined, map: DataMap | null | undefined): Jev[] {
  if (!recipe || !map) return [];
  const joined = recipe.steps.flatMap((s) => (s.kind === 'join' && s.on ? [s.table] : []));
  const tables = datedIn(map).flatMap((j) => (joined.includes(j.table) ? [j.table] : []));
  return recipe.steps.filter((s): s is Jev => s.kind === 'jev' && s.on && tables.includes(s.table));
}

/**
 * Everything in one column of the main table, as the table writes it. From each copy that facts are worked out from:
 * those that have left may only be in the older ones. The newest comes first, for whoever does not read to the end.
 */
export async function* everIn(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  map: DataMap,
  column: string,
): AsyncIterable<string> {
  const main = (await o.db.withTenant(tenant, (tx) => copiesFor(tx, map))).find((t) => t.table === map.main);
  const manifests = (main?.copies ?? []).map((c) => readManifest(o.store, tenant, map.main, c.at));
  // A column can be younger than the first copies
  const places = (await Promise.all(manifests)).filter((m) => m.columns.some((c) => c.name === column)).map(placeOf);
  for await (const row of new Copies(o.store, 0).each(tenant, places.reverse(), [column]))
    if (row[column] !== null && row[column] !== undefined) yield String(row[column]);
}
/**
 * Every company number that a recipe looks at. "Unknown" for all that have left would give away who did. A column can
 * hold anything, so only what can be a number is kept in memory.
 */
export async function numbersIn(...of: Parameters<typeof everIn>): Promise<Set<string>> {
  const found = new Set<string>();
  const [o, tenant, map, column] = of;
  const later = await o.db.withTenant(tenant, (tx) => sentLater(tx, map.main, map.id));
  for (const { values } of later?.rows ?? []) {
    const value = String(values[column] ?? '');
    if (value.length <= 40 && companyNumber(value)) found.add(value);
  }
  for await (const value of everIn(...of)) {
    if (value.length > 40 || !companyNumber(value)) continue;
    found.add(value);
    if (found.size === MOST_COMPANIES) break;
  }
  return found;
}

interface Form {
  goal: string;
  map: DataMap;
  mapNumber: number;
  recipe: Recipe;
  /** With what other systems sent since the last copy. A version never learns from that, because no copy has it. */
  later?: boolean;
  /** Copies of the main table from all of the time since this day, and not only those that the facts need. */
  since?: string | undefined;
}
/** Everything the engine needs to prepare facts: for training, for everyone and for a preview (FR-60). */
export const prepared = async (o: Pick<Parts, 'db' | 'store'>, tenant: Workspace, form: Form): Promise<Prepared> =>
  (await gathered(o, tenant, form)).data;

/** The same, and which copies it is made of, for whoever has to say so later (FR-63). */
export async function gathered(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  form: Form,
): Promise<{ data: Prepared; copies: { table: string; copies: Copy[]; sent?: number }[] }> {
  const { map, recipe } = form;
  const { horizon, tables, names, later } = await o.db.withTenant(tenant, async (tx) => ({
    horizon: (await goal(tx, form.goal)).question.horizon,
    tables: await copiesFor(tx, map, form.since),
    names: await linksIn(tx, form.goal, map, form.mapNumber),
    later: form.later ? await sentLater(tx, map.main, map.id) : undefined,
  }));
  // The same part can be in many copies
  const passes = new Map<string, Promise<FilePass>>();
  const pass = (table: string, snapshot: string, part: number) => {
    const place = `${snapshot} ${table} ${part}`;
    const known = passes.get(place) ?? o.store.pass(tenant, { kind: 'snapshot', snapshot, table, part }, HOUR);
    passes.set(place, known);
    return known;
  };
  const column = asksAbout(recipe);
  const written = column === undefined ? undefined : await numbersIn(o, tenant, map, column);
  const companies = written && (await o.db.withTenant(tenant, (tx) => companyFacts(tx, written)));
  const jev = await o.db.withTenant(tenant, (tx) => noteFacts(tx, asksJev(recipe, map)));
  const data = {
    today: dayOf(new Date()),
    horizon,
    map,
    recipe,
    names: names satisfies NameLinks[],
    ...(companies ? { companies } : {}),
    ...(jev ? { jev } : {}),
    tables: await Promise.all(
      tables.map(async ({ copies, ...table }) => ({
        ...table,
        ...(later && table.table === map.main ? { later } : {}),
        copies: await Promise.all(
          copies.map(async ({ taken, at }) => {
            const { parts } = await readManifest(o.store, tenant, table.table, at);
            return { taken, parts: await Promise.all(parts.map((p, i) => pass(table.table, p.snapshot, i))) };
          }),
        ),
      })),
    ),
  };
  return {
    data,
    copies: tables.map(({ table, copies }) => ({
      table,
      copies,
      ...(later && table === map.main ? { sent: later.rows.length } : {}),
    })),
  };
}

async function copiesFor(tx: Tx, map: DataMap, since?: string) {
  const all = await newest(tx);
  const names = await tableNames(tx);
  const wanted = tablesOf(map).map((id) => {
    const found = all.find((t) => t.table.id === id);
    const gone = found && usedOf(map, id)?.find((name) => !found.columns.some((c) => c.name === name));
    if (!found || gone) throw new CannotDo(CHANGED);
    return found;
  });
  const older = await tx
    .select({ sourceId: snapshots.sourceId, takenAt: snapshots.takenAt, tables: snapshots.tables })
    .from(snapshots)
    .where(inArray(snapshots.sourceId, [...new Set(wanted.map((t) => t.source.id))]))
    .orderBy(asc(snapshots.number));
  return wanted.map(({ table: { id }, source, kept, columns }) => {
    const copies = older.flatMap((s): Copy[] => {
      const then = s.sourceId === source.id ? s.tables[id] : undefined;
      return then ? [{ taken: dayOf(s.takenAt), at: then.at }] : [];
    });
    // A sync that found nothing new says that the rows are still the same
    const now = { taken: dayOf(source.syncedAt ?? new Date()), at: kept.at };
    const dated = map.joins.some((j) => j.table === id && j.date);
    return {
      table: id,
      name: (names.get(id) ?? '').slice(0, 200),
      columns: columns.map(({ name, type }) => ({ name, type })),
      // Rows with a date say themselves when they happened
      copies:
        since !== undefined && id === map.main
          ? evenly([...copies, now], since)
          : dated
            ? [now]
            : spread([...copies, now]),
    };
  });
}
export const CHANGED = 'The tables have changed since the data map was saved. Check the data map again.';
