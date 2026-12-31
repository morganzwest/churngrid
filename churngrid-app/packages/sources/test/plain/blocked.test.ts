import type { DataMap } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { columnsToBlock, erasedBy, hashOf } from '../../src/blocked.ts';

const KEY = Buffer.alloc(32, 7);
const row = (tableId: string, columnName: string, value: string, more = {}) => ({
  ...{ tableId, columnName, own: true, tidied: false, near: false, hash: hashOf(KEY, value) },
  ...more,
});
const hex = (value: string) => hashOf(KEY, value).toString('hex');
const names = new Map([
  ['clients', 'Clients'],
  ['calls', 'Calls'],
]);
const join = (table: string, more = {}) => ({ table, column: 'Client Ref', main: 'ID', by: 'id', ...more });
const map = (joins: object[], main = 'clients') => ({ main, joins }) as unknown as DataMap;
const joined = row('clients', 'ID', 'c1', { own: false, tidied: true });

describe('which columns of a table are looked at for erased records', () => {
  it('is the one that the record was erased by', () => {
    const rows = [row('clients', 'ID', 'C-1'), row('clients', 'ID', 'C-2'), joined];
    expect(columnsToBlock({ id: 'clients', name: 'Clients' }, rows, names, [])).toEqual([
      { column: 'ID', exact: [hex('C-1'), hex('C-2')], tidy: [] },
    ]);
  });
  it('is never for an ID that only another system cannot send', () => {
    const near = row('clients', 'ID', 'c1', { tidied: true, near: true });
    expect(columnsToBlock({ id: 'clients', name: 'Clients' }, [near], names, [])).toEqual([]);
  });
  it('is the same one after the source was removed and added again', () => {
    const again = columnsToBlock({ id: 'new', name: 'Clients' }, [row('clients', 'ID', 'C-1')], names, []);
    expect(again).toEqual([{ column: 'ID', exact: [hex('C-1')], tidy: [] }]);
    expect(columnsToBlock({ id: 'new', name: 'Leads' }, [row('clients', 'ID', 'C-1')], names, [])).toEqual([]);
  });
  it('is the one that any map joins a table by, also if it was joined later', () => {
    const table = { id: 'calls', name: 'Calls' };
    expect(columnsToBlock(table, [joined], names, [])).toEqual([]);
    expect(columnsToBlock(table, [joined], names, [map([]), map([join('calls')])])).toEqual([
      { column: 'Client Ref', exact: [], tidy: [hex('c1')] },
    ]);
  });
  it('is none for a join by name, by another column, or to another table', () => {
    const table = { id: 'calls', name: 'Calls' };
    const others = [
      map([join('calls', { by: 'name' })]),
      map([join('calls', { main: 'Accounts Ref' })]),
      map([join('calls')], 'contracts'),
    ];
    expect(columnsToBlock(table, [joined], names, others)).toEqual([]);
  });
});

describe('whether an ID is one that was erased', () => {
  it('is so as it was written, and in every way if no copy had it', () => {
    const erased = erasedBy(KEY, [row('clients', 'ID', 'C-07'), row('clients', 'ID', 'new77', { tidied: true })]);
    expect(['C-07', ' C-07 ', 'NEW-077'].map((id) => erased(id))).toEqual([true, true, true]);
    expect(['C-7', 'C-08'].map((id) => erased(id))).toEqual([false, false]);
    expect([erased('new77', 'exact'), erased('C-07', 'tidy')]).toEqual([false, false]);
  });
  it('is said of one that is only written in another way when somebody asks for that', () => {
    const erased = erasedBy(KEY, [row('clients', 'ID', 'c7', { tidied: true, near: true })]);
    expect(['C-7', 'c 007', 'C-8'].map((id) => erased(id, 'near'))).toEqual([true, true, false]);
    expect(erased('C-7')).toBe(false);
  });
});
