import { ColumnUse, type DataMap, type Join, type Question } from '@churngrid/contract';
import { usedOf } from '@churngrid/settings';
import { z } from 'zod';
import {
  type Column as Known,
  keysOf,
  likelyId,
  likelyName,
  outcomeOf,
  suggestMap,
  type Table,
  withUses,
} from './suggest.ts';

const Column = z.string().min(1).max(80);
const TableId = z.string().max(80);
/** One thing that somebody changes on the page. The server works out what follows from it. */
export const Change = z.discriminatedUnion('set', [
  z.strictObject({ set: z.literal('id'), column: Column }),
  z.strictObject({ set: z.enum(['name', 'owner', 'start', 'term', 'money']), column: Column.nullable() }),
  z.strictObject({ set: z.literal('outcome'), kind: z.enum(['date', 'yes_no']) }),
  z.strictObject({ set: z.literal('outcome-column'), column: Column }),
  z.strictObject({ set: z.literal('outcome-at'), column: Column.nullable() }),
  z.strictObject({ set: z.literal('use'), column: Column, use: ColumnUse.exclude(['role']) }),
  z.strictObject({ set: z.literal('join-on'), table: TableId, on: z.boolean() }),
  z.strictObject({ set: z.literal('join-column'), table: TableId, column: Column }),
  // Another ID, or the name
  z.strictObject({ set: z.literal('join-main'), table: TableId, column: Column }),
  z.strictObject({ set: z.literal('join-date'), table: TableId, column: Column.nullable() }),
]);
export type Change = z.infer<typeof Change>;

/** Something was asked for that is not on the page. */
export class NotThere extends Error {}
/** It is on the page, and does not work with what is in the table. The message is for whoever asked. */
export class DoesNotFit extends Error {}

/** The map after one change, with everything that follows from it. */
export function apply(map: DataMap, change: Change, tables: Table[], question?: Question): DataMap {
  const main = tables.find((t) => t.id === map.main);
  if (!main) throw new NotThere();
  const has = (t: Table, name: string, types?: Known['type'][]) => {
    const column = t.columns.find((c) => c.name === name);
    if (!column || (types && !types.includes(column.type))) throw new NotThere();
    return name;
  };
  const mine = (name: string | null, types?: Known['type'][]) => name && has(main, name, types);
  const uses = (next: DataMap): DataMap => ({ ...withUses(next, main), joins: next.joins });
  const join = (table: string, edit: (j: Join, t: Table) => Join): DataMap => {
    const t = tables.find((x) => x.id === table);
    if (!t || !map.joins.some((j) => j.table === table)) throw new NotThere();
    return { ...map, joins: map.joins.map((j) => (j.table === table ? edit(j, t) : j)) };
  };
  switch (change.set) {
    case 'id': {
      const id = has(main, change.column);
      return uses({
        ...map,
        id,
        // It cannot be both
        name: map.name === id ? null : map.name,
        joins: map.joins
          .filter((j) => j.by === 'id' || map.name !== id)
          .map((j) => (j.by === 'id' && j.main === map.id ? { ...j, main: id } : j)),
      });
    }
    case 'name': {
      const name = mine(change.column);
      if (name === map.id) throw new NotThere();
      return uses({
        ...map,
        name,
        joins: map.joins.flatMap((j) => (j.by === 'id' ? [j] : name ? [{ ...j, main: name }] : [])),
      });
    }
    case 'owner': {
      const owner = mine(change.column);
      return uses({ ...map, owner, columns: map.columns.filter((c) => c.name !== owner) });
    }
    case 'start':
      return uses({ ...map, start: mine(change.column, ['date']) });
    case 'term':
    case 'money':
      return uses({ ...map, [change.set]: mine(change.column, ['number']) });
    case 'outcome': {
      if (change.kind === map.outcome.kind) return map;
      // Not the start date. If no column holds the right thing, the page says what is wrong with the old one
      const others = main.columns.filter((c) => c.name !== map.start);
      return uses({
        ...map,
        outcome: outcomeOf(others, change.kind, question) ?? {
          kind: change.kind,
          column: map.outcome.column,
          at: null,
        },
      });
    }
    case 'outcome-column':
      return uses({ ...map, outcome: { ...map.outcome, column: has(main, change.column, [map.outcome.kind]) } });
    case 'outcome-at':
      if (map.outcome.kind !== 'yes_no') throw new NotThere();
      return uses({ ...map, outcome: { ...map.outcome, at: mine(change.column, ['date']) } });
    case 'use': {
      const now = map.columns.find((c) => c.name === change.column);
      if (!now || now.use === 'role' || now.name === map.id || now.name === map.name) throw new NotThere();
      return { ...map, columns: map.columns.map((c) => (c === now ? { ...c, use: change.use } : c)) };
    }
    case 'join-on':
      return join(change.table, (j) => ({ ...j, on: change.on }));
    case 'join-column':
      return join(change.table, (j, t) => ({ ...j, column: has(t, change.column), single: false }));
    case 'join-date':
      return join(change.table, (j, t) => ({ ...j, date: change.column && has(t, change.column, ['date']) }));
    case 'join-main':
      return join(change.table, (j, t) => {
        const by = change.column === map.name ? 'name' : 'id';
        if (by === 'id' && !keysOf(main, map).includes(change.column)) throw new NotThere();
        const column = by === j.by ? j.column : by === 'name' ? likelyName(t) : likelyId(t, change.column);
        if (!column)
          throw new DoesNotFit(`“${t.label}” has no column that could hold ${by === 'name' ? 'a name' : 'an ID'}.`);
        return { ...j, by, main: change.column, column, single: false };
      });
  }
}

/**
 * A map as it can be used with the tables of today. A column that came since is shown and not used (FR-46), and
 * whatever was built on one that has gone is left out. Null when the main table itself has gone.
 */
export function fit(map: DataMap, tables: Table[]): DataMap | null {
  const main = tables.find((t) => t.id === map.main);
  if (!main || main.columns.length === 0) return null;
  const has = (t: Table, name: string | null): name is string => t.columns.some((c) => c.name === name);
  const keep = (name: string | null) => (has(main, name) ? name : null);
  const again = suggestMap(main);
  const id = keep(map.id) ?? again.id;
  const next: DataMap = {
    ...map,
    id,
    name: keep(map.name) === id ? null : keep(map.name),
    owner: keep(map.owner),
    start: keep(map.start),
    term: keep(map.term),
    money: keep(map.money),
    outcome: has(main, map.outcome.column) ? { ...map.outcome, at: keep(map.outcome.at) } : again.outcome,
    columns: main.columns.map(
      (c) => map.columns.find((known) => known.name === c.name) ?? { name: c.name, use: 'show' },
    ),
    joins: [],
  };
  next.joins = map.joins.flatMap((j) => {
    const t = tables.find((x) => x.id === j.table);
    if (!t || !has(t, j.column) || !has(main, j.main) || (j.by === 'name' && j.main !== next.name)) return [];
    return [{ ...j, date: has(t, j.date) ? j.date : null }];
  });
  return { ...withUses(next, main), joins: next.joins };
}

/** What a map needs and the tables of today no longer have. A join that is off is part of it too. */
export function lost(given: DataMap, tables: Table[]): { table: string; column: string | null }[] {
  const map = { ...given, joins: given.joins.map((j) => ({ ...j, on: true })) };
  return [map.main, ...map.joins.map((j) => j.table)].flatMap((table): { table: string; column: string | null }[] => {
    const now = tables.find((t) => t.id === table);
    if (!now) return [{ table, column: null }];
    const gone = (usedOf(map, table) ?? []).filter((name) => !now.columns.some((c) => c.name === name));
    return gone.map((column) => ({ table, column }));
  });
}
