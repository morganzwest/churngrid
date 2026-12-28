import type { Join } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { lastJoins, meantIn, meantTogether, onlyApproved, onlyIts, reachOf } from '../../src/reach.ts';

const join = (table: string, by: 'id' | 'name', column: string, main: string, on = true): Join => ({
  ...{ table, by, column, main, on },
  ...{ date: null, single: false },
});
const map = (main: string, id: string, joins: Join[] = []) => ({ main, id, name: 'name', joins });

describe('which tables have something about a record', () => {
  const maps = [
    { goal: 'a', map: map('clients', 'id', [join('tickets', 'id', 'client', 'id')]) },
    // An older version, and a join that is switched off
    {
      goal: 'a',
      map: map('clients', 'id', [join('calls', 'name', 'who', 'name'), join('bills', 'id', 'vat', 'vat', false)]),
    },
    { goal: 'b', map: map('clients', 'id', [join('tickets', 'id', 'client', 'id')]) },
    { goal: 'c', map: map('tickets', 'number') },
    { goal: 'd', map: map('staff', 'id', [join('clients', 'id', 'manager', 'id')]) },
  ];
  it('looks at every version of every question about the same records', () => {
    expect(reachOf('clients', 'id', maps)).toEqual({
      goals: ['a', 'b'],
      joins: [
        { table: 'tickets', column: 'client', main: 'id' },
        { table: 'bills', column: 'vat', main: 'vat' },
      ],
      // It is not in the newest map of that question any more
      names: [{ goal: 'a', table: 'calls', column: 'who', now: false }],
    });
  });
  it('joins each table as the newest map of the question does that has it', () => {
    const wrong = join('tickets', 'id', 'agent', 'id');
    const right = join('tickets', 'id', 'client', 'id');
    const calls = join('calls', 'name', 'who', 'name');
    const all = [
      { goal: 'a', map: map('clients', 'id', [right]) },
      { goal: 'a', map: map('clients', 'id', [wrong, calls]) },
      { goal: 'b', map: map('clients', 'id', [wrong]) },
      { goal: 'a', map: map('staff', 'id', [wrong]) },
    ];
    expect(lastJoins(all).map((m) => m.map.joins)).toEqual([[right], [calls], [wrong], [wrong]]);
  });
  it('is only about the questions with the same ID', () => {
    const others = [...maps, { goal: 'e', map: map('clients', 'email', [join('mails', 'id', 'to', 'email')]) }];
    expect(reachOf('clients', 'id', others)).toEqual(reachOf('clients', 'id', maps));
    expect(reachOf('clients', 'email', others)).toMatchObject({ goals: ['e'], joins: [{ table: 'mails' }] });
  });
  it('never goes by a value that another record has too', () => {
    const own = [
      { column: 'id', exact: ['C-01'], tidy: ['c1'] },
      { column: 'vat', exact: ['GB1', 'GB2'], tidy: ['gb1', 'gb2'] },
    ];
    const its = onlyIts(own, [
      { column: 'id', exact: [], tidy: ['c1'] },
      { column: 'vat', exact: ['GB2'], tidy: ['gb2'] },
    ]);
    const found = meantIn(reachOf('clients', 'id', maps), its, [
      { table: 'calls', column: 'who', name: 'Harbour IT' },
      { table: 'calls', column: 'referred by', name: 'Harbour' },
      { table: 'tickets', column: 'client', name: 'not joined by name' },
    ]);
    expect(Object.fromEntries(found)).toEqual({
      tickets: [{ column: 'client', exact: ['C-01'], tidy: [] }],
      bills: [{ column: 'vat', exact: ['GB1'], tidy: ['gb1'] }],
      calls: [{ column: 'who', exact: ['Harbour IT'], tidy: [] }],
    });
  });
  it('puts what means it in one column together, once', () => {
    expect(
      meantTogether(
        [{ column: 'client', exact: ['C-02', 'C-01'], tidy: [] }],
        [
          { column: 'client', exact: ['C-01'], tidy: ['c1'] },
          { column: 'who', exact: ['Harbour IT'], tidy: [] },
        ],
      ),
    ).toEqual([
      { column: 'client', exact: ['C-01', 'C-02'], tidy: ['c1'] },
      { column: 'who', exact: ['Harbour IT'], tidy: [] },
    ]);
  });
  it('goes by a spelling only while every question says that it means this record', () => {
    const said = (name: string, its: boolean, table = 'calls') => ({ table, column: 'who', name, its });
    expect(onlyApproved([said('Harbour IT', true), said('Harbour', false)])).toEqual([
      { table: 'calls', column: 'who', name: 'Harbour IT' },
    ]);
    expect(onlyApproved([said('Harbour IT', true), said('Harbour IT', false)])).toEqual([]);
    expect(onlyApproved([said('Harbour IT', true), said('Harbour IT', false, 'mails')])).toHaveLength(1);
  });
});
