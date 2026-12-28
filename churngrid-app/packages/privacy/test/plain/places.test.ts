import { schema } from '@churngrid/db';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { TABLES } from '../../src/index.ts';

/** `packages/db` keeps these the same as the database, so nothing has to be running here. */
const tables = Object.values(schema).filter((x) => is(x, Table)) as Table[];

describe('the list of places that hold something about a record', () => {
  it('has every table and no other', () => {
    expect(Object.keys(TABLES).sort()).toEqual(tables.map(getTableName).sort());
  });
  it.each(tables.map((t) => [getTableName(t), t] as const))('has every column of %s, once', (name, table) => {
    const { plain = '', held = {} } = TABLES[name] ?? {};
    const known = [...plain.split(' '), ...Object.keys(held)].sort();
    const there = Object.values(getTableColumns(table)).map((c) => c.name);
    expect(known, `Decide in places.ts what erasing a record does in ${name}`).toEqual(there.sort());
  });
});
