import type { DataMap, FilePass, NameLinks, Prepared, Recipe } from '@churngrid/contract';
import { asc, inArray, schema, type Tx } from '@churngrid/db';
import { linksIn, newest, tableNames } from '@churngrid/maps';
import { CannotDo } from '@churngrid/queue';
import { goal, usedOf } from '@churngrid/settings';
import { type Parts, readManifest, type Workspace } from '@churngrid/sources';

const { snapshots } = schema;
const HOUR = 3600;
/** As in the contract. */
const MOST_COPIES = 36;

/** Times are UK time until a workspace has a setting for it (FR-45). */
export const dayOf = (at: Date) => at.toLocaleDateString('sv-SE', { timeZone: 'Europe/London' });

export interface Copy {
  taken: string;
  /** The copy that its list of parts is with. */
  at: string;
}
/**
 * The first copy, which stands in for everything before it, the last of each month and the one in use. That is as
 * close as monthly reference dates can look (FR-61, FR-62).
 */
export function spread(copies: Copy[]): Copy[] {
  const [first, ...rest] = copies;
  if (!first) return [];
  const months = [...new Map(rest.map((c) => [c.taken.slice(0, 7), c])).values()].filter(
    (c) => c.taken !== first.taken,
  );
  // Two on one day: the later one
  const start = rest.findLast((c) => c.taken === first.taken) ?? first;
  return [start, ...months.slice(1 - MOST_COPIES)];
}

/** Tables that a map takes rows from, the main one first. */
export const tablesOf = (map: DataMap) => [map.main, ...map.joins.filter((j) => j.on).map((j) => j.table)];

interface Form {
  goal: string;
  map: DataMap;
  mapNumber: number;
  recipe: Recipe;
}
/** Everything the engine needs to prepare facts: for training, for everyone and for a preview (FR-60). */
export const prepared = async (o: Pick<Parts, 'db' | 'store'>, tenant: Workspace, form: Form): Promise<Prepared> =>
  (await gathered(o, tenant, form)).data;

/** The same, and which copies it is made of, for whoever has to say so later (FR-63). */
export async function gathered(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  form: Form,
): Promise<{ data: Prepared; copies: { table: string; copies: Copy[] }[] }> {
  const { map, recipe } = form;
  const { horizon, tables, names } = await o.db.withTenant(tenant, async (tx) => ({
    horizon: (await goal(tx, form.goal)).question.horizon,
    tables: await copiesFor(tx, map),
    names: await linksIn(tx, form.goal, map, form.mapNumber),
  }));
  // The same part can be in many copies
  const passes = new Map<string, Promise<FilePass>>();
  const pass = (table: string, snapshot: string, part: number) => {
    const place = `${snapshot} ${table} ${part}`;
    const known = passes.get(place) ?? o.store.pass(tenant, { kind: 'snapshot', snapshot, table, part }, HOUR);
    passes.set(place, known);
    return known;
  };
  const data = {
    today: dayOf(new Date()),
    horizon,
    map,
    recipe,
    names: names satisfies NameLinks[],
    tables: await Promise.all(
      tables.map(async ({ copies, ...table }) => ({
        ...table,
        copies: await Promise.all(
          copies.map(async ({ taken, at }) => {
            const { parts } = await readManifest(o.store, tenant, table.table, at);
            return { taken, parts: await Promise.all(parts.map((p, i) => pass(table.table, p.snapshot, i))) };
          }),
        ),
      })),
    ),
  };
  return { data, copies: tables.map(({ table, copies }) => ({ table, copies })) };
}

async function copiesFor(tx: Tx, map: DataMap) {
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
      copies: dated ? [now] : spread([...copies, now]),
    };
  });
}
export const CHANGED = 'The tables have changed since the data map was saved. Check the data map and save it again.';
