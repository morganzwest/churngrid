import type { DataMap, Meant } from '@churngrid/contract';

/** One record of a question. Another question can be about the same records, with the same table and the same ID. */
export interface MapOf {
  goal: string;
  map: Pick<DataMap, 'main' | 'id' | 'name' | 'joins'>;
}
export interface Reach {
  /** The questions about these records. */
  goals: string[];
  /** Where other tables have a value of the main table in a column of theirs. */
  joins: { table: string; column: string; main: string }[];
  /** Where a person approves which spelling is which record. */
  names: { table: string; column: string }[];
  /** Questions about something else, with one of these tables as their main one. */
  others: { goal: string; table: string; id: string }[];
}

/**
 * Everywhere that rows about a record can be, over every version of every map and what is still a draft (FR-153). A join
 * that is switched off counts too: its rows are about the record all the same.
 */
export function reachOf(main: string, id: string, maps: MapOf[]): Reach {
  const about = maps.filter(({ map }) => map.main === main && map.id === id);
  const joins = about.flatMap(({ map }) => map.joins);
  const tables = new Set([main, ...joins.map((j) => j.table)]);
  return {
    goals: [...new Set(about.map((m) => m.goal))],
    joins: once(joins.filter((j) => j.by === 'id').map(({ table, column, main }) => ({ table, column, main }))),
    names: once(joins.filter((j) => j.by === 'name').map(({ table, column }) => ({ table, column }))),
    others: once(
      maps
        .filter(({ map }) => tables.has(map.main) && !(map.main === main && map.id === id))
        .map(({ goal, map }) => ({ goal, table: map.main, id: map.id })),
    ),
  };
}
const once = <T>(all: T[]): T[] => [...new Map(all.map((one) => [JSON.stringify(one), one])).values()];

/** Its own values without those that another record has too. Nothing is ever matched by one of them. */
export function onlyIts(own: Meant[], shared: Meant[]): Meant[] {
  return own.map(({ column, exact, tidy }) => {
    const others = shared.find((s) => s.column === column);
    return {
      column,
      exact: exact.filter((v) => !others?.exact.includes(v)),
      tidy: tidy.filter((v) => !others?.tidy.includes(v)),
    };
  });
}

/** What means the record in each table that is joined to the main one. `approved` are spellings that a person linked. */
export function meantIn(
  reach: Pick<Reach, 'joins' | 'names'>,
  its: Meant[],
  approved: { table: string; name: string }[],
): Map<string, Meant[]> {
  const found = new Map<string, Meant[]>();
  const add = (table: string, column: string, exact: string[], tidy: string[]) => {
    if (exact.length + tidy.length === 0) return;
    const all = found.get(table) ?? [];
    found.set(table, all);
    const known = all.find((m) => m.column === column);
    if (!known) return void all.push({ column, exact: [...new Set(exact)], tidy: [...new Set(tidy)] });
    known.exact = [...new Set([...known.exact, ...exact])];
    known.tidy = [...new Set([...known.tidy, ...tidy])];
  };
  for (const { table, column, main } of reach.joins) {
    const values = its.find((m) => m.column === main);
    if (values) add(table, column, values.exact, values.tidy);
  }
  for (const { table, column } of reach.names)
    add(
      table,
      column,
      approved.filter((a) => a.table === table).map((a) => a.name),
      [],
    );
  return found;
}
