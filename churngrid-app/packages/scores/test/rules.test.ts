import { expect, it } from 'vitest';
import { renewal } from '../src/renewals.ts';
import { bandOf, cut, reasonsIn, shortReasons, valueAtRisk } from '../src/words.ts';

it('works out what could be lost', () => {
  expect(valueAtRisk(0.5, 100, 24, 12)).toBe(1200);
  // Over so many months when nothing says how long the contract is
  expect(valueAtRisk(0.5, 100, null, 12)).toBe(600);
  expect(valueAtRisk(0.5, 100, 0, 12)).toBe(600);
  expect(valueAtRisk(0.5, null, 12, 12)).toBeNull();
  expect(valueAtRisk(0.5, 1e308, 60, 12)).toBeNull();
  // A credit is nothing to lose
  expect(valueAtRisk(0.5, -20, 12, 12)).toBe(0);
});
it('puts a chance into its band', () => {
  const bands = { high: 0.25, medium: 0.1 };
  expect([0.25, 0.2499, 0.1, 0.0999].map((c) => bandOf(c, bands))).toEqual(['high', 'medium', 'medium', 'low']);
});
it('reads reasons, the strongest first', () => {
  const facts = [{ kind: 'number' }, { kind: 'yes_no' }, { kind: 'category' }] as const;
  const row = { value_0: 4, value_1: 1, value_2: null, points_0: -1, points_1: 0.5, points_2: 7 };
  expect(reasonsIn([...facts], row)).toEqual([
    [2, null, 7],
    [0, 4, -1],
    [1, true, 0.5],
  ]);
});
it('keeps two reasons each way, however long their values are', () => {
  const all = [9, 8, -7, 6, -0.5, -0.4].map((points, i): [number, string, number] => [
    i,
    '\u0001"'.repeat(500),
    points,
  ]);
  const short = shortReasons(all);
  expect(short.map(([at, , points]) => [at, points])).toEqual([
    [0, 9],
    [1, 8],
    [2, -7],
    [4, -0.5],
  ]);
  // What the database takes
  expect(JSON.stringify(short).length).toBeLessThan(4000);
  expect(shortReasons([[0, 4, 0]])).toEqual([]);
});
it('cuts a text without leaving anything that cannot be kept', () => {
  expect(cut('Harbour 🚢', 9)).toBe('Harbour  ');
  expect(cut('Harbour 🚢', 10)).toBe('Harbour 🚢');
  expect(cut('a\0b\ud83d', 10)).toBe('a b ');
});
it.each([
  ['2024-01-15', 12, '2026-01-10', '2026-01-15'],
  ['2024-01-15', 12, '2026-01-15', '2026-01-15'],
  ['2024-01-15', 12, '2026-01-16', '2027-01-15'],
  // February has no 31st
  ['2024-08-31', 6, '2026-02-01', '2026-02-28'],
  ['2026-12-01', 12, '2026-06-01', '2027-12-01'],
  ['2024-01-15', 1, '2026-03-20', '2026-04-15'],
])('a contract from %s over %i months, on %s, renews on %s', (start, term, today, day) => {
  expect(renewal(start, term, today)).toBe(day);
});
