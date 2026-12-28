/** What follows from one change on the page, and what is left of a map when the tables have changed. */
import type { ColumnType, DataMap, Join } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { apply, Change, fit, lost, NotThere } from '../src/change.ts';
import { suggestMap, type Table } from '../src/suggest.ts';

const table = (id: string, columns: Record<string, ColumnType>, rows = 100): Table => ({
  id,
  label: id,
  rows,
  columns: Object.entries(columns).map(([name, type]) => ({ name, type, blank: 0, distinct: rows, more: false })),
});
const clients = table('clients', {
  'Client ID': 'id',
  'Accounts Ref': 'id',
  'Company Name': 'text',
  'Client Since': 'date',
  'Leaving Date': 'date',
  'Monthly Fee': 'number',
  Seats: 'number',
  Region: 'category',
  'Has Left': 'yes_no',
});
const tickets = table('tickets', { 'Client ID': 'id', 'CRM ID': 'id', Opened: 'date', Company: 'text' });
const calls = table('calls', { Customer: 'text', 'Client Ref': 'id', 'Call Date': 'date' });
const tables = [clients, tickets, calls];
const join = (more: Partial<Join>): Join => ({
  table: 'tickets',
  by: 'id',
  column: 'Client ID',
  main: 'Client ID',
  date: 'Opened',
  single: false,
  on: true,
  ...more,
});
const byName = join({ table: 'calls', by: 'name', column: 'Customer', main: 'Company Name', date: 'Call Date' });
const map: DataMap = { ...suggestMap(clients), joins: [join({}), byName] };
const after = (change: Change) => apply(map, change, tables);
const useOf = (m: DataMap, column: string) => m.columns.find((c) => c.name === column)?.use;

describe('one change', () => {
  it('moves joins on the ID along with it, and never uses the new one for scoring', () => {
    const next = after({ set: 'id', column: 'Accounts Ref' });
    expect(next.id).toBe('Accounts Ref');
    expect(next.joins.map((j) => j.main)).toEqual(['Accounts Ref', 'Company Name']);
    expect(useOf(apply(next, { set: 'id', column: 'Seats' }, tables), 'Seats')).toBe('show');
  });
  it('drops joins by name when there is no name any more', () => {
    expect(after({ set: 'name', column: null }).joins).toEqual([join({})]);
    const both = after({ set: 'id', column: 'Company Name' });
    expect(both.name).toBeNull();
    expect(both.joins.map((j) => j.table)).toEqual(['tickets']);
  });
  it('keeps a chosen use through other changes', () => {
    const chosen = after({ set: 'use', column: 'Region', use: 'use' });
    expect(useOf(apply(chosen, { set: 'money', column: null }, tables), 'Region')).toBe('use');
    expect(useOf(apply(chosen, { set: 'owner', column: 'Region' }, tables), 'Region')).toBe('show');
  });
  it('looks for a column when the outcome is recorded the other way', () => {
    expect(map.outcome).toMatchObject({ kind: 'date', column: 'Leaving Date' });
    expect(after({ set: 'outcome', kind: 'yes_no' }).outcome).toMatchObject({ kind: 'yes_no', column: 'Has Left' });
    expect(after({ set: 'outcome', kind: 'date' })).toBe(map);
  });
  it('takes the column that fits when a join turns to names, and back', () => {
    const [named] = after({ set: 'join-main', table: 'tickets', column: 'Company Name' }).joins;
    expect(named).toMatchObject({ by: 'name', main: 'Company Name', column: 'Company' });
    const [, found] = after({ set: 'join-main', table: 'calls', column: 'Accounts Ref' }).joins;
    expect(found).toMatchObject({ by: 'id', main: 'Accounts Ref', column: 'Client Ref' });
  });
  it.each<Change>([
    { set: 'id', column: 'Nowhere' },
    { set: 'name', column: 'Client ID' },
    { set: 'start', column: 'Company Name' },
    { set: 'money', column: 'Client Since' },
    { set: 'outcome-column', column: 'Has Left' },
    { set: 'outcome-at', column: 'Client Since' },
    { set: 'use', column: 'Client ID', use: 'show' },
    { set: 'join-on', table: 'elsewhere', on: false },
    { set: 'join-column', table: 'tickets', column: 'Customer' },
    { set: 'join-date', table: 'tickets', column: 'Company' },
    { set: 'join-main', table: 'tickets', column: 'Seats' },
  ])('is refused when it is not on the page: $set', (change) => {
    expect(Change.parse(change)).toEqual(change);
    expect(() => after(change)).toThrow(NotThere);
  });
});

describe('the tables of today', () => {
  const without = (t: Table, ...names: string[]): Table => ({
    ...t,
    columns: t.columns.filter((c) => !names.includes(c.name)),
  });
  it('leaves a map alone when nothing changed', () => {
    expect(fit(map, tables)).toEqual(map);
    expect(lost(map, tables)).toEqual([]);
  });
  it('shows a new column and does not use it', () => {
    const more = { ...clients, columns: [...clients.columns, ...table('x', { 'Health Score': 'number' }).columns] };
    expect(useOf(fit(map, [more, tickets, calls]) as DataMap, 'Health Score')).toBe('show');
  });
  it('leaves out what was built on a column that has gone, and says so', () => {
    const now = [without(clients, 'Company Name', 'Monthly Fee'), without(tickets, 'Opened'), calls];
    expect(fit(map, now)).toMatchObject({ name: null, money: null, joins: [{ table: 'tickets', date: null }] });
    expect(lost(map, now)).toEqual([
      { table: 'clients', column: 'Company Name' },
      { table: 'clients', column: 'Monthly Fee' },
      { table: 'tickets', column: 'Opened' },
    ]);
  });
  it('is nothing without its main table, and goes on without another', () => {
    expect(fit(map, [tickets, calls])).toBeNull();
    expect(fit(map, [clients, calls])?.joins).toEqual([byName]);
    expect(lost(map, [clients, calls])).toEqual([{ table: 'tickets', column: null }]);
  });
});
