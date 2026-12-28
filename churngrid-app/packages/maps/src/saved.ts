import type { DataMap } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { live, version } from '@churngrid/settings';
import type { Parts } from '@churngrid/sources';
import { fit, lost } from './change.ts';
import { countsOf } from './counts.ts';
import { countNames, type NameCounts } from './names.ts';
import type { Workspace } from './parts.ts';
import { type Copied, labels, tablesNow } from './tables.ts';
import { working } from './work.ts';

export interface Matched {
  rows: number;
  found: number;
  /** Of those, how many only once IDs are tidied. */
  tidied: number;
  /** Null when the rows are matched by ID. By name, only what somebody approved is found. */
  names: NameCounts | null;
}
/** One saved data map beside the newest copies. */
export interface MapNow {
  number: number;
  /** As it can be used with the tables of today. Null when its main table has gone. */
  map: DataMap | null;
  /** Its ID or its outcome has gone, and `map` only has whatever is most like it. */
  guessed: boolean;
  /** The tables that it uses, the main one first. */
  tables: Copied[];
  /** The joined tables whose rows were counted since their newest copy. Those of an older map are
   * counted only as far as the newest one matches them in the same way. */
  joined: Map<string, Matched>;
  /** What it uses and the tables of today no longer have. Without a column it is the whole table. */
  lost: { table: string; label: string; column: string | null }[];
}
/**
 * The newest saved map, and before it the one of `number` if that is another. A draft changes nothing here. `ask` reads
 * whatever else belongs to the same moment.
 */
export async function mapsNow<T extends { goalId: string; number: number | null }>(
  o: Pick<Parts, 'db' | 'store'>,
  tenant: Workspace,
  ask: (tx: Tx) => Promise<T>,
): Promise<T & { maps: MapNow[]; counting: boolean }> {
  const all = await tablesNow(o, tenant);
  const read = async (tx: Tx) => {
    const asked = await ask(tx);
    const { goalId, number } = asked;
    const newest = (await live(tx, goalId, 'map'))?.number ?? null;
    const known = await labels(tx);
    const maps = [];
    for (const n of new Set([number, newest])) if (n !== null) maps.push(await mapNow(tx, goalId, n, all, known));
    return { ...asked, maps, counting: (await working(tx, goalId)).length > 0 };
  };
  // If the counting ended half way through, there would be no counts and none on their way
  return o.db.withTenant(tenant, read, { oneMoment: true });
}

async function mapNow(tx: Tx, goalId: string, number: number, all: Copied[], known: Map<string, string>) {
  const given = (await version(tx, goalId, 'map', number))?.body.map;
  if (!given) throw new Error('A version of the data map is gone');
  const joined = given.joins.filter((j) => j.on);
  const used = [given.main, ...joined.map((j) => j.table)];
  const fitted = fit(given, all);
  const now: MapNow = {
    number,
    map: fitted,
    guessed: fitted !== null && (fitted.id !== given.id || fitted.outcome.column !== given.outcome.column),
    tables: used.flatMap((table) => all.find((t) => t.id === table) ?? []),
    joined: new Map(),
    lost: lost({ ...given, joins: joined }, all).map((l) => ({ ...l, label: known.get(l.table) ?? 'A table' })),
  };
  const { map } = now;
  if (!map) return now;
  const { joins } = await countsOf(tx, map, all);
  for (const join of map.joins.filter((j) => j.on)) {
    const count = joins.get(join.table);
    if (!count) continue;
    if ('id' in count) {
      const { rows, found, tidied } = count.id;
      now.joined.set(join.table, { rows, found, tidied, names: null });
    } else {
      const names = await countNames(tx, goalId, map, join, number);
      now.joined.set(join.table, { rows: count.name.rows, found: names.found, tidied: 0, names });
    }
  }
  return now;
}
