import { describe, expect, it } from 'vitest';
import { choose, expired, isSegment, leads, lineOf, linesOf } from '../src/plan.ts';

const at = (text: string) => new Date(`2026-${text}:00Z`);
const seg = (number: number, line = 1) =>
  `${line.toString(16).padStart(8, '0')}${'0'.repeat(8)}${number.toString(16).padStart(8, '0')}`.toUpperCase();
const base = (when: string, number: number, line = 1, end = number) => ({
  at: at(when),
  segment: seg(number, line),
  end: seg(end, line),
});
const point = (when: string, number: number, line = 1) => ({ at: at(when), segment: seg(number, line), bytes: 1 });
/** Every part from the first to the last. */
const parts = (first: number, last: number, line = 1) =>
  Array.from({ length: last - first + 1 }, (_, i) => seg(first + i, line));
const log = (segments: string[], lines: [number, { line: number; until: number }[]][] = []) => ({
  segments: new Set(segments),
  lines: new Map(lines),
});

describe('what to go back to', () => {
  const bases = [base('12-01T02:00', 5), base('12-02T02:00', 20), base('12-03T02:00', 40)];
  const points = [point('12-01T01:58', 4), point('12-01T02:02', 6), point('12-02T12:00', 30), point('12-03T01:59', 39)];
  const all = log(parts(1, 41));

  it('is the newest point, from the newest copy that was finished before it', () => {
    // The copy of 3 December was finished after the last point, so nothing leads from it to there
    expect(choose(points, bases, all)).toMatchObject({ point: points[3], base: base('12-02T02:00', 20) });
  });
  it('is the newest point before the moment somebody asks for', () => {
    expect(choose(points, bases, all, at('12-02T13:00'))).toMatchObject({
      point: points[2],
      base: base('12-02T02:00', 20),
    });
    expect(choose(points, bases, all, at('12-02T11:59'))).toMatchObject({
      point: points[1],
      base: base('12-01T02:00', 5),
    });
  });
  it('is never a point on the far side of a gap in the log', () => {
    // Part 35 is missing, so nothing leads to the last point, and an earlier copy leads past a gap in front of a later one
    expect(choose(points, bases, log([...parts(1, 34), ...parts(36, 41)])).point).toEqual(points[2]);
    expect(() => choose(points, bases, log([...parts(1, 4), ...parts(41, 41)]))).toThrow('Nothing here leads');
  });
  it('says so when nothing leads there', () => {
    expect(() => choose(points, bases, all, at('12-01T01:59'))).toThrow('full backup is from 2026-12-01T02:00:00.000Z');
    expect(() => choose(points, bases, all, at('11-01T00:00'))).toThrow('Nothing here leads to that moment');
    expect(() => choose(points, [], all)).toThrow('There is no backup');
    expect(() => choose([], [], all)).toThrow('There is no backup');
  });
});

describe('after somebody went back to an earlier moment', () => {
  // A copy at part 10, back to a moment in part 15, and before that a copy at part 18 that no longer counts
  const [early, abandoned] = [base('12-01T02:00', 10), base('12-02T02:00', 18)];
  const now = point('12-02T12:00', 17, 2);
  const lines: [number, { line: number; until: number }[]][] = [[2, [{ line: 1, until: 15 }]]];
  const segments = [...parts(10, 20), ...parts(15, 17, 2)];

  it('the way leads over both lines, and never from a copy that no longer counts', () => {
    expect(choose([now], [early, abandoned], log(segments, lines))).toEqual({ point: now, base: early });
    expect(leads(abandoned, now.segment, log(segments, lines))).toBe(false);
  });
  it('a copy that was still being made at that moment leads nowhere', () => {
    expect(leads(base('12-01T09:00', 14, 1, 16), now.segment, log(segments, lines))).toBe(false);
  });
  it('nothing leads there without each part, or without knowing where the line was left', () => {
    for (const gone of [seg(14), seg(15, 2), seg(17, 2)])
      expect(
        leads(
          early,
          now.segment,
          log(
            segments.filter((s) => s !== gone),
            lines,
          ),
        ),
        gone,
      ).toBe(false);
    expect(leads(early, now.segment, log(segments))).toBe(false);
  });
  it('a copy made since then needs to know nothing of the line before', () => {
    expect(leads(base('12-02T11:00', 16, 2), now.segment, log(segments))).toBe(true);
  });
  it('a point from before can still be reached', () => {
    expect(leads(early, seg(20), log(segments, lines))).toBe(true);
  });
  it('is read from what PostgreSQL writes', () => {
    const said = '1\t0/F000148\tat restore point "x"\n\n2\t1/2000000\tno recovery target specified\n';
    expect(linesOf(said)).toEqual([
      { line: 1, until: 15 },
      { line: 2, until: 258 },
    ]);
  });
});

describe('what is removed', () => {
  const now = at('12-28T12:00');
  it('is each copy that is too old, and the log that only it needed', () => {
    const bases = [base('11-20T02:00', 5), base('11-24T02:00', 9), base('12-27T02:00', 39), base('12-28T02:00', 40)];
    const segments = [4, 5, 8, 9, 39, 40, 41].map((n) => seg(n));
    const { before, ...old } = expired(bases, segments, 35, now);
    expect(before).toEqual(at('11-23T12:00'));
    expect(old).toEqual({ bases: [bases[0]], segments: [4, 5, 8].map((n) => seg(n)) });
  });
  it('is never the last copy, however short they are kept', () => {
    const bases = [base('12-26T02:00', 5), base('12-28T02:00', 9)];
    expect(expired(bases, parts(5, 10), 1, at('12-30T12:00'))).toMatchObject({
      bases: [bases[0]],
      segments: parts(5, 8),
    });
    expect(expired([], [seg(1)], 35, now)).toMatchObject({ bases: [], segments: [] });
  });
  it('is nothing after a long break or with a wrong clock, until there are two new copies', () => {
    const [first, second] = [base('01-01T02:00', 5), base('01-02T02:00', 9)];
    const [new1, new2] = [base('12-28T02:00', 12), base('12-29T02:00', 15)];
    expect(expired([first], parts(5, 10), 35, now)).toMatchObject({
      bases: [],
      segments: [],
      before: new Date('2025-11-29T02:00:00Z'),
    });
    expect(expired([first, second, new1], parts(5, 13), 35, now)).toMatchObject({ bases: [], segments: [] });
    const later = expired([first, second, new1, new2], parts(5, 16), 35, at('12-29T12:00'));
    expect(later).toMatchObject({ bases: [first, second], segments: parts(5, 11) });
  });
  it('is no log that a restored database needs, which counts on from an earlier place', () => {
    // Somebody went back to where part 7 was written, and the first copy after that began at 8
    const bases = [base('12-20T02:00', 30), base('12-21T02:00', 8, 2)];
    const segments = [seg(7), seg(30), seg(7, 2), seg(8, 2), seg(9, 2)];
    expect(expired(bases, segments, 35, now).segments).toEqual([seg(7), seg(7, 2)]);
  });
});

describe('the parts of the log', () => {
  it('go on from one file of it to the next', () => {
    const [last, next] = ['0000000100000000000000FF', '000000010000000100000000'];
    const copy = { at: at('12-01T02:00'), segment: last, end: last };
    expect(leads(copy, next, log([last, next]))).toBe(true);
    expect(leads(copy, next, log([next]))).toBe(false);
  });
  it('are told from the other files beside them', () => {
    expect(lineOf(seg(5, 11))).toBe(11);
    expect([seg(5), '00000002.history', `${seg(5)}.partial`].map(isSegment)).toEqual([true, false, false]);
  });
});
