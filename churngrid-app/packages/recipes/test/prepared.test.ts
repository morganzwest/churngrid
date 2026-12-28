import { expect, test } from 'vitest';
import { type Copy, evenly, spread } from '../src/prepared.ts';

const copies = (...days: string[]): Copy[] => days.map((taken, i) => ({ taken, at: `copy ${i}` }));
const days = (all: Copy[]) => all.map((c) => c.taken);

test('of many copies the first, the last before each reference date and the one in use are read', () => {
  expect(spread([])).toEqual([]);
  expect(days(spread(copies('2026-01-05')))).toEqual(['2026-01-05']);
  // The same rows were still there on the day of the last sync
  expect(
    spread([
      { taken: '2026-01-05', at: 'a' },
      { taken: '2026-01-05', at: 'a' },
    ]),
  ).toHaveLength(1);
  expect(
    spread([
      { taken: '2026-01-05', at: 'a' },
      { taken: '2026-01-05', at: 'b' },
    ]),
  ).toEqual([{ taken: '2026-01-05', at: 'b' }]);
  // Reference dates are on the 16th of January, the 11th of February and the 6th of March. A copy of the day itself is
  // too late for it
  expect(
    days(
      spread(copies('2026-01-05', '2026-01-10', '2026-01-15', '2026-01-16', '2026-02-10', '2026-02-11', '2026-03-09')),
    ),
  ).toEqual(['2026-01-05', '2026-01-15', '2026-02-10', '2026-02-11', '2026-03-09']);
});

test('there are never more than an engine takes, and the first and the last always stay', () => {
  const many = copies(
    ...Array.from({ length: 60 }, (_, n) => `${2020 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}-15`),
  );
  const some = days(spread(many));
  expect(some).toHaveLength(36);
  expect([some[0], some[1], some.at(-1)]).toEqual(['2020-01-15', '2021-06-15', '2024-12-15']);
});

test('takes copies at even distances from the day before something began', () => {
  expect(evenly([], '2026-01-01')).toEqual([]);
  expect(days(evenly(copies('2026-01-05'), '2026-02-01'))).toEqual(['2026-01-05']);
  const some = copies('2026-01-05', '2026-02-05', '2026-03-05', '2026-03-05', '2026-04-05');
  expect(evenly(some, '2026-02-20')).toEqual([some[1], some[3], some[4]]);
  // From before the first copy, it is all of them
  expect(days(evenly(some, '2025-01-01'))).toEqual(['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05']);
  const daily = copies(
    ...Array.from({ length: 350 }, (_, n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10)),
  );
  const chosen = days(evenly(daily, '2026-01-01'));
  expect(chosen).toHaveLength(36);
  expect([chosen[0], chosen.at(-1)]).toEqual(['2026-01-01', '2026-12-16']);
  const gaps = chosen.slice(1).map((day, i) => (Date.parse(day) - Date.parse(chosen[i] ?? '')) / 86_400_000);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(10);
});
