import type { ColumnType } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { guessKeys } from '../src/index.ts';

const table = (...columns: [name: string, type?: ColumnType, unique?: boolean, keep?: boolean][]) => ({
  columns: columns.map(([name, type = 'text', unique = false, keep = true]) => ({ name, type, unique, keep })),
});
it.each([
  [
    'the ID that tables share, however it is written',
    [
      table(['Client ID', 'id', true], ['Name']),
      table(['ticket_id', 'id', true], ['client_id', 'category']),
      table(['invoice_no', 'id', true], ['clientId', 'category']),
    ],
    ['Client ID', 'client_id', 'clientId'],
  ],
  [
    'the plain ID of one table that others call by its name',
    [
      { name: 'Invoices', ...table(['id', 'id', true], ['company_id', 'id']) },
      { name: 'companies', ...table(['id', 'id', true], ['name']) },
      { name: 'access', ...table(['id', 'id', true], ['companyId', 'id']) },
    ],
    ['company_id', 'id', 'companyId'],
  ],
  ['its own ID when nothing is shared', [table(['name'], ['ref', 'id', true])], ['ref']],
  [
    'an ID without repeats before one with',
    [table(['region_id', 'category'], ['client_id', 'id', true])],
    ['client_id'],
  ],
  ['nothing when there is no ID', [table(['company'], ['hours', 'number'])], [null]],
  ['no column that was left out', [table(['client_id', 'id', true, false], ['name'])], [null]],
  ['no date, whatever its name', [table(['paid_no', 'date'])], [null]],
] as const)('splits a table up by %s', (_, tables, keys) => {
  expect(guessKeys(tables)).toEqual(keys);
});
