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
}

/**
 * Everywhere that rows about a record can be, over every version of every map (FR-153). A join
 * that is switched off counts too: its rows are about the record all the same.
 */
export function reachOf(main: string, id: string, maps: MapOf[]): Reach {
  const about = maps.filter(({ map }) => map.main === main && map.id === id);
  const joins = about.flatMap(({ map }) => map.joins);
  return {
    goals: [...new Set(about.map((m) => m.goal))],
    joins: once(joins.filter((j) => j.by === 'id').map(({ table, column, main }) => ({ table, column, main }))),
    names: once(joins.filter((j) => j.by === 'name').map(({ table, column }) => ({ table, column }))),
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
    if (exact.length + tidy.length > 0)
      found.set(table, meantTogether(found.get(table) ?? [], [{ column, exact, tidy }]));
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
/** Each column once, with everything that means the record in it. */
export const meantTogether = (...all: Meant[][]): Meant[] => {
  const every = all.flat();
  return [...new Set(every.map((m) => m.column))].map((column) => {
    const its = every.filter((m) => m.column === column);
    return {
      column,
      exact: [...new Set(its.flatMap((m) => m.exact))].sort(),
      tidy: [...new Set(its.flatMap((m) => m.tidy))].sort(),
    };
  });
};
/** Without a spelling that means somebody else, or nobody, in another question about the same records. */
export function onlyApproved(last: { table: string; name: string; its: boolean }[]): { table: string; name: string }[] {
  const key = ({ table, name }: { table: string; name: string }) => JSON.stringify([table, name]);
  const others = new Set(last.filter((l) => !l.its).map(key));
  return last.filter((l) => l.its && !others.has(key(l))).map(({ table, name }) => ({ table, name }));
}
