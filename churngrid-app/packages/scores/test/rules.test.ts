import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { moves } from '../src/compare.ts';
import { renewal } from '../src/renewals.ts';
import { sameMoment } from '../src/with.ts';
import { bandOf, cell, cut, reasonsIn, shortReasons, valueAtRisk } from '../src/words.ts';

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
it('writes nothing that a spreadsheet would run (T-4)', () => {
  const signs = ['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'];
  for (const sign of signs) expect(cell(`${sign}cmd|' /C calc'!A0`), JSON.stringify(sign)).toMatch(/^"?'/);
  // Neither does one that begins again inside its own quotation marks
  expect(cell('Fern","=1+1')).toBe('"Fern"",""=1+1"');
  expect(cell('Fern\r\n=1+1')).toBe('"Fern\r\n=1+1"');
  expect(['Fern & Co', "O'Hara", 'C-1', ''].map(cell)).toEqual(['Fern & Co', "O'Hara", 'C-1', '']);
});
it('every list for a spreadsheet goes through the same rule (T-4)', () => {
  const root = join(import.meta.dirname, '../../..');
  const writers = globSync('{apps,packages}/*/{src,app,lib}/**/*.{ts,tsx}', { cwd: root })
    .map((file) => ({ file: file.replaceAll('\\', '/'), text: readFileSync(join(root, file), 'utf8') }))
    // The guard and what asks it speak HTTP, whose lines end in the same way
    .filter(({ file, text }) => !file.startsWith('packages/egress/') && text.includes(".join('\\r\\n')"));
  // Whoever adds one here has made sure that every word of a customer in it goes through `cell`
  expect(writers.map((w) => w.file).sort()).toEqual([
    'packages/health/src/health.ts',
    'packages/scores/src/batches.ts',
    'packages/scores/src/scores.ts',
  ]);
  for (const { file, text } of writers) expect(text, file).toMatch(/\bcell\b/);
});
it('puts a chance into its band', () => {
  const bands = { high: 0.25, medium: 0.1 };
  expect([0.25, 0.2499, 0.1, 0.0999].map((c) => bandOf(c, bands))).toEqual(['high', 'medium', 'medium', 'low']);
});
it('compares two versions only by what they read at one moment', () => {
  type Newest = Parameters<typeof sameMoment>[0];
  const read = (o: { today?: string; at?: string; plan?: string; id?: string; older?: string } = {}) => {
    const copies = [o.older, o.at ?? 'v2'].flatMap((at) => (at ? [{ taken: '2026-01-01', at }] : []));
    const later = { rows: [{ id: 'C-1', values: { Plan: o.plan ?? 'Basic' } }] };
    return {
      data: {
        today: o.today ?? '2026-01-02',
        map: { main: 'clients', id: o.id ?? 'ID' },
        tables: [{ table: 'clients', later }],
      },
      read: [{ table: 'clients', copies, sent: 1 }],
    } as unknown as Newest;
  };
  // One may look back over more copies than the other
  expect(sameMoment(read(), read({ older: 'v1' }))).toBe(true);
  expect(sameMoment(read(), read({ today: '2026-01-03' }))).toBe(false);
  expect(sameMoment(read(), read({ at: 'v3' }))).toBe(false);
  // As many changes, and not the same
  expect(sameMoment(read(), read({ plan: 'Full' }))).toBe(false);
  // Found by another ID, so there is nothing to compare
  expect(sameMoment(read(), read({ plan: 'Full', id: 'Number' }))).toBe(true);
});
it('says who would be in another band with another version', () => {
  const band = (chance: number) => (chance >= 0.25 ? 2 : chance >= 0.1 ? 1 : 0);
  const first = new Map([
    ['up', 0.05],
    ['far', 0.9],
    ['same', 0.3],
    ['only first', 0.9],
    ['also up', 0.05],
  ]);
  const second = new Map([
    ['also up', 0.15],
    ['same', 0.8],
    ['up', 0.15],
    ['far', 0.2],
    ['only second', 0.9],
  ]);
  expect(moves(first, second, band)).toEqual({
    // Those that only one of them knows are not compared, and counted
    records: 4,
    onlyFirst: 1,
    onlySecond: 1,
    up: 2,
    down: 1,
    moved: [
      { id: 'far', first: 0.9, second: 0.2 },
      { id: 'also up', first: 0.05, second: 0.15 },
      { id: 'up', first: 0.05, second: 0.15 },
    ],
  });
  const many = new Map(Array.from({ length: 40 }, (_, i) => [String(i), 0.01 * i]));
  const none = new Map([...many.keys()].map((id) => [id, 0.9]));
  expect(moves(many, none, band)).toMatchObject({ records: 40, up: 25 });
  expect(moves(many, none, band).moved.map((m) => m.id)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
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
