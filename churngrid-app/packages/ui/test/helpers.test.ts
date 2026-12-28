import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, addMonths, readDay, weekday, weeksOf, writeDay } from '../src/dates.ts';
import { highlight, type Language } from '../src/highlight.ts';
import { nice } from '../src/scale.ts';
import { marked, matching } from '../src/search.ts';

const PEOPLE = [
  { value: '1', label: 'Zoë Hart', note: 'C-1001' },
  { value: '2', label: 'Tom Ashdown', note: 'C-1002' },
];

describe('searching a list', () => {
  it('ignores capitals and accents, and takes words in any order', () => {
    expect(matching(PEOPLE, 'zoe').map((p) => p.value)).toEqual(['1']);
    expect(matching(PEOPLE, 'HART zoë').map((p) => p.value)).toEqual(['1']);
    expect(matching(PEOPLE, 'c-1002').map((p) => p.value)).toEqual(['2']);
    expect(matching(PEOPLE, 'nobody')).toEqual([]);
    expect(matching(PEOPLE, '  ')).toEqual(PEOPLE);
  });
  it('marks what matched, without changing the label', () => {
    expect(marked('Zoë Hart', 'zoe')).toEqual(['', 'Zoë', ' Hart']);
    fc.assert(fc.property(fc.string(), fc.string(), (label, query) => marked(label, query).join('') === label));
  });
});

describe('dates', () => {
  it('reads what people type, day first', () => {
    for (const text of ['3/2/2026', '03.02.26', '3 Feb 2026', '3rd February 2026', '2026-02-03', '3-feb-26'])
      expect(readDay(text)).toBe('2026-02-03');
    for (const text of ['31/02/2026', '29/02/2027', '13/13/2026', 'soon', '', '2026', '1/1/1200'])
      expect(readDay(text)).toBeUndefined();
  });
  it('reads back every day it writes', () => {
    fc.assert(
      fc.property(fc.integer({ min: -25_000, max: 60_000 }), (count) => {
        const day = addDays('1970-01-01', count);
        return readDay(writeDay(day)) === day;
      }),
    );
  });
  it('stays in the month when the next one is shorter', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-03-31', -1)).toBe('2028-02-29');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
  });
  it('lays out a month from Monday, with every day once', () => {
    const weeks = weeksOf('2026-12-26');
    expect(weeks[0]?.[0]).toBeNull();
    expect(weeks[0]?.[1]).toBe('2026-12-01');
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1200 }), (count) => {
        const rows = weeksOf(addMonths('1950-01-01', count));
        const days = rows.flat().filter((d) => d !== null);
        return (
          new Set(days).size === days.length &&
          days.at(-1)?.slice(0, 7) !== addDays(days.at(-1) ?? '', 1).slice(0, 7) &&
          rows.every((w) => w.every((d, i) => d === null || weekday(d) === i))
        );
      }),
    );
  });
});

describe('colouring code', () => {
  it('never changes the text', () => {
    const language = fc.constantFrom<Language>('json', 'bash', 'python', 'js');
    fc.assert(
      fc.property(fc.string(), language, (text, l) => {
        const pieces = highlight(text, l);
        return pieces.map((p) => p.text).join('') === text && pieces.every((p) => text.startsWith(p.text, p.at));
      }),
    );
  });
  it('tells a name from a value', () => {
    expect(highlight('{"a": "b"}', 'json').map((p) => [p.text, p.tone])).toEqual([
      ['{', undefined],
      ['"a"', 'p'],
      [': ', undefined],
      ['"b"', 's'],
      ['}', undefined],
    ]);
  });
});

it('an axis starts at zero, reaches the largest value and has few steps', () => {
  fc.assert(
    fc.property(fc.double({ min: 0.001, max: 1e12, noNaN: true }), (max) => {
      const ticks = nice(max);
      return ticks[0] === 0 && (ticks.at(-1) ?? 0) >= max * (1 - 1e-9) && ticks.length >= 2 && ticks.length <= 6;
    }),
  );
  // From just under the lowest value, for a change that zero would hide
  expect(nice(421_000, 354_000)).toEqual([340_000, 360_000, 380_000, 400_000, 420_000, 440_000]);
  expect(nice(500, 500)).toHaveLength(2);
});
