import type { DataMap } from '@churngrid/contract';
import type { Tx } from '@churngrid/db';
import { readDraft } from './drafts.ts';
import { type Goal, goals } from './goals.ts';
import { live } from './versions.ts';

/** Every question with the map it uses, and the one that somebody is working on. */
export async function mapsOf(tx: Tx): Promise<{ goal: Goal; saved: DataMap | null; draft: DataMap | null }[]> {
  const all = [];
  for (const goal of await goals(tx))
    all.push({
      goal,
      saved: (await live(tx, goal.id, 'map'))?.body.map ?? null,
      draft: (await readDraft(tx, goal.id, 'map'))?.body.map ?? null,
    });
  return all;
}

/** The columns of a table that a map cannot do without. Undefined when it does not use the table at all. */
export function usedOf(map: DataMap, table: string): string[] | undefined {
  const joins = map.joins.filter((j) => j.on);
  const join = joins.find((j) => j.table === table);
  if (map.main !== table) return join && [join.column, ...(join.date ? [join.date] : [])];
  const { id, name, owner, start, term, money, outcome } = map;
  const named = [id, name, owner, start, term, money, outcome.column, outcome.at, ...joins.map((j) => j.main)];
  const looked = map.columns.filter((c) => c.use === 'use').map((c) => c.name);
  return [...new Set([...named.filter((n) => n !== null), ...looked])];
}
