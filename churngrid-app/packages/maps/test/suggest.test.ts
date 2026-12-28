/** What is suggested from names and types alone (FR-49). The four companies and their maps come from the prototype. */
import { readFileSync } from 'node:fs';
import { type ColumnType, type DataMap, PURPOSES } from '@churngrid/contract';
import { sampleFirm } from '@churngrid/testing/sample';
import { describe, expect, it } from 'vitest';
import {
  dateOf,
  idColumns,
  keysOf,
  nameColumns,
  suggestJoin,
  suggestMain,
  suggestMap,
  type Table,
} from '../src/suggest.ts';

interface Golden {
  tables: { label: string; rows: number; columns: [string, ColumnType, number, number][] }[];
  map: Omit<DataMap, 'columns'> & { use: Record<string, string> };
}
const companies: Record<string, Golden> = JSON.parse(
  readFileSync(new URL('./companies.json', import.meta.url), 'utf8'),
);
const made = (label: string, rows: number, columns: Golden['tables'][number]['columns']): Table => ({
  id: label,
  label,
  rows,
  columns: columns.map(([name, type, blank, distinct]) => ({ name, type, blank, distinct, more: false })),
});

describe('the sample companies', () => {
  it.each(Object.entries(companies))('%s', (_, { tables, map: wanted }) => {
    const all = tables.map((t) => made(t.label, t.rows, t.columns));
    const main = suggestMain(all);
    if (!main) throw new Error('There is a main table');
    const { columns, ...map } = suggestMap(main);
    const { use, joins, ...rest } = wanted;
    expect(map).toEqual(rest);
    expect(Object.fromEntries(columns.map((c) => [c.name, c.use]))).toEqual(use);
    // Which column fits is counted by the reader. What it is given has to hold the right one
    for (const join of joins) {
      const t = all.find((x) => x.label === join.table) as Table;
      expect(keysOf(main, { ...map, columns })).toContain(join.main);
      expect(idColumns(t)).toContain(join.column);
      expect(dateOf(t)).toBe(join.date);
    }
  });
});

it('reads headings as people write them', () => {
  const main = made('Clients', 300, [
    ['Client ID', 'id', 0, 300],
    ['Company Name', 'text', 0, 299],
    ['Accounts Ref', 'id', 4, 296],
    ['Account Manager', 'category', 0, 4],
    ['Manager Since', 'date', 0, 40],
    ['Client Since', 'date', 0, 280],
    ['Monthly Fee', 'number', 0, 200],
    ['Status', 'category', 0, 2],
    ['Leaving Date', 'date', 250, 45],
    ['Leaving Reason', 'category', 250, 5],
  ]);
  const map = suggestMap(main);
  expect(map).toMatchObject({
    id: 'Client ID',
    name: 'Company Name',
    owner: 'Account Manager',
    // Not the day somebody else took them over
    start: 'Client Since',
    money: 'Monthly Fee',
    outcome: { kind: 'date', column: 'Leaving Date' },
  });
  expect(keysOf(main, map)).toEqual(['Client ID', 'Accounts Ref']);
  expect(sampleFirm(new Date('2026-12-24')).tables.crm.head).toEqual(
    expect.arrayContaining(main.columns.map((c) => c.name)),
  );
});

describe('what happened, in the words of the question', () => {
  const { late } = PURPOSES;
  const accounts = made('Accounts', 300, [
    ['Account ID', 'id', 0, 300],
    ['Template', 'yes_no', 0, 2],
    ['Latest Invoice', 'date', 0, 90],
    ['Leaving Date', 'date', 250, 45],
    ['First Late On', 'date', 200, 90],
  ]);
  it.each([
    [late.question, 'First Late On'],
    [PURPOSES.leave.question, 'Leaving Date'],
    [{ ...late.question, will: 'default', past: 'defaulted' }, 'Leaving Date'],
  ])('%#', (question, column) => {
    expect(suggestMap(accounts, question).outcome).toEqual({ kind: 'date', column, at: null });
  });
  it('knows the word with its last letter twice', () => {
    const main = made('Members', 300, [
      ['Member ID', 'id', 0, 300],
      ['Closed On', 'date', 250, 45],
      ['Cancelled On', 'date', 250, 45],
    ]);
    const question = { ...PURPOSES.leave.question, will: 'cancel', past: 'cancelled' };
    expect(suggestMap(main, question).outcome).toMatchObject({ column: 'Cancelled On' });
  });
  it('is a yes or no where no date has the word', () => {
    const main = made('Accounts', 300, [
      ['Account ID', 'id', 0, 300],
      ['Closed On', 'date', 250, 45],
      ['Latest Invoice', 'date', 0, 90],
      ['Paid Late', 'yes_no', 0, 2],
    ]);
    expect(suggestMap(main, late.question).outcome).toEqual({ kind: 'yes_no', column: 'Paid Late', at: null });
  });
});

it('uses an amount that differs in every row, but not a number that stands for something', () => {
  const { columns } = suggestMap(
    made('Clients', 300, [
      ['Client ID', 'id', 0, 300],
      ['Leaving Date', 'date', 250, 45],
      ['Turnover', 'number', 0, 300],
      ['Contract No', 'number', 0, 300],
    ]),
  );
  expect(columns.map((c) => c.use)).toEqual(['show', 'role', 'use', 'show']);
});

it('still gives a map when nothing in a table fits, for a person to put right', () => {
  const map = suggestMap(made('Notes', 10, [['said', 'long_text', 0, 9]]));
  expect(map).toMatchObject({ id: 'said', name: null, outcome: { kind: 'date', column: 'said' } });
});

describe('which way to join', () => {
  const t = made('Calls', 100, [
    ['company', 'text', 0, 60],
    ['Called on', 'date', 0, 50],
  ]);
  const by = (found: number) => ({ column: 'company', main: 'x', rows: 100, found, single: false });
  const id = (found: number) => ({ ...by(found), tidied: 0, shared: 0, clash: 0 });
  const name = (found: number) => ({ ...by(found), names: 60 });
  it('takes an ID before a name, and nothing by itself that hardly fits', () => {
    expect(suggestJoin(t, { id: id(90), name: name(95) }, false)).toMatchObject({ by: 'id', date: 'Called on' });
    expect(suggestJoin(t, { id: id(50), name: name(40) }, false)).toMatchObject({ by: 'name' });
    expect(suggestJoin(t, { id: id(50), name: name(20) }, false)).toBeNull();
  });
  it('takes less when a person asked for it', () => {
    expect(suggestJoin(t, { id: id(10), name: name(90) }, true)).toMatchObject({ by: 'id' });
    expect(suggestJoin(t, { id: id(5), name: name(25) }, true)).toMatchObject({ by: 'name' });
    expect(suggestJoin(t, { id: null, name: name(20) }, true)).toBeNull();
  });
  it('never takes a table without rows', () => {
    expect(suggestJoin(t, { id: { ...id(0), rows: 0 }, name: null }, true)).toBeNull();
  });
  it('knows which columns could hold a name', () => expect(nameColumns(t)).toEqual(['company']));
});
