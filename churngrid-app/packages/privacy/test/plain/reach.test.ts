import type { Join } from '@churngrid/contract';
import { describe, expect, it } from 'vitest';
import { meantIn, onlyIts, reachOf } from '../../src/reach.ts';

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
      names: [{ table: 'calls', column: 'who' }],
      others: [{ goal: 'c', table: 'tickets', id: 'number' }],
    });
  });
  it('knows another question about the same table by another ID', () => {
    const others = [...maps, { goal: 'e', map: map('clients', 'email') }];
    expect(reachOf('clients', 'id', others).others).toContainEqual({ goal: 'e', table: 'clients', id: 'email' });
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
      { table: 'calls', name: 'Harbour IT' },
      { table: 'tickets', name: 'not joined by name' },
    ]);
    expect(Object.fromEntries(found)).toEqual({
      tickets: [{ column: 'client', exact: ['C-01'], tidy: [] }],
      bills: [{ column: 'vat', exact: ['GB1'], tidy: ['gb1'] }],
      calls: [{ column: 'who', exact: ['Harbour IT'], tidy: [] }],
    });
  });
});
