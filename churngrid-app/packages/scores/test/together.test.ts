import { Fault, type FileProfile } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { asCsv, lineOf, linesOf, match } from '../src/batches.ts';
import type { State } from '../src/single.ts';

const read = async (...pieces: (string | Buffer)[]) => {
  const found = [];
  const bytes = (async function* () {
    for (const piece of pieces) yield Buffer.from(piece as string);
  })();
  for await (const { number, line } of linesOf(bytes)) found.push([number, line]);
  return found;
};
const errors = (work: () => unknown) => {
  try {
    work();
  } catch (fault) {
    return fault instanceof Fault ? fault.errors : fault;
  }
  return undefined;
};

it('reads lines, whatever pieces they arrive in', async () => {
  const text = Buffer.from('\ufeff{"a":"é"}\r\n\n  \n{"b":2}\n{"c":3}');
  const all = [
    [1, '{"a":"é"}'],
    [4, '{"b":2}'],
    [5, '{"c":3}'],
  ];
  expect(await read(text)).toEqual(all);
  // Between any two bytes, those of one letter too
  expect(await read(...Array.from(text, (_, at) => text.subarray(at, at + 1)))).toEqual(all);
  expect(await read('')).toEqual([]);
  const long = 'x'.repeat(700_000);
  expect(await read(`${long}\n`, long, '\n')).toHaveLength(2);
  await expect(read('{}\n', '\n'.repeat(200_000))).rejects.toThrow('Most of these lines are blank.');
  await expect(read('{}\n', long, long)).rejects.toThrow('Line 2 is longer than 1 MB. Send a line for each record.');
});

const CALLS = 'tbl_01JG0V7Q5M8X2B4D6F8H0K2M4P';
const MAIN = 'tbl_01JG0V7Q5M8X2B4D6F8H0K2M4Q';
const column = (name: string, use: string) => ({ name, use });
const state = {
  map: {
    ...{ main: MAIN, id: 'Client ID', outcome: { kind: 'date', column: 'Leaving Date', at: null } },
    ...{ money: 'Worth', start: null, term: null },
    columns: [
      column('Client ID', 'role'),
      column('Monthly Fee', 'role'),
      column('Support Plan', 'use'),
      column('Leaving Date', 'role'),
      column('Fax', 'leave'),
      // Only shown to people, and still what is at risk is worked out from it
      column('Worth', 'show'),
    ],
  },
  tables: [
    { table: MAIN, name: 'Clients', columns: [] },
    { table: CALLS, name: 'Calls', columns: [] },
  ],
  recipe: { steps: [{ on: true, kind: 'join', table: CALLS }] },
  called: new Map([['calls', CALLS]]),
} as unknown as State;
const line = (given: unknown) => lineOf(state, 7, typeof given === 'string' ? given : JSON.stringify(given));

it('takes a record with its rows, or says what is wrong with it', () => {
  const rows = [{ Minutes: 4 }];
  expect(line({ record: { 'Client ID': ' N-1 ', Seats: 3 }, related: { Calls: rows } })).toEqual({
    ...{ row: 7, id: 'N-1' },
    one: {
      ...{ record_id: 'N-1', record: { 'Client ID': 'N-1', Seats: 3 }, unmatched: [] },
      related: [{ table: CALLS, rows }],
    },
  });
  expect(line({ record: { 'Client ID': 5 }, related: { calls: null } }).one).toMatchObject({
    ...{ record_id: '5', related: [], unmatched: [CALLS] },
  });
  // What Python takes for a space and JavaScript does not
  expect(line({ record: { 'Client ID': 'N-1\u0085' } }).one?.record_id).toBe('N-1');
  const wrong = (given: unknown) => line(given).problems;
  expect(wrong('{"record":')).toEqual([{ field: null, message: 'This is not JSON.' }]);
  expect(wrong({ record: { Seats: 3 } })).toEqual([{ field: 'Client ID', message: 'Every record needs an ID.' }]);
  expect(wrong({ record: { 'Client ID': 'N-1' }, related: { Bills: rows } })).toEqual([
    { field: 'Bills', message: 'This table is not in the data map.' },
  ]);
  expect(wrong({ record: { 'Client ID': 'N-1', Seats: [3] } })).toEqual([
    { field: 'record.Seats', message: 'Send text, a number, true, false or null.' },
  ]);
  // Half of a character, and the one of no length, which the engine and the database refuse
  expect(wrong('{"record":{"Client ID":"N-1","Seats":"\\ud83d"}}')).toEqual([
    { field: 'record.Seats', message: 'This holds a character that cannot be kept.' },
  ]);
  expect(wrong('{"record":{"Client ID":"N-1","Se\\u0000ats":1}}')?.[0]?.message).toContain('name of a column holds');
  expect(wrong({ record: { 'Client ID': 'N-1', Note: '\\ud83d 🙂' } })).toBeUndefined();
  expect(wrong([])).toEqual([{ field: null, message: 'Send an object with a record.' }]);
  expect(wrong({ record: { 'Client ID': 'N-1' }, name: 'Bay' })).toEqual([
    { field: null, message: 'Send only record and related.' },
  ]);
});

const plan = (name: string, called?: string) => ({
  ...{ name, type: 'text', writing: {}, keep: true },
  ...(called ? { called } : {}),
});
const file = (...tables: [string | null, string[]][]) =>
  ({
    tables: tables.map(([name, columns]) => ({
      name,
      columns: columns.map((c) => ({ name: c, writing: { day_first: true } })),
    })),
  }) as unknown as FileProfile;
const known = [plan('Client ID'), plan('Monthly Fee', 'Fee now'), plan('Support Plan'), plan('Fax')] as Parameters<
  typeof match
>[1];

it('tells the columns of a file by their names, in the sheet that has the most', () => {
  const found = match(
    state,
    known,
    file(['Notes', ['Client ID', 'Note']], ['New', ['client id ', 'FEE NOW', 'Colour']]),
  );
  expect(found).toEqual({
    ...{ table: 'New', sheet: 'New', others: ['Calls'] },
    columns: [
      { ...plan('Client ID', 'client id '), writing: { day_first: true } },
      { ...plan('Monthly Fee', 'FEE NOW'), writing: { day_first: true } },
    ],
    missing: ['Support Plan', 'Worth'],
    unused: ['Colour'],
    assumed: [],
  });
  // Its source calls the fee Price by now, and another column Fee
  const renamed = [plan('Client ID'), plan('Fee', 'Price'), plan('Fee_2', 'Fee')] as typeof known;
  const called = (...columns: string[]) =>
    match(state, renamed, file([null, ['Client ID', ...columns]])).columns.map((c) => [c.name, c.called ?? c.name]);
  expect(called('Fee', 'Price')).toEqual([
    ['Client ID', 'Client ID'],
    ['Fee', 'Price'],
    ['Fee_2', 'Fee'],
  ]);
  expect(called('Fee')).toEqual([
    ['Client ID', 'Client ID'],
    ['Fee_2', 'Fee'],
  ]);
  expect(errors(() => match(state, known, file([null, ['Number', 'Monthly Fee']])))).toEqual([
    {
      field: 'file',
      message:
        'No column is called “Client ID”. Name the columns as in “Clients”, so that ChurnGrid can tell which is which.',
    },
  ]);
});

it('writes a list that a spreadsheet can open safely, and counts on the way', async () => {
  const ended = {
    ...{
      version: 2,
      day: '2026-12-28',
      high: 0.25,
      medium: 0.1,
      tested: false,
      months: 12,
      scored: 3,
      risky: 0,
      starting_point: 0.05,
    },
    facts: [{ key: 'plan', label: 'Support plan', kind: 'category', unit: 'none' }],
    ...{ windows: [90], riskiest: [], wrong: [], missing: [], unused: [], assumed: [], skipped: 0, skipped_rows: [] },
  } as unknown as Parameters<typeof asCsv>[1];
  const problems = JSON.stringify([{ field: 'Seats', message: 'Enter a number.' }]);
  const row = (n: number, name: string, chance: number, value = 'None') => ({
    ...{ row: BigInt(n), record_id: `N-${n}`, name, probability: chance, money: 100, term: null },
    ...{ value_0: value, points_0: 12.34, warnings: n === 1 ? problems : '[]', problems: null },
  });
  const all = (async function* () {
    yield [row(1, '=HYPERLINK("http://bad.example")', 0.3), row(2, 'Quayside, Joinery', 0.05, '@SUM(1)')];
    yield [{ row: 3n, record_id: '+44', problems }, row(4, 'Fern Ltd', 0.9)] as never;
  })();
  let text = '';
  for await (const piece of asCsv(all as Parameters<typeof asCsv>[0], ended)) text += piece;
  expect(text.split('\r\n').slice(1)).toEqual([
    `1,N-1,"'=HYPERLINK(""http://bad.example"")",0.3000,high,360.00,Support plan: None (+12.3),2,no,2026-12-28,Seats: Enter a number.,`,
    '2,N-2,"Quayside, Joinery",0.0500,low,60.00,Support plan: @SUM(1) (+12.3),2,no,2026-12-28,,',
    `3,'+44,,,,,,2,no,2026-12-28,,Seats: Enter a number.`,
    '4,N-4,Fern Ltd,0.9000,high,1080.00,Support plan: None (+12.3),2,no,2026-12-28,,',
  ]);
  expect(ended.risky).toBe(2);
  expect(ended.riskiest.map((r) => r.row)).toEqual([4, 1, 2]);
  expect(ended.wrong).toEqual([{ row: 3, id: '+44', problems: JSON.parse(problems) }]);
});
