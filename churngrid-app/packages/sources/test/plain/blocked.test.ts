import type { DataMap } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { columnsToBlock, erasedBy, hashOf, leftOut } from '../../src/blocked.ts';

const KEY = Buffer.alloc(32, 7);
const row = (tableId: string, columnName: string, value: string, more = {}) => ({
  ...{ tableId, columnName, own: true, tidied: false, near: false, allowed: false, hash: hashOf(KEY, value) },
  ...more,
});
const hex = (value: string) => hashOf(KEY, value).toString('hex');
const none = { exact: [], tidy: [], near: [], allowed: [] };
const near = (value: string) => row('clients', 'ID', value, { tidied: true, near: true });
const allowed = (value: string) => row('clients', 'ID', value, { allowed: true });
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
      { ...none, column: 'ID', exact: [hex('C-1'), hex('C-2')] },
    ]);
  });
  it('is also for IDs that are only like it, but for those of somebody else', () => {
    const rows = [row('clients', 'ID', 'C-01'), near('c1'), allowed('C-1')];
    expect(columnsToBlock({ id: 'clients', name: 'Clients' }, rows, names, [])).toEqual([
      { ...none, column: 'ID', exact: [hex('C-01')], near: [hex('c1')], allowed: [hex('C-1')] },
    ]);
  });
  it('is none when somebody else is all that there is', () => {
    expect(columnsToBlock({ id: 'clients', name: 'Clients' }, [allowed('C-1')], names, [])).toEqual([]);
  });
  it('knows somebody else in a joined table too', () => {
    const table = { id: 'calls', name: 'Calls' };
    const rows = [joined, near('c1'), allowed('C-1')];
    expect(columnsToBlock(table, rows, names, [map([join('calls')])])).toEqual([
      { ...none, column: 'Client Ref', tidy: [hex('c1')], allowed: [hex('C-1')] },
    ]);
  });
  it('is the same one after the source was removed and added again', () => {
    const again = columnsToBlock({ id: 'new', name: 'Clients' }, [row('clients', 'ID', 'C-1')], names, []);
    expect(again).toEqual([{ ...none, column: 'ID', exact: [hex('C-1')] }]);
    expect(columnsToBlock({ id: 'new', name: 'Leads' }, [row('clients', 'ID', 'C-1')], names, [])).toEqual([]);
  });
  it('is the one that any map joins a table by, also if it was joined later', () => {
    const table = { id: 'calls', name: 'Calls' };
    expect(columnsToBlock(table, [joined], names, [])).toEqual([]);
    expect(columnsToBlock(table, [joined], names, [map([]), map([join('calls')])])).toEqual([
      { ...none, column: 'Client Ref', tidy: [hex('c1')] },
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
  const of = (rows: ReturnType<typeof row>[], ...ids: string[]) => ids.map(erasedBy(KEY, rows));
  it('is so as it was written, and otherwise it is only like one', () => {
    const rows = [row('clients', 'ID', 'C-07'), near('c7')];
    expect(of(rows, 'C-07', ' C-07 ', 'C-7', 'c 007', 'C-8', ' ')).toEqual([
      ...['erased', 'erased', 'alike', 'alike'],
      ...[undefined, undefined],
    ]);
  });
  it('is not so for somebody else, however much the ID is like it', () => {
    const rows = [row('clients', 'ID', 'C-07'), near('c7'), allowed('C-7')];
    expect(of(rows, 'C-7', 'c 7', 'C-07')).toEqual([undefined, 'alike', 'erased']);
  });
  it('stays so when somebody was let in by the very same ID', () => {
    expect(of([row('clients', 'ID', 'C-07'), allowed('C-07')], 'C-07')).toEqual(['erased']);
  });
  it('is said of the column that it was found in, and first of one that was erased', () => {
    const columns = [
      { ...none, column: 'ID', near: [hex('c7')] },
      { ...none, column: 'Group', exact: [hex('G-1')] },
    ];
    const out = (row: object) => leftOut({ key: KEY.toString('base64'), columns }, row as never);
    expect(out({ ID: 'C-7', Group: 'G-1' })).toEqual({ column: 'Group', how: 'erased' });
    expect(out({ ID: 'C-7', Group: 'G-2' })).toEqual({ column: 'ID', how: 'alike' });
    expect(out({ ID: 'C-8', Group: null })).toBeUndefined();
  });
});
