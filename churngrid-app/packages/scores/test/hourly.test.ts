import { afterEach, expect, it, vi } from 'vitest';
import { Hourly } from '../src/hourly.ts';

afterEach(() => vi.useRealTimers());
it('is due once an hour for each thing', () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T10:00:00Z') });
  const read = new Hourly();
  expect(read.due('a')).toBe(true);
  // Not written after all, so it still is
  expect(read.due('a')).toBe(true);
  read.done('a');
  expect([read.due('a'), read.due('b')]).toEqual([false, true]);
  vi.setSystemTime(new Date('2026-12-28T11:00:00Z'));
  expect(read.due('a')).toBe(true);
});
