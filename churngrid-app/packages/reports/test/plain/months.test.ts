import { expect, it } from 'vitest';
import { dueMonth, firstOf, isReady, lastOf, monthsFrom, monthsWith, nextDay, runFor } from '../../src/months.ts';

it('counts months over the end of a year and through a leap February', () => {
  expect(monthsFrom('2026-01', -1)).toBe('2025-12');
  expect(monthsFrom('2026-11', 2)).toBe('2027-01');
  expect([firstOf('2028-02'), lastOf('2028-02'), lastOf('2026-12')]).toEqual([
    '2028-02-01',
    '2028-02-29',
    '2026-12-31',
  ]);
});

it('takes the last run before the end of the month, and none from too long before', () => {
  const runs = ['2026-09-01', '2026-10-31', '2026-11-20', '2026-12-01'].map((day) => ({ day }));
  expect(runFor(runs, '2026-11')?.day).toBe('2026-11-20');
  expect(runFor(runs, '2026-10')?.day).toBe('2026-10-31');
  // 45 days before the end of October are 16 September
  expect(runFor(runs.slice(0, 1), '2026-10')).toBeUndefined();
  expect(runFor([{ day: '2026-09-16' }], '2026-10')?.day).toBe('2026-09-16');
});

it('offers only months that are over', () => {
  const runs = [{ day: '2026-10-20' }, { day: '2026-12-20' }];
  expect(monthsWith(runs, '2026-12-28')).toEqual(['2026-11', '2026-10']);
  expect(monthsWith(runs, '2027-01-01')).toEqual(['2026-12', '2026-11', '2026-10']);
  expect(monthsWith([], '2026-12-28')).toEqual([]);
});

it('is due on the 2nd at eight in the United Kingdom', () => {
  expect(dueMonth(new Date('2026-12-02T07:59:00Z'))).toBe('2026-10');
  expect(dueMonth(new Date('2026-12-02T08:00:00Z'))).toBe('2026-11');
  expect(dueMonth(new Date('2026-12-28T00:00:00Z'))).toBe('2026-11');
  // In summer it is eight there an hour earlier
  expect(dueMonth(new Date('2026-07-02T07:00:00Z'))).toBe('2026-06');
  expect(dueMonth(new Date('2026-07-01T23:30:00Z'))).toBe('2026-05');
  expect(nextDay('2026-11')).toBe('2027-01-02');
});

it('waits for data from after the last day, but not for ever', () => {
  // Copied during the last day, which was not over
  expect(isReady('2026-11', '2026-11-30', '2026-12-02')).toBe(false);
  expect(isReady('2026-11', '2026-12-01', '2026-12-02')).toBe(true);
  expect(isReady('2026-11', '2026-11-23', '2026-12-09')).toBe(false);
  expect(isReady('2026-11', '2026-11-23', '2026-12-10')).toBe(true);
  expect(isReady('2026-11', null, '2026-12-09')).toBe(false);
});
