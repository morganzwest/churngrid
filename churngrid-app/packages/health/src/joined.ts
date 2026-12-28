import type { MapNow } from '@churngrid/maps';
import type { Joined } from './problems.ts';

/** One data map with the recipe that goes with it. Only a version that is live has a newer one beside it. */
interface Used extends Pick<MapNow, 'map' | 'tables' | 'joined'> {
  tidies: boolean | 'newest';
}

/** How the rows of each joined table are matched, and how the newest settings would do it if they are others. */
export function joinedOf(used: Used, newest: Used): Map<string, Joined> {
  const next = (table: string): Joined['newest'] => {
    const theirs = newest.joined.get(table);
    if (theirs) {
      const { found, tidied, names } = theirs;
      return { found: newest.tidies ? found : found - tidied, waiting: names?.wait ?? null };
    }
    // Used, but not counted yet, says nothing
    return newest.map && !newest.tables.some((t) => t.id === table) ? { found: null, waiting: null } : undefined;
  };
  return new Map(
    [...used.joined].map(([table, { rows, found, tidied, names }]) => {
      const other = used !== newest || (used.tidies === 'newest' && !names);
      const plain = used.tidies === true ? 0 : tidied;
      return [
        table,
        {
          rows,
          found: found - plain,
          waiting: names?.wait ?? null,
          untidy: plain,
          newest: other ? next(table) : undefined,
        },
      ];
    }),
  );
}
