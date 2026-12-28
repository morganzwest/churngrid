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
  /** Where a person approves which spelling is which record. `now` is for those of the newest map. */
  names: { goal: string; table: string; column: string; now: boolean }[];
}

/**
 * Each table is joined as the newest map that joins it says (FR-153). One that a map has dropped still has rows about the
 * record. One that was joined in the wrong way, until somebody put it right, has rows about others. The newest come first.
 */
export function lastJoins<T extends MapOf>(maps: T[]): T[] {
  const last = new Map<string, T>();
  return maps.map((m) => {
    const joins = m.map.joins.filter(({ table }) => {
      const key = JSON.stringify([m.goal, m.map.main, table]);
      if (!last.has(key)) last.set(key, m);
      return last.get(key) === m;
    });
    return { ...m, map: { ...m.map, joins } };
  });
}

/** Everywhere that rows about a record can be. A join that is switched off counts too: its rows are about it all the same. */
export function reachOf(main: string, id: string, maps: MapOf[]): Reach {
  const about = maps.filter(({ map }) => map.main === main && map.id === id);
  const joins = about.flatMap(({ map }) => map.joins);
  const names = about.flatMap((m) => {
    const now = maps.find(({ goal }) => goal === m.goal) === m;
    return m.map.joins
      .filter((j) => j.by === 'name')
      .map(({ table, column }) => ({ goal: m.goal, table, column, now }));
  });
  return {
    goals: [...new Set(about.map((m) => m.goal))],
    joins: once(joins.filter((j) => j.by === 'id').map(({ table, column, main }) => ({ table, column, main }))),
    names: once(names),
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

/** A spelling in one column that a person said is the record. */
export interface Approved {
  table: string;
  column: string;
  name: string;
}
/** What means the record in each table that is joined to the main one. `approved` are spellings that a person linked. */
export function meantIn(
  reach: Pick<Reach, 'joins' | 'names'>,
  its: Meant[],
  approved: Approved[],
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
      approved.filter((a) => a.table === table && a.column === column).map((a) => a.name),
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
export function onlyApproved(last: (Approved & { its: boolean })[]): Approved[] {
  const key = ({ table, column, name }: Approved) => JSON.stringify([table, column, name]);
  const others = new Set(last.filter((l) => !l.its).map(key));
  return last.filter((l) => l.its && !others.has(key(l))).map(({ table, column, name }) => ({ table, column, name }));
}
