import type { Value } from '@churngrid/contract';
import { expect, it } from 'vitest';
import { timelineOf } from '../src/timeline.ts';

const TODAY = '2026-12-28';
const map = {
  start: 'Since',
  term: 'Months',
  outcome: { kind: 'date' as const, column: 'Left On', at: null },
  joins: [
    { table: 'tbl_1', by: 'id' as const, on: 'Client', column: 'Client', date: 'Opened' },
    { table: 'tbl_2', by: 'name' as const, on: 'Name', column: 'Who', date: 'Day' },
    { table: 'tbl_3', by: 'id' as const, on: 'Client', column: 'Client', date: null },
  ] as never[],
};
const tickets = (rows: Value[][]) => ({
  table: 'tbl_1',
  name: 'Tickets',
  columns: ['Client', 'Opened', 'Priority', 'Note'],
  rows,
  cut: false,
});
const told = (more: Partial<Parameters<typeof timelineOf>[0]> = {}): Parameters<typeof timelineOf>[0] => ({
  today: TODAY,
  bands: { high: 0.25, medium: 0.1 },
  scores: [],
  actions: [],
  kept: { map, main: { Since: '2024-01-31', Months: 12, 'Left On': null }, tables: [] },
  ...more,
});
const only = (kind: string, events: { kind: string }[]) => events.filter((e) => e.kind === kind);

it('puts every row with a day on that day, once', () => {
  const rows = [
    ['C-1', '2026-12-20', 'High', null],
    ['C-1', '2026-12-20', 'High', null],
    ['C-1', '2026-12-28T09:30:00', 'Low', 'Fine'],
    ['C-1', null, 'Low', 'When was this?'],
    ['C-1', '2027-01-04', '', 'A visit'],
  ];
  const found = timelineOf(
    told({
      kept: {
        map,
        main: {},
        tables: [
          tickets(rows),
          { table: 'tbl_2', name: 'Calls', columns: ['Who', 'Day'], rows: [['ACME', '2025-01-01']], cut: true },
          { table: 'tbl_3', name: 'Sites', columns: ['Client', 'Town'], rows: [['C-1', 'Leeds']], cut: false },
        ],
      },
    }),
  );
  expect(found.past).toEqual([
    // Whose it is and when are not repeated, and nothing is said about a blank
    {
      kind: 'row',
      table: 'tbl_1',
      day: TODAY,
      values: [
        { column: 'Priority', value: 'Low' },
        { column: 'Note', value: 'Fine' },
      ],
      more: 0,
    },
    { kind: 'row', table: 'tbl_1', day: '2026-12-20', values: [{ column: 'Priority', value: 'High' }], more: 0 },
    { kind: 'row', table: 'tbl_1', day: '2026-12-20', values: [{ column: 'Priority', value: 'High' }], more: 0 },
    { kind: 'row', table: 'tbl_2', day: '2025-01-01', values: [], more: 0 },
  ]);
  expect(found.coming).toEqual([
    { kind: 'row', table: 'tbl_1', day: '2027-01-04', values: [{ column: 'Note', value: 'A visit' }], more: 0 },
  ]);
  expect(found.tables).toEqual([
    { table: 'tbl_1', name: 'Tickets', byName: false, cut: false, blank: 1 },
    { table: 'tbl_2', name: 'Calls', byName: true, cut: true, blank: 0 },
  ]);
  expect(found.undated).toEqual(['Sites']);
});

it('has every score once, and one line for days that say the same', () => {
  const days = (from: number, to: number, chance: number, version = 1) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      day: `2026-12-${String(from + i).padStart(2, '0')}`,
      chance,
      version,
    }));
  const scores = [
    { day: '2026-11-30', chance: 0.1, version: 1 },
    ...days(1, 4, 0.101),
    ...days(5, 6, 0.2),
    ...days(7, 9, 0.2, 2),
  ];
  const kept = { map, main: {}, tables: [tickets([['C-1', '2026-12-03', 'High', null]])] };
  const { past, scores: all } = timelineOf(told({ scores, kept }));
  expect(all).toBe(scores);
  const lines = past.flatMap((e) =>
    e.kind === 'score' ? [`${e.since} to ${e.day}, ${e.days}, v${e.version}`] : ['ticket'],
  );
  expect(lines).toEqual([
    '2026-12-07 to 2026-12-09, 3, v2',
    '2026-12-05 to 2026-12-06, 2, v1',
    '2026-12-03 to 2026-12-04, 2, v1',
    'ticket',
    '2026-12-01 to 2026-12-02, 2, v1',
    '2026-11-30 to 2026-11-30, 1, v1',
  ]);
});

it('says when somebody became high risk, however little the score moved', () => {
  const scores = [0.246, 0.252, 0.254].map((chance, i) => ({ day: `2026-12-0${i + 1}`, chance, version: 1 }));
  expect(timelineOf(told({ scores, kept: null })).past).toMatchObject([
    { since: '2026-12-02', day: '2026-12-03', days: 2 },
    { since: '2026-12-01', day: '2026-12-01', days: 1 },
  ]);
});

it('sends the first few columns of a wide table and counts the rest', () => {
  const columns = ['Client', 'Opened', ...Array.from({ length: 9 }, (_, i) => `Column ${i}`)];
  const wide = { ...tickets([['C-1', '2026-12-01', ...columns.slice(2)]]), columns };
  const [row] = timelineOf(told({ kept: { map, main: {}, tables: [wide] } })).past;
  expect(row).toMatchObject({ kind: 'row', more: 3 });
  expect(row?.kind === 'row' && row.values).toHaveLength(6);
});

it('knows the contract, by the start and length in the data', () => {
  const of = (main: Record<string, Value>) => {
    const { past, coming } = timelineOf(told({ kept: { map, main, tables: [] } }));
    return [...past, ...coming].map((e) => `${e.day} ${e.kind === 'contract' && e.what}`);
  };
  expect(of({ Since: '2024-01-31', Months: 12 })).toEqual([
    '2026-01-31 renewed',
    '2025-01-31 renewed',
    '2024-01-31 started',
    '2027-01-31 renews',
  ]);
  // From month to month only the next one is worth a line
  expect(of({ Since: '2025-11-30', Months: 1 })).toEqual(['2025-11-30 started', '2026-12-30 renews']);
  // Nothing renews once somebody has given notice for a day before that
  expect(of({ Since: '2024-01-31', Months: 12, 'Left On': '2027-01-10' })).toEqual([
    '2026-01-31 renewed',
    '2025-01-31 renewed',
    '2024-01-31 started',
    '2027-01-10 leaves',
  ]);
  // The day itself is still to come
  expect(of({ Since: '2025-12-28', Months: 12 })).toEqual(['2025-12-28 started', '2026-12-28 renews']);
  expect(of({ Since: null, Months: 12 })).toEqual([]);
  expect(of({ Since: '2025-12-28', Months: null })).toEqual(['2025-12-28 started']);
  // What systems write for a contract without an end
  for (const Months of [99_999, 10_000_000])
    expect(of({ Since: '2025-12-28', Months })).toEqual(['2025-12-28 started']);
  expect(of({ Since: '9999-12-31', Months: 1 })).toEqual([]);
  expect(of({ Since: '0001-01-01', Months: 12 })).toEqual([]);
  expect(of({ Since: '2025-12-28', Months: null, 'Left On': '9999-12-31' })).toEqual(['2025-12-28 started']);
});

it('has what was done on the day of the contact, and what is open under what is coming', () => {
  const action = { kind: 'call' as const, note: '', owner: 'usr_1' };
  const { past, coming } = timelineOf(
    told({
      kept: null,
      actions: [
        { ...action, due: '2026-12-01', doneOn: '2026-11-20', outcome: 'stayed' },
        { ...action, due: '2027-01-02', doneOn: null, outcome: null },
        { ...action, due: '2026-12-24', doneOn: null, outcome: null },
      ],
    }),
  );
  expect(only('action', past)).toMatchObject([{ day: '2026-11-20', outcome: 'stayed' }]);
  // The late one first
  expect(coming.map((e) => e.day)).toEqual(['2026-12-24', '2027-01-02']);
});
